import { describe, it, expect, vi } from "vitest";
import applicationModule from "../../electron/workspace-application.js";
import engine from "../../core/workspace-graph-engine.js";
const fixture = () => ({
  schemaVersion: 1,
  workspaceId: "test",
  rootId: "root",
  revision: 3,
  nodes: {
    root: { id: "root", name: "Root", parents: [] },
    a: { id: "a", name: "A", parents: [{ id: "root", order: 0 }] },
    b: { id: "b", name: "B", parents: [{ id: "a", order: 0 }] },
  },
});
describe("Canonical workspace application", () => {
  it("opens non-image assets only after authorization and repository path validation", async () => {
    const events = [];
    const resolveNodeAsset = vi.fn(async () => {
      events.push("resolve");
      return "validated/report.txt";
    });
    const app = applicationModule.createWorkspaceApplication({
      authorize: async () => events.push("authorize"),
      initialize: async () => events.push("initialize"),
      repository: { resolveNodeAsset },
      publish: vi.fn(),
      openAsset: async (path, picker) => events.push([path, picker]),
    });
    await app.openAsset({
      workspacePath: "w",
      nodeId: "a",
      relativePath: "assets/report.txt",
      chooseProgram: true,
    });
    expect(events).toEqual(["authorize", "initialize", "resolve", ["validated/report.txt", true]]);
    events.length = 0;
    resolveNodeAsset.mockRejectedValueOnce(new Error("Unsafe asset path"));
    await expect(
      app.openAsset({ workspacePath: "w", nodeId: "a", relativePath: "../outside" })
    ).rejects.toThrow("Unsafe");
    expect(events).toEqual(["authorize", "initialize"]);
  });
  it("opens a node's attachment folder, or reveals one file, only inside the node folder", async () => {
    const events = [];
    const app = applicationModule.createWorkspaceApplication({
      authorize: async () => events.push("authorize"),
      initialize: async () => events.push("initialize"),
      repository: {
        nodeAssetFolder: vi.fn(async () => "node/attachments"),
        resolveNodeAsset: vi.fn(async () => "node/attachments/report.txt"),
      },
      publish: vi.fn(),
      openAsset: vi.fn(),
      openFolder: async (dir) => {
        events.push(["open", dir]);
        return { success: true };
      },
      revealFile: async (file) => events.push(["reveal", file]),
    });
    await expect(app.openAssetFolder({ workspacePath: "w", nodeId: "a" })).resolves.toEqual({
      success: true,
    });
    await app.openAssetFolder({
      workspacePath: "w",
      nodeId: "a",
      relativePath: "./attachments/report.txt",
    });
    expect(events).toEqual([
      "authorize",
      "initialize",
      ["open", "node/attachments"],
      "authorize",
      "initialize",
      ["reveal", "node/attachments/report.txt"],
    ]);
  });
  it("authorizes and initializes before dispatch and publishes only committed results", async () => {
    const events = [];
    const app = applicationModule.createWorkspaceApplication({
      authorize: async () => events.push("authorize"),
      initialize: async () => events.push("initialize"),
      repository: {
        executeWorkspaceGraphCommand: vi.fn(async (path, command, origin, revision) => {
          events.push([command.type, origin, revision]);
          return { selectedNodeIds: [], delta: { baseRevision: 3, revision: 4 }, graph: fixture() };
        }),
      },
      publish: () => events.push("publish"),
    });
    await app.execute({
      workspacePath: "w",
      command: { type: "update-node" },
      expectedRevision: 3,
    });
    expect(events).toEqual(["authorize", "initialize", ["update-node", "tree", 3], "publish"]);
  });
  it("tells publish who asked, so the requester is not sent the same graph twice", async () => {
    const publish = vi.fn();
    const requester = { id: "window-1" };
    const app = applicationModule.createWorkspaceApplication({
      authorize: async () => {},
      initialize: async () => {},
      repository: {
        executeWorkspaceGraphCommand: vi.fn(async () => ({
          selectedNodeIds: [],
          delta: { revision: 4 },
          graph: fixture(),
        })),
      },
      publish,
    });
    await app.execute({ workspacePath: "w", command: { type: "update-node" }, requester });
    expect(publish).toHaveBeenCalledWith("w", expect.anything(), requester);
  });
  it("returns and publishes only the delta, never the whole graph", async () => {
    const delta = { baseRevision: 3, revision: 4, nodes: { a: null } };
    const publish = vi.fn();
    const app = applicationModule.createWorkspaceApplication({
      authorize: async () => {},
      initialize: async () => {},
      repository: {
        executeWorkspaceGraphCommand: vi.fn(async () => ({
          selectedNodeIds: ["a"],
          delta,
          graph: fixture(),
        })),
        undoWorkspaceGraph: vi.fn(async () => ({ changed: true, delta, graph: fixture() })),
      },
      publish,
    });
    const result = await app.execute({ workspacePath: "w", command: { type: "delete-node" } });
    expect(result).toEqual({ selectedNodeIds: ["a"], delta });
    expect(publish).toHaveBeenLastCalledWith("w", { delta }, undefined);
    const undone = await app.history({ workspacePath: "w", direction: "undo" });
    expect(undone).toEqual({ changed: true, delta });
    expect(publish).toHaveBeenLastCalledWith("w", { delta }, undefined);
  });
  it("passes who and why from the CLI to history, and adds them to the published delta", async () => {
    const delta = { baseRevision: 3, revision: 4, nodes: {} };
    const publish = vi.fn();
    const executeWorkspaceGraphCommand = vi.fn(async () => ({ selectedNodeIds: [], delta }));
    const app = applicationModule.createWorkspaceApplication({
      authorize: async () => {},
      initialize: async () => {},
      repository: { executeWorkspaceGraphCommand },
      publish,
    });
    const source = { actor: "Claude", reason: "整理" };
    await app.execute({ workspacePath: "w", command: { type: "batch" }, origin: "cli", source });
    expect(executeWorkspaceGraphCommand).toHaveBeenCalledWith(
      "w",
      { type: "batch" },
      "cli",
      undefined,
      source
    );
    expect(publish).toHaveBeenLastCalledWith(
      "w",
      { delta, source: { origin: "cli", actor: "Claude", reason: "整理" } },
      undefined
    );
  });
  it("passes the CLI guard to history and tells the windows who undid it", async () => {
    const delta = { baseRevision: 3, revision: 4, nodes: {} };
    const publish = vi.fn();
    const undoWorkspaceGraph = vi.fn(async () => ({ changed: true, delta, step: { seq: 9 } }));
    const app = applicationModule.createWorkspaceApplication({
      authorize: async () => {},
      initialize: async () => {},
      repository: { undoWorkspaceGraph },
      publish,
    });
    const guard = { cliOnly: true, expectSeq: 9 };
    const result = await app.history({
      workspacePath: "w",
      direction: "undo",
      guard,
      source: { actor: "Claude" },
    });
    // 誰が戻したかは、変更の記録にも残す（guard に添える）。
    expect(undoWorkspaceGraph).toHaveBeenCalledWith("w", undefined, {
      ...guard,
      source: { actor: "Claude" },
    });
    expect(result.step).toEqual({ seq: 9 });
    expect(publish).toHaveBeenLastCalledWith(
      "w",
      { delta, source: { origin: "cli", actor: "Claude", history: "undo" } },
      undefined
    );
  });
  it("does not publish an undo that changed nothing", async () => {
    const publish = vi.fn();
    const app = applicationModule.createWorkspaceApplication({
      authorize: async () => {},
      initialize: async () => {},
      repository: { undoWorkspaceGraph: vi.fn(async () => ({ changed: false, delta: null })) },
      publish,
    });
    expect(await app.history({ workspacePath: "w", direction: "undo" })).toEqual({
      changed: false,
      delta: null,
    });
    expect(publish).not.toHaveBeenCalled();
  });
  it("reloads after authorization and sends the whole graph to the other windows", async () => {
    const events = [];
    const graph = fixture();
    const app = applicationModule.createWorkspaceApplication({
      authorize: async () => events.push("authorize"),
      initialize: async () => events.push("initialize"),
      repository: { reloadWorkspaceGraph: vi.fn(async () => graph) },
      publish: (path, payload) => events.push(["publish", payload]),
    });
    expect(await app.reload({ workspacePath: "w" })).toBe(graph);
    expect(events).toEqual(["authorize", ["publish", { graph }]]);
  });
  it("does not dispatch an unauthorized request", async () => {
    const initialize = vi.fn(),
      publish = vi.fn();
    const app = applicationModule.createWorkspaceApplication({
      authorize: async () => {
        throw Error("denied");
      },
      initialize,
      repository: {},
      publish,
    });
    await expect(app.execute({ workspacePath: "w" })).rejects.toThrow("denied");
    expect(initialize).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
  it("rejects an invalid batch without changing any node", () => {
    const input = fixture();
    expect(() =>
      engine.executeGraphCommand(
        input,
        {
          type: "batch",
          commands: [
            { type: "update-node", nodeId: "a", changes: { name: "changed" } },
            { type: "link", childId: "a", parentId: "a" },
          ],
        },
        "tree"
      )
    ).toThrow(/Self/);
    expect(input.nodes.a.name).toBe("A");
    expect(input.revision).toBe(3);
  });
  it("commits a batch at one revision and supports cycles from TreeGrid", () => {
    const result = engine.executeGraphCommand(
      fixture(),
      {
        type: "batch",
        commands: [
          { type: "update-node", nodeId: "a", changes: { name: "changed" } },
          { type: "link", childId: "a", parentId: "b" },
        ],
      },
      "tree"
    );
    expect(result.graph.revision).toBe(4);
    expect(result.graph.nodes.a.parents.map((p) => p.id)).toEqual(["root", "b"]);
  });

  it("記録の時点へ戻すと、差分を送り、誰が・どの記録へ戻したかを添える", async () => {
    const delta = { baseRevision: 3, revision: 4, nodes: { a: null } };
    const result = {
      changed: true,
      commit: "a".repeat(40),
      changes: [{ id: "a", change: "removed" }],
      conflicts: [],
      graph: fixture(),
      delta,
      recorded: { hash: "b".repeat(40), short: "bbbbbbb" },
    };
    const restoreWorkspaceRevision = vi.fn(async () => result);
    const revertWorkspaceRevision = vi.fn(async () => ({ ...result, changed: false }));
    const historyFor = vi.fn(async () => ({}));
    const publish = vi.fn();
    const authorize = vi.fn();
    const app = applicationModule.createWorkspaceApplication({
      authorize,
      initialize: async () => {},
      repository: { restoreWorkspaceRevision, revertWorkspaceRevision, historyFor },
      publish,
    });
    expect(await app.syncHistory({ workspacePath: "w" })).toEqual({ synced: true });
    expect(historyFor).toHaveBeenCalledWith("w", { cut: false, subject: undefined });
    historyFor.mockResolvedValueOnce({ recorded: { hash: "a".repeat(40), short: "aaaaaaa" } });
    expect(await app.syncHistory({ workspacePath: "w", cut: true, subject: "区切り" })).toEqual({
      synced: true,
      recorded: { hash: "a".repeat(40), short: "aaaaaaa" },
    });
    expect(historyFor).toHaveBeenLastCalledWith("w", { cut: true, subject: "区切り" });
    const restored = await app.revision({
      workspacePath: "w",
      action: "restore",
      rev: "HEAD~2",
      nodes: [],
      under: "p1",
      dryRun: false,
      source: { actor: "Claude" },
    });
    expect(restoreWorkspaceRevision).toHaveBeenCalledWith(
      "w",
      { rev: "HEAD~2", nodes: [], scope: "p1", dryRun: false },
      { actor: "Claude" }
    );
    // 画面へは全体ではなく差分（ふつうの操作と同じ。元に戻すで戻せる）。
    expect(restored).toMatchObject({ changed: true, revision: 4 });
    expect(restored.graph).toBeUndefined();
    expect(publish).toHaveBeenCalledWith(
      "w",
      {
        delta,
        source: {
          origin: "cli",
          actor: "Claude",
          restore: { commit: "a".repeat(40), count: 1 },
        },
      },
      undefined
    );
    // 変わらなければ送らない。
    publish.mockClear();
    await app.revision({ workspacePath: "w", action: "revert", rev: "HEAD" });
    expect(publish).not.toHaveBeenCalled();
    await expect(
      app.revision({ workspacePath: "w", action: "reset", rev: "HEAD" })
    ).rejects.toThrow();
    expect(authorize).toHaveBeenCalledTimes(4);
  });
});
