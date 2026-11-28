import graphEngine from "../../core/workspace-graph-engine.js";

const { executeGraphCommand, reachableFromRoot, validateGraph } = graphEngine;

function node(id, parents = []) {
  return {
    id,
    name: id,
    parents: parents.map((parent, order) => ({ id: parent, order })),
    createdAt: "2026-01-01",
  };
}

function graph(nodes) {
  return {
    schemaVersion: 1,
    workspaceId: "w",
    rootId: "root",
    revision: 0,
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  };
}

describe("workspace graph commands", () => {
  it("never modifies the input graph and shares the nodes a command does not change", () => {
    const input = graph([
      node("root"),
      node("a", ["root"]),
      node("b", ["a"]),
      node("c", ["root"]),
      node("d", ["b", "c"]),
    ]);
    input.positions = { a: { x: 1, y: 2 } };
    const snapshot = JSON.stringify(input);
    const commands = [
      { type: "update-node", nodeId: "b", changes: { name: "B", status: "Open" } },
      { type: "create-node", parentId: "a", node: { name: "new" } },
      { type: "link", childId: "c", parentId: "a" },
      { type: "detach", childId: "d", parentId: "b" },
      { type: "move", childId: "b", fromParentId: "a", toParentId: "c" },
      { type: "archive-edge", childId: "d", parentId: "c" },
      { type: "delete-node", nodeId: "a" },
      { type: "copy", nodeId: "a", targetParentId: "c", mode: "subgraph" },
      { type: "copy", nodeId: "b", targetParentId: "c", mode: "share-children" },
      { type: "set-position", nodeId: "a", x: 5, y: 6 },
      {
        type: "batch",
        commands: [
          { type: "update-node", nodeId: "a", changes: { name: "A" } },
          { type: "link", childId: "b", parentId: "c" },
        ],
      },
    ];
    for (const command of commands) {
      const { graph: output } = executeGraphCommand(input, command);
      expect(JSON.stringify(input), command.type).toBe(snapshot);
      expect(output).not.toBe(input);
    }
    // 名前だけ変えたとき、ほかのノードは同じオブジェクトのまま使い回す。
    const renamed = executeGraphCommand(input, {
      type: "update-node",
      nodeId: "b",
      changes: { name: "B" },
    }).graph;
    expect(renamed.nodes.a).toBe(input.nodes.a);
    expect(renamed.nodes.b).not.toBe(input.nodes.b);
  });

  it("still rejects invalid field values when only the changed node is checked", () => {
    const input = graph([node("root"), node("a", ["root"])]);
    expect(() =>
      executeGraphCommand(input, {
        type: "update-node",
        nodeId: "a",
        changes: { startDate: "2026-02-10", dueDate: "2026-02-01" },
      })
    ).toThrow("Start date is after due date");
    expect(() =>
      executeGraphCommand(input, { type: "update-node", nodeId: "a", changes: { status: "Nope" } })
    ).toThrow("Invalid node status");
  });

  // ナレッジの置き場所（「ナレッジにも置く」の行き先）。Inbox と同じく 1 つ。
  it("sets and clears the knowledge place, refusing the root, the Inbox and archived nodes", () => {
    const input = {
      ...graph([node("root"), node("k", ["root"]), node("inbox", ["root"])]),
      inboxId: "inbox",
    };
    const set = executeGraphCommand(input, { type: "set-knowledge", nodeId: "k" }).graph;
    expect(set.knowledgeId).toBe("k");
    expect(input.knowledgeId).toBeUndefined();
    expect(
      executeGraphCommand(set, { type: "set-knowledge", nodeId: null }).graph.knowledgeId
    ).toBeUndefined();
    expect(() => executeGraphCommand(input, { type: "set-knowledge", nodeId: "root" })).toThrow();
    expect(() => executeGraphCommand(input, { type: "set-knowledge", nodeId: "inbox" })).toThrow();
    const archived = executeGraphCommand(input, {
      type: "update-node",
      nodeId: "k",
      changes: { archived: true },
    }).graph;
    expect(() => executeGraphCommand(archived, { type: "set-knowledge", nodeId: "k" })).toThrow();
    // 置き場所のノードを消したら、指定も外れる。
    expect(
      executeGraphCommand(set, { type: "delete-node", nodeId: "k" }).graph.knowledgeId
    ).toBeUndefined();
  });

  it("protects the Inbox identity after renaming while allowing item deletion", () => {
    const input = graph([
      node("root"),
      { ...node("inbox", ["root"]), name: "Inbox" },
      node("item", ["inbox"]),
    ]);
    const renamed = executeGraphCommand(input, {
      type: "update-node",
      nodeId: "inbox",
      changes: { name: "Capture" },
    }).graph;
    expect(renamed.inboxId).toBe("inbox");
    for (const command of [
      { type: "delete-node", nodeId: "inbox" },
      { type: "update-node", nodeId: "inbox", changes: { archived: true } },
      { type: "detach", childId: "inbox", parentId: "root" },
    ])
      expect(() => executeGraphCommand(renamed, command)).toThrow(/Inbox/);
    expect(
      executeGraphCommand(renamed, { type: "delete-node", nodeId: "item" }).graph.nodes.inbox
    ).toBeDefined();
    expect(renamed.nodes.item).toBeDefined();
  });
  it("repairs a disconnected cyclic component after detaching its root entry", () => {
    const input = graph([
      node("root"),
      node("a", ["root", "c"]),
      node("b", ["a"]),
      node("c", ["b"]),
    ]);
    const { graph: next } = executeGraphCommand(input, {
      type: "detach",
      childId: "a",
      parentId: "root",
    });
    expect(reachableFromRoot(next).size).toBe(4);
    expect(next.nodes.a.parents.some((p) => p.id === "root")).toBe(true);
    expect(next.nodes.a.parents.some((p) => p.id === "c")).toBe(true);
  });

  it("deletes only one node and incident links, preserving a shared child", () => {
    const input = graph([
      node("root"),
      node("a", ["root"]),
      node("b", ["root"]),
      node("child", ["a", "b"]),
    ]);
    const { graph: next } = executeGraphCommand(input, { type: "delete-node", nodeId: "a" });
    expect(next.nodes.a).toBeUndefined();
    expect(next.nodes.child.parents.map((p) => p.id)).toEqual(["b"]);
  });

  it("allows cycles from the canonical TreeGrid, while retaining the legacy Finder restriction", () => {
    const input = graph([node("root"), node("a", ["root"]), node("b", ["a"])]);
    expect(() =>
      executeGraphCommand(input, { type: "link", childId: "a", parentId: "b" }, "finder")
    ).toThrow(/cycle/);
    const result = executeGraphCommand(
      input,
      { type: "link", childId: "a", parentId: "b" },
      "graph"
    );
    expect(result.graph.nodes.a.parents.map((p) => p.id)).toEqual(["root", "b"]);
  });

  it("rejects self, duplicate, and destructive root changes", () => {
    const input = graph([node("root"), node("a", ["root"])]);
    expect(() => executeGraphCommand(input, { type: "link", childId: "a", parentId: "a" })).toThrow(
      /Self/
    );
    expect(() =>
      executeGraphCommand(input, { type: "link", childId: "a", parentId: "root" })
    ).toThrow(/Duplicate/);
    expect(() => executeGraphCommand(input, { type: "delete-node", nodeId: "root" })).toThrow(
      /protected/
    );
  });

  it("implements all copy modes", () => {
    const input = graph([
      node("root"),
      node("target", ["root"]),
      node("a", ["root", "b"]),
      node("b", ["a"]),
      node("external", ["b"]),
    ]);
    const nodeCopy = executeGraphCommand(input, {
      type: "copy",
      nodeId: "a",
      targetParentId: "target",
      mode: "node",
    });
    const nodeId = nodeCopy.selectedNodeIds[0];
    expect(nodeCopy.graph.nodes[nodeId].parents.map((p) => p.id)).toEqual(["target"]);
    expect(
      Object.values(nodeCopy.graph.nodes).filter((n) => n.parents.some((p) => p.id === nodeId))
    ).toHaveLength(0);

    const shared = executeGraphCommand(input, {
      type: "copy",
      nodeId: "a",
      targetParentId: "target",
      mode: "share-children",
    });
    const sharedId = shared.selectedNodeIds[0];
    expect(shared.graph.nodes.b.parents.some((p) => p.id === sharedId)).toBe(true);

    const copied = executeGraphCommand(input, {
      type: "copy",
      nodeId: "a",
      targetParentId: "target",
      mode: "subgraph",
    });
    expect(copied.selectedNodeIds).toHaveLength(3);
    const clones = copied.selectedNodeIds.map((id) => copied.graph.nodes[id]);
    expect(
      clones.every((n) =>
        n.parents.every((p) => p.id === "target" || copied.selectedNodeIds.includes(p.id))
      )
    ).toBe(true);
    validateGraph(copied.graph);
  });

  it("moves only the requested incoming edge and keeps descendants", () => {
    const input = graph([
      node("root"),
      node("a", ["root"]),
      node("other", ["root"]),
      node("target", ["root"]),
      node("child", ["a"]),
    ]);
    input.nodes.a.parents.push({ id: "other", order: 7 });
    const { graph: next } = executeGraphCommand(
      input,
      { type: "move", childId: "a", fromParentId: "root", toParentId: "target", order: 3 },
      "tree"
    );
    expect(next.nodes.a.parents).toEqual([
      { id: "other", order: 7 },
      { id: "target", order: 3 },
    ]);
    expect(next.nodes.child.parents).toEqual([{ id: "a", order: 0 }]);
  });

  it("repairs every source needed when alphabetical entry cannot reach its component", () => {
    const input = graph([
      node("root"),
      node("anchor", ["root"]),
      node("a", ["anchor", "z"]),
      node("z", ["a"]),
    ]);
    const { graph: next } = executeGraphCommand(input, {
      type: "detach",
      childId: "a",
      parentId: "anchor",
    });
    expect(reachableFromRoot(next).size).toBe(4);
  });

  it("copies a cyclic diamond exactly once per id and preserves the back edge", () => {
    const input = graph([
      node("root"),
      node("target", ["root"]),
      node("a", ["root", "d"]),
      node("b", ["a"]),
      node("c", ["a"]),
      node("d", ["b", "c"]),
    ]);
    const result = executeGraphCommand(
      input,
      { type: "copy", nodeId: "a", targetParentId: "target", mode: "subgraph" },
      "graph"
    );
    expect(result.selectedNodeIds).toHaveLength(4);
    const clones = result.selectedNodeIds.map((id) => result.graph.nodes[id]);
    const rootClone = clones.find((n) => n.parents.some((p) => p.id === "target"));
    const diamondClone = clones.find(
      (n) => n.parents.length === 2 && !n.parents.some((p) => p.id === "target")
    );
    expect(diamondClone).toBeTruthy();
    expect(rootClone.parents.some((p) => p.id === diamondClone.id)).toBe(true);
  });

  it("rejects cyclic copies only in the legacy Finder view", () => {
    const cyclic = graph([node("root"), node("a", ["root", "b"]), node("b", ["a"])]);
    expect(() =>
      executeGraphCommand(
        cyclic,
        { type: "copy", nodeId: "a", targetParentId: "root", mode: "subgraph" },
        "finder"
      )
    ).toThrow(/cyclic/);
    const shareCycle = graph([
      node("root"),
      node("source", ["root"]),
      node("child", ["source"]),
      node("target", ["child"]),
    ]);
    expect(() =>
      executeGraphCommand(
        shareCycle,
        { type: "copy", nodeId: "source", targetParentId: "target", mode: "share-children" },
        "finder"
      )
    ).toThrow(/cycle/);
  });

  it("validates real dates, ordering, status and root protection", () => {
    const input = graph([node("root"), node("a", ["root"])]);
    expect(() =>
      executeGraphCommand(input, {
        type: "update-node",
        nodeId: "a",
        changes: { startDate: "2026-02-31" },
      })
    ).toThrow(/date/);
    expect(() =>
      executeGraphCommand(input, {
        type: "update-node",
        nodeId: "a",
        changes: { startDate: "2026-03-02", dueDate: "2026-03-01" },
      })
    ).toThrow(/after/);
    expect(() =>
      executeGraphCommand(input, { type: "update-node", nodeId: "a", changes: { status: "Bogus" } })
    ).toThrow(/status/);
    expect(() =>
      executeGraphCommand(input, { type: "link", childId: "root", parentId: "a" })
    ).toThrow(/root/);
    expect(() =>
      executeGraphCommand(input, {
        type: "move",
        childId: "root",
        fromParentId: "a",
        toParentId: "a",
      })
    ).toThrow();
    expect(() =>
      executeGraphCommand(input, { type: "detach", childId: "root", parentId: "a" })
    ).toThrow(/protected/);
    expect(() =>
      executeGraphCommand(input, {
        type: "copy",
        nodeId: "root",
        targetParentId: "a",
        mode: "node",
      })
    ).toThrow(/cannot be copied/);
    expect(() =>
      executeGraphCommand(input, {
        type: "update-node",
        nodeId: "root",
        changes: { archived: true },
      })
    ).toThrow(/protected/);
    expect(
      executeGraphCommand(input, {
        type: "create-node",
        parentId: "root",
        node: { name: "Created", status: "Undefined" },
      }).selectedNodeIds
    ).toHaveLength(1);
  });
});

