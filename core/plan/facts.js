/**
 * 計画の検査で照合する「硬い事実」を本文から取り出す（`core/plan/check.js`）。
 *
 * 機械で照合できるものだけ: URL・数値・日付・コード。言い換えや要約で意味が保たれているかは
 * ここでは見ない（別の AI の確認。`core/plan/review.js`）。
 *
 * どれも NFKC で正規化してから読む（全角の数字・記号を半角と同じにする）。リンク（`[[…]]`）と
 * 画像・添付の参照（`./assets/…`・`./attachments/…`）は、別に照合するので文から外す。
 */

/** @typedef {"url" | "number" | "date" | "day" | "code"} FactKind */

const URL = /\b(?:https?|ftp):\/\/[^\s<>"'`）」』\])]+|\bmailto:[^\s<>"'`）」』\])]+/g;
const FENCE = /^(\s*)(```+|~~~+)[^\n]*\n([\s\S]*?)\n\s*\2[^\n]*$/gm;
const INLINE_CODE = /`([^`\n]+)`/g;
const LINK = /\[\[[^\]\n]*\]\]/g;
const LOCAL_REF = /\.\/(?:assets|attachments)\/[^\s)\]]+/g;
const FULL_DATE = /(?<!\d)(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?!\d)/g;
const JP_DAY = /(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;
const SLASH_DAY = /(?<![\d/.])(\d{1,2})\/(\d{1,2})(?![\d/])/g;
const NUMBER = /(?<![\d.])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\d,])|(?<![\d.,])\d+(?:\.\d+)?(?![\d,])/g;

const two = (value) => String(Number(value)).padStart(2, "0");
const validDay = (month, day) =>
  Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1 && Number(day) <= 31;

/** 空白の違いを無視して比べるための形。 */
function squash(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();
}

/** 照合のために文から外す部分（リンク・画像と添付の参照）を空白にする。 */
function withoutRefs(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(LINK, " ")
    .replace(LOCAL_REF, " ");
}

/**
 * 本文の硬い事実。値は正規化した形（照合のため）、`shown` は本文に書いてあった形。
 *
 * - `date`: `2026-12-10`（年のある日付）。`day`: `12-10`（年の無い日付。年のある日付からも作る）
 * - `number`: 2 桁以上か小数のある数（桁区切りは外す）。日付・URL・コードの中の数は数えない
 * - `code`: `` `…` `` とコードブロックの中身（空白をつめた形）
 *
 * @param {string} text
 * @returns {{ kind: FactKind, value: string, shown: string }[]}
 */
function factsOf(text) {
  /** @type {{ kind: FactKind, value: string, shown: string }[]} */
  const facts = [];
  const seen = new Set();
  const push = (kind, value, shown) => {
    const key = `${kind}\u0000${value}`;
    if (!value || seen.has(key)) return;
    seen.add(key);
    facts.push({ kind, value, shown: String(shown).trim().slice(0, 200) });
  };
  let rest = withoutRefs(text);
  // コード（中の数・URL は、コードとして照合する）。
  rest = rest.replace(FENCE, (_all, _indent, _fence, inner) => {
    const code = squash(inner);
    if (code) push("code", code, inner.split("\n")[0]);
    return " ";
  });
  rest = rest.replace(INLINE_CODE, (_all, inner) => {
    const code = squash(inner);
    if (code) push("code", code, inner);
    return " ";
  });
  rest = rest.replace(URL, (url) => {
    const value = url.replace(/[.,、。:;!?！？]+$/, "");
    push("url", value, value);
    return " ";
  });
  rest = rest.replace(FULL_DATE, (all, year, month, day) => {
    if (!validDay(month, day)) return all;
    push("date", `${year}-${two(month)}-${two(day)}`, all);
    return " ";
  });
  rest = rest.replace(JP_DAY, (all, month, day) => {
    if (!validDay(month, day)) return all;
    push("day", `${two(month)}-${two(day)}`, all);
    return " ";
  });
  rest = rest.replace(SLASH_DAY, (all, month, day) => {
    if (!validDay(month, day)) return all;
    push("day", `${two(month)}-${two(day)}`, all);
    return " ";
  });
  for (const match of rest.matchAll(NUMBER)) {
    const shown = match[0];
    const value = shown.replaceAll(",", "");
    const digits = value.replace(".", "");
    if (digits.length >= 2 || value.includes(".")) push("number", value, shown);
  }
  return facts;
}

/**
 * 行き先の本文が持っている事実の集まり。`has(fact)` で、その事実が行き先にあるかを答える。
 * 年の無い日付は、年のある日付の月日でも当たる。コードと URL は、行き先の文のどこかに
 * （空白の違いを除いて）同じ文字があればよい（コードブロックからふつうの文へ移しても通す）。
 *
 * @param {string[]} texts
 */
function factIndex(texts) {
  const keys = new Set();
  const plain = [];
  for (const text of texts) {
    plain.push(squash(withoutRefs(text)));
    for (const fact of factsOf(text)) {
      keys.add(`${fact.kind}\u0000${fact.value}`);
      if (fact.kind === "date") keys.add(`day\u0000${fact.value.slice(5)}`);
    }
  }
  const joined = plain.join("\n");
  return {
    /** @param {{ kind: FactKind, value: string }} fact */
    has(fact) {
      if (keys.has(`${fact.kind}\u0000${fact.value}`)) return true;
      if (fact.kind === "code" || fact.kind === "url") return joined.includes(fact.value);
      return false;
    },
  };
}

/**
 * 計画の `drop.fact`（捨てると書いた事実）を、照合できる形にする。書き方の揺れ
 * （`12,000` と `12000`、`2026/10/03` と `2026-10-03`）を吸収するため、同じ規則で読む。
 *
 * @param {string} text
 * @returns {Set<string>} `kind\0value` の集まり
 */
function dropKeys(text) {
  const keys = new Set([`raw\u0000${squash(text)}`]);
  for (const fact of factsOf(text)) {
    keys.add(`${fact.kind}\u0000${fact.value}`);
    if (fact.kind === "date") keys.add(`day\u0000${fact.value.slice(5)}`);
  }
  // 1 つの値だけを書いたとき（`12000`・`https://…`）も、その値そのものとして当てる。
  const value = squash(text);
  for (const kind of ["url", "code", "number"])
    keys.add(`${kind}\u0000${value.replaceAll(",", "")}`);
  keys.add(`code\u0000${value}`);
  return keys;
}

/**
 * 逐語で運んだかを確かめるための、本文の行の形。リンク・画像と添付の参照は外し
 * （付け替えで文字が変わるため。別に照合する）、見出しの `#` と空白の違いを除く。
 * 空になる行は数えない。
 *
 * @param {string} text
 * @returns {string[]}
 */
function linesOf(text) {
  return String(text ?? "")
    .split("\n")
    .map((line) =>
      squash(
        line
          .normalize("NFKC")
          .replace(LINK, "[[]]")
          .replace(LOCAL_REF, "./…")
          .replace(/^\s*#{1,6}\s+/, "")
      )
    )
    .filter((line) => line && !/^[-*+>|`~#\s[\]()…./]*$/.test(line));
}

module.exports = { factsOf, factIndex, dropKeys, linesOf, squash };
