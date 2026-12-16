/**
 * 変更の履歴を、画面で読める形にする（段階 20）。
 *
 * 記録（内部の git の 1 件）ごとに、ノードの何がどう変わったかを「前 → 後」の値で返す。
 * 文にするのは画面（`src/features/history/utils/describe.ts`）。git の言葉（ハッシュ・
 * ツリー）は画面に出さない。
 */
const repo = require("./repo");

/** 値を比べて返す欄（そのまま「前 → 後」で出せるもの）。 */
const VALUE_FIELDS = ["name", "status", "startDate", "dueDate", "today", "archived", "format"];

/** 同じ 2 つの時点の説明は変わらないので覚えておく（古いものから捨てる）。 */
const CACHE_LIMIT = 400;
/** @type {Map<string, any>} */
const cache = new Map();

function remember(key, value) {
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return value;
}

/** 本文を文字列にする（Quill の本文は JSON のまま比べる）。 */
function bodyText(node) {
  if (!node) return "";
  return typeof node.body === "string" ? node.body : JSON.stringify(node.body ?? "");
}

const MAX_LCS = 1500;

/**
 * 行の差分（最長共通部分列）。長すぎるときは、前後で同じ行を省いた残りを
 * 消した行・足した行として扱う。
 * @returns {{ type: "same" | "add" | "del", text: string }[]}
 */
