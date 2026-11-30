import { createRequire } from "module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { localDate, localTimestamp, normalizeTimestamp } = require("../../core/time.js");
const { executeGraphCommand, validateGraph } = require("../../core/workspace-graph-engine.js");
const { parseNodeFile, renderNodeFile } = require("../../core/store/node-file.js");

const base = () => ({
  schemaVersion: 1,
  workspaceId: "w",
  rootId: "r",
  revision: 0,
  nodes: { r: { id: "r", name: "R", parents: [], createdAt: "2026-01-01" } },
});

describe("作成・完了の日時の書き方（core/time.js）", () => {
  it("その場所の日付と、ずれ付きの日時を書く（UTC の日付にしない）", () => {
    const date = new Date(2026, 10, 29, 0, 30, 5); // その場所の 11/29 0:30
    expect(localDate(date)).toBe("2026-11-29");
    const stamp = localTimestamp(date);
    expect(stamp).toMatch(/^2026-11-29T00:30:05[+-]\d{2}:\d{2}$/);
    expect(new Date(stamp).getTime()).toBe(date.getTime());
  });

  it("日付だけ・ずれ付きの日時を読み、壊れた値は読まない", () => {
    expect(normalizeTimestamp("2026-08-24")).toBe("2026-08-24");
    expect(normalizeTimestamp("2026-08-24T10:42:05+09:00")).toBe("2026-08-24T10:42:05+09:00");
    expect(normalizeTimestamp("2026-08-24T01:42:05.123Z")).toBe("2026-08-24T01:42:05.123Z");
    expect(normalizeTimestamp("2026-02-30")).toBeUndefined();
    expect(normalizeTimestamp("2026-08-24T25:00+09:00")).toBeUndefined();
    expect(normalizeTimestamp("2026-08-24 10:00")).toBeUndefined();
    expect(normalizeTimestamp("きのう")).toBeUndefined();
  });
});

describe("エンジン: 作成・完了の日時を自動で記録する", () => {
  it("作成で日時を入れ、完了にしたら完了の日時、完了でなくなったら外す", () => {
    let result = executeGraphCommand(base(), {
      type: "create-node",
      parentId: "r",
      node: { name: "x" },
    });
    const id = result.selectedNodeIds[0];
    let graph = result.graph;
    expect(normalizeTimestamp(graph.nodes[id].createdAt)).toBe(graph.nodes[id].createdAt);
    expect(graph.nodes[id].createdAt).toContain("T");
    expect(graph.nodes[id]).not.toHaveProperty("completedAt");

    graph = executeGraphCommand(graph, {
      type: "update-node",
      nodeId: id,
      changes: { status: "Completed" },
    }).graph;
    const completedAt = graph.nodes[id].completedAt;
    expect(normalizeTimestamp(completedAt)).toBe(completedAt);
    // 完了のまま名前などを変えても、完了の日時は変わらない。
    graph = executeGraphCommand(graph, {
      type: "update-node",
      nodeId: id,
      changes: { status: "Completed", name: "y" },
    }).graph;
    expect(graph.nodes[id].completedAt).toBe(completedAt);
    graph = executeGraphCommand(graph, {
      type: "update-node",
      nodeId: id,
      changes: { status: "Open" },
    }).graph;
    expect(graph.nodes[id]).not.toHaveProperty("completedAt");
    // 完了で作ったものは、作った時点が完了の日時。
    result = executeGraphCommand(graph, {
      type: "create-node",
      parentId: "r",
      node: { name: "z", status: "Completed" },
    });
    expect(result.graph.nodes[result.selectedNodeIds[0]].completedAt).toBeTruthy();
    expect(() => validateGraph(result.graph)).not.toThrow();
  });

  it("完了の日時は直接は変えられない（自動で記録するもの）", () => {
    expect(() =>
      executeGraphCommand(base(), {
        type: "update-node",
        nodeId: "r",
        changes: { completedAt: "2026-01-01T00:00:00+09:00" },
      })
    ).toThrow("Structural fields");
  });

  it("壊れた日時のグラフは受け付けない", () => {
    const graph = base();
    graph.nodes.r.createdAt = "2026-13-01";
    expect(() => validateGraph(graph)).toThrow("Invalid node date");
  });
});

