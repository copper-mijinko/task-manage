import { beforeEach, describe, expect, it } from "vitest";
import { bodySearchText, clearBodySearchText } from "@features/search/utils/search_text";

describe("探すための本文の文字（一覧の絞り込み・探す・マップで共有）", () => {
  beforeEach(() => clearBodySearchText());

  it("本文が同じあいだは前に作ったものを使い、変わったら作り直す", () => {
    const first = bodySearchText("a", "# Title\n\nHello World");
    expect(first.lower).toContain("hello world");
    expect(bodySearchText("a", "# Title\n\nHello World")).toBe(first);
    const changed = bodySearchText("a", "Bye");
    expect(changed).not.toBe(first);
    expect(changed.lower).toBe("bye");
  });

  it("本文が無ければ空、id が無ければ覚えない", () => {
    expect(bodySearchText("b", undefined)).toEqual({ raw: "", lower: "" });
    expect(bodySearchText(undefined, "X")).not.toBe(bodySearchText(undefined, "X"));
  });
});
