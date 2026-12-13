/**
 * 本文の `[[…]]` リンクを、CLI（core）で読む・書き換える。
 *
 * 行き先の決め方は、画面でリンクを押したときと同じ（`src/features/memos/utils/memo_links.ts`
 * の `resolveLinkTarget`・`buildLinkTargets`）。どちらかを変えるときは両方を変え、
 * `tests/unit/core-links.test.js` で同じ答えになることを確かめる。
 *
 * 1. `親/名前` の形なら、その親の下にある同名のノード（名前の中の `/` は `\/`。
 *    `core/query/names.js`）。以前のエスケープしない書き方も読む
 * 2. リンクを書いたノードの子
 * 3. 同じ名前のノードのうち、最初に見つかったもの（親の下の並び順、次に id）
 *
 * ルート・アーカイブ済み・名前の無いノード・リンクを書いたノード自身は行き先にならない。
 */

/** `[[行き先|表示]]`。1: 行き先の文字、2: `|表示`（無ければ undefined）。 */
const LINK = /\[\[([^\]|\n]+)(\|[^\]\n]*)?\]\]/g;

const { joinPath, splitPath } = require("./names");

const normalize = (value) =>
  String(value ?? "")
    .trim()
    .toLocaleLowerCase();

/** 行き先になれるノード（ルート・アーカイブ済み・名前なしを除く）。 */
function candidates(graph) {
  return Object.values(graph.nodes).filter(
    (node) => node && node.id !== graph.rootId && !node.archived && node.name
  );
}

/**
 * `[[…]]` の中身（`|` の前）から行き先のノードを決める。無ければ `undefined`。
 *
 * @param {any} graph
 * @param {string} text
 * @param {string | undefined} selfId リンクを書いたノード
 * @param {any[]} [pool] 行き先になれるノード（何度も呼ぶときに渡す）
 */
function resolveLinkTarget(graph, text, selfId, pool = candidates(graph)) {
  const wanted = normalize(text);
  if (!wanted) return undefined;
  const nodes = pool.filter((node) => node.id !== selfId);
  const named = (key) => nodes.filter((node) => normalize(node.name) === key);
  // 1. 親/名前（名前の中の / は \/。名前そのものに / を含むノードもあるので、まず全体の一致を見る）。
  if (wanted.includes("/") && !named(wanted).length) {
    const path = splitPath(text).map(normalize);
    if (path.length > 1 && path.every(Boolean)) {
      const hit = named(path.at(-1)).find((node) => underNames(graph, node, path.slice(0, -1)));
      if (hit) return hit.id;
    }
    // 以前の書き方（エスケープせずに書いた、最後の / の前が親の名前）。
    const slash = wanted.lastIndexOf("/");
    const parentName = wanted.slice(0, slash).trim();
    const legacy = named(wanted.slice(slash + 1).trim()).find((node) =>
      (node.parents ?? []).some((parent) => normalize(graph.nodes[parent.id]?.name) === parentName)
    );
    if (slash > 0 && legacy) return legacy.id;
  }
  const path = splitPath(text);
  const sameName = named(path.length === 1 ? normalize(path[0]) : wanted);
  if (!sameName.length) return undefined;
  const child = sameName.find((node) =>
    (node.parents ?? []).some((parent) => parent.id === selfId)
  );
  if (child) return child.id;
  return [...sameName].sort(
    (a, b) =>
      (a.parents?.[0]?.order ?? 0) - (b.parents?.[0]?.order ?? 0) || a.id.localeCompare(b.id)
  )[0].id;
}

/** ノードの親（どれか）が names の最後の名前で、その親がさらに前の名前の下にあるか。 */
function underNames(graph, node, names, seen = new Set()) {
  if (!names.length) return true;
  if (seen.has(node.id)) return false;
  seen.add(node.id);
  return (node.parents ?? []).some((edge) => {
    const parent = graph.nodes[edge.id];
    return (
      parent &&
      normalize(parent.name) === names.at(-1) &&
      underNames(graph, parent, names.slice(0, -1), seen)
    );
  });
}

/**
 * `targetId` へのリンクに書く文字（画面でリンクを選んだときと同じ）。名前が重なるときだけ
 * `親の名前/名前`（親は最初の親。ルートの直下なら名前だけ）。
 *
 * @param {any} graph
 * @param {string} targetId
 * @param {string | undefined} selfId リンクを書くノード（同じ名前でも重なりに数えない）
 */
function linkTextFor(graph, targetId, selfId) {
  const target = graph.nodes[targetId];
  const name = String(target?.name ?? "");
  const key = normalize(name);
  const self = selfId ? graph.nodes[selfId] : undefined;
  let count = candidates(graph).filter((node) => normalize(node.name) === key).length;
  if (
    self &&
    self.id !== graph.rootId &&
    !self.archived &&
    self.name &&
    normalize(self.name) === key
  )
    count -= 1;
  const parentId = target?.parents?.[0]?.id;
  const parentName =
    parentId && parentId !== graph.rootId ? graph.nodes[parentId]?.name : undefined;
  return count > 1 && parentName ? joinPath([parentName, name]) : name;
}

/**
 * 本文のリンクを全部読む。
 *
 * @returns {{ text: string, display?: string, index: number, raw: string }[]}
 */
function linksIn(body) {
  const text = String(body ?? "");
  if (!text.includes("[[")) return [];
  return [...text.matchAll(LINK)].map((match) => ({
    text: match[1],
    ...(match[2] !== undefined ? { display: match[2].slice(1) } : {}),
    index: match.index ?? 0,
    raw: match[0],
  }));
}

/**
 * 本文のリンクのうち、`replace(行き先の id)` が文字を返すものを書き換える。行き先は
 * 書き換える前のグラフ（`graph`）で決める。表示の文字（`|…`）は残す。
 *
 * @param {string} body
 * @param {any} graph 行き先を決めるグラフ
 * @param {string} selfId 本文を書いたノード
 * @param {(targetId: string) => string | undefined} replace 新しい行き先の文字
 * @returns {{ body: string, count: number }}
 */
function rewriteLinks(body, graph, selfId, replace, pool = candidates(graph)) {
  const text = String(body ?? "");
  if (!text.includes("[[")) return { body: text, count: 0 };
  let count = 0;
  const next = text.replace(LINK, (raw, target, display) => {
    const id = resolveLinkTarget(graph, target, selfId, pool);
    const wanted = id ? replace(id) : undefined;
    if (wanted === undefined || wanted === target) return raw;
    count += 1;
    return `[[${wanted}${display ?? ""}]]`;
  });
  return { body: next, count };
}

module.exports = { LINK, resolveLinkTarget, linkTextFor, linksIn, rewriteLinks, candidates };
