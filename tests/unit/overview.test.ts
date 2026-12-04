import { describe, expect, it } from "vitest";
import {
  buildOverview,
  expandLevel,
  isAncestor,
  visibleCount,
  type OverviewRecord,
} from "@features/overview/utils/overview";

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

  it("開いた枝だけを広げ、止まっているものに日数、多親の 2 か所目は印（置いた場所を指す）", () => {
    const tree = buildOverview(map, "root", new Set(["p", "b", "q"]), TODAY)!;
    const b = tree.children[0].children.find((child) => child.id === "b")!;
    expect(b.staleDays).toBe(29);
    expect(b.children.map((child) => child.id)).toEqual(["c", "d"]);
    // d は b の下に置いたので、q の下は印にして、置いた場所（p の下の b の下）を指す。
    const dUnderQ = tree.children[1].children[0];
    expect(dUnderQ).toMatchObject({ id: "d", key: "1/0", repeat: true, targetKey: "0/1/1" });
    expect(b.children[1]).toMatchObject({ key: "0/1/1", parentCount: 2 });
  });

  it("循環は印を付けて打ち切り、範囲（根）を変えられる", () => {
    const loop = records(node("x", ["root", "z"]), node("y", ["x"]), node("z", ["y"]));
    const tree = buildOverview(loop, "x", new Set(["y", "z"]), TODAY)!;
    const z = tree.children[0].children[0];
    // 循環は、戻り先の祖先（中心）を指す印。
    expect(z.children[0]).toMatchObject({
      id: "x",
      cycle: true,
      targetKey: "root",
      children: [],
    });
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

  it("枝ごとに出す子の数を絞り、残りの数を出す。絞りはノードごとに増やせる", () => {
    const many = records(
      node("big", ["root"]),
      ...Array.from({ length: 30 }, (_, i) => node(`k${i}`, ["big"]))
    );
    const tree = buildOverview(many, "root", new Set(["big"]), TODAY)!;
    expect(tree.children[0].children).toHaveLength(12);
    expect(tree.children[0].hiddenCount).toBe(18);
    const more = buildOverview(many, "root", new Set(["big"]), TODAY, {
      limits: new Map([["big", 24]]),
    })!;
    expect(more.children[0].hiddenCount).toBe(6);
    // 中心の子は既定で 24 件まで。
    expect(buildOverview(many, "big", new Set(), TODAY)!.hiddenCount).toBe(6);
  });

  it("開ける深さを超えた枝は開かず deep にする（中心を移して見る）", () => {
    const deep = records(
      node("l1", ["root"]),
      node("l2", ["l1"]),
      node("l3", ["l2"]),
      node("l4", ["l3"])
    );
    const tree = buildOverview(deep, "root", new Set(["l1", "l2", "l3"]), TODAY)!;
    const l3 = tree.children[0].children[0].children[0];
    expect(l3).toMatchObject({ id: "l3", depth: 3, deep: true, expanded: false });
    // l3 を中心にすれば、その先が見える。
    expect(buildOverview(deep, "l3", new Set(), TODAY)!.children[0].id).toBe("l4");
  });

  it("1 段開くは、見えるノードが上限を超えそうなら途中で止める", () => {
    const wide = records(
      ...Array.from({ length: 10 }, (_, i) => node(`p${i}`, ["root"])),
      ...Array.from({ length: 100 }, (_, i) => node(`c${i}`, [`p${i % 10}`]))
    );
    const tree = buildOverview(wide, "root", new Set(), TODAY)!;
    expect(visibleCount(tree)).toBe(11);
    const all = expandLevel(tree, new Set());
    expect(all).toMatchObject({ stopped: false, added: 10 });
    const limited = expandLevel(tree, new Set(), { budget: 40 });
    // 11 + 10 件ずつ: 2 つ開くと 31、3 つ目で 41 になるので止める。
    expect(limited).toMatchObject({ stopped: true, added: 2 });
    // もう開ける枝が無ければ、何も足さない。
    const opened = buildOverview(wide, "root", all.expanded, TODAY)!;
    expect(expandLevel(opened, all.expanded)).toMatchObject({ stopped: false, added: 0 });
  });

  it("状態で絞ると、一致するものと、一致に至る道だけを残す（道は薄く）", () => {
    const tree = buildOverview(map, "root", new Set(["p", "b", "q"]), TODAY, {
      statuses: new Set(["waiting"]),
    })!;
    // q の下には保留が無いので、q ごと出さない。
    expect(tree.children.map((child) => child.id)).toEqual(["p"]);
    expect(tree.matchCount).toBe(1);
    const p = tree.children[0];
    // p の下で保留に至るのは b だけ（a は完了で、その下も無い）。
    expect(p).toMatchObject({ matched: false, matchCount: 1, childCount: 1 });
    const b = p.children[0];
    expect(b).toMatchObject({ id: "b", matched: false });
    expect(b.children.map((child) => [child.id, child.matched])).toEqual([["c", true]]);
    // 4 つとも選ぶ・何も選ばないのは、絞らないのと同じ。
    const all = buildOverview(map, "root", new Set(), TODAY, {
      statuses: new Set(["done", "doing", "waiting", "rest"]),
    })!;
    expect(all.children).toHaveLength(2);
    expect(all.matchCount).toBeUndefined();
  });

  it("prune: false なら一致の無い枝も消さずに出す（薄くするのは画面の側）", () => {
    const tree = buildOverview(map, "root", new Set(["p", "q"]), TODAY, {
      statuses: new Set(["waiting"]),
      prune: false,
    })!;
    expect(tree.children.map((child) => [child.id, child.matched, child.matchCount])).toEqual([
      ["p", false, 1],
      ["q", false, 0],
    ]);
    expect(tree.children[0].children.map((child) => child.id)).toEqual(["a", "b"]);
  });

  it("isAncestor: 親をたどって祖先か調べる（線をつなぐと輪になるかの判断）", () => {
    expect(isAncestor(map, "p", "c")).toBe(true);
    expect(isAncestor(map, "q", "d")).toBe(true);
    expect(isAncestor(map, "c", "p")).toBe(false);
    expect(isAncestor(map, "a", "a")).toBe(true);
    const loop = records(node("x", ["root", "z"]), node("y", ["x"]), node("z", ["y"]));
    expect(isAncestor(loop, "y", "x")).toBe(true);
    expect(isAncestor(loop, "missing", "x")).toBe(false);
  });

  it("hideSettled は終わったものを出さない（子孫に終わっていないものがあれば道として残す）", () => {
    const done = records(
      node("p", ["root"]),
      node("x", ["p"], { status: "Completed" }),
      node("y", ["p"], { status: "Completed" }),
      node("y1", ["y"], { status: "Open" })
    );
    const tree = buildOverview(done, "root", new Set(["p", "y"]), TODAY, { hideSettled: true })!;
    const p = tree.children[0];
    expect(p.children.map((child) => child.id)).toEqual(["y"]);
    expect(p.children[0].children.map((child) => child.id)).toEqual(["y1"]);
  });

  it("pinned のノードは、子の数の上限・絞り込み・終わったものを隠す設定に関わらず出す", () => {
    const many = records(
      node("p", ["root"]),
      ...Array.from({ length: 5 }, (_, i) => node(`k${i}`, ["p"])),
      node("fresh", ["p"], { status: "Completed" })
    );
    const options = {
      childLimit: 2,
      hideSettled: true,
      predicate: (id: string) => id === "k0",
    };
    const plain = buildOverview(many, "root", new Set(["p"]), TODAY, options)!;
    expect(plain.children[0].children.map((child) => child.id)).toEqual(["k0"]);
    const pinned = buildOverview(many, "root", new Set(["p"]), TODAY, {
      ...options,
      pinned: new Set(["fresh"]),
    })!;
    expect(pinned.children[0].children.map((child) => child.id).sort()).toEqual(["fresh", "k0"]);
  });

  it("predicate で、状態・文字など任意の条件で絞る", () => {
    const tree = buildOverview(map, "root", new Set(["p"]), TODAY, {
      predicate: (id) => id === "c",
    })!;
    expect(tree.matchCount).toBe(1);
    expect(tree.children.map((child) => child.id)).toEqual(["p"]);
  });
});
