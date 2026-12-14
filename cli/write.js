/**
 * CLI の書く操作の実行。
 *
 * 1. 操作の列をグラフのコマンドにする（`core/ops`。ここで循環・重複・保護を確かめる）
 * 2. `--dry-run` なら、ここで結果だけを返す（何も書かない）
 * 3. アプリが起動していれば、アプリに渡す（`core/cli-endpoint`）。画面にすぐ出て、
 *    アプリの「元に戻す」で戻せる
 * 4. 起動していなければ、アプリと同じ保存の手順（`core/workspace-graph`）で直接書く。
 *    履歴に残るので、次にアプリを開いたときに「元に戻す」で戻せる
 */
const fs = require("fs");
const path = require("path");
const { planOps, ORIGIN } = require("../core/ops");
const { requestApp, isAlive } = require("../core/cli-endpoint");
const { STORE_DIR } = require("../core/store/loader");
const { absoluteDir } = require("../core/store/body");
const { safeFileName } = require("../core/store/files");
const { resolveRef } = require("../core/query");
const { LOCAL_FILE } = require("../core/ops/restructure");
const { readNextStep } = require("../core/store/history");

class WriteError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const LOCK_FILE = "cli.lock";

/** 直接書くあいだ、ほかの CLI が同じワークスペースに書かないようにする。 */
function acquireLock(workspacePath) {
  const file = path.join(workspacePath, STORE_DIR, LOCK_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), {
        flag: "wx",
      });
      return () => fs.rmSync(file, { force: true });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let holder = null;
      try {
        holder = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        // 書きかけ・壊れたもの
      }
      if (holder && isAlive(holder.pid))
        throw new WriteError("CONFLICT", "ほかの tm がこのワークスペースに書き込み中です");
      // 落ちた CLI が残したもの。消してもう一度。
      fs.rmSync(file, { force: true });
    }
  }
  throw new WriteError("CONFLICT", "書き込みの印を作れませんでした");
}

/** 記録の時点へ戻すときの待ち時間（その時点の姿を読むので、ふつうの操作より長い）。 */
const HISTORY_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * アプリに頼む。起動していなければ `null`。応答しない・断られたら WriteError。
 * @param {string} dataDirectory
 * @param {Record<string, any>} request
 * @param {{ timeout?: number, refused?: string }} [options]
 */
async function askApp(dataDirectory, request, { timeout, refused = "CONFLICT" } = {}) {
  let response;
  try {
    response = await requestApp(dataDirectory, request, timeout ? { timeout } : undefined);
  } catch (error) {
    // アプリは動いているのに応答しない。直接書くと、アプリの持っている内容とずれる。
    throw new WriteError(
      "CONFLICT",
      `${error.message}。アプリを閉じるか、応答するようになってからもう一度実行してください`
    );
  }
  if (response && !response.ok)
    throw new WriteError(
      ["USAGE", "CONFLICT", "NOT_FOUND"].includes(response.error?.code)
        ? response.error.code
        : refused,
      `アプリが断りました: ${response.error?.message ?? "理由が分かりません"}`,
      response.error?.detail ?? {}
    );
  return response;
}

/**
 * 直接書くときの、アプリと同じ保存の手順。変更の記録（`core/history/`）も、アプリと同じ
 * 置き場所（アプリのデータの置き場所の history/）に残す。
 * @param {string} dataDirectory
 */
function directGraph(dataDirectory) {
  const workspaceGraph = require("../core/workspace-graph");
  workspaceGraph.setHistoryRoot(path.join(dataDirectory, "history"));
  return workspaceGraph;
}

/**
 * @param {object} ctx `openContext` の結果
 * @param {any[]} ops
 * @param {{ dryRun?: boolean, actor?: string, reason?: string, dataDirectory: string }} options
 */
