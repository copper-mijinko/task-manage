import { tokenizeFullTextQuery } from "@features/tasks/utils/tree_control";
import { bodySearchText } from "@features/search/utils/search_text";

/**
 * 「探す」ビューの検索。ワークスペース全体のノードから、名前・タグ・本文・添付ファイル名に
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
  attachments?: { name?: string }[];
}

export type MatchedPart = "name" | "tags" | "body" | "files";

export interface FindResult {
  id: string;
  name: string;
  /** 所属（ルートの下から親までの名前を ` › ` でつないだもの）。 */
  path: string;
  /** どこが一致したか。 */
  matchedIn: MatchedPart[];
  /** 一致した添付ファイルの名前。 */
  file?: string;
  /** 本文の一致箇所の前後（一致した語は `match`）。本文を持っていなければ undefined。 */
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

/** 本文の一致箇所の前後（語のうち、本文にある最初のもの）。 */
export function bodySnippet(body: unknown, query: string): FindResult["snippet"] {
  const { raw, lower } = bodySearchText(undefined, body);
  const token = searchTokens(query).find((item) => lower.includes(item));
  return token ? snippetOf(raw, token) : undefined;
}

/** 検索語を、探す形（小文字の語）に分ける。 */
export function searchTokens(query: string): string[] {
  return tokenizeFullTextQuery(query.trim()).map((token) => token.toLowerCase());
}

/** 探すための索引の 1 件（小文字にした名前・タグ・本文を持っておく）。 */
interface FindEntry {
  record: FindRecord;
  name: string;
  bodyText: string;
  lowerName: string;
  lowerTags: string;
  lowerFiles: string[];
  lowerBody: string;
}

/**
 * 探すための索引。本文を文字にして小文字にするのは重いので、ノードと本文が変わったときに
 * 1 回だけ作り、入力のたびには作らない（入力をサクサクに保つ）。
 */
export function buildFindIndex(
  records: Record<string, FindRecord>,
  bodies: Record<string, { body?: unknown }> | undefined,
  { rootId }: { rootId?: string } = {}
): FindEntry[] {
  const entries: FindEntry[] = [];
  for (const record of Object.values(records ?? {})) {
    if (!record || record.id === rootId || record.archived) continue;
    const name = record.name ?? "";
    // 本文の文字は一覧の絞り込み・マップと共有（本文が変わったノードだけ作り直す）。
    const body = bodySearchText(record.id, bodies?.[record.id]?.body ?? record.body ?? "");
    entries.push({
      record,
      name,
      bodyText: body.raw,
      lowerName: name.toLowerCase(),
      lowerTags: (record.tags ?? []).join(" ").toLowerCase(),
      lowerFiles: (record.attachments ?? []).map((item) => (item.name ?? "").toLowerCase()),
      lowerBody: body.lower,
    });
  }
  return entries;
}

/**
 * 索引から探す（`findNodes` と同じ結果）。`bodyHits`（語 → 本文にその語を含むノード）が
 * あれば、画面に本文が無いノードも本文で見つける。
 */
export function findInIndex(
  index: FindEntry[],
  records: Record<string, FindRecord>,
  query: string,
  {
    rootId,
    limit = 200,
    bodyHits,
  }: { rootId?: string; limit?: number; bodyHits?: Map<string, Set<string>> } = {}
): FindResult[] {
  const tokens = searchTokens(query);
  if (!tokens.length) return [];
  const results: (FindResult & { score: number })[] = [];
  for (const entry of index) {
    const { record, name, bodyText, lowerName, lowerTags, lowerFiles, lowerBody } = entry;
    const inFiles = (token: string) => lowerFiles.some((file) => file.includes(token));
    const inBody = (token: string) =>
      lowerBody.includes(token) || Boolean(bodyHits?.get(token)?.has(record.id));
    const all = tokens.every(
      (token) =>
        lowerName.includes(token) || lowerTags.includes(token) || inFiles(token) || inBody(token)
    );
    if (!all) continue;
    const matchedIn: MatchedPart[] = [];
    if (tokens.some((token) => lowerName.includes(token))) matchedIn.push("name");
    if (tokens.some((token) => lowerTags.includes(token))) matchedIn.push("tags");
    const bodyToken = tokens.find((token) => lowerBody.includes(token));
    if (tokens.some(inBody)) matchedIn.push("body");
    const fileToken = tokens.find(inFiles);
    if (fileToken) matchedIn.push("files");
    results.push({
      id: record.id,
      name: name || "（名前なし）",
      path: pathOf(records, record.id, rootId),
      matchedIn,
      file: fileToken
        ? record.attachments?.find((item) => (item.name ?? "").toLowerCase().includes(fileToken))
            ?.name
        : undefined,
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
  return findInIndex(buildFindIndex(records, bodies, { rootId }), records, query, {
    rootId,
    limit,
  });
}

/** 入力中の最後の語（空白で終わっていれば空）。 */
export function lastTerm(query: string): string {
  if (!query || /\s$/.test(query)) return "";
  const match = query.match(/(?:^|\s)"?([^\s"]*)$/);
  return match?.[1] ?? "";
}

/**
 * 探す語の候補。入力中の最後の語から、タグ・ノードの名前（短いもの）・最近探した語・
 * 保存した検索を出す（前から一致するものを先に）。
 */
export function suggestTerms(
  records: Record<string, FindRecord>,
  query: string,
  { extra = [], limit = 6 }: { extra?: string[]; limit?: number } = {}
): string[] {
  const term = lastTerm(query).toLowerCase();
  if (!term) return [];
  const done = new Set(tokenizeFullTextQuery(query.trim()).map((token) => token.toLowerCase()));
  const pool = new Map<string, number>();
  const add = (candidate: string, weight: number) => {
    const value = candidate.trim();
    if (!value || value.length > 40) return;
    const lower = value.toLowerCase();
    if (lower === term || done.has(lower)) return;
    const at = lower.indexOf(term);
    if (at < 0) return;
    const score = weight + (at === 0 ? 10 : 0);
    if ((pool.get(value) ?? -1) < score) pool.set(value, score);
  };
  extra.forEach((value) => add(value, 3));
  for (const record of Object.values(records ?? {})) {
    if (!record || record.archived) continue;
    (record.tags ?? []).forEach((tag) => add(tag, 2));
    if ((record.name ?? "").length <= 24) add(record.name ?? "", 1);
  }
  return [...pool.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([value]) => value);
}

/** 最後の語を候補で置き換える（空白を含む語は `"…"` で囲む）。 */
export function applySuggestion(query: string, suggestion: string): string {
  const term = lastTerm(query);
  const head = query.slice(0, query.length - term.length).replace(/"$/, "");
  const value = /\s/.test(suggestion) ? `"${suggestion}"` : suggestion;
  return `${head}${value} `;
}
