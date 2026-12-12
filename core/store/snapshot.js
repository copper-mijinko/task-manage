/**
 * ワークスペースのスナップショット（その時点のファイルの全部）。
 *
 * 生成 AI などがワークスペースを大きく整理しても、まるごと前の姿へ戻せるようにする
 * （`docs/ai-cleanup.md`）。元に戻す履歴（最大 50 段）とは別に、ツリーの外に持つ。
 *
 * ```
 * .task-manage/snapshots/objects/ab/cdef…        ファイルの中身（SHA-256 で 1 回だけ置く）
 * .task-manage/snapshots/manifests/<id>.json.gz  目録: どの場所がどの中身か
 * .task-manage/snapshots/manifests/<id>.meta.json 目録の要約（一覧に出すもの）
 * ```
 *
 * - 対象はワークスペースのファイルの全部（ノードの Markdown・画像・添付・旧メモ・
 *   ほかのファイル）。直下の `.task-manage`・`.git`・`node_modules` と、書きかけの
 *   一時ファイルは除く
 * - 同じ中身のファイルは 1 回だけ置く。2 回目からは、変わったファイルの分と目録だけが
 *   増える。大きさと更新時刻が前の目録と同じファイルは、読まずに同じ中身とみなす
 * - 古いものは間引く（`prune`）。どの目録からも使われなくなった中身は消す
 *
 * ここはファイルの読み書きだけを行う。アプリのグラフ・履歴との整合（書き込みの列に
 * 並べる、戻したあとに読み直す）は `core/workspace-graph.js` が行う。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const { STORE_DIR } = require("./loader");
const { parseNodeFile } = require("./node-file");

const SNAPSHOT_DIR = "snapshots";
const EXCLUDED_ROOT_NAMES = new Set([STORE_DIR, ".git", "node_modules"]);
const IO_CONCURRENCY = 16;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** 間引き方（既定）。新しい順に、この範囲の中で残すもの。 */
const RETENTION = {
  /** この時間より新しいものは全部残す。 */
  allWithinMs: DAY_MS,
  /** この時間より新しいものは、1 時間に 1 つ（その時間で最も新しいもの）。 */
  hourlyWithinMs: 7 * DAY_MS,
  /** この時間より新しいものは、1 日に 1 つ。それより古いものは消す（手で取ったものは残す）。 */
  dailyWithinMs: 90 * DAY_MS,
};

/** @typedef {"manual" | "auto" | "restore" | "daily"} SnapshotKind */
const KINDS = new Set(["manual", "auto", "restore", "daily"]);

/**
 * @typedef {object} SnapshotSummary
 * @property {string} id
 * @property {string} at 取った時刻（ISO）
 * @property {SnapshotKind} kind 手で取った・書く操作の前に自動で・戻す前に自動で・その日の最初に
 * @property {string} [actor] 誰が
 * @property {string} [reason] なぜ
 * @property {string} [label] 名前（手で取ったとき）
 * @property {number} files ファイルの数
 * @property {number} bytes ファイルの大きさの合計
 */

class SnapshotError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function rootOf(workspacePath) {
  return path.join(workspacePath, STORE_DIR, SNAPSHOT_DIR);
}
function manifestsDir(workspacePath) {
  return path.join(rootOf(workspacePath), "manifests");
}
function objectsDir(workspacePath) {
  return path.join(rootOf(workspacePath), "objects");
}
function objectPath(workspacePath, hash) {
  return path.join(objectsDir(workspacePath), hash.slice(0, 2), hash.slice(2));
}
function manifestPath(workspacePath, id) {
  return path.join(manifestsDir(workspacePath), `${id}.json.gz`);
}
function metaPath(workspacePath, id) {
  return path.join(manifestsDir(workspacePath), `${id}.meta.json`);
}

const ID_PATTERN = /^\d{8}T\d{9}Z(-\d+)?$/;
function assertId(id) {
  if (typeof id !== "string" || !ID_PATTERN.test(id))
    throw new SnapshotError("USAGE", `スナップショットの名前が正しくありません: ${id}`);
}

/** 書きかけの一時ファイル（`core/workspace.js` の `atomicWriteFile`）。 */
const isTempFile = (name) => name.startsWith(".") && name.endsWith(".tmp");

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * ワークスペースのファイルを集める。場所はワークスペースからの相対パス（`/` 区切り）。
 * シンボリックリンクはたどらない（外のファイルを取り込まない）。
 * @returns {Promise<Map<string, { abs: string, size: number, mtimeMs: number }>>}
 */