async function applyOps(ctx, ops, options) {
  /** @type {string[]} この実行で置いたファイル（失敗したら消す） */
  const placed = [];
  try {
    return await applyPrepared(ctx, ops, options, placed);
  } catch (error) {
    for (const file of placed) fs.rmSync(file, { force: true });
    throw error;
  }
}

/** 操作の列の前処理で断るとき、何件目かを添える。 */
function opError(error, index, op) {
  return new WriteError(
    error.code ?? "ERROR",
    `${index + 1} 件目（${op?.op ?? "?"}）: ${error.message}`,
    { index, ...(error.detail ?? {}) }
  );
}

/**
 * attach の前処理。ファイルをノードのフォルダー（添付は attachments/、画像は assets/）へ
 * 置き、置いた場所を操作に入れる。--dry-run では置かずに、置く名前だけを決める。
 */
async function stageFiles(ctx, op, index, dryRun, placed) {
  let id;
  try {
    if (String(op.node ?? "").startsWith("$"))
      throw Object.assign(
        new Error("同じ実行で足すノードには添付できません（先に add を実行する）"),
        {
          code: "USAGE",
        }
      );
    id = resolveRef(ctx.graph, op.node);
  } catch (error) {
    throw opError(error, index, op);
  }
  const location = ctx.loaded.locations.get(id);
  if (!location || location.memo)
    throw opError(
      Object.assign(new Error("このノードには添付できません"), { code: "USAGE" }),
      index,
      op
    );
  const folder = op.image ? "assets" : "attachments";
  const dir = path.join(absoluteDir(ctx.workspace.path, location), folder);
  const sources = [].concat(op.files ?? []).map(String);
  if (!sources.length)
    throw opError(
      Object.assign(new Error("ファイルを指定してください"), { code: "USAGE" }),
      index,
      op
    );
  const taken = new Set();
  const files = [];
  for (const source of sources) {
    const from = path.resolve(source);
    let stat;
    try {
      stat = fs.statSync(from);
    } catch {
      stat = null;
    }
    if (!stat?.isFile())
      throw opError(
        Object.assign(new Error(`ファイルがありません: ${source}`), { code: "NOT_FOUND" }),
        index,
        op
      );
    // 画像は本文の Markdown（![](./assets/名前)）で指すので、空白・括弧を名前に残さない。
    const safe = safeFileName(path.basename(from), "attachment");
    const name = op.image
      ? safe.replace(/[\s()[\]<>]+/g, "-").replace(/-+(?=\.[^.]*$)|^-+/g, "") || "image"
      : safe;
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length) || "attachment";
    // 同じ名前があれば、アプリと同じく name-2.ext、name-3.ext…
    let unique = name;
    for (let n = 2; taken.has(unique) || fs.existsSync(path.join(dir, unique)); n += 1)
      unique = `${stem}-${n}${ext}`;
    taken.add(unique);
    if (!dryRun) {
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, unique);
      fs.copyFileSync(from, target, fs.constants.COPYFILE_EXCL);
      placed.push(target);
    }
    files.push({ name, relativePath: `./${folder}/${unique}`, size: stat.size, source: from });
  }
  return { ...op, node: id, files };
}

/** 同じ名前があれば、アプリと同じく name-2.ext、name-3.ext… */
function uniqueName(dir, name, taken) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length) || "attachment";
  let unique = name;
  for (let n = 2; taken.has(unique) || fs.existsSync(path.join(dir, unique)); n += 1)
    unique = `${stem}-${n}${ext}`;
  taken.add(unique);
  return unique;
}

/** ノードのフォルダー（添付・画像を置けるノードだけ）。 */
function nodeDir(ctx, id, label) {
  const location = ctx.loaded.locations.get(id);
  if (!location || location.memo)
    throw Object.assign(new Error(`${label}には画像・添付を置けません`), { code: "USAGE" });
  return absoluteDir(ctx.workspace.path, location);
}

/** ノードのフォルダーの中のファイル（外を指すものは null）。 */
function inside(dir, relativePath) {
  const file = path.resolve(dir, String(relativePath ?? ""));
  return file.startsWith(dir + path.sep) ? file : null;
}

