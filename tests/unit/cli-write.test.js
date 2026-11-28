import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { run, EXIT } = require("../../cli/tm.js");
const { planOps } = require("../../core/ops/index.js");
const { executeGraphCommand } = require("../../core/workspace-graph-engine.js");
const { serveEndpoint, requestApp, endpointPath } = require("../../core/cli-endpoint.js");
const { assertCliCommand, startCliBridge } = require("../../electron/cli-bridge.js");
const { loadWorkspaceSync } = require("../../core/store/loader.js");
const workspaceGraph = require("../../core/workspace-graph.js");
const { writeWorkspaceFiles } = require("../../tools/workspace-fixture.js");

const node = (id, name, parents, extra = {}) => ({
  id,
  name,
  parents: parents.map((parent, order) => ({ id: parent, order })),
  createdAt: "2026-11-01",
  body: "",
  format: "markdown",
  tags: [],
  ...extra,
});

const NODES = [
  node("root", "WS", []),
  node("inbox", "Inbox", ["root"]),
  node("p1", "営業", ["root"]),
  node("p2", "開発", ["root"]),
  node("t1", "見積書を送る", ["p1"], { status: "Open", tags: ["客先"] }),
  node("t2", "認証", ["p2"]),
  node("t4", "ログイン画面", ["t2", "p1"]),
  node("q1", "リッチ", ["p2"], { format: "quill", body: { ops: [{ insert: "x\n" }] } }),
];

/** 読み込みと同じ形のグラフ（ファイルを介さない）。 */
function memoryGraph() {
  const nodes = Object.fromEntries(NODES.map((item) => [item.id, structuredClone(item)]));
  return {
    schemaVersion: 1,
    workspaceId: "w",
    rootId: "root",
    inboxId: "inbox",
    revision: 1,
    nodes,
  };
}

let counter = 0;
const newId = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;

