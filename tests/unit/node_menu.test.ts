import { describe, expect, test } from "vitest";
import { nodeMenu, nodeMenuGroupsOf } from "../../src/features/tasks/utils/node_menu";

describe("node menu order", () => {
  test("lays groups out in the fixed order with one separator between them", () => {
    const items = nodeMenu({
      remove: [{ title: "アーカイブ" }],
      open: [{ title: "添付のフォルダを開く" }],
      mark: [],
      name: [{ title: "名前を変更" }],
    });
    expect(items.map((item) => item.title ?? "|")).toEqual([
      "名前を変更",
      "|",
      "添付のフォルダを開く",
      "|",
      "アーカイブ",
    ]);
  });

  test("an empty menu has no separators", () => {
    expect(nodeMenu({ mark: [], remove: [] })).toEqual([]);
  });

  test("knows every title used by the row, detail and map menus", () => {
    expect(
      nodeMenuGroupsOf([
        "名前を変更",
        "子ノードを追加",
        "3件 切り取り",
        "別の場所にコピー…",
        "中心にする",
        "この親から外す",
        "ナレッジの置き場所にする",
        "別のウィンドウで開く",
        "本文を Quill 形式に変換",
        "2件 完全に削除",
        "知らない操作",
      ])
    ).toEqual([
      "name",
      "add",
      "clipboard",
      "clipboard",
      "view",
      "place",
      "mark",
      "open",
      "format",
      "remove",
      "?",
    ]);
  });
});