async function listWorkspaceFiles(workspacePath) {
  /** @type {Map<string, { abs: string, size: number, mtimeMs: number }>} */
  const files = new Map();
  /** @param {string} dir @param {string} rel */
  async function walk(dir, rel) {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    const stats = await mapLimit(entries, IO_CONCURRENCY, async (entry) => {
      if (!rel && EXCLUDED_ROOT_NAMES.has(entry.name)) return null;
      if (entry.isSymbolicLink()) return null;
      const abs = path.join(dir, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return { dir: abs, rel: childRel };
      if (!entry.isFile() || isTempFile(entry.name)) return null;
      try {
        const stat = await fs.promises.stat(abs);
        files.set(childRel, { abs, size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) });
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      return null;
    });
    for (const sub of stats) if (sub) await walk(sub.dir, sub.rel);
  }
  await walk(workspacePath, "");
  return files;
}

/** ファイルの中身の SHA-256。 */
function hashFile(abs) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(abs)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * ファイルを中身の置き場所へ写し、中身の SHA-256 を返す。同じ中身がすでにあれば写さない。
 * 写している間にファイルが変わっても、置いた中身と名前（ハッシュ）は食い違わない
 * （写したものからハッシュを求める）。
 */
async function storeObject(workspacePath, abs) {
  const dir = objectsDir(workspacePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const temp = path.join(dir, `.${process.pid}.${crypto.randomUUID()}.tmp`);
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    const input = fs.createReadStream(abs);
    const output = fs.createWriteStream(temp);
    input.on("error", reject);
    output.on("error", reject);
    input.on("data", (chunk) => hash.update(chunk));
    output.on("finish", resolve);
    input.pipe(output);
  }).catch(async (error) => {
    await fs.promises.rm(temp, { force: true });
    throw error;
  });
  const digest = hash.digest("hex");
  const target = objectPath(workspacePath, digest);
  try {
    await fs.promises.access(target);
    await fs.promises.rm(temp, { force: true });
  } catch {
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.rename(temp, target);
  }
  return digest;
}

