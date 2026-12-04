import { memoContentForSearch } from "@features/memos/utils/memo_utils";

/**
 * 探すための本文の文字（そのまま・小文字）を、ノードごとに覚えておく。
 *
 * 本文を Markdown の文字にして小文字にするのは重い（5000 件で入力のたびにやると打つのが
 * 重くなる）。一覧の絞り込み（全文）・「探す」・マップの「絞る」が同じものを使い、
 * 本文が変わったノードだけ作り直す。
 */
const cache = new Map<string, { source: unknown; raw: string; lower: string }>();

function sameBody(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 本文の探すための文字。`id` があれば、本文が同じあいだは前に作ったものを使う。 */
export function bodySearchText(
  id: string | undefined,
  body: unknown
): { raw: string; lower: string } {
  if (body === undefined || body === null || body === "") return { raw: "", lower: "" };
  if (id) {
    const cached = cache.get(id);
    if (cached && sameBody(cached.source, body)) return cached;
  }
  const raw = memoContentForSearch(body);
  const entry = { source: body, raw, lower: raw.toLowerCase() };
  if (id) cache.set(id, entry);
  return entry;
}

/** テスト用。 */
export function clearBodySearchText() {
  cache.clear();
}