it("copy preserves its source and inserts the new root at the requested order", () => {
  const input = graph([
    node("root"),
    node("source", ["root"]),
    node("child", ["source"]),
    node("target", ["root"]),
  ]);
  const result = executeGraphCommand(input, {
    type: "copy",
    nodeId: "source",
    targetParentId: "target",
    mode: "subgraph",
    order: 3,
  }).graph;
  expect(result.nodes.source).toEqual(input.nodes.source);
  // 複製の先頭ノードは「… のコピー」に改名される（同名だと、同じノードが
  // 2 か所に出ているのか別ノードが増えたのか行から判別できないため）。
  const copy = Object.values(result.nodes).find(
    (n) => n.id !== "source" && n.name === "source のコピー"
  );
  expect(copy.parents).toEqual([{ id: "target", order: 3 }]);
  expect(
    Object.values(result.nodes).some(
      (n) => n.id !== "child" && n.parents.some((p) => p.id === copy.id)
    )
  ).toBe(true);
});

describe("edge archive", () => {
  it("archives one edge without touching the node or its other edges", () => {
    const input = graph([node("root"), node("alpha", ["root"]), node("beta", ["root"])]);
    input.nodes.shared = node("shared", ["alpha", "beta"]);
    const archived = executeGraphCommand(input, {
      type: "archive-edge",
      childId: "shared",
      parentId: "alpha",
      archived: true,
    }).graph;
    const edges = Object.fromEntries(archived.nodes.shared.parents.map((p) => [p.id, p]));
    expect(edges.alpha.archived).toBe(true);
    expect(typeof edges.alpha.archivedAt).toBe("string");
    expect(edges.beta.archived).toBeUndefined();
    expect(archived.nodes.shared.archived).toBeUndefined();
    expect(archived.nodes.shared.parents.map((p) => p.id)).toEqual(["alpha", "beta"]);

    const restored = executeGraphCommand(archived, {
      type: "archive-edge",
      childId: "shared",
      parentId: "alpha",
      archived: false,
    }).graph;
    const restoredEdge = restored.nodes.shared.parents.find((p) => p.id === "alpha");
    expect(restoredEdge.archived).toBeUndefined();
    expect(restoredEdge.archivedAt).toBeUndefined();
    expect(restoredEdge.order).toBe(0);
  });

  it("rejects archiving an edge that does not exist and protects the root", () => {
    const input = graph([node("root"), node("alpha", ["root"]), node("beta", ["root"])]);
    expect(() =>
      executeGraphCommand(input, {
        type: "archive-edge",
        childId: "alpha",
        parentId: "beta",
        archived: true,
      })
    ).toThrow("Edge not found");
    expect(() =>
      executeGraphCommand(input, {
        type: "archive-edge",
        childId: "root",
        parentId: "alpha",
        archived: true,
      })
    ).toThrow("The workspace root is protected");
  });
});