async function writeAtomic(file, data) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${process.pid}.${crypto.randomUUID()}.tmp`);
  await fs.promises.writeFile(temp, data);
  await fs.promises.rename(temp, file);
}

/** @returns {Promise<SnapshotSummary[]>} 新しい順 */
async function listSnapshots(workspacePath) {
  let names;
  try {
    names = await fs.promises.readdir(manifestsDir(workspacePath));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const metas = await mapLimit(
    names.filter((name) => name.endsWith(".meta.json")),
    IO_CONCURRENCY,
    async (name) => {
      try {
        const meta = JSON.parse(
          await fs.promises.readFile(path.join(manifestsDir(workspacePath), name), "utf8")
        );
        // 目録が無い要約（書きかけ）は数えない。
        await fs.promises.access(manifestPath(workspacePath, meta.id));
        return meta;
      } catch {
        return null;
      }
    }
  );
  return metas.filter(Boolean).sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/**
 * 目録を読む。`files` は 場所 → [中身のハッシュ, 大きさ, 更新時刻]。
 * @returns {Promise<SnapshotSummary & { files: Record<string, [string, number, number]> }>}
 */
async function readManifest(workspacePath, id) {
  assertId(id);
  let data;
  try {
    data = await fs.promises.readFile(manifestPath(workspacePath, id));
  } catch (error) {
    if (error.code === "ENOENT")
      throw new SnapshotError("NOT_FOUND", `スナップショットがありません: ${id}`);
    throw error;
  }
  const manifest = JSON.parse(zlib.gunzipSync(data).toString("utf8"));
  return { ...manifest.summary, fileCount: manifest.summary.files, files: manifest.files };
}

/** 新しい名前（時刻の順に並ぶ）。同じミリ秒に取ったときは番号を足す。 */
async function newId(workspacePath, now) {
  const base = now.toISOString().replace(/[-:.]/g, "");
  let id = base;
  for (let n = 2; ; n += 1) {
    try {
      await fs.promises.access(metaPath(workspacePath, id));
      id = `${base}-${n}`;
    } catch {
      return id;
    }
  }
}

/**
 * いまのファイルを、前の目録を手がかりにハッシュにする。`store` なら中身を置く。
 * @returns {Promise<Record<string, [string, number, number]>>}
 */
async function fingerprint(workspacePath, files, previous, { store }) {
  const entries = [...files.entries()];
  const hashed = await mapLimit(entries, IO_CONCURRENCY, async ([rel, info]) => {
    const known = previous?.[rel];
    if (known && known[1] === info.size && known[2] === info.mtimeMs) return known[0];
    return store ? storeObject(workspacePath, info.abs) : hashFile(info.abs);
  });
  /** @type {Record<string, [string, number, number]>} */
  const result = {};
  entries.forEach(([rel, info], index) => {
    result[rel] = [hashed[index], info.size, info.mtimeMs];
  });
  return result;
}

function sameContents(a, b) {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => b[key]?.[0] === a[key][0]);
}

/**
 * スナップショットを取る。
 *
 * `skipIfUnchanged`（手で取ったとき以外の既定）なら、いちばん新しいものと中身が
 * 同じときは新しく作らず、それを返す（`created: false`）。
 *
 * @param {string} workspacePath
 * @param {{ kind?: SnapshotKind, actor?: string, reason?: string, label?: string,
 *   skipIfUnchanged?: boolean, now?: Date, retention?: typeof RETENTION }} [options]
 * @returns {Promise<{ snapshot: SnapshotSummary, created: boolean }>}
 */
async function createSnapshot(workspacePath, options = {}) {
  const kind = options.kind ?? "manual";
  if (!KINDS.has(kind)) throw new SnapshotError("USAGE", `知らない種類です: ${kind}`);
  const now = options.now ?? new Date();
  const skipIfUnchanged = options.skipIfUnchanged ?? kind !== "manual";
  const [latestSummary] = await listSnapshots(workspacePath);
  const latest = latestSummary ? await readManifest(workspacePath, latestSummary.id) : null;
  const files = await listWorkspaceFiles(workspacePath);
  const entries = await fingerprint(workspacePath, files, latest?.files, { store: true });
  if (skipIfUnchanged && latest && sameContents(entries, latest.files))
    return { snapshot: latestSummary, created: false };

  const id = await newId(workspacePath, now);
  /** @type {SnapshotSummary} */
  const summary = {
    id,
    at: now.toISOString(),
    kind,
    ...(options.actor ? { actor: String(options.actor).slice(0, 80) } : {}),
    ...(options.reason ? { reason: String(options.reason).slice(0, 400) } : {}),
    ...(options.label ? { label: String(options.label).slice(0, 80) } : {}),
    files: Object.keys(entries).length,
    bytes: Object.values(entries).reduce((sum, entry) => sum + entry[1], 0),
  };
  // 目録を先に書き、要約を後に書く（要約があれば目録もある）。
  await writeAtomic(
    manifestPath(workspacePath, id),
    zlib.gzipSync(JSON.stringify({ version: 1, summary, files: entries }))
  );
  await writeAtomic(metaPath(workspacePath, id), JSON.stringify(summary) + "\n");
  await pruneSnapshots(workspacePath, { now, retention: options.retention });
  return { snapshot: summary, created: true };
}

/**
 * 残すものを決める（新しい順の要約から）。手で取ったもの・いちばん新しいものは残す。
 * @param {SnapshotSummary[]} summaries 新しい順
 */
function chooseKept(summaries, now, retention = RETENTION) {
  const kept = new Set();
  const seenBuckets = new Set();
  summaries.forEach((summary, index) => {
    const age = now.getTime() - Date.parse(summary.at);
    if (index === 0 || summary.kind === "manual" || age <= retention.allWithinMs) {
      kept.add(summary.id);
      return;
    }
    let bucket = null;
    if (age <= retention.hourlyWithinMs)
      bucket = `h${Math.floor(Date.parse(summary.at) / HOUR_MS)}`;
    else if (age <= retention.dailyWithinMs) {
      const at = new Date(summary.at);
      bucket = `d${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
    }
    if (bucket && !seenBuckets.has(bucket)) {
      seenBuckets.add(bucket);
      kept.add(summary.id);
    }
  });
  return kept;
}

/**
 * 古いスナップショットを間引き、使われなくなった中身を消す。
 * @returns {Promise<{ removed: string[] }>}
 */