describe("ノードのファイル: created・completed", () => {
  const node = {
    id: "a",
    name: "A",
    parents: [{ id: "r", order: 0 }],
    status: "Completed",
    createdAt: "2026-11-29T10:42:05+09:00",
    completedAt: "2026-11-30T17:10:00+09:00",
    body: "",
    format: "markdown",
    tags: [],
  };

  it("日時のまま書いて読める", () => {
    const text = renderNodeFile(node);
    expect(text).toContain("created: 2026-11-29T10:42:05+09:00\n");
    expect(text).toContain("completed: 2026-11-30T17:10:00+09:00\n");
    const back = parseNodeFile(text).node;
    expect(back.createdAt).toBe(node.createdAt);
    expect(back.completedAt).toBe(node.completedAt);
  });

  it("完了でないノードには completed を書かない・読まない。以前の版の日付だけの作成日も読む", () => {
    expect(renderNodeFile({ ...node, status: "Open" })).not.toContain("completed:");
    const text =
      "---\nid: a\nname: A\nstatus: Open\ncreated: 2026-08-24\ncompleted: 2026-08-25T00:00:00+09:00\n---\n";
    const parsed = parseNodeFile(text).node;
    expect(parsed.createdAt).toBe("2026-08-24");
    expect(parsed).not.toHaveProperty("completedAt");
  });
});

describe("「今日に入れる」（today）", () => {
  it("エンジンで入れて外せ、ファイルに today: 日付で書いて読める", () => {
    let graph = executeGraphCommand(base(), {
      type: "update-node",
      nodeId: "r",
      changes: { today: "2026-11-30" },
    }).graph;
    expect(graph.nodes.r.today).toBe("2026-11-30");
    graph = executeGraphCommand(graph, {
      type: "update-node",
      nodeId: "r",
      changes: { today: null },
    }).graph;
    expect(graph.nodes.r).not.toHaveProperty("today");
    const bad = base();
    bad.nodes.r.today = "きょう";
    expect(() => validateGraph(bad)).toThrow("Invalid node date");

    const text = renderNodeFile({
      id: "a",
      name: "A",
      parents: [{ id: "r", order: 0 }],
      createdAt: "2026-11-29",
      today: "2026-11-30",
      body: "",
      format: "markdown",
      tags: [],
    });
    expect(text).toContain("today: 2026-11-30\n");
    expect(parseNodeFile(text).node.today).toBe("2026-11-30");
  });
});

describe("更新の日時（updated）", () => {
  it("変えたノードにだけ入れ、作ったばかりのノードには入れない。ファイルに書いて読める", () => {
    let result = executeGraphCommand(base(), {
      type: "create-node",
      parentId: "r",
      node: { name: "x" },
    });
    const id = result.selectedNodeIds[0];
    expect(result.graph.nodes[id]).not.toHaveProperty("updatedAt");
    expect(result.graph.nodes.r).not.toHaveProperty("updatedAt");
    result = executeGraphCommand(result.graph, {
      type: "update-node",
      nodeId: id,
      changes: { name: "y" },
    });
    const stamp = result.graph.nodes[id].updatedAt;
    expect(normalizeTimestamp(stamp)).toBe(stamp);
    // 位置だけの変更（グラフビューの座標）はノードを変えない。
    const moved = executeGraphCommand(result.graph, {
      type: "set-position",
      nodeId: id,
      x: 1,
      y: 2,
    });
    expect(moved.graph.nodes[id]).toBe(result.graph.nodes[id]);
    expect(() => validateGraph(result.graph)).not.toThrow();

    const text = renderNodeFile({
      id: "a",
      name: "A",
      parents: [{ id: "r", order: 0 }],
      createdAt: "2026-11-29",
      updatedAt: "2026-11-30T10:00:00+09:00",
      body: "",
      format: "markdown",
      tags: [],
    });
    expect(text).toContain("updated: 2026-11-30T10:00:00+09:00\n");
    expect(parseNodeFile(text).node.updatedAt).toBe("2026-11-30T10:00:00+09:00");
  });
});
