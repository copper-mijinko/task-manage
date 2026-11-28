/**
 * ワークスペースのグラフを読むための問い合わせ。CLI（`cli/tm.js`）が使う。
 *
 * どれもグラフを変えない。本文は既定で扱わない（要約だけ返す）。本文が要るときは、
 * 呼ぶ側が `bodies`（id → 本文の文字列）を渡す。
 */

class QueryError extends Error {
  /**
   * @param {"NOT_FOUND" | "AMBIGUOUS" | "USAGE" | "CONFLICT"} code
   * @param {string} message
   * @param {object} [detail]
   */
  constructor(code, message, detail = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const normalize = (value) =>
  String(value ?? "")
    .trim()
    .toLocaleLowerCase();

/** ルートの下から、そのノードまでの名前（最初の親をたどる）。 */
function namePath(graph, id) {
  const names = [];
  const seen = new Set();
  let current = id;
  while (current && graph.nodes[current] && !seen.has(current) && current !== graph.rootId) {
    seen.add(current);
    names.unshift(graph.nodes[current].name || "（名前なし）");
    current = graph.nodes[current].parents?.[0]?.id;
  }
  return names;
}

/** 子（親としてこのノードを持つノード）。並び順で。 */
function childrenOf(graph, id, { archived = false } = {}) {
  const result = [];
  for (const node of Object.values(graph.nodes)) {
    const link = node.parents?.find((parent) => parent.id === id);
    if (!link) continue;
    if (!archived && (node.archived || link.archived)) continue;
    result.push({ node, link });
  }
  return result.sort(
    (a, b) => (a.link.order ?? 0) - (b.link.order ?? 0) || a.node.id.localeCompare(b.node.id)
  );
}

/**
 * ノードの指し方を id にする。
 * - id（推奨。名前を変えても変わらない）
 * - 別名: `root`・`inbox`・`knowledge`
 * - 名前、または `親/子` の経路（ルートの下から。途中を省いてもよい）
 * 複数に当たるときは候補を添えて `AMBIGUOUS` を投げ、勝手に選ばない。
 */
function resolveRef(graph, ref) {
  const text = String(ref ?? "").trim();
  if (!text) throw new QueryError("USAGE", "ノードを指定してください");
  if (graph.nodes[text]) return text;
  const alias = { root: graph.rootId, inbox: graph.inboxId, knowledge: graph.knowledgeId }[text];
  if (alias !== undefined) {
    if (!alias)
      throw new QueryError(
        "NOT_FOUND",
        `「${text}」に当たるノードがありません（まだ決まっていません）`
      );
    return alias;
  }
  const wanted = text.split("/").map(normalize).filter(Boolean);
  const hits = Object.values(graph.nodes).filter((node) => {
    if (node.id === graph.rootId) return false;
    const names = namePath(graph, node.id).map(normalize);
    if (names.length < wanted.length) return false;
    return wanted.every((name, index) => names[names.length - wanted.length + index] === name);
  });
  if (hits.length === 1) return hits[0].id;
  if (!hits.length) throw new QueryError("NOT_FOUND", `「${text}」に当たるノードがありません`);
  throw new QueryError("AMBIGUOUS", `「${text}」に当たるノードが ${hits.length} 個あります`, {
    candidates: hits
      .map((node) => ({ id: node.id, path: namePath(graph, node.id).join("/") }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  });
}

/**
 * ノードの要約（find・show の既定）。`file` はワークスペースからの相対パス。
 *
 * @param {any} graph
 * @param {string} id
 * @param {{ fileOf?: (id: string) => string | undefined }} [options]
 */
function summarize(graph, id, { fileOf } = {}) {
  const node = graph.nodes[id];
  return {
    id,
    name: node.name ?? "",
    path: namePath(graph, id).join("/"),
    file: fileOf?.(id) ?? null,
    parents: (node.parents ?? []).map((parent) => ({
      id: parent.id,
      name: graph.nodes[parent.id]?.name ?? null,
      order: parent.order ?? 0,
      ...(parent.archived ? { archived: true } : {}),
    })),
    children: childrenOf(graph, id).length,
    attachments: (node.attachments ?? []).length,
    status: node.status || null,
    tags: node.tags ?? [],
    start: node.startDate || null,
    due: node.dueDate || null,
    created: node.createdAt || null,
    archived: Boolean(node.archived),
    ...(id === graph.inboxId ? { kind: "inbox" } : {}),
    ...(id === graph.knowledgeId ? { kind: "knowledge" } : {}),
  };
}

/** `id` の子孫（自分を含まない）。循環は 1 度だけたどる。 */
function descendantsOf(graph, id, maxDepth = Infinity) {
  const result = new Map();
  const queue = [{ id, depth: 0 }];
  while (queue.length) {
    const { id: current, depth } = queue.shift();
    if (depth >= maxDepth) continue;
    for (const { node } of childrenOf(graph, current, { archived: true })) {
      if (result.has(node.id) || node.id === id) continue;
      result.set(node.id, depth + 1);
      queue.push({ id: node.id, depth: depth + 1 });
    }
  }
  return result;
}

const SETTLED = new Set(["completed", "canceled"]);
const STATUS_ALIASES = {
  なし: "",
  none: "",
  未着手: "open",
  保留: "pending",
  進行中: "in progress",
  完了: "completed",
  キャンセル: "canceled",
  done: "completed",
  todo: "open",
};

/**
 * 条件に合うノードの id（並べ替え・件数の上限まで済ませたもの）。
 *
 * @param {any} graph
 * @param {object} filter
 * @param {string} [filter.text] 名前・タグ・本文（`bodies` があれば）に、すべての語を含む
 * @param {string} [filter.name] 名前に含む
 * @param {string[]} [filter.tags] すべてのタグを持つ
 * @param {string[]} [filter.status] いずれかのステータス（日本語の名前も可。`open` は終わっていないもの）
 * @param {string} [filter.in] この id の子孫に限る
 * @param {number} [filter.depth] `in` からの深さの上限
 * @param {boolean} [filter.archived] アーカイブ済みも含める
 * @param {"name" | "created" | "due"} [filter.sort]
 * @param {number} [filter.limit]
 * @param {Record<string, string>} [bodies] id → 本文の文字列
 */
function findIds(graph, filter = {}, bodies) {
  const words = String(filter.text ?? "")
    .split(/\s+/)
    .map(normalize)
    .filter(Boolean);
  const nameWord = normalize(filter.name);
  const tags = (filter.tags ?? []).map(normalize).filter(Boolean);
  const statuses = (filter.status ?? []).map((value) => {
    const key = normalize(value);
    return STATUS_ALIASES[key] ?? key;
  });
  const within = filter.in ? descendantsOf(graph, filter.in, filter.depth ?? Infinity) : null;
  const ids = Object.values(graph.nodes)
    .filter((node) => {
      if (node.id === graph.rootId) return false;
      if (!filter.archived && node.archived) return false;
      if (within && !within.has(node.id)) return false;
      const name = normalize(node.name);
      if (nameWord && !name.includes(nameWord)) return false;
      const nodeTags = (node.tags ?? []).map(normalize);
      if (tags.length && !tags.every((tag) => nodeTags.includes(tag))) return false;
      if (statuses.length) {
        const status = normalize(node.status);
        const hit = statuses.some((wanted) =>
          wanted === "open" ? !SETTLED.has(status) && status !== "" : wanted === status
        );
        if (!hit) return false;
      }
      if (words.length) {
        const haystack = `${name} ${nodeTags.join(" ")} ${normalize(bodies?.[node.id] ?? "")}`;
        if (!words.every((word) => haystack.includes(word))) return false;
      }
      return true;
    })
    .map((node) => node.id);
  const sort = filter.sort ?? "name";
  const value = (id) => {
    const node = graph.nodes[id];
    if (sort === "created") return node.createdAt ?? "";
    if (sort === "due") return node.dueDate ?? "";
    return node.name ?? "";
  };
  ids.sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    // 日付の無いものは最後。作成日は新しい順、期限は近い順、名前は五十音順。
    if (sort !== "name" && (!va || !vb)) return va ? -1 : vb ? 1 : a.localeCompare(b);
    if (sort === "created") return vb.localeCompare(va) || a.localeCompare(b);
    return va.localeCompare(vb) || a.localeCompare(b);
  });
  return Number.isFinite(filter.limit) ? ids.slice(0, filter.limit) : ids;
}

/**
 * 階層の要約。循環は印（`cycle: true`）を付けて打ち切る。
 *
 * @returns {{ id: string, name: string, status: string | null, archived?: "node" | "edge",
 *   cycle?: true, more?: number, children: any[] }}
 */
function treeOf(graph, id, { depth = 3, archived = false } = {}) {
  const visit = (current, level, ancestors, edgeArchived = false) => {
    const node = graph.nodes[current];
    /** @type {any} */
    const item = { id: current, name: node.name ?? "", status: node.status || null, children: [] };
    // `--archived` で出したアーカイブ済み（ノードごと、またはこの親の下だけ）に印。
    if (node.archived || edgeArchived) item.archived = node.archived ? "node" : "edge";
    if (ancestors.has(current)) return { ...item, cycle: true };
    if (level >= depth) {
      const rest = childrenOf(graph, current, { archived }).length;
      return rest ? { ...item, more: rest } : item;
    }
    const next = new Set(ancestors).add(current);
    item.children = childrenOf(graph, current, { archived }).map(({ node: child, link }) =>
      visit(child.id, level + 1, next, Boolean(link.archived))
    );
    return item;
  };
  return visit(id, 0, new Set());
}

module.exports = {
  QueryError,
  resolveRef,
  summarize,
  namePath,
  childrenOf,
  descendantsOf,
  findIds,
  treeOf,
};