describe("planOps（CLI の操作 → グラフのコマンド）", () => {
  beforeEach(() => {
    counter = 0;
  });

  it("add は既定で Inbox に足し、項目を正式な値にする", () => {
    const plan = planOps(
      memoryGraph(),
      [{ op: "add", name: "  請求書  ", status: "進行中", due: "2026/12/10", tags: "経理,急ぎ" }],
      { newId }
    );
    expect(plan.command.commands).toEqual([
      {
        type: "create-node",
        id: "00000000-0000-4000-8000-000000000001",
        parentId: "inbox",
        node: {
          name: "請求書",
          status: "In Progress",
          dueDate: "2026-12-10",
          tags: ["経理", "急ぎ"],
        },
      },
    ]);
    expect(plan.results).toEqual([
      { op: "add", id: "00000000-0000-4000-8000-000000000001", parent: "inbox", name: "請求書" },
    ]);
  });

  it("後の操作は、前に足したノードを $別名 や名前で指せる（1 回のコマンドにまとめる）", () => {
    const plan = planOps(
      memoryGraph(),
      [
        { op: "add", name: "週次", to: "営業", as: "w" },
        { op: "add", name: "議事録", to: "$w" },
        { op: "link", node: "見積書を送る", to: "営業/週次" },
      ],
      { newId }
    );
    expect(plan.command.type).toBe("batch");
    expect(plan.command.commands.map((command) => command.type)).toEqual([
      "create-node",
      "create-node",
      "link",
    ]);
    expect(plan.graph.nodes[plan.results[1].id].parents[0].id).toBe(plan.results[0].id);
    expect(plan.graph.nodes.t1.parents.map((parent) => parent.id)).toEqual([
      "p1",
      plan.results[0].id,
    ]);
  });

  it("move は親が 1 つならその親から、複数なら from が要る（候補を返す）", () => {
    expect(planOps(memoryGraph(), [{ op: "move", node: "t1", to: "p2" }]).command.commands).toEqual(
      [{ type: "move", childId: "t1", fromParentId: "p1", toParentId: "p2" }]
    );
    let error;
    try {
      planOps(memoryGraph(), [{ op: "move", node: "t4", to: "p2" }]);
    } catch (caught) {
      error = caught;
    }
    expect(error.code).toBe("AMBIGUOUS");
    expect(error.detail.candidates.map((item) => item.id)).toEqual(["t2", "p1"]);
    expect(
      planOps(memoryGraph(), [{ op: "move", node: "t4", to: "inbox", from: "営業" }]).command
        .commands[0]
    ).toMatchObject({ fromParentId: "p1", toParentId: "inbox" });
  });

  it("tag・done・set・archive・unlink を、エンジンのコマンドにする", () => {
    const commands = planOps(memoryGraph(), [
      { op: "tag", node: "t1", add: ["急ぎ"], remove: ["客先"] },
      { op: "done", node: "t2" },
      { op: "set", node: "t1", name: "見積", status: "none", due: "none", body: "本文" },
      { op: "archive", node: "t4", from: "営業" },
      { op: "unlink", node: "t4", from: "p1" },
      { op: "archive", node: "t2" },
    ]).command.commands;
    expect(commands[0]).toEqual({ type: "update-node", nodeId: "t1", changes: { tags: ["急ぎ"] } });
    expect(commands[1]).toEqual({
      type: "update-node",
      nodeId: "t2",
      changes: { status: "Completed" },
    });
    expect(commands[2].changes).toEqual({
      name: "見積",
      status: null,
      dueDate: null,
      body: "本文",
    });
    expect(commands[3]).toEqual({
      type: "archive-edge",
      childId: "t4",
      parentId: "p1",
      archived: true,
    });
    expect(commands[4]).toEqual({ type: "detach", childId: "t4", parentId: "p1" });
    expect(commands[5].changes).toMatchObject({ archived: true });
  });

  it("循環・重複・最後の親を外す・Inbox を動かすは断り、何件目かを添える", () => {
    const refuse = (ops) => {
      try {
        planOps(memoryGraph(), ops);
      } catch (error) {
        return { code: error.code, message: error.message };
      }
      throw new Error("断られなかった");
    };
    expect(refuse([{ op: "link", node: "p2", to: "t2" }])).toEqual({
      code: "CONFLICT",
      message: "1 件目（link）: 循環になるため、この親の下には置けません",
    });
    expect(
      refuse([
        { op: "done", node: "t1" },
        { op: "link", node: "t1", to: "p1" },
      ]).message
    ).toBe("2 件目（link）: すでにその親の下にあります");
    expect(refuse([{ op: "unlink", node: "t1", from: "p1" }]).code).toBe("CONFLICT");
    expect(refuse([{ op: "move", node: "inbox", to: "p1" }]).code).toBe("CONFLICT");
    expect(refuse([{ op: "add", name: "x", to: "無い" }]).code).toBe("NOT_FOUND");
    expect(refuse([{ op: "add", name: "x", to: "$無い" }]).code).toBe("NOT_FOUND");
    expect(refuse([{ op: "set", node: "t1", status: "そのうち" }]).code).toBe("USAGE");
    expect(refuse([{ op: "set", node: "t1", due: "12/10" }]).code).toBe("USAGE");
    expect(refuse([{ op: "set", node: "q1", body: "x" }]).code).toBe("USAGE");
    expect(refuse([{ op: "set", node: "t1" }]).code).toBe("USAGE");
    expect(refuse([{ op: "rename" }]).code).toBe("USAGE");
    expect(refuse([]).code).toBe("USAGE");
  });

  it("渡したグラフは変えない", () => {
    const graph = memoryGraph();
    const before = structuredClone(graph);
    planOps(graph, [
      { op: "add", name: "x" },
      { op: "move", node: "t1", to: "p2" },
    ]);
    expect(graph).toEqual(before);
  });
});

describe("エンジン（CLI の origin）", () => {
  it("create-node は渡された id を使い、形の違う id・既にある id は断る", () => {
    const id = "00000000-0000-4000-8000-000000000099";
    const result = executeGraphCommand(
      memoryGraph(),
      { type: "create-node", parentId: "p1", id },
      "cli"
    );
    expect(result.graph.nodes[id].parents[0].id).toBe("p1");
    expect(() =>
      executeGraphCommand(memoryGraph(), { type: "create-node", parentId: "p1", id: "../x" }, "cli")
    ).toThrow("Invalid node id");
    expect(() =>
      executeGraphCommand(result.graph, { type: "create-node", parentId: "p1", id }, "cli")
    ).toThrow("Invalid node id");
  });

  it("CLI は循環を作れない（ツリーのビューは作れる）", () => {
    const link = { type: "link", childId: "p2", parentId: "t2" };
    expect(() => executeGraphCommand(memoryGraph(), link, "cli")).toThrow("循環");
    expect(() => executeGraphCommand(memoryGraph(), link, "tree")).not.toThrow();
  });

  it("update-node の null は値を外す", () => {
    const result = executeGraphCommand(
      memoryGraph(),
      { type: "update-node", nodeId: "t1", changes: { status: null } },
      "cli"
    );
    expect(result.graph.nodes.t1).not.toHaveProperty("status");
  });
});

