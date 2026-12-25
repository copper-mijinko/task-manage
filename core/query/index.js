/**
 * ワークスペースのグラフを読むための問い合わせ。CLI（`cli/tm.js`）が使う。
 *
 * どれもグラフを変えない。本文は既定で扱わない（要約だけ返す）。本文が要るときは、
 * 呼ぶ側が `bodies`（id → 本文の文字列）を渡す。
 */

const { joinPath, splitPath } = require("./names");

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
 * - 名前、または `親/子` の経路（ルートの下から。途中を省いてもよい）。名前の中の `/` は
 *   `\/`、`\` は `\\` と書く（`core/query/names.js`）
 * - `{ path: ["親", "子"] }`（apply の JSON。名前の列なので書き方を気にしなくてよい）
 * 複数に当たるときは候補を添えて `AMBIGUOUS` を投げ、勝手に選ばない。
 */
function resolveRef(graph, ref) {
  if (ref && typeof ref === "object") {
    if (!Array.isArray(ref.path) || !ref.path.length)
      throw new QueryError(
        "USAGE",
        'ノードは id・名前・経路の文字か、{ "path": [名前…] } で指定します'
      );
    return resolveNames(graph, ref.path.map(String), joinPath(ref.path.map(String)));
  }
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
  return resolveNames(graph, splitPath(text), text);
}

/** 名前の列（経路の後ろの部分）に当たるノード。 */
function resolveNames(graph, path, text) {
  const wanted = path.map(normalize).filter(Boolean);
  if (!wanted.length) throw new QueryError("USAGE", "ノードを指定してください");
  const hits = Object.values(graph.nodes).filter((node) => {
    if (node.id === graph.rootId) return false;
    const names = namePath(graph, node.id).map(normalize);
    if (names.length < wanted.length) return false;
    return wanted.every((name, index) => names[names.length - wanted.length + index] === name);
  });
  if (hits.length === 1) return hits[0].id;
  if (!hits.length) {
    // 名前に / を含むノードを、エスケープせずに書いたとき。勝手に当てず、書き方を返す。
    const whole = normalize(text);
    const named = whole.includes("/")
      ? Object.values(graph.nodes).filter(
          (node) => node.id !== graph.rootId && normalize(node.name) === whole
        )
      : [];
    if (named.length)
      throw new QueryError(
        "NOT_FOUND",
        `「${text}」に当たるノードがありません。名前の中の / は \\/ と書きます（id でも指せます）`,
        {
          candidates: named.map((node) => ({
            id: node.id,
            path: joinPath(namePath(graph, node.id)),
          })),
        }
      );
    throw new QueryError("NOT_FOUND", `「${text}」に当たるノードがありません`);
  }
  throw new QueryError("AMBIGUOUS", `「${text}」に当たるノードが ${hits.length} 個あります`, {
    candidates: hits
      .map((node) => ({ id: node.id, path: joinPath(namePath(graph, node.id)) }))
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
    path: joinPath(namePath(graph, id)),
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
    completed: node.completedAt || null,
    updated: node.updatedAt || null,
    today: node.today || null,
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
const DATE_FIELDS = {
  due: "dueDate",
  start: "startDate",
  created: "createdAt",
  completed: "completedAt",
  updated: "updatedAt",
};
/** 「止まっている」: 進行中・保留のまま、これだけの日数触れていない（画面と同じ）。 */
const STALE_DAYS = 14;
const STALE_WATCHED = new Set(["in progress", "pending"]);

/** 日数の差（YYYY-MM-DD）。 */
function daysBetween(from, to) {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

/** 止まっているか。最後に触った日は更新の日時、無ければ作成の日時。 */
function isStale(node, today, days = STALE_DAYS) {
  if (node.archived || !STALE_WATCHED.has(normalize(node.status))) return false;
  const last = String(node.updatedAt || node.createdAt || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(last) && daysBetween(last, today) >= days;
}

/** 空白で区切る。`"…"` で空白を含む語（画面の「探す」と同じ）。 */
function tokenize(text) {
  const tokens = [];
  const pattern = /"([^"]*)"|(\S+)/g;
  let found;
  while ((found = pattern.exec(String(text ?? "")))) {
    const token = found[1] ?? found[2];
    if (token.trim()) tokens.push(token);
  }
  return tokens;
}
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
  // 終わっていないもの全部（未着手・保留・進行中・未定義）。状態なしは含めない。
  未完了: "active",
};

/**
 * 条件に合うノードの id（並べ替え・件数の上限まで済ませたもの）。
 *
 * @param {any} graph
 * @param {object} filter
 * @param {string} [filter.text] 名前・タグ・本文（`bodies` があれば）・添付ファイル名に、すべての語を含む
 * @param {string} [filter.name] 名前に含む
 * @param {string[]} [filter.tags] すべてのタグを持つ
 * @param {string[]} [filter.status] いずれかのステータス（日本語の名前も可。`active`・`未完了` は終わっていないもの全部）
 * @param {string | string[]} [filter.in] これらの id のどれかの子孫に限る
 * @param {string[]} [filter.notIn] これらの id と、その子孫を除く
 * @param {("name" | "tags" | "body" | "attachments")[]} [filter.match] `text` を探す項目（既定はすべて）
 * @param {Record<"due" | "start" | "created" | "completed" | "updated", { after?: string, before?: string }>} [filter.dates]
 *   日付の範囲（両端を含む。YYYY-MM-DD）。その日付が無いノードは外す
 * @param {("due" | "start" | "status" | "tags")[]} [filter.without] その項目が空のものに限る
 * @param {number} [filter.depth] `in` からの深さの上限
 * @param {string} [filter.stale] この日（YYYY-MM-DD）の時点で止まっているものに限る
 * @param {boolean} [filter.today] 今日に入れたもの（today）に限る
 * @param {boolean} [filter.archived] アーカイブ済みも含める
 * @param {"name" | "created" | "completed" | "updated" | "due"} [filter.sort]
 * @param {number} [filter.limit]
 * @param {Record<string, string>} [bodies] id → 本文の文字列
 * @param {Map<string, Set<string>> | null} [hits] 索引で探した結果（語 → 名前・本文・添付ファイル名の
 *   うち `match` のどれかに含むノード）。あれば `bodies` は要らない
 */
function findIds(graph, filter = {}, bodies, hits) {
  const words = tokenize(filter.text).map(normalize).filter(Boolean);
  const match = new Set(
    filter.match?.length ? filter.match : ["name", "tags", "body", "attachments"]
  );
  const nameWord = normalize(filter.name);
  const tags = (filter.tags ?? []).map(normalize).filter(Boolean);
  const statuses = (filter.status ?? []).map((value) => {
    const key = normalize(value);
    return STATUS_ALIASES[key] ?? key;
  });
  const roots = [].concat(filter.in ?? []);
  /** @type {Set<string> | null} どれかの場所の下 */
  let within = null;
  if (roots.length) {
    within = new Set();
    for (const rootId of roots)
      for (const id of descendantsOf(graph, rootId, filter.depth ?? Infinity).keys())
        within.add(id);
  }
  // 除く場所は、そのノード自身と下の全部。ほかの親の下にもあるノードも除く。
  const excluded = new Set();
  for (const rootId of [].concat(filter.notIn ?? [])) {
    excluded.add(rootId);
    for (const id of descendantsOf(graph, rootId).keys()) excluded.add(id);
  }
  const ranges = Object.entries(filter.dates ?? {});
  const without = new Set(filter.without ?? []);
  const ids = Object.values(graph.nodes)
    .filter((node) => {
      if (node.id === graph.rootId) return false;
      if (!filter.archived && node.archived) return false;
      if (within && !within.has(node.id)) return false;
      if (excluded.has(node.id)) return false;
      for (const [key, { after, before }] of ranges) {
        const value = node[DATE_FIELDS[key]];
        if (!value) return false;
        const day = String(value).slice(0, 10);
        if ((after && day < after) || (before && day > before)) return false;
      }
      if (filter.today && !node.today) return false;
      if (filter.stale && !isStale(node, filter.stale)) return false;
      if (without.has("due") && node.dueDate) return false;
      if (without.has("start") && node.startDate) return false;
      if (without.has("status") && node.status) return false;
      if (without.has("tags") && node.tags?.length) return false;
      const name = normalize(node.name);
      if (nameWord && !name.includes(nameWord)) return false;
      const nodeTags = (node.tags ?? []).map(normalize);
      if (tags.length && !tags.every((tag) => nodeTags.includes(tag))) return false;
      if (statuses.length) {
        const status = normalize(node.status);
        const hit = statuses.some((wanted) =>
          wanted === "active" ? !SETTLED.has(status) && status !== "" : wanted === status
        );
        if (!hit) return false;
      }
      if (words.length) {
        const tagText = match.has("tags") ? nodeTags.join(" ") : "";
        const haystack = [
          match.has("name") ? name : "",
          tagText,
          ...(match.has("attachments")
            ? (node.attachments ?? []).map((item) => normalize(item.name))
            : []),
          match.has("body") ? normalize(bodies?.[node.id] ?? "") : "",
        ].join("\n");
        if (!words.every((word) => haystack.includes(word) || hits?.get(word)?.has(node.id)))
          return false;
      }
      return true;
    })
    .map((node) => node.id);
  const sort = filter.sort ?? "name";
  const value = (id) => {
    const node = graph.nodes[id];
    if (sort === "created") return node.createdAt ?? "";
    if (sort === "completed") return node.completedAt ?? "";
    if (sort === "updated") return node.updatedAt || node.createdAt || "";
    if (sort === "due") return node.dueDate ?? "";
    return node.name ?? "";
  };
  ids.sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    // 日付の無いものは最後。作成・完了は新しい順、期限は近い順、名前は五十音順。
    if (sort !== "name" && (!va || !vb)) return va ? -1 : vb ? 1 : a.localeCompare(b);
    if (sort === "created" || sort === "completed" || sort === "updated")
      return vb.localeCompare(va) || a.localeCompare(b);
    return va.localeCompare(vb) || a.localeCompare(b);
  });
  return Number.isFinite(filter.limit) ? ids.slice(0, filter.limit) : ids;
}

/**
 * 階層の要約。循環は印（`cycle: true`）を付けて打ち切る。
 *
 * 多親のノードは最初の場所だけで中身を出し、ほかの場所では `repeat: true`（子は省く）。
 *
 * @returns {{ id: string, name: string, status: string | null, archived?: "node" | "edge",
 *   cycle?: true, more?: number, repeat?: true, children: any[] }}
 */
function treeOf(graph, id, { depth = 3, archived = false } = {}) {
  // 多親のノードは、2 か所目からは中身を繰り返さない（repeat: true）。
  const expanded = new Set();
  const visit = (current, level, ancestors, edgeArchived = false) => {
    const node = graph.nodes[current];
    /** @type {any} */
    const item = { id: current, name: node.name ?? "", status: node.status || null, children: [] };
    // `--archived` で出したアーカイブ済み（ノードごと、またはこの親の下だけ）に印。
    if (node.archived || edgeArchived) item.archived = node.archived ? "node" : "edge";
    if (ancestors.has(current)) return { ...item, cycle: true };
    const children = childrenOf(graph, current, { archived });
    if (expanded.has(current)) return children.length ? { ...item, repeat: true } : item;
    if (level >= depth) return children.length ? { ...item, more: children.length } : item;
    expanded.add(current);
    const next = new Set(ancestors).add(current);
    item.children = children.map(({ node: child, link }) =>
      visit(child.id, level + 1, next, Boolean(link.archived))
    );
    return item;
  };
  return visit(id, 0, new Set());
}

/**
 * ワークスペースの形を数える（名前は出さず、数だけ）。グラフの俯瞰に着手するかを決める
 * ための計測（段階6 の PR25）。アーカイブ済みは数に入れない（archived に別に数える）。
 *
 * @param {any} graph
 * @param {string} today YYYY-MM-DD
 */
function statsOf(graph, today) {
  const all = Object.values(graph.nodes).filter((node) => node.id !== graph.rootId);
  const active = all.filter((node) => !node.archived);
  const liveParents = (node) =>
    (node.parents ?? []).filter(
      (parent) => !parent.archived && graph.nodes[parent.id] && !graph.nodes[parent.id].archived
    );
  const status = {};
  for (const node of active) {
    const key = node.status || "none";
    status[key] = (status[key] ?? 0) + 1;
  }
  const parentCounts = active.map((node) => liveParents(node).length);
  const multiParent = parentCounts.filter((count) => count > 1).length;
  // 子の数（アーカイブしていない辺だけ）。
  const childCount = new Map();
  for (const node of active)
    for (const parent of liveParents(node))
      childCount.set(parent.id, (childCount.get(parent.id) ?? 0) + 1);
  const withChildren = [...childCount.entries()].filter(([id]) => id !== graph.rootId);
  // ルートからのいちばん浅い深さ（多親でも 1 つ）。
  const depth = new Map([[graph.rootId, 0]]);
  const queue = [graph.rootId];
  const childrenIndex = new Map();
  for (const node of active)
    for (const parent of liveParents(node)) {
      if (!childrenIndex.has(parent.id)) childrenIndex.set(parent.id, []);
      childrenIndex.get(parent.id).push(node.id);
    }
  for (let head = 0; head < queue.length; head += 1) {
    const id = queue[head];
    for (const child of childrenIndex.get(id) ?? [])
      if (!depth.has(child)) {
        depth.set(child, depth.get(id) + 1);
        queue.push(child);
      }
  }
  const depthHistogram = {};
  for (const [id, value] of depth) {
    if (id === graph.rootId) continue;
    depthHistogram[value] = (depthHistogram[value] ?? 0) + 1;
  }
  // 循環に入っているノードの数（強連結成分のうち 2 つ以上のもの）。
  let inCycle = 0;
  {
    let index = 0;
    const indexOf = new Map();
    const low = new Map();
    const stack = [];
    const onStack = new Set();
    const visit = (start) => {
      // 再帰を使わない Tarjan 法（深い木でもスタックが溢れないように）。
      const work = [[start, 0]];
      indexOf.set(start, index);
      low.set(start, index);
      index += 1;
      stack.push(start);
      onStack.add(start);
      while (work.length) {
        const frame = work[work.length - 1];
        const [id, i] = frame;
        const next = (childrenIndex.get(id) ?? [])[i];
        if (next !== undefined) {
          frame[1] += 1;
          if (!indexOf.has(next)) {
            indexOf.set(next, index);
            low.set(next, index);
            index += 1;
            stack.push(next);
            onStack.add(next);
            work.push([next, 0]);
          } else if (onStack.has(next)) low.set(id, Math.min(low.get(id), indexOf.get(next)));
          continue;
        }
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1][0];
          low.set(parent, Math.min(low.get(parent), low.get(id)));
        }
        if (low.get(id) === indexOf.get(id)) {
          let size = 0;
          let member;
          do {
            member = stack.pop();
            onStack.delete(member);
            size += 1;
          } while (member !== id);
          if (size > 1) inCycle += size;
        }
      }
    };
    for (const id of [graph.rootId, ...active.map((node) => node.id)])
      if (!indexOf.has(id)) visit(id);
  }
  const settled = new Set(["Completed", "Canceled"]);
  const count = (predicate) => active.filter(predicate).length;
  return {
    nodes: active.length,
    archived: all.length - active.length,
    rootChildren: childCount.get(graph.rootId) ?? 0,
    inbox: graph.inboxId ? (childCount.get(graph.inboxId) ?? 0) : null,
    knowledge: graph.knowledgeId ? (childCount.get(graph.knowledgeId) ?? 0) : null,
    status,
    parents: {
      multiParent,
      multiParentRatio: active.length ? Math.round((multiParent / active.length) * 1000) / 10 : 0,
      maxParents: Math.max(0, ...parentCounts),
    },
    children: {
      nodesWithChildren: withChildren.length,
      leaves: active.length - withChildren.length,
      maxChildren: Math.max(0, ...withChildren.map(([, value]) => value)),
      averageChildren: withChildren.length
        ? Math.round(
            (withChildren.reduce((sum, [, value]) => sum + value, 0) / withChildren.length) * 10
          ) / 10
        : 0,
    },
    depth: {
      max: Math.max(0, ...Object.keys(depthHistogram).map(Number)),
      histogram: depthHistogram,
    },
    unreachable: active.filter((node) => !depth.has(node.id)).length,
    inCycle,
    tags: {
      distinct: new Set(active.flatMap((node) => node.tags ?? [])).size,
      nodesWithTags: count((node) => (node.tags ?? []).length > 0),
    },
    dates: {
      withDue: count((node) => Boolean(node.dueDate)),
      withStart: count((node) => Boolean(node.startDate)),
      overdue: count(
        (node) => node.status && !settled.has(node.status) && node.dueDate && node.dueDate < today
      ),
      today: count((node) => Boolean(node.today)),
      stale: count((node) => isStale(node, today)),
    },
  };
}

module.exports = {
  statsOf,
  QueryError,
  resolveRef,
  summarize,
  namePath,
  childrenOf,
  descendantsOf,
  findIds,
  tokenize,
  normalize,
  isStale,
  STALE_DAYS,
  treeOf,
};