async function pruneSnapshots(workspacePath, { now = new Date(), retention } = {}) {
  const summaries = await listSnapshots(workspacePath);
  const kept = chooseKept(summaries, now, retention);
  const removed = summaries.filter((summary) => !kept.has(summary.id)).map((s) => s.id);
  if (!removed.length) return { removed };
  for (const id of removed) {
    await fs.promises.rm(metaPath(workspacePath, id), { force: true });
    await fs.promises.rm(manifestPath(workspacePath, id), { force: true });
  }
  // 残った目録から使われている中身を集め、ほかは消す。
  const used = new Set();
  for (const id of kept) {
    const manifest = await readManifest(workspacePath, id);
    for (const entry of Object.values(manifest.files)) used.add(entry[0]);
  }
  const root = objectsDir(workspacePath);
  for (const prefix of await fs.promises.readdir(root).catch(() => [])) {
    const dir = path.join(root, prefix);
    for (const name of await fs.promises.readdir(dir).catch(() => [])) {
      if (!used.has(prefix + name)) await fs.promises.rm(path.join(dir, name), { force: true });
    }
    await fs.promises.rmdir(dir).catch(() => {});
  }
  return { removed };
}

/** 目録の中身（またはいまのファイル）を文字として読む。 */
async function readText(workspacePath, source, rel) {
  if (source.current)
    return fs.promises.readFile(path.join(workspacePath, ...rel.split("/")), "utf8");
  const entry = source.files[rel];
  return fs.promises.readFile(objectPath(workspacePath, entry[0]), "utf8");
}

/** 比べる・取り出すための「ある時点」（スナップショットか、いまのファイル）。 */
async function openSource(workspacePath, id) {
  if (id === "current" || id === undefined) {
    const [latestSummary] = await listSnapshots(workspacePath);
    const latest = latestSummary ? await readManifest(workspacePath, latestSummary.id) : null;
    const files = await listWorkspaceFiles(workspacePath);
    return {
      id: "current",
      current: true,
      files: await fingerprint(workspacePath, files, latest?.files, { store: false }),
    };
  }
  const manifest = await readManifest(workspacePath, id);
  return { id, current: false, files: manifest.files, summary: manifest };
}

/** ノードのファイル（Markdown）か。 */
const isMarkdown = (rel) => rel.toLowerCase().endsWith(".md");

/** ファイルが属するノードのフォルダー（`…/<node>/assets/x` なら `…/<node>`）。 */
function ownerDirOf(rel) {
  const parts = rel.split("/");
  const at = parts.findIndex(
    (part, index) => index > 0 && (part === "assets" || part === "attachments")
  );
  return parts.slice(0, at > 0 ? at : parts.length - 1).join("/");
}

const NODE_FIELDS = ["name", "status", "startDate", "dueDate", "today", "archived", "format"];

/** ノードの中身から、比べる欄を取り出す。 */
function comparable(node) {
  return {
    ...Object.fromEntries(NODE_FIELDS.map((key) => [key, node[key] ?? null])),
    tags: [...(node.tags ?? [])].sort().join("\n"),
    parents: (node.parents ?? [])
      .map((p) => `${p.id}:${p.order ?? ""}:${p.archived ? 1 : 0}`)
      .join("\n"),
    attachments: (node.attachments ?? []).map((a) => a.relativePath).join("\n"),
    body: typeof node.body === "string" ? node.body : JSON.stringify(node.body ?? ""),
  };
}

/** 2 つの時点の Markdown をノードとして読み、id → { rel, node } を作る。 */
async function nodesOf(workspacePath, source, rels) {
  /** @type {Map<string, { rel: string, node: any }>} */
  const nodes = new Map();
  await mapLimit(rels, IO_CONCURRENCY, async (rel) => {
    let parsed = null;
    try {
      parsed = parseNodeFile(await readText(workspacePath, source, rel));
    } catch {
      parsed = null;
    }
    if (parsed) nodes.set(parsed.node.id, { rel, node: parsed.node });
  });
  return nodes;
}

/**
 * 2 つの時点を比べる。`to` を省くといまのファイルと比べる。
 *
 * ノードごとに、増えた・消えた・変わった（変わった欄と、画像・添付のファイル）を返す。
 * ノードのファイルではないものは `files` に入れる。
 *
 * @returns {Promise<{ from: string, to: string, nodes: any[], files: any[],
 *   counts: { added: number, removed: number, changed: number, files: number } }>}
 */
