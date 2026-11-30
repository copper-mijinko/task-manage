/**
 * 本文の `[[…]]` リンクの候補と行き先。
 *
 * 候補はワークスペース全体のノード（アーカイブ済みと自分を除く）。以前は「いまの
 * ノードの子」だけで、ほかの場所のノードへはリンクを書けなかった。
 *
 * 同じ名前のノードが複数あるときは、`[[親の名前/名前]]` と書いて区別する。候補を
 * 選ぶと、名前が重なるものだけ自動でこの形になる。行き先を決めるときは、
 * 1. `親/名前` の形なら、その親の下にある同名のノード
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

/**
 * 候補の一覧。いまのノードの子を先に並べ、そのあとはワークスペースの残り
 * （名前順）。
 */
export function buildLinkTargets(
  records: Record<string, LinkRecord>,
  selfId: string | undefined,
  rootId?: string
): LinkTarget[] {
  const nodes = Object.values(records ?? {}).filter(
    (record) => record.id !== selfId && record.id !== rootId && !record.archived && record.name
  );
  const counts = new Map<string, number>();
  for (const record of nodes) {
    const key = normalize(record.name ?? "");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const isChild = (record: LinkRecord) =>
    Boolean(selfId) && Boolean(record.parents?.some((parent) => parent.id === selfId));
  return nodes
    .map((record) => {
      const name = String(record.name);
      const location = locationOf(records, record.id, rootId);
      const parentName = location.at(-1);
      const duplicated = (counts.get(normalize(name)) ?? 0) > 1;
      return {
        id: record.id,
        name,
        apply: duplicated && parentName ? `${parentName}/${name}` : name,
        path: location.join(" › "),
        child: isChild(record),
      };
    })
    .sort(
      (a, b) =>
        Number(b.child) - Number(a.child) ||
        a.name.localeCompare(b.name) ||
        a.path.localeCompare(b.path)
    )
    .map(({ id, name, apply, path }) => ({ id, name, apply, path }));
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
  // 1. 親/名前（名前そのものに / を含むノードもあるので、まず全体の一致を見る）。
  const slash = wanted.lastIndexOf("/");
  if (slash > 0 && !nodes.some((record) => normalize(record.name ?? "") === wanted)) {
    const parentName = wanted.slice(0, slash).trim();
    const name = wanted.slice(slash + 1).trim();
    const hit = nodes.find(
      (record) =>
        normalize(record.name ?? "") === name &&
        record.parents?.some((parent) => normalize(records[parent.id]?.name ?? "") === parentName)
    );
    if (hit) return hit.id;
  }
  const sameName = nodes.filter((record) => normalize(record.name ?? "") === wanted);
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
