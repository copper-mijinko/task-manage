import { describe, expect, it } from "vitest";
import { buildOverview, type OverviewRecord } from "@features/overview/utils/overview";

const node = (
  id: string,
  parents: string[],
  extra: Partial<OverviewRecord> = {}
): OverviewRecord => ({
  id,
  name: id,
  parents: parents.map((parent, order) => ({ id: parent, order })),
  createdAt: "2026-11-01",
  ...extra,
});
const records = (...items: OverviewRecord[]) =>
  Object.fromEntries([node("root", []), ...items].map((item) => [item.id, item]));
const TODAY = "2026-11-30";

describe("buildOverview（俯瞰マップ）", () => {
  const map = records(
    node("p", ["root"]),
    node("a", ["p"], { status: "Completed" }),
    node("b", ["p"], { status: "In Progress", updatedAt: "2026-11-01T00:00:00+09:00" }),
    node("c", ["b"], { status: "Pending" }),
    node("d", ["b", "q"]),
    node("q", ["root"]),
    node("old", ["p"], { archived: true })
  );

  it("根の 1 段だけを開き、畳んだ枝に子の数と子孫の状態の内訳を出す", () => {
    const tree = buildOverview(map, "root", new Set(), TODAY)!;
    expect(tree.expanded).toBe(true);
    expect(tree.children.map((child) => [child.id, child.expanded, child.childCount])).toEqual([
      ["p", false, 2],
      ["q", false, 1],
    ]);
    const p = tree.children[0];
    // a・b・c・d（アーカイブ済みは数えない）。
    expect(p.descendantCount).toBe(4);
    expect(p.breakdown).toEqual({ done: 1, doing: 1, waiting: 1, rest: 1 });
  });

  it("開いた枝だけを広げ、止まっているものに日数、多親の 2 か所目は repeat", () => {
    const tree = buildOverview(map, "root", new Set(["p", "b", "q"]), TODAY)!;
    const b = tree.children[0].children.find((child) => child.id === "b")!;
    expect(b.staleDays).toBe(29);
    expect(b.children.map((child) => child.id)).toEqual(["c", "d"]);
    // d は b の下で先に出したので、q の下では中身を繰り返さない（子が無いノードはそのまま）。
    const dUnderQ = tree.children[1].children[0];
    expect(dUnderQ.id).toBe("d");
  });

  it("循環は印を付けて打ち切り、範囲（根）を変えられる", () => {
    const loop = records(node("x", ["root", "z"]), node("y", ["x"]), node("z", ["y"]));
    const tree = buildOverview(loop, "x", new Set(["y", "z"]), TODAY)!;
    const z = tree.children[0].children[0];
    expect(z.children[0]).toMatchObject({ id: "x", cycle: true, children: [] });
    expect(buildOverview(loop, "missing", new Set(), TODAY)).toBeNull();
  });

  it("子のあるノードが 2 か所目に出たら repeat にして中身を繰り返さない", () => {
    const shared = records(
      node("s", ["root"]),
      node("t", ["root"]),
      node("m", ["s", "t"]),
      node("leaf", ["m"])
    );
    const tree = buildOverview(shared, "root", new Set(["s", "t", "m"]), TODAY)!;
    expect(tree.children[0].children[0]).toMatchObject({ id: "m", expanded: true });
    expect(tree.children[1].children[0]).toMatchObject({ id: "m", repeat: true, children: [] });
  });
});