describe("tm の書くコマンド（アプリが起動していないとき）", () => {
  let base;
  let workspace;
  let env;
  const tm = async (argv, stdin = "") => {
    let out = "";
    let err = "";
    const code = await run(argv, {
      env,
      stdout: (text) => (out += text),
      stderr: (text) => (err += text),
      readStdin: () => stdin,
    });
    return { code, json: () => JSON.parse(out), error: () => JSON.parse(err).error };
  };
  const reload = () => loadWorkspaceSync(workspace).graph;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-cli-write-"));
    workspace = path.join(base, "ws");
    writeWorkspaceFiles(workspace, NODES.slice(0, 7), { inboxId: "inbox" });
    fs.mkdirSync(path.join(base, "data"));
    fs.writeFileSync(
      path.join(base, "data", "meta.json"),
      JSON.stringify({ workspaces: [{ path: workspace, label: "W" }], activeWorkspace: workspace })
    );
    env = { TASK_MANAGE_DATA_DIR: path.join(base, "data") };
  });

  afterEach(async () => {
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("add はファイルに書き、履歴に誰が・なぜを残す", async () => {
    const result = await tm([
      "add",
      "請求書",
      "--to",
      "営業",
      "--actor",
      "Claude",
      "--reason",
      "メモから",
    ]);
    expect(result.code).toBe(EXIT.OK);
    const output = result.json();
    expect(output).toMatchObject({ mode: "direct", results: [{ op: "add", name: "請求書" }] });
    const graph = reload();
    expect(graph.nodes[output.results[0].id].parents[0].id).toBe("p1");
    const log = (await tm(["log"])).json();
    expect(log[0]).toMatchObject({ origin: "cli", actor: "Claude", reason: "メモから", nodes: 1 });
    // 印は残らない。
    expect(fs.existsSync(path.join(workspace, ".task-manage", "cli.lock"))).toBe(false);
  });

  it("--dry-run は何も書かずに結果だけを返す", async () => {
    const before = fs.readdirSync(path.join(workspace, "p1"));
    const result = await tm(["add", "請求書", "--to", "営業", "--dry-run"]);
    expect(result.json()).toMatchObject({ mode: "dry-run", results: [{ op: "add" }] });
    expect(fs.readdirSync(path.join(workspace, "p1"))).toEqual(before);
    expect(fs.existsSync(path.join(workspace, ".task-manage", "history"))).toBe(false);
  });

  it("apply は操作の列を 1 回で実行し、アプリで 1 回の「元に戻す」で全部戻る", async () => {
    const plan = {
      actor: "Claude",
      reason: "整理",
      ops: [
        { op: "add", name: "週次", to: "営業", as: "w" },
        { op: "add", name: "議事録", to: "$w" },
        { op: "done", node: "見積書を送る" },
      ],
    };
    expect((await tm(["apply", "-"], JSON.stringify(plan))).code).toBe(EXIT.OK);
    expect(Object.keys(reload().nodes)).toHaveLength(9);
    expect(reload().nodes.t1.status).toBe("Completed");
    expect((await tm(["log"])).json()).toHaveLength(1);
    // アプリの元に戻す（同じ保存の手順）で、3 つとも戻る。
    workspaceGraph.forgetWorkspace(workspace);
    await workspaceGraph.undoWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle();
    expect(Object.keys(reload().nodes)).toHaveLength(7);
    expect(reload().nodes.t1.status).toBe("Open");
  });

  it("途中の操作が断られたら、何も書かない", async () => {
    const plan = [
      { op: "add", name: "週次", to: "営業" },
      { op: "link", node: "開発", to: "開発/認証" },
    ];
    const result = await tm(["apply", "-"], JSON.stringify(plan));
    expect(result.code).toBe(EXIT.CONFLICT);
    expect(result.error()).toMatchObject({ code: "CONFLICT", index: 1 });
    expect(Object.keys(reload().nodes)).toHaveLength(7);
  });

  it("tag・set・move・unlink・archive のコマンド行", async () => {
    expect((await tm(["tag", "t1", "+急ぎ", "-客先"])).code).toBe(EXIT.OK);
    expect(reload().nodes.t1.tags).toEqual(["急ぎ"]);
    expect((await tm(["set", "t1", "--due", "2026-12-01", "--status", "保留"])).code).toBe(EXIT.OK);
    expect(reload().nodes.t1).toMatchObject({ dueDate: "2026-12-01", status: "Pending" });
    expect((await tm(["move", "t4", "--to", "inbox"])).code).toBe(EXIT.AMBIGUOUS);
    expect((await tm(["move", "t4", "--to", "inbox", "--from", "営業"])).code).toBe(EXIT.OK);
    expect((await tm(["unlink", "t4", "--from", "認証"])).code).toBe(EXIT.OK);
    expect(reload().nodes.t4.parents.map((parent) => parent.id)).toEqual(["inbox"]);
    expect((await tm(["archive", "t4"])).code).toBe(EXIT.OK);
    expect(reload().nodes.t4.archived).toBe(true);
    expect((await tm(["add"])).code).toBe(EXIT.USAGE);
    expect((await tm(["move", "t1"])).code).toBe(EXIT.USAGE);
    expect((await tm(["tag", "t1"])).code).toBe(EXIT.USAGE);
    expect(await tm(["apply", "-"], "{")).toMatchObject({ code: EXIT.USAGE });
  });

  it("ほかの tm が書き込み中なら断り、落ちた tm の印は片付けて進む", async () => {
    const lock = path.join(workspace, ".task-manage", "cli.lock");
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid }));
    expect((await tm(["done", "t1"])).code).toBe(EXIT.CONFLICT);
    fs.writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    expect((await tm(["done", "t1"])).code).toBe(EXIT.OK);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it("アプリが起動していれば、ファイルに書かずにアプリへ渡す", async () => {
    const execute = vi.fn(async () => ({ delta: { revision: 7 }, selectedNodeIds: [] }));
    const bridge = await startCliBridge({
      dataDirectory: env.TASK_MANAGE_DATA_DIR,
      application: { execute },
    });
    try {
      const result = await tm(["add", "請求書", "--actor", "Claude", "--reason", "拾った"]);
      expect(result.json()).toMatchObject({ mode: "app", revision: 7 });
      expect(execute).toHaveBeenCalledWith({
        workspacePath: workspace,
        command: { type: "batch", commands: [expect.objectContaining({ type: "create-node" })] },
        origin: "cli",
        source: { actor: "Claude", reason: "拾った" },
      });
      expect(Object.keys(reload().nodes)).toHaveLength(7);
      // アプリが断ったら、その理由で失敗する（直接は書かない）。
      execute.mockRejectedValueOnce(new Error("Workspace graph changed"));
      const refused = await tm(["done", "t1"]);
      expect(refused.code).toBe(EXIT.CONFLICT);
      expect(refused.error().message).toContain("Workspace graph changed");
      expect(reload().nodes.t1.status).toBe("Open");
    } finally {
      bridge.close();
    }
  });
});