function lineDiff(beforeText, afterText) {
  const a = beforeText ? String(beforeText).split("\n") : [];
  const b = afterText ? String(afterText).split("\n") : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  /** @typedef {{ type: "same" | "add" | "del", text: string }} Line */
  /** @type {Line[]} */
  const head = a.slice(0, start).map((text) => ({ type: "same", text }));
  /** @type {Line[]} */
  const tail = a.slice(endA).map((text) => ({ type: "same", text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  /** @type {{ type: "same" | "add" | "del", text: string }[]} */
  let middle = [];
  if (midA.length * midB.length > MAX_LCS * MAX_LCS || midA.length > 20000 || midB.length > 20000) {
    middle = [
      ...midA.map((text) => ({ type: /** @type {const} */ ("del"), text })),
      ...midB.map((text) => ({ type: /** @type {const} */ ("add"), text })),
    ];
  } else {
    const n = midA.length;
    const m = midB.length;
    const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        table[i][j] =
          midA[i] === midB[j]
            ? table[i + 1][j + 1] + 1
            : Math.max(table[i + 1][j], table[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        middle.push({ type: "same", text: midA[i] });
        i++;
        j++;
      } else if (i < n && (j >= m || table[i + 1][j] >= table[i][j + 1])) {
        middle.push({ type: "del", text: midA[i] });
        i++;
      } else {
        middle.push({ type: "add", text: midB[j] });
        j++;
      }
    }
  }
  return [...head, ...middle, ...tail];
}

/** 本文の変わった行の数。 */
function bodyCounts(before, after) {
  let added = 0;
  let removed = 0;
  for (const line of lineDiff(before, after)) {
    if (line.type === "add") added++;
    else if (line.type === "del") removed++;
  }
  return { added, removed };
}

const parentIds = (node) => (node?.parents ?? []).map((link) => link.id);
const list = (value) => [...(value ?? [])].map(String);
const attachmentNames = (node) =>
  (node?.attachments ?? []).map(
    (item) =>
      item.name ??
      String(item.relativePath ?? "")
        .split("/")
        .at(-1)
  );

function setChange(before, after) {
  const was = new Set(before);
  const will = new Set(after);
  return {
    added: [...will].filter((item) => !was.has(item)),
    removed: [...was].filter((item) => !will.has(item)),
  };
}

/**
 * ノード 1 つの変わり方。
 * @param {any} entry diffNodes の 1 件（withNodes）
 * @param {(id: string) => string | null} nameOf
 */
function describeNode(entry, nameOf) {
  const { before, after } = entry;
  const names = (ids) => ids.map((id) => ({ id, name: nameOf(id) }));
  if (entry.change === "added")
    return {
      id: entry.id,
      name: entry.name,
      kind: "added",
      parents: names(parentIds(after)),
      fields: [],
      files: entry.files.length,
    };
  if (entry.change === "removed")
    return {
      id: entry.id,
      name: entry.name,
      kind: "removed",
      parents: names(parentIds(before)),
      fields: [],
      files: entry.files.length,
    };
  /** @type {any[]} */
  const fields = [];
  if (before && after) {
    for (const field of VALUE_FIELDS)
      if ((before[field] ?? null) !== (after[field] ?? null))
        fields.push({ field, before: before[field] ?? null, after: after[field] ?? null });
    const tags = setChange(list(before.tags), list(after.tags));
    if (tags.added.length || tags.removed.length) fields.push({ field: "tags", ...tags });
    const was = parentIds(before);
    const will = parentIds(after);
    const moved = setChange(was, will);
    if (moved.added.length || moved.removed.length)
      fields.push({ field: "parents", from: names(moved.removed), to: names(moved.added) });
    else {
      const key = (node) =>
        (node.parents ?? []).map((p) => `${p.id}:${p.order ?? ""}:${p.archived ? 1 : 0}`).join();
      if (key(before) !== key(after)) fields.push({ field: "order" });
    }
    const files = setChange(attachmentNames(before), attachmentNames(after));
    if (files.added.length || files.removed.length) fields.push({ field: "attachments", ...files });
    const a = bodyText(before);
    const b = bodyText(after);
    if (a !== b) fields.push({ field: "body", ...bodyCounts(a, b) });
  }
  return {
    id: entry.id,
    name: entry.name || nameOf(entry.id) || "",
    kind: "changed",
    fields,
    files: entry.files.length,
  };
}

/**
 * 2 つの時点（記録・ツリー）の違いを、ノードごとに値で返す。
 * @param {{ gitDir: string }} target
 * @param {string} from
 * @param {string} to
 * @param {(id: string) => string | null} fallbackName いまのグラフでの名前
 */
async function describeChanges(target, from, to, fallbackName = () => null) {
  const [described] = await describeChangesMany(target, [{ from, to }], fallbackName);
  return described;
}

/**
 * いくつもの記録の describeChanges を、まとめて作る（中身は 1 回で読む）。
 * `changes` があれば、変わったファイルを git に聞き直さない（log でもらったもの）。
 * @param {{ gitDir: string }} target
 * @param {{ from: string, to: string, changes?: [string, string][] }[]} items
 * @param {(id: string) => string | null} [fallbackName]
 */
async function describeChangesMany(target, items, fallbackName = () => null) {
  const keyOf = ({ from, to }) => `${target.gitDir}\0${from}\0${to}`;
  /** @type {Map<string, any>} */
  const found = new Map();
  for (const item of items)
    if (cache.has(keyOf(item))) found.set(keyOf(item), cache.get(keyOf(item)));
  const missing = items.filter((item) => !found.has(keyOf(item)));
  if (missing.length) {
    const ready = await Promise.all(
      missing.map(async (item) => ({
        ...item,
        changes: item.changes ?? (await repo.changedFiles(target, item.from, item.to)),
      }))
    );
    const diffs = await repo.diffNodesMany(target, ready, { withNodes: true });
    ready.forEach((item, index) => found.set(keyOf(item), remember(keyOf(item), diffs[index])));
  }
  return items.map((item) => describeDiff(found.get(keyOf(item)), fallbackName));
}

function describeDiff(diff, fallbackName) {
  const known = new Map();
  for (const entry of diff.nodes) {
    if (entry.after?.name) known.set(entry.id, entry.after.name);
    else if (entry.before?.name) known.set(entry.id, entry.before.name);
  }
  const nameOf = (id) => known.get(id) ?? fallbackName(id) ?? null;
  const nodes = diff.nodes.map((entry) => describeNode(entry, nameOf));
  // 名前が付いたノード → 子の追加 → 変更 → 消えた の順。同じ種類は名前順。
  const order = { added: 0, changed: 1, removed: 2 };
  nodes.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name, "ja"));
  return { nodes, files: diff.files.length };
}

/**
 * あるノードの本文の、2 つの時点の行の差分（「本文を見る」）。
 * @returns {Promise<{ name: string, lines: { type: "same" | "add" | "del", text: string }[] }>}
 */
async function bodyChange(target, from, to, id) {
  const [before, after] = await Promise.all([
    from ? repo.nodeAt(target, from, id, { files: false }) : null,
    repo.nodeAt(target, to, id, { files: false }),
  ]);
  return {
    name: after?.node.name ?? before?.node.name ?? "",
    lines: lineDiff(bodyText(before?.node), bodyText(after?.node)),
  };
}

/**
 * そのノード（と配下）に触れた記録かを調べる関数（`--under` と同じ決め方）。
 * 変わったファイルがそのノードたちのものか、変わったノードの親が前後でそのノードたちか。
 * @param {{ gitDir: string }} target
 * @param {any} graph いまのグラフ
 * @param {Map<string, any>} locations いまのファイルの場所
 * @param {string | string[]} start ノードの id（いくつでも）
 * @param {{ descendants?: boolean }} [options]
 */
function nodeMatcher(target, graph, locations, start, { descendants = true } = {}) {
  const ids = new Set(Array.isArray(start) ? start : [start]);
  if (descendants) {
    const children = new Map();
    for (const node of Object.values(graph.nodes))
      for (const link of /** @type {any} */ (node).parents ?? []) {
        if (!children.has(link.id)) children.set(link.id, []);
        children.get(link.id).push(/** @type {any} */ (node).id);
      }
    const queue = [...ids];
    while (queue.length) {
      const next = queue.shift();
      for (const child of children.get(next) ?? [])
        if (!ids.has(child)) {
          ids.add(child);
          queue.push(child);
        }
    }
  }
  const files = new Set();
  const dirs = [];
  for (const nodeId of ids) {
    const location = locations?.get(nodeId);
    if (!location) continue;
    files.add([location.dir, location.file].filter(Boolean).join("/"));
    // プロジェクトのフォルダーには子のフォルダーも入っているので、自分の画像・添付だけ。
    if (!location.memo && location.dir)
      dirs.push(`${location.dir}/assets/`, `${location.dir}/attachments/`);
  }
  const inside = (rel) => files.has(rel) || dirs.some((dir) => rel.startsWith(dir));
  const markdownOf = (paths) => paths.filter((rel) => rel.toLowerCase().endsWith(".md"));
  /** 先に読んでおいた、記録ごとの前後の親（prepare）。 */
  const around = new Map();
  /** これから確かめる記録の分を、まとめて読んでおく（記録ごとに git を呼ばない）。 */
  const prepare = async (commits) => {
    const items = commits
      .filter(({ hash, paths }) => !around.has(hash) && !paths.some(inside))
      .map(({ hash, parent, paths }) => ({ commit: hash, parent, rels: markdownOf(paths) }))
      .filter((item) => item.rels.length);
    if (!items.length) return;
    for (const [hash, parents] of await repo.parentsAroundMany(target, items))
      around.set(hash, parents);
  };
  const matcher = async ({ hash, paths, parent }) => {
    if (paths.some(inside)) return true;
    const markdown = markdownOf(paths);
    if (!markdown.length) return false;
    // 子として入った・出たノード（親のつながりが変わったもの）。
    const parents =
      around.get(hash) ??
      (await repo.parentsAround(target, hash, markdown, { split: true, parent }));
    for (const { before, after } of parents.values()) {
      const was = new Set(before);
      const will = new Set(after);
      if ([...was].some((id) => !will.has(id) && ids.has(id))) return true;
      if ([...will].some((id) => !was.has(id) && ids.has(id))) return true;
    }
    return false;
  };
  return Object.assign(matcher, { ids, prepare });
}

module.exports = { describeChanges, describeChangesMany, bodyChange, lineDiff, nodeMatcher };
