import { createRequire } from "module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { statsOf } = require("../../core/query/index.js");

const node = (id, parents, extra = {}) => ({
  id,
  name: id,
  parents: parents.map((parent, order) =>
    typeof parent === "string" ? { id: parent, order } : parent
  ),
  createdAt: "2026-11-01",
  tags: [],
  ...extra,
});

function graph(...nodes) {
  return {
    rootId: "root",
    inboxId: "inbox",
    nodes: Object.fromEntries([node("root", []), ...nodes].map((item) => [item.id, item])),
  };
}

describe("statsOf（ワークスペースの形の数）", () => {
  it("件数・状態・多親・子・深さ・タグ・日付を数え、名前は出さない", () => {
    const stats = statsOf(
      graph(
        node("inbox", ["root"]),
        node("p", ["root"]),
        node("a", ["p"], { status: "Open", dueDate: "2026-11-01", tags: ["x"] }),
        node("b", ["p", "inbox"], {
          status: "In Progress",
          updatedAt: "2026-01-01T00:00:00+09:00",
        }),
        node("c", ["a"], { status: "Completed", today: "2026-11-30", tags: ["x", "y"] }),
        node("old", ["p"], { archived: true })
      ),
      "2026-11-30"
    );
    expect(stats).toMatchObject({
      nodes: 5,
      archived: 1,
      rootChildren: 2,
      inbox: 1,
      status: { none: 2, Open: 1, "In Progress": 1, Completed: 1 },
      parents: { multiParent: 1, multiParentRatio: 20, maxParents: 2 },
      children: { nodesWithChildren: 3, leaves: 2, maxChildren: 2 },
      depth: { max: 3, histogram: { 1: 2, 2: 2, 3: 1 } },
      unreachable: 0,
      inCycle: 0,
      tags: { distinct: 2, nodesWithTags: 2 },
      dates: { withDue: 1, overdue: 1, today: 1, stale: 1 },
    });
    expect(JSON.stringify(stats)).not.toMatch(/"(a|b|c|p)"/);
  });

  it("循環に入っているノードと、ルートから辿れないノードを数える", () => {
    const stats = statsOf(
      graph(node("x", ["root", "z"]), node("y", ["x"]), node("z", ["y"]), node("lost", ["gone"])),
      "2026-11-30"
    );
    expect(stats.inCycle).toBe(3);
    expect(stats.unreachable).toBe(1);
  });
});
