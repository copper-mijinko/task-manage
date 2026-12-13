/**
 * 本文の `[[…]]` リンクの候補と行き先。
 *
 * 候補はワークスペース全体のノード（アーカイブ済みと自分を除く）。以前は「いまの
 * ノードの子」だけで、ほかの場所のノードへはリンクを書けなかった。
 *
 * 同じ名前のノードが複数あるときは、`[[親の名前/名前]]` と書いて区別する。候補を
 * 選ぶと、名前が重なるものだけ自動でこの形になる。名前の中の `/` は `\/`、`\` は `\\`
 * と書く（`[[営業/12\/10 定例]]`）。CLI の `core/query/names.js`・`links.js` と同じ決まり。
 * 行き先を決めるときは、
 * 1. `親/名前` の形なら、その親の下にある同名のノード（以前のエスケープしない書き方も読む）
 * 2. いまのノードの子
 * 3. 同じ名前のノードのうち、最初に見つかったもの（並び順）
 * の順に探す。
 */

export interface LinkRecord {
  id: string;
  name?: string;
  archived?: boolean;
  parents?: { id: string; order?: number; archived?: boolean }[];
}

export interface LinkTarget {
  id: string;
  name: string;
  /** 補完で入れる文字（`名前` か、重なるときは `親/名前`）。 */
  apply: string;
  /** 所属（ルートの下から親までの名前を ` › ` でつないだもの）。補完の横に出す。 */
  path: string;
}

const normalize = (value: string) => value.trim().toLocaleLowerCase();

/** 名前をリンクの経路に書く形にする（`/` → `\/`、`\` → `\\`）。 */
export function escapeLinkName(name: string): string {
  return String(name ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\//g, "\\/");
}

/** リンクの経路を名前の列にする（`\/`・`\\` は名前の中の文字）。 */
export function splitLinkPath(text: string): string[] {
  const names: string[] = [];
  let current = "";
  const value = String(text ?? "");
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    const next = value[index + 1];
    if (char === "\\" && (next === "/" || next === "\\")) {
      current += next;
      index += 1;
    } else if (char === "/") {
      names.push(current.trim());
      current = "";
    } else current += char;
  }
  names.push(current.trim());
  return names;
}

/** リンクの文字を表示用にする（エスケープを外す）。 */
export function linkDisplayText(text: string): string {
  return splitLinkPath(text).join("/");
}

function locationOf(records: Record<string, LinkRecord>, id: string, rootId?: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>([id]);
  let parentId = records[id]?.parents?.[0]?.id;
  while (parentId && records[parentId] && !seen.has(parentId) && parentId !== rootId) {
    seen.add(parentId);
    names.unshift(records[parentId].name || "（名前なし）");
    parentId = records[parentId].parents?.[0]?.id;
  }
  return names;
}

interface BaseTarget extends LinkTarget {
  /** 名前を比べるための形（大文字小文字・前後の空白をそろえたもの）。 */
  key: string;
  /** 同じ名前のノードの数（自分も含む）。 */
  count: number;
  /** 親が並ぶときに `親/名前` にする、親の名前。 */
  parentName?: string;
  parents?: LinkRecord["parents"];
}

// 候補のうち、どのノードを開いているかに依らない部分（所属・名前の重なり・名前順）は、
// グラフ 1 つにつき 1 回だけ作る。ノードを選ぶたびに全ノードの所属をたどり直すと、
// 数千件では選ぶたびに目に見えて待つ。
const baseCache = new WeakMap<object, Map<string | undefined, BaseTarget[]>>();

