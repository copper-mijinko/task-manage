import { describe, expect, test } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import {
  boxPasteChanges,
  charWidth,
  displayWidth,
  offsetAtColumn,
} from "@features/memos/utils/box_editing";

/**
 * 本文エディタの矩形選択・矩形貼り付けの桁の計算（specification.md § 6.7）。
 * 列は見た目の幅で数える（半角 1・全角 2・タブは次の tabSize の倍数まで）。
 */

function apply(doc: Text, changes: { from: number; insert: string }[]): string {
  // エディタと同じく ChangeSet で当てる（同じ位置の挿入は並んだ順に入る）。
  return ChangeSet.of(changes, doc.length).apply(doc).toString();
}

describe("charWidth / displayWidth", () => {
  test("半角は 1、全角（かな・漢字・全角英数・ハングル）は 2", () => {
    expect(charWidth("a")).toBe(1);
    expect(charWidth("ｱ")).toBe(1);
    expect(charWidth("あ")).toBe(2);
    expect(charWidth("漢")).toBe(2);
    expect(charWidth("Ａ")).toBe(2);
    expect(charWidth("한")).toBe(2);
    expect(charWidth("𠮷")).toBe(2);
  });

  test("タブは次の tabSize の倍数まで進む", () => {
    expect(displayWidth("ab\tc", 4)).toBe(5);
    expect(displayWidth("\t", 4)).toBe(4);
    expect(displayWidth("あいう")).toBe(6);
    expect(displayWidth("aあ")).toBe(3);
  });
});

describe("offsetAtColumn", () => {
  test("桁に当たる文字の位置を返す", () => {
    expect(offsetAtColumn("abcd", 2)).toEqual({ offset: 2, width: 2 });
    expect(offsetAtColumn("あいう", 4)).toEqual({ offset: 2, width: 4 });
  });

  test("全角の途中なら文字を割らずに後ろへ寄せる", () => {
    expect(offsetAtColumn("あいう", 3)).toEqual({ offset: 2, width: 4 });
  });

  test("行が短ければ行末と行の幅を返す", () => {
    expect(offsetAtColumn("ab", 5)).toEqual({ offset: 2, width: 2 });
  });
});

describe("boxPasteChanges", () => {
  test("各行の同じ見た目の桁に 1 行ずつ差し込む（全角の行でも桁がそろう）", () => {
    const doc = Text.of(["abcd", "あいう", "xyz1"]);
    const changes = boxPasteChanges(doc, 1, 4, ["ab", "あ", "xy"]);
    expect(apply(doc, changes)).toBe("abcdab\nあいあう\nxyz1xy");
  });

  test("短い行は空白で埋めてから差し込む", () => {
    const doc = Text.of(["abcdef", "a", ""]);
    const changes = boxPasteChanges(doc, 1, 3, ["X", "Y", "Z"]);
    expect(apply(doc, changes)).toBe("abcXdef\na  Y\n   Z");
  });

  test("文書の最後を越えた分は行を足し、同じ桁まで空白で下げる", () => {
    const doc = Text.of(["end"]);
    const changes = boxPasteChanges(doc, 1, 3, ["ab", "あ", "xy"]);
    expect(apply(doc, changes)).toBe("endab\n   あ\n   xy");
  });

  test("途中の行から始められる", () => {
    const doc = Text.of(["0", "1", "2"]);
    const changes = boxPasteChanges(doc, 2, 1, ["a", "b"]);
    expect(apply(doc, changes)).toBe("0\n1a\n2b");
  });
});
