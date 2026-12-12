import { describe, expect, it } from "vitest";
import {
  buildColumns,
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
