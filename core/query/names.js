/**
 * 名前の経路（`親/名前`）の書き方。
 *
 * 経路は名前を `/` でつなぐ。名前そのものに含まれる `/` は `\/`、`\` は `\\` と書く
 * （`営業/12\/10 定例の議事録` は「営業」の下の「12/10 定例の議事録」）。
 * CLI のノードの指定・出力の `path`・本文のリンク `[[…]]` で同じ書き方を使う。
 * 画面（`src/features/memos/utils/memo_links.ts`）にも同じものがある。変えるときは両方を変える。
 */

/** 名前を経路に書く形にする（`/` → `\/`、`\` → `\\`）。 */
function escapeName(name) {
  return String(name ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\//g, "\\/");
}

/** 名前の列を経路の文字にする。 */
function joinPath(names) {
  return names.map(escapeName).join("/");
}

/**
 * 経路の文字を名前の列にする。`\/` と `\\` は名前の中の文字。それ以外の `\` はそのまま。
 * 各名前の前後の空白は詰める。
 */
function splitPath(text) {
  const names = [];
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

module.exports = { escapeName, joinPath, splitPath };
