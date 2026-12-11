import { describe, expect, test } from "vitest";
import {
  evaluateFilter,
  filterMatchStates,
  filterTree,
  hasActiveFilter,
} from "@features/tasks/utils/tree_control";
import type { TreeData } from "@features/tasks/utils/tree_control";

/**
 * 一覧とマップが同じ条件で当たりを見る（evaluateFilter）。一覧の「薄くする」は木を消さずに
 * 行ごとの当たり方を返す（filterMatchStates）。残す行の決め方は filterTree と同じ。
 *
 * root ─┬ work(進行中) ─┬ spec(完了)
 *       │               └ build(未着手, 期限 12/10)
 *       └ home ── shop(完了)
 */
function node(id: string, name: string, status = "", children: TreeData[] = [], due?: string) {
  return {
    id,
    data: { name, status, "due date": due, tags: [], attachments: [] },
    children,
  } as unknown as TreeData;
}
const tree = node("root", "Root", "", [
  node("work", "Work", "In Progress", [
    node("spec", "Spec", "Completed"),
    node("build", "Build", "Open", [], "2026-12-10"),
  ]),
  node("home", "Home", "", [node("shop", "Shop", "Completed")]),
]);

describe("hasActiveFilter", () => {
  test("印だけのキー（本文も探す）は条件に数えない", () => {
    expect(hasActiveFilter({})).toBe(false);
    expect(hasActiveFilter({ search_memo: ["1"] })).toBe(false);
    expect(hasActiveFilter({ status: [] })).toBe(false);
    expect(hasActiveFilter({ status: ["Completed"] })).toBe(true);
  });
});

describe("evaluateFilter", () => {
  test("条件をすべて満たすかを見る（ステータスと期限日）", () => {
    const build = tree.children[0].children[1];
    expect(evaluateFilter(build.data, build.id, { status: ["Open"] }).all).toBe(true);
    expect(
      evaluateFilter(build.data, build.id, {
        status: ["Open"],
        "due date": ["2026-12-01", "2026-12-31"],
      }).all
    ).toBe(true);
    expect(evaluateFilter(build.data, build.id, { status: ["Completed"] }).all).toBe(false);
  });

  test("文字は、祖先の名前を渡したときだけ祖先にも当たる（マップは渡さない）", () => {
    const spec = tree.children[0].children[0];
    expect(evaluateFilter(spec.data, spec.id, { full_text: ["work"] }).all).toBe(false);
    expect(evaluateFilter(spec.data, spec.id, { full_text: ["work"] }, ["Root", "Work"]).all).toBe(
      true
    );
  });

  test("名前・文字で合ったときは inherit（一覧は子孫を残す）", () => {
    const work = tree.children[0];
    expect(evaluateFilter(work.data, work.id, { full_text: ["work"] }).inherit).toBe(true);
    expect(evaluateFilter(work.data, work.id, { status: ["In Progress"] }).inherit).toBe(false);
  });
});

describe("filterMatchStates", () => {
  test("合う行は match、合う行への道は path、合わない行は載らない", () => {
    const states = filterMatchStates(tree, { status: ["Completed"] });
    expect(states.get("spec")).toBe("match");
    expect(states.get("shop")).toBe("match");
    expect(states.get("work")).toBe("path");
    expect(states.get("home")).toBe("path");
    expect(states.get("root")).toBe("path");
    expect(states.has("build")).toBe(false);
  });

  test("隠すとき（filterTree）に残る行と、薄くするときに合う・道になる行は同じ", () => {
    const filter = { status: ["Completed"] };
    const kept: string[] = [];
    const walk = (item: TreeData | null | undefined) => {
      if (!item) return;
      kept.push(item.id);
      item.children.forEach(walk);
    };
    walk(filterTree(tree, filter));
    expect([...filterMatchStates(tree, filter).keys()].sort()).toEqual(kept.sort());
  });

  test("名前・文字で合った行の子孫は合う扱い。残す行（keepIds）も合う扱い", () => {
    const states = filterMatchStates(tree, { full_text: ["work"] }, new Set(["shop"]));
    expect(states.get("work")).toBe("match");
    expect(states.get("spec")).toBe("match");
    expect(states.get("build")).toBe("match");
    expect(states.get("shop")).toBe("match");
    expect(states.get("home")).toBe("path");
  });

  test("絞っていなければ空", () => {
    expect(filterMatchStates(tree, {}).size).toBe(0);
  });
});