function baseTargets(records: Record<string, LinkRecord>, rootId?: string): BaseTarget[] {
  let byRoot = baseCache.get(records);
  if (!byRoot) baseCache.set(records, (byRoot = new Map()));
  const cached = byRoot.get(rootId);
  if (cached) return cached;
  const nodes = Object.values(records).filter(
    (record) => record.id !== rootId && !record.archived && record.name
  );
  const counts = new Map<string, number>();
  for (const record of nodes) {
    const key = normalize(record.name ?? "");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const base = nodes
    .map((record) => {
      const name = String(record.name);
      const key = normalize(name);
      const location = locationOf(records, record.id, rootId);
      const parentName = location.at(-1);
      return {
        id: record.id,
        name,
        key,
        count: counts.get(key) ?? 0,
        parentName,
        parents: record.parents,
        apply: name,
        path: location.join(" › "),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  byRoot.set(rootId, base);
  return base;
}

/**
 * 候補の一覧。いまのノードの子を先に並べ、そのあとはワークスペースの残り
 * （名前順）。
 */
export function buildLinkTargets(
  records: Record<string, LinkRecord>,
  selfId: string | undefined,
  rootId?: string
): LinkTarget[] {
  if (!records) return [];
  const base = baseTargets(records, rootId);
  const self = selfId ? records[selfId] : undefined;
  // 自分は候補に入れないので、自分と同じ名前のものは 1 つ少なく数える。
  const selfKey =
    self && self.id !== rootId && !self.archived && self.name ? normalize(self.name) : undefined;
  const children: LinkTarget[] = [];
  const rest: LinkTarget[] = [];
  for (const target of base) {
    if (target.id === selfId) continue;
    const count = target.count - (target.key === selfKey ? 1 : 0);
    const item = {
      id: target.id,
      name: target.name,
      apply:
        count > 1 && target.parentName
          ? `${escapeLinkName(target.parentName)}/${escapeLinkName(target.name)}`
          : target.name,
      path: target.path,
    };
    const isChild = Boolean(selfId) && Boolean(target.parents?.some((p) => p.id === selfId));
    (isChild ? children : rest).push(item);
  }
  return [...children, ...rest];
}

/** `[[…]]` の中身（`|` の前）から行き先のノードを決める。見つからなければ `undefined`。 */
export function resolveLinkTarget(
  records: Record<string, LinkRecord>,
  text: string,
  selfId: string | undefined,
  rootId?: string
): string | undefined {
  const wanted = normalize(text);
  if (!wanted) return undefined;
  const nodes = Object.values(records ?? {}).filter(
    (record) => record.id !== selfId && record.id !== rootId && !record.archived && record.name
  );
  const named = (key: string) => nodes.filter((record) => normalize(record.name ?? "") === key);
  // 1. 親/名前（名前そのものに / を含むノードもあるので、まず全体の一致を見る）。
  if (wanted.includes("/") && !named(wanted).length) {
    const path = splitLinkPath(text).map(normalize);
    if (path.length > 1 && path.every(Boolean)) {
      const hit = named(path[path.length - 1]).find((record) =>
        underNames(records, record, path.slice(0, -1), new Set())
      );
      if (hit) return hit.id;
    }
    // 以前の書き方（エスケープせずに書いた、最後の / の前が親の名前）。
    const slash = wanted.lastIndexOf("/");
    const parentName = wanted.slice(0, slash).trim();
    const legacy = named(wanted.slice(slash + 1).trim()).find((record) =>
      record.parents?.some((parent) => normalize(records[parent.id]?.name ?? "") === parentName)
    );
    if (slash > 0 && legacy) return legacy.id;
  }
  const path = splitLinkPath(text);
  const sameName = named(path.length === 1 ? normalize(path[0]) : wanted);
  if (!sameName.length) return undefined;
  // 2. いまのノードの子。
  const child = sameName.find((record) => record.parents?.some((parent) => parent.id === selfId));
  if (child) return child.id;
  // 3. 最初に見つかったもの（親の下の並び順、次に id）。
  return [...sameName].sort(
    (a, b) =>
      (a.parents?.[0]?.order ?? 0) - (b.parents?.[0]?.order ?? 0) || a.id.localeCompare(b.id)
  )[0].id;
}

/** 親（どれか）が names の最後の名前で、その親がさらに前の名前の下にあるか。 */
function underNames(
  records: Record<string, LinkRecord>,
  record: LinkRecord,
  names: string[],
  seen: Set<string>
): boolean {
  if (!names.length) return true;
  if (seen.has(record.id)) return false;
  seen.add(record.id);
  return Boolean(
    record.parents?.some((edge) => {
      const parent = records[edge.id];
      return (
        parent &&
        normalize(parent.name ?? "") === names[names.length - 1] &&
        underNames(records, parent, names.slice(0, -1), seen)
      );
    })
  );
}

export interface Backlink {
  id: string;
  name: string;
  /** 所属（ルートの下から親までの名前を ` › ` でつないだもの）。 */
  path: string;
  /** リンクを書いた行（前後を詰めたもの）。 */
  line: string;
}

const LINK = /\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g;

/**
 * `targetId` へリンクしているノード（リンク元）。本文の `[[…]]` を、リンクを押したときと
 * 同じ決め方（`resolveLinkTarget`）で行き先にして、`targetId` に当たるものを集める。
 *
 * @param bodyText 本文の文字列（読んでいない本文は空）
 */
export function findBacklinks(
  records: Record<string, LinkRecord>,
  bodyText: (id: string) => string,
  targetId: string,
  rootId?: string
): Backlink[] {
  const result: Backlink[] = [];
  for (const record of Object.values(records ?? {})) {
    if (!record || record.id === targetId || record.archived) continue;
    const text = bodyText(record.id);
    if (!text || !text.includes("[[")) continue;
    for (const match of text.matchAll(LINK)) {
      if (resolveLinkTarget(records, match[1], record.id, rootId) !== targetId) continue;
      const start = text.lastIndexOf("\n", match.index) + 1;
      const end = text.indexOf("\n", match.index);
      result.push({
        id: record.id,
        name: record.name || "（名前なし）",
        path: pathOfRecord(records, record.id, rootId),
        line: text.slice(start, end === -1 ? undefined : end).trim(),
      });
      break;
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, "ja") || a.id.localeCompare(b.id));
}

function pathOfRecord(records: Record<string, LinkRecord>, id: string, rootId?: string): string {
  const names: string[] = [];
  const seen = new Set([id]);
  let parentId = records[id]?.parents?.[0]?.id;
  while (parentId && records[parentId] && !seen.has(parentId) && parentId !== rootId) {
    seen.add(parentId);
    names.unshift(records[parentId].name || "（名前なし）");
    parentId = records[parentId].parents?.[0]?.id;
  }
  return names.join(" › ");
}