/** 名前や id で指せるか（`$別名` は前処理では指せない）。 */
function resolveForFiles(ctx, value, label) {
  if (String(value ?? "").startsWith("$"))
    throw Object.assign(new Error(`${label}に、同じ実行で足すノード（$別名）は使えません`), {
      code: "USAGE",
    });
  return resolveRef(ctx.graph, value);
}

/** ファイルをコピーする（--dry-run では名前だけ決める）。 */
function copyInto(from, dir, name, taken, dryRun, placed) {
  const unique = uniqueName(dir, name, taken);
  if (!dryRun) {
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, unique);
    fs.copyFileSync(from, target, fs.constants.COPYFILE_EXCL);
    placed.push(target);
  }
  return unique;
}

/**
 * merge の前処理。元の本文が指す画像（./assets/）・添付（./attachments/）と添付の一覧の
 * ファイルを、行き先のフォルダーへコピーし、どこへ置いたかを操作に入れる（op.staged）。
 * 見つからないファイルは missing に（統合前の 1 行に残る）。
 */
async function stageMerge(ctx, op, dryRun, placed, staging) {
  const targetId = resolveForFiles(ctx, op.into, "行き先（into）");
  const staged = {};
  const takenByFolder = {
    assets: staging.taken(targetId, "assets"),
    attachments: staging.taken(targetId, "attachments"),
  };
  let targetDir;
  for (const value of [].concat(op.nodes ?? [])) {
    const id = resolveForFiles(ctx, value, "統合するノード");
    if (id === targetId || staged[id]) continue;
    staging.claim(id, targetId);
    const node = ctx.graph.nodes[id];
    const location = ctx.loaded.locations.get(id);
    const sourceDir = location && !location.memo ? absoluteDir(ctx.workspace.path, location) : null;
    const body = node.format === "quill" ? "" : await ctx.bodyOf(id);
    const refs = [...new Set(body.match(LOCAL_FILE) ?? [])];
    const entry = { paths: {}, attachments: [], missing: [] };
    const copy = (relativePath) => {
      const folder = relativePath.startsWith("./assets/") ? "assets" : "attachments";
      const from = sourceDir ? inside(sourceDir, relativePath) : null;
      if (!from || !fs.statSync(from, { throwIfNoEntry: false })?.isFile()) return null;
      targetDir ??= nodeDir(ctx, targetId, "行き先");
      const name = copyInto(
        from,
        path.join(targetDir, folder),
        path.basename(from),
        takenByFolder[folder],
        dryRun,
        placed
      );
      return { relativePath: `./${folder}/${name}`, size: fs.statSync(from).size };
    };
    for (const item of node.attachments ?? []) {
      const copied = copy(item.relativePath ?? "");
      if (!copied) {
        entry.missing.push(item.name ?? item.relativePath);
        continue;
      }
      entry.paths[item.relativePath] = copied.relativePath;
      entry.attachments.push({
        name: item.name,
        relativePath: copied.relativePath,
        size: copied.size,
      });
    }
    for (const ref of refs) {
      if (entry.paths[ref]) continue;
      let decoded = ref;
      try {
        decoded = decodeURIComponent(ref);
      } catch {
        // そのままの名前で探す
      }
      const copied = copy(decoded);
      if (copied) entry.paths[ref] = copied.relativePath;
      else entry.missing.push(path.basename(ref));
    }
    staged[id] = entry;
  }
  return { ...op, staged };
}