describe("copy naming", () => {
  it("marks a copy so it is not confused with the original occurrence", () => {
    const input = graph([node("root"), node("target", ["root"]), node("source", ["root"])]);
    const once = executeGraphCommand(input, {
      type: "copy",
      nodeId: "source",
      targetParentId: "target",
      mode: "node",
    }).graph;
    const first = Object.values(once.nodes).find(
      (n) => !["root", "source", "target"].includes(n.id)
    );
    expect(first.name).toBe("source のコピー");
    expect(once.nodes.source.name).toBe("source");

    const twice = executeGraphCommand(once, {
      type: "copy",
      nodeId: "source",
      targetParentId: "target",
      mode: "node",
    }).graph;
    const names = Object.values(twice.nodes)
      .filter((n) => (n.parents || []).some((p) => p.id === "target"))
      .map((n) => n.name)
      .sort();
    expect(names).toEqual(["source のコピー", "source のコピー (2)"]);
  });

  it("keeps the name when a node is only linked into another place", () => {
    const input = graph([node("root"), node("target", ["root"]), node("source", ["root"])]);
    const linked = executeGraphCommand(input, {
      type: "link",
      childId: "source",
      parentId: "target",
    }).graph;
    expect(linked.nodes.source.name).toBe("source");
    expect(linked.nodes.source.parents.map((p) => p.id).sort()).toEqual(["root", "target"]);
  });
});