async function diffSnapshots(workspacePath, fromId, toId = "current") {
  const from = await openSource(workspacePath, fromId);
  const to = await openSource(workspacePath, toId);
  const changedRels = new Set();
  for (const rel of new Set([...Object.keys(from.files), ...Object.keys(to.files)]))
    if (from.files[rel]?.[0] !== to.files[rel]?.[0]) changedRels.add(rel);

  // ノードは id で突き合わせる（移されて場所が変わっても同じノード）。そのため、
  // Markdown は変わったものだけでなく、両方の時点の全部を読む必要はない: 変わった
  // Markdown と、その id を持つ反対側の Markdown だけを読む。
  const changedMd = [...changedRels].filter(isMarkdown);
  const fromNodes = await nodesOf(
    workspacePath,
    from,
    changedMd.filter((rel) => from.files[rel])
  );
  const toNodes = await nodesOf(
    workspacePath,
    to,
    changedMd.filter((rel) => to.files[rel])
  );
  // 片方にしか無い id は、もう片方で場所が変わっただけかもしれない。両方の全 Markdown を
  // 引くのは重いので、見つからないものだけ、同じフォルダー名（ノードの id）で探す。
  async function findById(source, nodesById, id) {
    const candidates = Object.keys(source.files).filter(
      (rel) => isMarkdown(rel) && rel.includes(id)
    );
    for (const [nodeId, value] of await nodesOf(workspacePath, source, candidates))
      if (!nodesById.has(nodeId)) nodesById.set(nodeId, value);
  }
  for (const id of [...fromNodes.keys()].filter((id) => !toNodes.has(id)))
    await findById(to, toNodes, id);
  for (const id of [...toNodes.keys()].filter((id) => !fromNodes.has(id)))
    await findById(from, fromNodes, id);

  /** フォルダー → ノードの id（画像・添付の持ち主を探す）。 */
  const ownerOf = new Map();
  for (const map of [fromNodes, toNodes])
    for (const [id, { rel }] of map) ownerOf.set(rel.split("/").slice(0, -1).join("/"), id);

  /** @type {Map<string, any>} */
  const nodes = new Map();
  const entryFor = (id) => {
    if (!nodes.has(id)) {
      const before = fromNodes.get(id)?.node;
      const after = toNodes.get(id)?.node;
      nodes.set(id, {
        id,
        name: (after ?? before)?.name ?? "",
        change: !before ? "added" : !after ? "removed" : "changed",
        fields: [],
        files: [],
        ...(before && after && fromNodes.get(id).rel !== toNodes.get(id).rel
          ? { moved: { from: fromNodes.get(id).rel, to: toNodes.get(id).rel } }
          : {}),
      });
    }
    return nodes.get(id);
  };
  for (const id of new Set([...fromNodes.keys(), ...toNodes.keys()])) {
    const before = fromNodes.get(id)?.node;
    const after = toNodes.get(id)?.node;
    const entry = entryFor(id);
    if (before && after) {
      const a = comparable(before);
      const b = comparable(after);
      entry.fields = Object.keys(a).filter((key) => a[key] !== b[key]);
    }
  }
  const nodeFiles = new Set([...fromNodes.values(), ...toNodes.values()].map((value) => value.rel));
  /** @type {any[]} */
  const otherFiles = [];
  for (const rel of changedRels) {
    if (nodeFiles.has(rel)) continue;
    const change = !from.files[rel] ? "added" : !to.files[rel] ? "removed" : "changed";
    const owner = ownerOf.get(ownerDirOf(rel));
    if (owner && !isMarkdown(rel)) entryFor(owner).files.push({ path: rel, change });
    else otherFiles.push({ path: rel, change });
  }
  // 中身の変わらなかったノード（Markdown を読んだが同じ）は外す。
  const list = [...nodes.values()].filter(
    (entry) =>
      entry.change !== "changed" || entry.fields.length || entry.files.length || entry.moved
  );
  list.sort((a, b) =>
    a.change === b.change ? a.name.localeCompare(b.name) : a.change < b.change ? -1 : 1
  );
  return {
    from: from.id,
    to: to.id,
    nodes: list,
    files: otherFiles,
    counts: {
      added: list.filter((entry) => entry.change === "added").length,
      removed: list.filter((entry) => entry.change === "removed").length,
      changed: list.filter((entry) => entry.change === "changed").length,
      files: otherFiles.length,
    },
  };
}

/**
 * ある時点の 1 つのノードを読む（本文・画像・添付の一覧）。`ref` はノードの id。
 * `to` を渡すと、そのノードのフォルダーのファイル（Markdown・画像・添付）を書き出す。
 */