/** move-attachment の前処理。添付を移動先のフォルダーへコピーする（元のファイルは消さない）。 */
async function stageMoveAttachment(ctx, op, dryRun, placed, staging) {
  const id = resolveForFiles(ctx, op.node, "ノード");
  const toId = resolveForFiles(ctx, op.to, "移動先（to）");
  staging.claim(id, toId);
  const items = ctx.graph.nodes[id].attachments ?? [];
  const wanted = op.all ? items : [].concat(op.files ?? []).map(String);
  if (!wanted.length)
    throw Object.assign(new Error("移す添付を指定してください（名前か --all）"), { code: "USAGE" });
  const sourceDir = nodeDir(ctx, id, "移動元");
  const targetDir = path.join(nodeDir(ctx, toId, "移動先"), "attachments");
  const taken = staging.taken(toId, "attachments");
  const staged = [];
  for (const want of wanted) {
    const item =
      typeof want === "object"
        ? want
        : items.find(
            (entry) =>
              entry.name === want ||
              entry.relativePath === want ||
              path.basename(entry.relativePath ?? "") === want
          );
    if (!item)
      throw Object.assign(new Error(`添付がありません: ${want}`), {
        code: "NOT_FOUND",
        detail: { candidates: items.map((entry) => entry.name) },
      });
    const from = inside(sourceDir, item.relativePath);
    if (!from || !fs.statSync(from, { throwIfNoEntry: false })?.isFile())
      throw Object.assign(new Error(`添付のファイルが見つかりません: ${item.name}`), {
        code: "NOT_FOUND",
      });
    const name = copyInto(from, targetDir, path.basename(from), taken, dryRun, placed);
    staged.push({
      name: item.name,
      from: item.relativePath,
      relativePath: `./attachments/${name}`,
      size: fs.statSync(from).size,
      ...(item.modifiedAt ? { modifiedAt: item.modifiedAt } : {}),
    });
  }
  return { ...op, staged };
}

/**
 * ファイルを置く操作が同じ実行で重ならないようにする（前の操作が置いたファイルを、後の操作の
 * 前処理は見ないため）。
 */
function stagingState() {
  const touched = new Set();
  const names = new Map();
  return {
    /** 元（source）は、同じ実行でまだ元にも行き先にもなっていないこと。 */
    claim(source, target) {
      if (touched.has(source))
        throw Object.assign(
          new Error("同じノードの画像・添付を 1 回の実行で何度も動かせません（実行を分ける）"),
          { code: "USAGE" }
        );
      // 行き先は、同じ実行の後の操作でも行き先になれる（名前の重なりは taken で避ける）。
      touched.add(source);
      touched.add(target);
    },
    taken(id, folder) {
      const key = `${id}\0${folder}`;
      if (!names.has(key)) names.set(key, new Set());
      return names.get(key);
    },
  };
}

/** リンクを付け替える操作（全部の本文を読む）。 */
const RELINKS = new Set(["rename", "merge", "split"]);

/**
 * 追記する操作・リンクを付け替える操作のために、本文を読んでいないノードのいまの本文を読む。
 */
async function bodiesFor(ctx, ops) {
  /** @type {Record<string, string>} */
  const bodies = {};
  if (ops.some((op) => RELINKS.has(op?.op))) {
    for (const node of Object.values(ctx.graph.nodes))
      if (node.bodyLoaded === false && node.format !== "quill")
        bodies[node.id] = await ctx.bodyOf(node.id);
    return bodies;
  }
  for (const op of ops) {
    const appends =
      (op.op === "set" && op.bodyAppend !== undefined) ||
      (op.op === "attach" && op.image && op.append);
    if (!appends || String(op.node ?? "").startsWith("$")) continue;
    let id;
    try {
      id = resolveRef(ctx.graph, op.node);
    } catch {
      continue; // planOps が同じ誤りを何件目かつきで返す
    }
    if (ctx.graph.nodes[id].bodyLoaded === false && !(id in bodies))
      bodies[id] = await ctx.bodyOf(id);
  }
  return bodies;
}

/**
 * 操作の列の前処理（attach・merge・move-attachment のファイルを置く。--dry-run では名前だけ）。
 * @param {any} ctx
 * @param {any[]} ops
 * @param {boolean} dryRun
 * @param {string[]} placed
 * @returns {Promise<any[]>}
 */
