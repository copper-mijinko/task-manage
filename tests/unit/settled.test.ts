import { describe, expect, test } from "vitest";
import { stripSettledNodes, type TreeData } from "@features/tasks/utils/tree_control";

/**
 * 終わったノード（完了・キャンセル）を既定で隠す規則（specification.md § 6.2）。
 */
function node(id: string, status: string, children: TreeData[] = []): TreeData {
  return {
    id,
    data: {
      name: id,
      status: status as TreeData["data"]["status"],
      "start date": undefined,
      "due date": undefined,
    } as TreeData["data"],
    children,
  };
}

const ids = (tree: TreeData): string[] => [tree.id, ...tree.children.flatMap(ids)];

describe("stripSettledNodes", () => {
  test("完了とキャンセルの葉を隠し、その数を返す", () => {
    const tree = node("root", "", [
      node("open", "Open"),
      node("done", "Completed"),
      node("canceled", "Canceled"),
      node("progress", "In Progress"),
    ]);
    const { tree: shown, hiddenIds } = stripSettledNodes(tree);
    expect(ids(shown)).toEqual(["root", "open", "progress"]);
    expect([...hiddenIds].sort()).toEqual(["canceled", "done"]);
  });

  test("ステータスなし（ナレッジやメモ）は隠さない", () => {
    const tree = node("root", "", [node("note", ""), node("legacy", "Undefined")]);
    expect(ids(stripSettledNodes(tree).tree)).toEqual(["root", "note", "legacy"]);
  });

  test("終わっていない子孫を持つ完了の親は、経路として残す", () => {
    const tree = node("root", "", [
      node("doneParent", "Completed", [node("openChild", "Open"), node("doneChild", "Completed")]),
    ]);
    const { tree: shown, hiddenIds } = stripSettledNodes(tree);
    expect(ids(shown)).toEqual(["root", "doneParent", "openChild"]);
    expect([...hiddenIds]).toEqual(["doneChild"]);
  });

  test("子孫がすべて終わっていれば、親ごと隠す", () => {
    const tree = node("root", "", [node("doneParent", "Completed", [node("c", "Canceled")])]);
    const { tree: shown, hiddenIds } = stripSettledNodes(tree);
    expect(ids(shown)).toEqual(["root"]);
    expect(hiddenIds.size).toBe(2);
  });

  test("keep に入れたノードは、終わっていても残す（完了にした直後）", () => {
    const tree = node("root", "", [node("justDone", "Completed"), node("done", "Completed")]);
    const { tree: shown, hiddenIds } = stripSettledNodes(tree, new Set(["justDone"]));
    expect(ids(shown)).toEqual(["root", "justDone"]);
    expect([...hiddenIds]).toEqual(["done"]);
  });

  test("根は隠さない", () => {
    expect(ids(stripSettledNodes(node("root", "Completed")).tree)).toEqual(["root"]);
  });

  test("多親ノードは、どこかに出ていれば隠した数に入れない", () => {
    // shared は a の下では完了の葉として隠れるが、b の下では未完了の子への経路として残る。
    const shared = (children: TreeData[]) => node("shared", "Completed", children);
    const tree = node("root", "", [
      node("a", "Open", [shared([])]),
      node("b", "Open", [shared([node("child", "Open")])]),
    ]);
    const { tree: shown, hiddenIds } = stripSettledNodes(tree);
    expect(ids(shown)).toEqual(["root", "a", "b", "shared", "child"]);
    expect(hiddenIds.size).toBe(0);
  });

  test("元のツリーは変更しない", () => {
    const tree = node("root", "", [node("done", "Completed")]);
    stripSettledNodes(tree);
    expect(ids(tree)).toEqual(["root", "done"]);
  });
});
