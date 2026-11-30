import { tokenizeFullTextQuery } from "@features/tasks/utils/tree_control";
import { memoContentForSearch } from "@features/memos/utils/memo_utils";

/**
 * 「探す」ビューの検索。ワークスペース全体のノードから、名前・タグ・本文に
 * すべての語を含むものを探す（本文は既定で対象）。一覧の絞り込みと違い、
 * 結果は木ではなく 1 件ずつの一覧で、どこが一致したか・どこにあるか・いつの
 * ものかを添える。
 */
export interface FindRecord {
  id: string;
  name?: string;
  tags?: string[];
  status?: string;
  createdAt?: string;
  dueDate?: string;
  archived?: boolean;
  parents?: { id: string; order?: number }[];
  body?: unknown;
}

export interface FindResult {
  id: string;
  name: string;
  /** 所属（ルートの下から親までの名前を ` › ` でつないだもの）。 */
  path: string;
  /** どこが一致したか。 */
  matchedIn: ("name" | "tags" | "body")[];
  /** 本文の一致箇所の前後（一致した語は `match`）。本文で一致しなければ undefined。 */
  snippet?: { before: string; match: string; after: string };
  createdAt?: string;
  dueDate?: string;
  status?: string;
}

const SNIPPET_SIDE = 36;

export function pathOf(
  records: Record<string, { name?: string; parents?: { id: string }[] }>,
  id: string,
  rootId?: string
): string {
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

function snippetOf(text: string, token: string) {
  const lower = text.toLowerCase();
  const at = lower.indexOf(token.toLowerCase());
  if (at < 0) return undefined;
  const flat = (value: string) => value.replace(/\s+/g, " ");
  const start = Math.max(0, at - SNIPPET_SIDE);
  const end = Math.min(text.length, at + token.length + SNIPPET_SIDE);
  return {
    before: (start > 0 ? "…" : "") + flat(text.slice(start, at)),
    match: text.slice(at, at + token.length),
    after: flat(text.slice(at + token.length, end)) + (end < text.length ? "…" : ""),
  };
}

/**
 * @param records ノード（`id` → ノード）
 * @param bodies 読んだ本文（`id` → `{ body }`）。無いノードは record の body を使う
 * @param query 検索語（空白区切りで AND。`"…"` で空白を含む語）
 */
export function findNodes(
  records: Record<string, FindRecord>,
  bodies: Record<string, { body?: unknown }> | undefined,
  query: string,
  { rootId, limit = 200 }: { rootId?: string; limit?: number } = {}
): FindResult[] {
  const tokens = tokenizeFullTextQuery(query.trim()).map((token) => token.toLowerCase());
  if (!tokens.length) return [];
  const results: (FindResult & { score: number })[] = [];
  for (const record of Object.values(records ?? {})) {
    if (!record || record.id === rootId || record.archived) continue;
    const name = record.name ?? "";
    const tags = (record.tags ?? []).join(" ");
    const bodyText = memoContentForSearch(bodies?.[record.id]?.body ?? record.body ?? "");
    const lowerName = name.toLowerCase();
    const lowerTags = tags.toLowerCase();
    const lowerBody = bodyText.toLowerCase();
    const all = tokens.every(
      (token) => lowerName.includes(token) || lowerTags.includes(token) || lowerBody.includes(token)
    );
    if (!all) continue;
    const matchedIn: FindResult["matchedIn"] = [];
    if (tokens.some((token) => lowerName.includes(token))) matchedIn.push("name");
    if (tokens.some((token) => lowerTags.includes(token))) matchedIn.push("tags");
    const bodyToken = tokens.find((token) => lowerBody.includes(token));
    if (bodyToken) matchedIn.push("body");
    results.push({
      id: record.id,
      name: name || "（名前なし）",
      path: pathOf(records, record.id, rootId),
      matchedIn,
      snippet: bodyToken ? snippetOf(bodyText, bodyToken) : undefined,
      createdAt: record.createdAt,
      dueDate: record.dueDate,
      status: record.status,
      // 名前に全部の語があるものを先に、次に名前に一部があるもの。
      score: tokens.every((token) => lowerName.includes(token))
        ? 2
        : matchedIn.includes("name")
          ? 1
          : 0,
    });
  }
  return results
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.createdAt ?? "").localeCompare(a.createdAt ?? "") ||
        a.name.localeCompare(b.name)
    )
    .slice(0, limit)
    .map(({ score: _score, ...result }) => result);
}