async function prepareOps(ctx, ops, dryRun, placed) {
  const prepared = [];
  const staging = stagingState();
  for (const [index, op] of ops.entries()) {
    if (op?.op === "attach") prepared.push(await stageFiles(ctx, op, index, dryRun, placed));
    else if (op?.op === "merge" || op?.op === "move-attachment") {
      try {
        prepared.push(
          op.op === "merge"
            ? await stageMerge(ctx, op, dryRun, placed, staging)
            : await stageMoveAttachment(ctx, op, dryRun, placed, staging)
        );
      } catch (error) {
        throw opError(error, index, op);
      }
    } else prepared.push(op);
  }
  return prepared;
}

/** ワークスペースのすべての本文（リッチテキストを除く）。読み込みで読んでいないものを読む。 */
async function allBodies(ctx) {
  /** @type {Record<string, string>} */
  const bodies = {};
  for (const node of Object.values(ctx.graph.nodes))
    if (node.bodyLoaded === false && node.format !== "quill")
      bodies[node.id] = await ctx.bodyOf(node.id);
  return bodies;
}

/**
 * 書かずに当ててみる（tm plan check）。前後のグラフと、読んだ本文を返す。
 * @param {any} ctx
 * @param {any[]} ops
 * @returns {Promise<{ planned: { graph: any, results: any[] }, bodies: Record<string, string> }>}
 */
async function simulateOps(ctx, ops) {
  const prepared = await prepareOps(ctx, ops, true, []);
  const bodies = await allBodies(ctx);
  try {
    const planned = planOps(ctx.graph, prepared, { bodies });
    return { planned, bodies };
  } catch (error) {
    throw new WriteError(error.code ?? "ERROR", error.message, error.detail);
  }
}

/**
 * @param {any} ctx
 * @param {any[]} ops
 * @param {{ dryRun?: boolean, actor?: string, reason?: string, dataDirectory: string }} options
 * @param {string[]} placed
 */
async function applyPrepared(ctx, ops, { dryRun = false, actor, reason, dataDirectory }, placed) {
  const prepared = Array.isArray(ops) ? await prepareOps(ctx, ops, dryRun, placed) : [];
  let plan;
  try {
    plan = planOps(ctx.graph, Array.isArray(ops) ? prepared : ops, {
      bodies: await bodiesFor(ctx, prepared),
    });
  } catch (error) {
    throw new WriteError(error.code ?? "ERROR", error.message, error.detail);
  }
  // 置いたファイルは、変更の記録でこの変更に含める（アプリの外の変更にしない）。
  const files = placed.map((file) => path.relative(ctx.workspace.path, file));
  const source = {
    actor: actor || "CLI",
    ...(reason ? { reason } : {}),
    ...(files.length ? { files } : {}),
  };
  const base = { workspace: ctx.workspace.path, results: plan.results };
  if (dryRun) return { mode: "dry-run", ...base };
  // 画像を置いただけ（本文には足さない）なら、グラフは変えない。
  if (plan.command.commands.length === 0) return { mode: "files", ...base };

  const response = await askApp(dataDirectory, {
    type: "apply",
    workspacePath: ctx.workspace.path,
    command: plan.command,
    source,
  });
  if (response)
    return {
      mode: "app",
      ...base,
      revision: response.result?.revision ?? null,
      ...(response.result?.recorded ? { recorded: response.result.recorded } : {}),
      undo: "アプリの「元に戻す」（Ctrl+Z）で戻せます",
    };

  // アプリは起動していない。アプリと同じ手順で書く（履歴にも、変更の記録にも残る）。
  const workspaceGraph = directGraph(dataDirectory);
  const release = acquireLock(ctx.workspace.path);
  let result;
  try {
    result = await workspaceGraph.executeWorkspaceGraphCommand(
      ctx.workspace.path,
      plan.command,
      ORIGIN,
      undefined,
      source
    );
    await workspaceGraph.whenIdle();
  } catch (error) {
    if (error instanceof WriteError) throw error;
    throw new WriteError(
      ["HISTORY", "GIT_MISSING"].includes(error.code) ? "ERROR" : "CONFLICT",
      `書けませんでした: ${error.message}`
    );
  } finally {
    release();
  }
  return {
    mode: "direct",
    ...base,
    ...(result?.commit ? { recorded: result.commit } : {}),
    undo: "次にアプリで開いたとき、「元に戻す」（Ctrl+Z）で戻せます",
  };
}

