import { describe, expect, it } from "vitest";
import {
  HELP_SECTIONS,
  briefItems,
  helpItem,
  helpSection,
  shortcutGroups,
} from "@features/help/content";

describe("ヘルプの中身", () => {
  it("章の id は重ならず、どの項目にも操作と説明がある", () => {
    const ids = HELP_SECTIONS.map((section) => section.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const section of HELP_SECTIONS)
      for (const group of section.groups)
        for (const item of group.items) {
          expect(item.keys?.length || item.how).toBeTruthy();
          expect(item.does).toBeTruthy();
        }
  });

  it("「?」を置くペインには要点がある", () => {
    for (const id of ["map", "daily", "capture"] as const)
      expect(briefItems(id).length).toBeGreaterThan(0);
    expect(() => helpSection("missing" as never)).toThrow();
  });

  it("ボタンの横の「?」が出す項目は、章の中で key が重ならない", () => {
    for (const section of HELP_SECTIONS) {
      const keys = section.groups.flatMap((g) => g.items.flatMap((i) => (i.key ? [i.key] : [])));
      expect(new Set(keys).size).toBe(keys.length);
    }
    for (const key of ["list", "add", "convert", "reload"])
      expect(helpItem("workspace", key).does).toBeTruthy();
    expect(() => helpItem("workspace", "missing")).toThrow();
  });

  it("ショートカットキーの章は、各章のキーのある項目だけを集める（CLI は入れない）", () => {
    const groups = shortcutGroups();
    expect(groups.map((group) => group.title)).not.toContain("CLI（tm）");
    expect(groups.every((group) => group.items.every((item) => item.keys?.length))).toBe(true);
    const all = groups.flatMap((group) =>
      group.items.map((item) => item.keys!.map((k) => k.join("+")))
    );
    // 以前の設定の一覧にあったキーが残っている。
    for (const key of [
      "Ctrl+K",
      "Ctrl+N",
      "Ctrl+F",
      "F2",
      "Ctrl+Enter",
      "Ctrl+;",
      "Alt+←",
      "Ctrl+0",
      "F1",
    ])
      expect(all.flat()).toContain(key);
  });
});
