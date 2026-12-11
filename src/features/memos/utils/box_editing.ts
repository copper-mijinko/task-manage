// 矩形（箱）の選択と貼り付けの計算。秀丸などと同じく、列は「見た目の幅」で数える
// （全角の文字は 2 桁、半角は 1 桁、タブは次の tabSize の倍数まで）。等幅の書体で
// 全角が半角 2 つ分の幅なら、この桁数が画面の位置とそろう。

import type { Text } from "@codemirror/state";

const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;

/** 1 文字の見た目の幅（半角 1・全角 2）。サロゲートペアの漢字なども 2。 */
export function charWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x20000 && code <= 0x3fffd) return 2;
  return WIDE.test(char) ? 2 : 1;
}

/** 行の先頭から text の終わりまでの見た目の桁数。 */
export function displayWidth(text: string, tabSize = 4): number {
  let width = 0;
  for (const char of text) {
    width = char === "\t" ? width + tabSize - (width % tabSize) : width + charWidth(char);
  }
  return width;
}

/**
 * 行の中で、見た目の桁 column が始まる位置（文字の位置）と、そこまでの実際の桁。
 * 全角の途中に当たるときは、その文字の後ろにする（文字を割らない）。行が短ければ
 * 行末の位置と、行の幅を返す（足りない分は呼ぶ側が空白で埋める）。
 */
export function offsetAtColumn(
  text: string,
  column: number,
  tabSize = 4
): { offset: number; width: number } {
  let width = 0;
  let offset = 0;
  for (const char of text) {
    if (width >= column) break;
    width = char === "\t" ? width + tabSize - (width % tabSize) : width + charWidth(char);
    offset += char.length;
  }
  return { offset, width };
}

export interface BoxChange {
  from: number;
  insert: string;
}

/**
 * 矩形の貼り付け: 文字列の各行を、startLine 行目から 1 行ずつ、同じ見た目の桁 column に
 * 差し込む。行が短ければ空白で埋め、文書の最後を越えたら行を足す。返すのは文書に
 * 当てる変更で、位置はどれも元の文書の位置。
 */
export function boxPasteChanges(
  doc: Text,
  startLine: number,
  column: number,
  pieces: string[],
  tabSize = 4
): BoxChange[] {
  const changes: BoxChange[] = [];
  let appended = "";
  pieces.forEach((piece, index) => {
    const number = startLine + index;
    if (number <= doc.lines) {
      const line = doc.line(number);
      const { offset, width } = offsetAtColumn(line.text, column, tabSize);
      const pad = width < column ? " ".repeat(column - width) : "";
      changes.push({ from: line.from + offset, insert: pad + piece });
    } else {
      appended += `\n${" ".repeat(column)}${piece}`;
    }
  });
  if (appended) changes.push({ from: doc.length, insert: appended });
  return changes;
}