/**
 * 元に戻す・やり直す（CLI の操作の段だけ）。
 *
 * 戻す段は、アプリと同じ履歴（.task-manage/history）のいちばん上。人の操作が上にあれば
 * 断る（AI が人の操作を戻さないため）。--seq を渡すと、その番号の段がいちばん上のときだけ戻す。
 *
 * @param {any} ctx
 * @param {"undo" | "redo"} direction
 * @param {{ seq?: number, dryRun?: boolean, actor?: string, reason?: string, dataDirectory: string }} options
 */
async function changeHistory(
  ctx,
  direction,
  { seq, dryRun = false, actor, reason, dataDirectory }
) {
  const verb = direction === "undo" ? "元に戻す" : "やり直す";
  const next = await readNextStep(ctx.workspace.path, direction);
  if (!next) throw new WriteError("CONFLICT", `${verb}変更がありません`);
  const describe = (step) => ({
    seq: step.seq,
    at: step.meta?.at ?? null,
    origin: step.meta?.origin ?? null,
    actor: step.meta?.actor ?? null,
    reason: step.meta?.reason ?? null,
    nodes: step.nodes?.length ?? null,
  });
  if (seq !== undefined && next.seq !== seq)
    throw new WriteError(
      "CONFLICT",
      `次に${verb}のは ${next.seq} 番の変更です（${seq} 番ではありません）`,
      {
        step: describe(next),
      }
    );
  if (next.meta?.origin !== "cli")
    throw new WriteError(
      "CONFLICT",
      `次に${verb}のは画面での操作です。CLI では戻せません（アプリの「${direction === "undo" ? "元に戻す" : "やり直し"}」で）`,
      { step: describe(next) }
    );
  const base = { workspace: ctx.workspace.path, history: direction, step: describe(next) };
  if (dryRun) return { mode: "dry-run", ...base };
  const source = { actor: actor || "CLI", ...(reason ? { reason } : {}) };

  const response = await askApp(
    dataDirectory,
    {
      type: "history",
      direction,
      workspacePath: ctx.workspace.path,
      expectSeq: next.seq,
      source,
    },
    { refused: "ERROR" }
  );
  if (response)
    return {
      mode: "app",
      ...base,
      revision: response.result?.revision ?? null,
      ...(response.result?.recorded ? { recorded: response.result.recorded } : {}),
    };

  const workspaceGraph = directGraph(dataDirectory);
  const release = acquireLock(ctx.workspace.path);
  let result;
  try {
    result = await workspaceGraph[
      direction === "undo" ? "undoWorkspaceGraph" : "redoWorkspaceGraph"
    ](ctx.workspace.path, undefined, { cliOnly: true, expectSeq: next.seq, source });
    await workspaceGraph.whenIdle();
  } catch (error) {
    if (error instanceof WriteError) throw error;
    throw new WriteError(
      "CONFLICT",
      `${verb}ことができませんでした: ${error.message}`,
      error.detail ?? {}
    );
  } finally {
    release();
  }
  return { mode: "direct", ...base, ...(result?.commit ? { recorded: result.commit } : {}) };
}

/** アプリが返した誤りの code を、CLI の誤りにする。 */
function historyFailure(error) {
  if (error instanceof WriteError) return error;
  const code = ["USAGE", "NOT_FOUND", "CONFLICT"].includes(error.code) ? error.code : "ERROR";
  return new WriteError(code, error.message, error.detail ?? {});
}