describe("アプリと CLI の通り道", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-endpoint-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("合言葉の合う依頼だけを処理し、閉じたら情報のファイルを消す", async () => {
    const handle = vi.fn(async (request) => ({ echo: request.value }));
    const server = await serveEndpoint({ dataDirectory: dir, handle });
    const info = JSON.parse(fs.readFileSync(path.join(dir, "cli-endpoint.json"), "utf8"));
    expect(info).toMatchObject({ pid: process.pid, endpoint: endpointPath(dir) });
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(dir, "cli-endpoint.json")).mode & 0o077).toBe(0);
      expect(fs.statSync(info.endpoint).mode & 0o077).toBe(0);
    }
    expect(await requestApp(dir, { value: 1 })).toEqual({ ok: true, result: { echo: 1 } });

    // 合言葉の違う依頼は処理しない。
    fs.writeFileSync(path.join(dir, "cli-endpoint.json"), JSON.stringify({ ...info, token: "x" }));
    expect(await requestApp(dir, { value: 2 })).toMatchObject({ ok: false });
    expect(handle).toHaveBeenCalledTimes(1);
    fs.writeFileSync(path.join(dir, "cli-endpoint.json"), JSON.stringify(info));

    server.close();
    expect(fs.existsSync(path.join(dir, "cli-endpoint.json"))).toBe(false);
    expect(await requestApp(dir, { value: 3 })).toBeNull();
  });

  it("情報のファイルが無い・プロセスが終わっているときは、起動していないものとして扱う", async () => {
    expect(await requestApp(dir, {})).toBeNull();
    fs.writeFileSync(
      path.join(dir, "cli-endpoint.json"),
      JSON.stringify({ pid: 2 ** 22 + 12345, endpoint: endpointPath(dir), token: "t" })
    );
    expect(await requestApp(dir, {})).toBeNull();
  });

  it("アプリの側は、CLI が作る種類のコマンドだけを受け取る", () => {
    const batch = (commands) => ({ type: "batch", commands });
    expect(() =>
      assertCliCommand(batch([{ type: "create-node" }, { type: "move" }]))
    ).not.toThrow();
    expect(() => assertCliCommand(batch([{ type: "delete-node" }]))).toThrow();
    expect(() => assertCliCommand(batch([{ type: "copy" }]))).toThrow();
    expect(() => assertCliCommand(batch([]))).toThrow();
    expect(() => assertCliCommand({ type: "update-node" })).toThrow();
  });
});
