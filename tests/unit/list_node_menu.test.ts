import { describe, expect, it } from "vitest";
import { listNodeMenu, type ListNodeMenuContext } from "@features/tasks/utils/list_node_menu";
import { nodeMenuGroupsOf } from "@features/tasks/utils/node_menu";

const base: ListNodeMenuContext = {
  id: "a",
  archived: false,
  protectedNode: false,
  selectedIds: new Set(["a"]),
  isToday: false,
  knowledgeId: "kn",
  inKnowledge: false,
  parentCount: 1,
  hasClipboard: false,
};
const titles = (items: Record<string, unknown>[]) =>
  items.filter((item) => item.type !== "separator").map((item) => String(item.title));

describe("listNodeMenu", () => {
  it("lists the same operations in the shared group order", () => {
    const items = titles(listNodeMenu(base));
    expect(items).toEqual([
      "名前を変更",
      "下にノードを追加",
      "子ノードを追加",
      "切り取り",
      "コピー",
      "子ノードとして貼り付け",
      "移動…",
      "今日に入れる",
      "ナレッジにも置く",
      "別のウィンドウで開く",
      "添付のフォルダを開く",
      "変更の履歴",
      "アーカイブ",
      "完全に削除",
    ]);
    expect(nodeMenuGroupsOf(items)).not.toContain("?");
  });

  it("adds a view's own items (the map's 中心にする) in the view group", () => {
    const items = titles(
      listNodeMenu({ ...base, view: [{ title: "中心にする", action: "center" }] })
    );
    expect(items.indexOf("中心にする")).toBe(items.indexOf("子ノードとして貼り付け") + 1);
  });

  it("counts a multi-selection and offers detach only for one node with several parents", () => {
    const multi = titles(
      listNodeMenu({ ...base, selectedIds: new Set(["a", "b"]), parentCount: 2 })
    );
    expect(multi).toContain("2件 コピー");
    expect(multi).not.toContain("この親から外す");
    expect(titles(listNodeMenu({ ...base, parentCount: 2 }))).toContain("この親から外す");
  });

  it("offers restore for archived nodes and nothing destructive for protected ones", () => {
    expect(titles(listNodeMenu({ ...base, archived: true }))).toContain("復元");
    const locked = titles(listNodeMenu({ ...base, protectedNode: true }));
    expect(locked).not.toContain("アーカイブ");
    expect(locked).not.toContain("移動…");
  });
});