/**
 * 記録をいまのファイルにそろえる（`tm git` で読む前。外の変更・時間切れの待ちを記録する）。
 * `cut` のとき、記録を待っている変更もいま記録する（tag・tm git commit。`subject` で見出し）。
 * アプリが起動していればアプリに頼み、起動していなければ書き込みの印を取って直接行う。
 * @param {any} ctx
 * @param {{ dataDirectory: string, cut?: boolean, subject?: string, body?: string, plan?: string }} options
 *   body・plan: 記録の本文と計画の id（tm plan apply）
 * @returns {Promise<{ mode: string, recorded?: { hash: string, short: string } }>}
 */
async function syncHistory(ctx, { dataDirectory, cut = false, subject, body, plan }) {
  const response = await askApp(
    dataDirectory,
    {
      type: "git",
      action: "sync",
      workspacePath: ctx.workspace.path,
      ...(cut ? { cut: true } : {}),
      ...(subject ? { subject } : {}),
      ...(body ? { body } : {}),
      ...(plan ? { plan } : {}),
    },
    { timeout: HISTORY_TIMEOUT_MS, refused: "ERROR" }
  );
  if (response)
    return {
      mode: "app",
      ...(response.result?.recorded ? { recorded: response.result.recorded } : {}),
    };
  const workspaceGraph = directGraph(dataDirectory);
  const release = acquireLock(ctx.workspace.path);
  try {
    const { recorded } = await workspaceGraph.historyFor(ctx.workspace.path, {
      cut,
      subject,
      body,
      plan,
    });
    await workspaceGraph.whenIdle();
    return { mode: "direct", ...(recorded ? { recorded } : {}) };
  } catch (error) {
    throw historyFailure(error);
  } finally {
    release();
  }
}

/**
 * 記録の時点へ戻す（restore）・ある記録を取り消す（revert）。どちらもふつうの操作と同じく
 * 書き込みの列に並び、元に戻す履歴の 1 段になり、変更の記録に 1 件として残る。
 * @param {any} ctx
 * @param {"restore" | "revert"} kind
 * @param {{ rev: string, nodes?: string[], under?: string, dryRun?: boolean }} request
 *   under: そのノードの配下だけにする
 * @param {{ actor?: string, reason?: string, dataDirectory: string }} options
 */
async function changeRevision(ctx, kind, request, { actor, reason, dataDirectory }) {
  const source = { actor: actor || "CLI", ...(reason ? { reason } : {}) };
  const response = await askApp(
    dataDirectory,
    {
      type: "git",
      action: kind,
      workspacePath: ctx.workspace.path,
      rev: request.rev,
      nodes: request.nodes ?? [],
      ...(request.under ? { under: request.under } : {}),
      dryRun: Boolean(request.dryRun),
      source,
    },
    { timeout: HISTORY_TIMEOUT_MS, refused: "ERROR" }
  );
  if (response) return { mode: request.dryRun ? "dry-run" : "app", ...response.result };
  const workspaceGraph = directGraph(dataDirectory);
  const release = acquireLock(ctx.workspace.path);
  try {
    const method = kind === "revert" ? "revertWorkspaceRevision" : "restoreWorkspaceRevision";
    const {
      graph: _graph,
      delta: _delta,
      ...result
    } = await workspaceGraph[method](
      ctx.workspace.path,
      { rev: request.rev, nodes: request.nodes, scope: request.under, dryRun: request.dryRun },
      source
    );
    await workspaceGraph.whenIdle();
    return { mode: request.dryRun ? "dry-run" : "direct", ...result };
  } catch (error) {
    throw historyFailure(error);
  } finally {
    release();
  }
}

module.exports = {
  syncHistory,
  simulateOps,
  changeRevision,
  changeHistory,
  applyOps,
  WriteError,
  LOCK_FILE,
};