async function readSnapshotNode(workspacePath, id, ref, { to } = {}) {
  const source = await openSource(workspacePath, id);
  const rels = Object.keys(source.files).filter(isMarkdown);
  // フォルダー名に id が入っているものから先に探す（ふつうはそれで見つかる）。
  const likely = rels.filter((rel) => rel.includes(ref));
  let found = null;
  for (const group of [likely, rels]) {
    const nodes = await nodesOf(workspacePath, source, group);
    if (nodes.has(ref)) {
      found = nodes.get(ref);
      break;
    }
  }
  if (!found) throw new SnapshotError("NOT_FOUND", `その時点にノードがありません: ${ref}`);
  const dir = found.rel.split("/").slice(0, -1).join("/");
  const own = Object.keys(source.files).filter(
    (rel) => rel === found.rel || (!isMarkdown(rel) && ownerDirOf(rel) === dir)
  );
  const files = own.map((rel) => ({ path: rel, size: source.files[rel][1] }));
  /** @type {string[]} */
  const written = [];
  if (to) {
    const target = path.resolve(to);
    const inside = path.relative(path.resolve(workspacePath), target);
    if (!inside.startsWith("..") && !path.isAbsolute(inside))
      throw new SnapshotError(
        "USAGE",
        "ワークスペースの中には書き出せません（ワークスペースの外のフォルダーを指定してください）"
      );
    for (const rel of own) {
      const relInDir = dir ? rel.slice(dir.length + 1) : rel;
      const out = path.join(target, ...relInDir.split("/"));
      await fs.promises.mkdir(path.dirname(out), { recursive: true });
      if (source.current)
        await fs.promises.copyFile(path.join(workspacePath, ...rel.split("/")), out);
      else await fs.promises.copyFile(objectPath(workspacePath, source.files[rel][0]), out);
      written.push(out);
    }
  }
  return { snapshot: source.id, node: found.node, path: found.rel, files, written };
}

/**
 * ワークスペースのファイルを、スナップショットの時点の姿にする。
 * 呼ぶ側（`core/workspace-graph.js`）が、戻す前のスナップショットを取り、書き込みの列の
 * 中で呼び、戻したあとにグラフを読み直す。
 *
 * @returns {Promise<{ written: number, removed: number }>}
 */
async function restoreFiles(workspacePath, id) {
  const target = await readManifest(workspacePath, id);
  const [latestSummary] = await listSnapshots(workspacePath);
  const latest = latestSummary ? await readManifest(workspacePath, latestSummary.id) : null;
  const files = await listWorkspaceFiles(workspacePath);
  const current = await fingerprint(workspacePath, files, latest?.files, { store: false });

  // 中身がそろっているかを先に確かめる（途中で欠けに気づいて半端に戻さない）。
  for (const entry of Object.values(target.files)) {
    try {
      await fs.promises.access(objectPath(workspacePath, entry[0]));
    } catch {
      throw new SnapshotError("BROKEN", `スナップショットの中身が欠けています: ${id}`);
    }
  }
  let written = 0;
  let removed = 0;
  for (const [rel, entry] of Object.entries(target.files)) {
    if (current[rel]?.[0] === entry[0]) continue;
    const out = path.join(workspacePath, ...rel.split("/"));
    await fs.promises.mkdir(path.dirname(out), { recursive: true });
    const temp = path.join(
      path.dirname(out),
      `.${path.basename(out)}.${process.pid}.${crypto.randomUUID()}.tmp`
    );
    await fs.promises.copyFile(objectPath(workspacePath, entry[0]), temp);
    await fs.promises.rename(temp, out);
    written += 1;
  }
  const emptied = new Set();
  for (const rel of Object.keys(current)) {
    if (target.files[rel]) continue;
    await fs.promises.rm(path.join(workspacePath, ...rel.split("/")), { force: true });
    removed += 1;
    emptied.add(rel.split("/").slice(0, -1).join("/"));
  }
  // 空になったフォルダーを、深い方から片付ける。
  const dirs = new Set();
  for (const dir of emptied) {
    const parts = dir.split("/").filter(Boolean);
    for (let n = parts.length; n > 0; n -= 1) dirs.add(parts.slice(0, n).join("/"));
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length))
    await fs.promises.rmdir(path.join(workspacePath, ...dir.split("/"))).catch(() => {});
  return { written, removed };
}

module.exports = {
  RETENTION,
  SnapshotError,
  createSnapshot,
  listSnapshots,
  readManifest,
  pruneSnapshots,
  chooseKept,
  diffSnapshots,
  readSnapshotNode,
  restoreFiles,
  listWorkspaceFiles,
};
