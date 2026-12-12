import { describe, expect, it } from "vitest";
import {
  buildColumns,
  collectMatches,
  columnScrollLeft,
  columnLayout,
  parentPathOf,
  resolvePath,
  type ColumnTreeNode,
} from "@features/overview/utils/columns";

const node = (id: string, children: ColumnTreeNode[] = [], extra = {}): ColumnTreeNode => ({
  id,
  data: { name: id },
  children,
  ...extra,
});

// root
//   a
//     a1
//       a1x
//     a2
//   b
//   loop (循環で打ち切り。子は持たない扱い)
const tree = node("root", [
  node("a", [node("a1", [node("a1x")]), node("a2")]),
  node("b"),
  node("loop", [node("a")], { cycleReference: true }),
]);

describe("resolvePath", () => {
  it("follows the path as far as the tree goes", () => {
    expect(resolvePath(tree, "root/a/a1").path).toBe("root/a/a1");
    expect(resolvePath(tree, "root/a/gone/a1x").path).toBe("root/a");
  });

  it("falls back to the root for another root or an empty path", () => {
    expect(resolvePath(tree, "other/a").path).toBe("root");
    expect(resolvePath(tree, "").path).toBe("root");
    expect(resolvePath(null, "root").path).toBe("");
  });

  it("does not walk into a cycle reference", () => {
    expect(resolvePath(tree, "root/loop/a").path).toBe("root/loop");
  });
});

describe("buildColumns", () => {
  it("shows only the root's children when the root is selected", () => {
    const columns = buildColumns(tree, "root");
    expect(columns).toHaveLength(1);
    expect(columns[0].items.map((item) => item.path)).toEqual(["root/a", "root/b", "root/loop"]);
    expect(columns[0].trailPath).toBeNull();
  });

  it("opens a column for every selected node that has children", () => {
    const columns = buildColumns(tree, "root/a/a1");
    expect(columns.map((column) => column.parentPath)).toEqual(["root", "root/a", "root/a/a1"]);
    expect(columns.map((column) => column.trailPath)).toEqual(["root/a", "root/a/a1", null]);
    expect(columns[2].items.map((item) => item.path)).toEqual(["root/a/a1/a1x"]);
  });

  it("stops at a node without children (like a file in Finder)", () => {
    const columns = buildColumns(tree, "root/a/a2");
    expect(columns).toHaveLength(2);
    expect(columns[1].trailPath).toBe("root/a/a2");
  });

  it("marks which items open a column, and never opens a cycle reference", () => {
    const [first] = buildColumns(tree, "root/loop");
    expect(first.items.map((item) => item.opens)).toEqual([true, false, false]);
    expect(buildColumns(tree, "root/loop")).toHaveLength(1);
  });
});

describe("parentPathOf", () => {
  it("drops the last id", () => {
    expect(parentPathOf("root/a/a1")).toBe("root/a");
    expect(parentPathOf("root")).toBeNull();
  });
});

describe("columnScrollLeft", () => {
  // 幅 220 の列が 4 本、見える幅は 500（2 本と少し）。
  const columns = [0, 220, 440, 660].map((start) => ({ start, end: start + 220 }));

  it("scrolls to a column start so no column is cut in half", () => {
    // 3 本目を操作中で、4 本目に中身が開いた: 3 本目の始まりへ（880 - 500 = 380 は途中なので 440）。
    expect(columnScrollLeft(columns, 2, 0, 500)).toBe(440);
  });

  it("keeps the active column and the next one both visible when they fit", () => {
    expect(columnScrollLeft(columns, 1, 0, 500)).toBe(220);
    expect(columnScrollLeft(columns.slice(0, 2), 0, 0, 500)).toBeNull();
  });

  it("does not move when the columns already show from a column start", () => {
    expect(columnScrollLeft(columns, 2, 440, 500)).toBeNull();
  });

  it("realigns a scroll that stopped in the middle of a column", () => {
    expect(columnScrollLeft(columns, 2, 455, 500)).toBe(440);
  });

  it("goes back left when the active column is left of the view", () => {
    expect(columnScrollLeft(columns, 0, 440, 500)).toBe(0);
  });
});

describe("columnLayout", () => {
  it("opens every column while there are three or fewer", () => {
    expect(columnLayout([220, 220], 1, 800)).toEqual({
      firstShown: 0,
      merged: 0,
      widths: [220, 220],
    });
    expect(columnLayout([220, 220, 220], 1, 800)).toEqual({
      firstShown: 0,
      merged: 0,
      widths: [220, 220, 220],
    });
  });

  it("collapses the columns left of the three it shows", () => {
    // 5 本、操作中は 4 本目（中身は 5 本目）: 3〜5 本目を開き、1・2 本目を帯にする。
    expect(columnLayout([220, 220, 220, 220, 220], 3, 800)).toEqual({
      firstShown: 2,
      merged: 0,
      widths: [28, 28, 220, 220, 220],
    });
  });

  it("ends at the active column when it opened nothing", () => {
    expect(columnLayout([220, 220, 220, 220], 3, 800)).toEqual({
      firstShown: 1,
      merged: 0,
      widths: [28, 220, 220, 220],
    });
  });

  it("shrinks the open columns evenly to fit the pane, down to the minimum", () => {
    // 帯 28 を引いた 472 を 3 本で分ける。
    expect(columnLayout([220, 220, 220, 220], 2, 500).widths).toEqual([28, 157, 157, 157]);
    expect(columnLayout([220, 220, 220, 220], 2, 300).widths).toEqual([28, 120, 120, 120]);
  });

  it("merges the oldest strips into one when they do not all fit", () => {
    // 12 本、操作中は 11 本目: 帯にするのは 9 本。ペイン 500 で開いた列を 120 残すと帯は 5 本まで
    // → 古い 5 本を 1 本の「…」の帯にまとめ（4 本目の位置）、残り 4 本と並べる。
    const layout = columnLayout(Array(12).fill(220), 10, 500);
    expect(layout.firstShown).toBe(9);
    expect(layout.merged).toBe(5);
    expect(layout.widths).toEqual([0, 0, 0, 0, 28, 28, 28, 28, 28, 120, 120, 120]);
  });

  it("keeps widths as they are before the pane is measured", () => {
    expect(columnLayout([220, 220, 220, 220], 2, 0).widths).toEqual([28, 220, 220, 220]);
  });
});

describe("collectMatches", () => {
  const tree = node("root", [
    node("a", [node("a1"), node("x")]),
    node("b", [node("x", [node("x1")]), node("loop", [], { cycleReference: true })]),
  ]);

  it("lists the nodes that match in tree order, with where they sit", () => {
    const matches = collectMatches(tree, (item) => item.id.startsWith("a"));
    expect(matches.map((match) => match.path)).toEqual(["root/a", "root/a/a1"]);
    expect(matches[1].ancestors.map((item) => item.id)).toEqual(["a"]);
  });

  it("keeps only the first place of a node shown under two parents", () => {
    const matches = collectMatches(tree, (item) => item.id === "x");
    expect(matches.map((match) => match.path)).toEqual(["root/a/x"]);
  });

  it("does not count the root and does not walk past a cycle", () => {
    const seen: string[] = [];
    collectMatches(tree, (item) => {
      seen.push(item.id);
      return false;
    });
    expect(seen).not.toContain("root");
    expect(seen).toContain("loop");
    expect(collectMatches(null, () => true)).toEqual([]);
  });
});
