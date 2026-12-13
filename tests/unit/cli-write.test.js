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

  it("並び順: order・add/move/link の before/after/first/last で兄弟の order を振り直す", () => {
    const graph = memoryGraph();
    // 営業の下: t1(0)・t4(1)。開発の下: t2・q1。
    graph.nodes.t4.parents = [
      { id: "t2", order: 0 },
      { id: "p1", order: 1 },
    ];
    const orderOf = (g, parentId) =>
      Object.values(g.nodes)
        .filter((n) => n.parents?.some((p) => p.id === parentId))
        .sort(
          (a, b) =>
            a.parents.find((p) => p.id === parentId).order -
            b.parents.find((p) => p.id === parentId).order
        )
        .map((n) => n.id);
    expect(
      orderOf(planOps(graph, [{ op: "order", node: "t4", in: "p1", first: true }]).graph, "p1")
    ).toEqual(["t4", "t1"]);
    const added = planOps(graph, [{ op: "add", name: "x", to: "p1", after: "t1" }], { newId });
    expect(orderOf(added.graph, "p1")).toEqual(["t1", added.results[0].id, "t4"]);
    expect(
      orderOf(planOps(graph, [{ op: "move", node: "t2", to: "p1", before: "t4" }]).graph, "p1")
    ).toEqual(["t1", "t2", "t4"]);
    expect(
      orderOf(planOps(graph, [{ op: "link", node: "q1", to: "p1", first: true }]).graph, "p1")
    ).toEqual(["q1", "t1", "t4"]);
    // 親が複数なら in が要る。兄弟でないものの前後には置けない。位置の指定は 1 つだけ。
    const code = (ops) => {
      try {
        planOps(graph, ops);
      } catch (error) {
        return error.code;
      }
      return "OK";
    };
    expect(code([{ op: "order", node: "t4", first: true }])).toBe("AMBIGUOUS");
    expect(code([{ op: "order", node: "t1", before: "t2" }])).toBe("NOT_FOUND");
    expect(code([{ op: "order", node: "t1" }])).toBe("USAGE");
    expect(code([{ op: "order", node: "t1", first: true, last: true }])).toBe("USAGE");
  });

  it("並び順の振り直しで、その親の下だけアーカイブした兄弟は動かさない（戻さない）", () => {
    const graph = memoryGraph();
    graph.nodes.t4.parents = [
      { id: "t2", order: 0 },
      { id: "p1", order: 1, archived: true },
    ];
    const plan = planOps(graph, [{ op: "add", name: "x", to: "p1", first: true }], { newId });
    expect(plan.command.commands.some((c) => c.type === "move" && c.childId === "t4")).toBe(false);
    expect(plan.graph.nodes.t4.parents.find((p) => p.id === "p1").archived).toBe(true);
  });

  it("その親の下だけのアーカイブを戻すと、元の前後関係の位置に戻り、order は重ならない", () => {
    const graph = memoryGraph();
    // 営業の下: t1(0)・t4(1, アーカイブ)。アーカイブ中に t2 を先頭に足して振り直した。
    graph.nodes.t4.parents = [{ id: "p1", order: 1, archived: true }];
    const moved = planOps(graph, [{ op: "move", node: "t2", to: "p1", first: true }]).graph;
    const restored = planOps(moved, [{ op: "restore", node: "t4", from: "p1" }]).graph;
    const orders = ["t2", "t1", "t4"].map(
      (id) => restored.nodes[id].parents.find((p) => p.id === "p1").order
    );
    expect(orders).toEqual([0, 1, 2]);
  });

  it("restore はノードのアーカイブを、--from はその親の下だけのアーカイブを戻す", () => {
    const graph = memoryGraph();
    graph.nodes.t1.archived = true;
    graph.nodes.t1.archivedAt = "2026-11-01T00:00:00.000Z";
    graph.nodes.t4.parents = [
      { id: "t2", order: 0 },
      { id: "p1", order: 1, archived: true },
    ];
    const restored = planOps(graph, [{ op: "restore", node: "t1" }]).graph.nodes.t1;
    expect(restored.archived).toBe(false);
    expect(restored).not.toHaveProperty("archivedAt");
    const edge = planOps(graph, [{ op: "restore", node: "t4", from: "p1" }]).graph.nodes.t4.parents;
    expect(edge.find((p) => p.id === "p1")).toEqual({ id: "p1", order: 1 });
    const code = (ops) => {
      try {
        planOps(graph, ops);
      } catch (error) {
        return error.code;
      }
      return "OK";
    };
    // ノードはアーカイブされていない（親の下だけ）→ 候補を返す。どこにもアーカイブが無い → 競合。
    expect(code([{ op: "restore", node: "t4" }])).toBe("AMBIGUOUS");
    expect(code([{ op: "restore", node: "t2" }])).toBe("CONFLICT");
    expect(code([{ op: "restore", node: "t4", from: "t2" }])).toBe("CONFLICT");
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

describe("treeOf", () => {
  it("多親のノードは最初の場所だけ中身を出し、ほかの場所では repeat にする", () => {
    const { treeOf } = require("../../core/query/index.js");
    const graph = memoryGraph();
    graph.nodes.t2.parents.push({ id: "p1", order: 5 });
    const tree = treeOf(graph, "root", { depth: Infinity });
    const sales = tree.children.find((item) => item.id === "p1");
    const dev = tree.children.find((item) => item.id === "p2");
    const first = dev.children.find((item) => item.id === "t2");
    const second = sales.children.find((item) => item.id === "t2");
    // ルートの子の並びで先に出る方が中身を持つ。
    const [full, repeated] =
      tree.children.indexOf(sales) < tree.children.indexOf(dev) ? [second, first] : [first, second];
    expect(full.children.map((item) => item.id)).toEqual(["t4"]);
    expect(repeated).toMatchObject({ repeat: true, children: [] });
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

  it("apply は JSON をそのまま引数で受け取れる。set の結果は指定に使う名前で返す", async () => {
    const result = await tm([
      "apply",
      '[{"op":"set","node":"t1","due":"2026-12-01","start":"2026-11-30"}]',
      "--dry-run",
    ]);
    expect(result.json().results[0].changes).toEqual(["start", "due"]);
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

  it("添付の一覧・子と親の並び順とアーカイブ・木のアーカイブの印を読める", async () => {
    const dir = path.join(workspace, "p1", "t1", "attachments");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "見積.pdf"), "12345");
    expect((await tm(["archive", "t4", "--from", "営業"])).code).toBe(EXIT.OK);
    const files = (await tm(["attachments", "t1"])).json();
    expect(files).toEqual([
      expect.objectContaining({
        name: "見積.pdf",
        size: 5,
        path: path.join(dir, "見積.pdf"),
        exists: true,
      }),
    ]);
    expect((await tm(["show", "t1"])).json().attachments).toHaveLength(1);
    expect((await tm(["find", "見積書"])).json()[0].attachments).toBe(1);
    const children = (await tm(["children", "営業", "--archived"])).json();
    expect(children.map((item) => [item.id, item.order, item.edgeArchived])).toEqual([
      ["t1", 0, false],
      ["t4", 1, true],
    ]);
    expect((await tm(["children", "営業"])).json().map((item) => item.id)).toEqual(["t1"]);
    expect(
      (await tm(["parents", "t4"])).json().map((item) => [item.id, item.edgeArchived])
    ).toEqual([
      ["t2", false],
      ["p1", true],
    ]);
    const tree = (await tm(["tree", "営業", "--archived"])).json();
    expect(tree.children.map((item) => [item.id, item.archived ?? null])).toEqual([
      ["t1", null],
      ["t4", "edge"],
    ]);
    expect((await tm(["restore", "t4", "--from", "営業"])).code).toBe(EXIT.OK);
    expect((await tm(["order", "t4", "--in", "営業", "--first"])).code).toBe(EXIT.OK);
    expect((await tm(["children", "営業"])).json().map((item) => item.id)).toEqual(["t4", "t1"]);
  });

  it("attach はノードの attachments/ へ写して添付の一覧に足す（1 回の元に戻す）。同じ名前は name-2", async () => {
    const source = path.join(base, "提案書.pdf");
    fs.writeFileSync(source, "pdf");
    const dry = await tm(["attach", "t1", source, "--dry-run"]);
    expect(dry.json().results[0].files).toEqual(["./attachments/提案書.pdf"]);
    expect(fs.existsSync(path.join(workspace, "p1", "t1", "attachments"))).toBe(false);
    const result = await tm(["attach", "t1", source, source, "--actor", "Claude"]);
    expect(result.code).toBe(EXIT.OK);
    expect(
      reload().nodes.t1.attachments.map((item) => [item.name, item.relativePath, item.size])
    ).toEqual([
      ["提案書.pdf", "./attachments/提案書.pdf", 3],
      ["提案書.pdf", "./attachments/提案書-2.pdf", 3],
    ]);
    expect(
      fs.readFileSync(path.join(workspace, "p1", "t1", "attachments", "提案書-2.pdf"), "utf8")
    ).toBe("pdf");
    expect((await tm(["log"])).json()[0]).toMatchObject({ actor: "Claude", nodes: 1 });
  });

  it("attach --image は assets/ へ置いて本文の参照を返し、--append で本文の末尾に足す", async () => {
    const source = path.join(base, "画面 (1).png");
    fs.writeFileSync(source, "png");
    const placed = await tm(["attach", "t1", source, "--image"]);
    expect(placed.json()).toMatchObject({
      mode: "files",
      results: [{ op: "attach", markdown: ["![画面-1](./assets/画面-1.png)"] }],
    });
    expect(fs.existsSync(path.join(workspace, "p1", "t1", "assets", "画面-1.png"))).toBe(true);
    await tm(["set", "t1", "--body", "前の本文"]);
    expect((await tm(["attach", "t1", source, "--image", "--append"])).code).toBe(EXIT.OK);
    expect((await tm(["show", "t1", "--body"])).json().body).toBe(
      "前の本文\n\n![画面-1](./assets/画面-1-2.png)"
    );
    expect((await tm(["attach", "t1", source, "--append"])).code).toBe(EXIT.USAGE);
  });

  it("set --append は本文の末尾に段落として足す", async () => {
    await tm(["set", "t1", "--body", "一行目\n"]);
    expect((await tm(["set", "t1", "--append", "## 追記"])).code).toBe(EXIT.OK);
    expect((await tm(["show", "t1", "--body"])).json().body).toBe("一行目\n\n## 追記");
    const file = path.join(base, "append.md");
    fs.writeFileSync(file, "- a\n- b");
    await tm(["set", "t1", "--append-file", file]);
    expect((await tm(["show", "t1", "--body"])).json().body).toBe("一行目\n\n## 追記\n\n- a\n- b");
    expect((await tm(["set", "t1", "--body", "x", "--append", "y"])).code).toBe(EXIT.USAGE);
  });

  it("attach の誤り（ファイルが無い・同じ実行で足すノード）は何も置かずに断る", async () => {
    expect((await tm(["attach", "t1", path.join(base, "無い.pdf")])).code).toBe(EXIT.NOT_FOUND);
    const source = path.join(base, "a.pdf");
    fs.writeFileSync(source, "x");
    const plan = [
      { op: "attach", node: "t1", files: [source] },
      { op: "link", node: "開発", to: "開発/認証" },
    ];
    expect((await tm(["apply", JSON.stringify(plan)])).code).toBe(EXIT.CONFLICT);
    // 循環で断られたので、置いたファイルも消える。
    expect(fs.existsSync(path.join(workspace, "p1", "t1", "attachments", "a.pdf"))).toBe(false);
    expect(
      (await tm(["apply", JSON.stringify([{ op: "attach", node: "$x", files: [source] }])])).code
    ).toBe(EXIT.USAGE);
  });

  it("undo・redo は CLI の変更だけを戻す。--seq はその番号がいちばん上のときだけ", async () => {
    expect((await tm(["undo"])).code).toBe(EXIT.CONFLICT); // まだ何も無い
    const added = (await tm(["add", "誤り", "--actor", "Claude"])).json().results[0].id;
    const [latest] = (await tm(["log"])).json();
    expect((await tm(["undo", "--dry-run"])).json()).toMatchObject({
      mode: "dry-run",
      history: "undo",
      step: { seq: latest.seq, actor: "Claude" },
    });
    expect(reload().nodes[added]).toBeDefined();
    expect((await tm(["undo", "--seq", String(latest.seq + 5)])).code).toBe(EXIT.CONFLICT);
    expect((await tm(["undo", "--seq", String(latest.seq)])).code).toBe(EXIT.OK);
    expect(reload().nodes[added]).toBeUndefined();
    expect((await tm(["redo"])).code).toBe(EXIT.OK);
    expect(reload().nodes[added]).toBeDefined();

    // 画面の操作（meta の無い段）がいちばん上なら、CLI では戻さない。
    workspaceGraph.forgetWorkspace(workspace);
    await workspaceGraph.executeWorkspaceGraphCommand(
      workspace,
      { type: "update-node", nodeId: "t1", changes: { name: "画面で変えた" } },
      "tree"
    );
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
    const refused = await tm(["undo"]);
    expect(refused.code).toBe(EXIT.CONFLICT);
    expect(refused.error()).toMatchObject({ step: { origin: null } });
    expect(reload().nodes.t1.name).toBe("画面で変えた");
  });

  it("変えたノードに更新の日時が入り、止まっているもの（--stale）を探せる", async () => {
    const file = path.join(workspace, "p1", "t1", "_index.md");
    // 進行中のまま、ずっと前に最後に変えたことにする。
    fs.writeFileSync(
      file,
      fs
        .readFileSync(file, "utf8")
        .replace("status: Open", "status: In Progress\nupdated: 2020-01-01T09:00:00+09:00")
    );
    expect((await tm(["show", "t1"])).json().updated).toBe("2020-01-01T09:00:00+09:00");
    expect((await tm(["find", "--stale"])).json().map((item) => item.id)).toEqual(["t1"]);
    expect(
      (await tm(["find", "--updated-before", "2020-01-01"])).json().map((item) => item.id)
    ).toEqual(["t1"]);
    // 触ると（タグを足すだけでも）更新の日時が今になり、止まっていなくなる。
    expect((await tm(["tag", "t1", "+続き"])).code).toBe(EXIT.OK);
    expect(reload().nodes.t1.updatedAt.slice(0, 4)).not.toBe("2020");
    expect((await tm(["find", "--stale"])).json()).toEqual([]);
  });

  it("set --today / --no-today と find --today", async () => {
    expect((await tm(["set", "t1", "--today"])).code).toBe(EXIT.OK);
    expect(reload().nodes.t1.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await tm(["find", "--today"])).json().map((item) => item.id)).toEqual(["t1"]);
    expect((await tm(["show", "t1"])).json().today).toBe(reload().nodes.t1.today);
    expect((await tm(["set", "t1", "--no-today"])).code).toBe(EXIT.OK);
    expect(reload().nodes.t1.today).toBeUndefined();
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

  it("アプリが起動していれば、undo はアプリに CLI の段だけ戻すよう頼む", async () => {
    await tm(["add", "誤り", "--actor", "Claude"]);
    const [latest] = (await tm(["log"])).json();
    const history = vi.fn(async () => ({
      changed: true,
      delta: { revision: 3 },
      step: { seq: latest.seq },
    }));
    const bridge = await startCliBridge({
      dataDirectory: env.TASK_MANAGE_DATA_DIR,
      application: { execute: vi.fn(), history },
    });
    try {
      const result = await tm(["undo", "--actor", "Claude", "--reason", "誤り"]);
      expect(result.json()).toMatchObject({ mode: "app", history: "undo", revision: 3 });
      expect(history).toHaveBeenCalledWith({
        workspacePath: workspace,
        direction: "undo",
        guard: { cliOnly: true, expectSeq: latest.seq },
        source: { actor: "Claude", reason: "誤り" },
      });
    } finally {
      bridge.close();
    }
  });

  it("アプリが起動していれば、ファイルに書かずにアプリへ渡す", async () => {
    const execute = vi.fn(async () => ({
      delta: { revision: 7 },
      selectedNodeIds: [],
      recorded: { hash: "a".repeat(40), short: "aaaaaaa" },
    }));
    const bridge = await startCliBridge({
      dataDirectory: env.TASK_MANAGE_DATA_DIR,
      application: { execute },
    });
    try {
      const result = await tm(["add", "請求書", "--actor", "Claude", "--reason", "拾った"]);
      // 変更の記録はアプリが書く（記録のハッシュを返す）。
      expect(result.json()).toMatchObject({
        mode: "app",
        revision: 7,
        recorded: { short: "aaaaaaa" },
      });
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

describe("tm git（変更の記録）", () => {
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
    return {
      code,
      out: () => out,
      err: () => err,
      json: () => JSON.parse(out),
      error: () => JSON.parse(err).error,
    };
  };
  const git = async (...argv) => tm(["git", ...argv]);
  const gitJson = async (...argv) => (await tm(["git", "--json", ...argv])).json();
  const reload = () => loadWorkspaceSync(workspace).graph;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-cli-git-"));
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
    vi.restoreAllMocks();
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("同じ --actor の続きの操作は 1 件にまとめ、書く人が変わるか tm git commit で記録する（ワークスペースの外に）", async () => {
    const added = (
      await tm(["add", "請求書", "--to", "営業", "--actor", "Claude", "--reason", "拾った"])
    ).json();
    expect(added.recorded).toBeUndefined();
    await tm(["done", "t1", "--actor", "Claude", "--reason", "終えた"]);
    // まだ切れ目が来ていない（記録を待っている）。
    expect((await gitJson("status")).pending).toMatchObject({
      origin: "cli",
      actor: "Claude",
      ops: 2,
    });
    expect((await git("status")).out()).toContain("記録を待っている変更: Claude（CLI） 2 回");
    expect((await gitJson("log")).map((item) => item.origin)).toEqual(["start"]);
    // 書く人が変わったので、Claude の 2 回を 1 件にする。
    await tm(["done", "t2", "--actor", "Codex"]);
    const log = await gitJson("log");
    expect(log.map((item) => [item.origin, item.actor, item.message])).toEqual([
      ["cli", "Claude", "拾った・終えた（2 回）"],
      ["start", null, "記録を始める"],
    ]);
    expect(log[0]).toMatchObject({
      hash: expect.stringMatching(/^[0-9a-f]{40}$/),
      nodes: 2,
      ops: 2,
      seqs: "1-2",
    });
    // tm git commit: 作業の区切りに、待っている変更をいま記録する。
    const committed = await git("commit", "-m", "認証を終える");
    expect(committed.out()).toMatch(/^\[main [0-9a-f]{7}\] 認証を終える\n {2}1 ノード\n$/);
    expect((await git("commit")).out()).toContain("記録を待っている変更はありません");
    // 記録はアプリのデータの置き場所に。ワークスペースには .git を作らない。
    expect(fs.existsSync(path.join(workspace, ".git"))).toBe(false);
    expect(fs.readdirSync(path.join(base, "data", "history"))).toEqual(["root.git"]);
    // 人が読む形（git log --oneline・tree）
    const oneline = (await git("log", "--oneline", "-n", "1")).out();
    expect(oneline).toMatch(/^[0-9a-f]{7} \(HEAD -> main\) 認証を終える\n$/);
    const tree = (await git("tree")).out();
    expect(tree).toContain("拾った・終えた（2 回）  — Claude · CLI");
    expect(tree.split("\n")[0]).toMatch(/^\* [0-9a-f]{7} \(HEAD -> main\)/);
  });

  it("show・diff・grep・status・tag", async () => {
    await tm(["set", "t1", "--name", "見積書を送った", "--body", "金額は 12 万円"]);
    await git("commit");
    await tm(["move", "t2", "--to", "営業"]);
    await git("commit");
    const shown = await gitJson("show", "HEAD~1");
    expect(shown.nodes).toEqual([
      expect.objectContaining({ id: "t1", change: "changed", fields: ["name", "body"] }),
    ]);
    expect((await git("show", "HEAD~1", "-p")).out()).toContain("+金額は 12 万円");
    // その時点のノード（いまの名前で指せる）
    const old = await gitJson("show", "HEAD~2:見積書を送った");
    expect(old.node).toMatchObject({ id: "t1", name: "見積書を送る" });
    expect((await git("show", "HEAD~2:t1")).out()).toContain("name: 見積書を送る");
    expect((await git("show", "HEAD~9:t1")).code).toBe(EXIT.NOT_FOUND);

    const diff = await gitJson("diff", "HEAD~2");
    const byId = Object.fromEntries(diff.nodes.map((item) => [item.id, item]));
    expect(byId.t1.fields).toEqual(["name", "body"]);
    expect(byId.t2.fields).toEqual(["parents"]);
    expect((await git("diff", "HEAD~2", "--nodes")).out()).toContain("~ 見積書を送った  t1");
    expect((await git("diff", "HEAD~2", "--name-status", "--", "t2")).out()).toBe(
      "M\tp2/t2/_index.md\n"
    );
    expect((await gitJson("grep", "12 万円"))[0]).toMatchObject({ path: "p1/t1/_index.md" });
    expect(await gitJson("grep", "12 万円", "HEAD~2")).toEqual([]);

    expect((await gitJson("status")).clean).toBe(true);
    fs.appendFileSync(path.join(workspace, "p2", "_project.md"), "\n外で書いた\n");
    const status = await gitJson("status");
    expect(status.clean).toBe(false);
    expect(status.nodes).toEqual([expect.objectContaining({ id: "p2", fields: ["body"] })]);
    expect((await git("diff")).out()).toContain("+外で書いた");
    // 読む前に、外の変更を記録する。
    const [latest] = await gitJson("log", "-n", "1");
    expect(latest).toMatchObject({ origin: "external", message: "アプリの外での変更を取り込み" });

    expect((await git("tag", "整理の前", "HEAD~1")).code).toBe(EXIT.OK);
    expect((await git("tag", "整理の前")).code).toBe(EXIT.CONFLICT);
    expect((await git("tag", "--bad")).code).toBe(EXIT.USAGE);
    expect((await gitJson("tag", "-l"))[0]).toMatchObject({ name: "整理の前" });
    expect((await gitJson("log", "整理の前"))[0].tags).toEqual(["整理の前"]);
  });

  it("restore はその時点の姿を 1 件の変更として足し、元に戻す・前の記録へ戻すのどちらでも戻せる", async () => {
    const before = (await gitJson("log", "-n", "1"))[0];
    const added = (await tm(["add", "請求書", "--to", "営業"])).json();
    await tm(["done", "t1"]);
    await tm(["move", "t2", "--to", "営業"]);
    const preview = await gitJson("restore", `--source=${before.short}`, "--dry-run");
    expect(preview).toMatchObject({ mode: "dry-run", changed: true });
    expect(preview.changes.map((item) => [item.id, item.change])).toEqual(
      expect.arrayContaining([
        [added.results[0].id, "removed"],
        ["t1", "changed"],
        ["t2", "changed"],
      ])
    );
    expect(reload().nodes[added.results[0].id]).toBeDefined();

    // 一部だけ戻す
    const partial = await gitJson("restore", `--source=${before.short}`, "--", "t1");
    expect(partial.changes.map((item) => item.id)).toEqual(["t1"]);
    expect(reload().nodes.t1.status).toBe("Open");
    expect(reload().nodes.t2.parents[0].id).toBe("p1");

    const all = await tm([
      "git",
      "restore",
      "--source",
      before.short,
      "--actor",
      "Claude",
      "--reason",
      "整理をやり直す",
    ]);
    expect(all.code).toBe(EXIT.OK);
    expect(all.out()).toContain("戻しました（ワークスペースで）: 2 件");
    let graph = reload();
    expect(graph.nodes[added.results[0].id]).toBeUndefined();
    expect(graph.nodes.t2.parents[0].id).toBe("p2");
    const [restoreCommit] = await gitJson("log", "-n", "1");
    expect(restoreCommit).toMatchObject({
      origin: "cli",
      actor: "Claude",
      message: "整理をやり直す",
      restoreOf: before.hash,
    });
    expect((await git("tree", "-n", "1")).out()).toContain(`↩ ${before.short} 整理をやり直す`);
    // 前の記録は消えない。戻す前の時点へもう一度戻せば、戻したことが戻る。
    // 記録: 始める・3 回の CLI の操作（戻す前に記録）・一部だけ戻す・全部戻す
    expect((await gitJson("log")).length).toBe(4);
    await git("restore", "--source=HEAD~1");
    graph = reload();
    expect(graph.nodes[added.results[0].id]).toBeDefined();
    expect(graph.nodes.t2.parents[0].id).toBe("p1");
    // 戻すのも、元に戻す履歴の 1 段（tm undo で戻せる）。
    expect((await tm(["undo"])).code).toBe(EXIT.OK);
    expect(reload().nodes[added.results[0].id]).toBeUndefined();
    // 変わらないなら何も足さない。
    const again = await gitJson("restore", "--source=HEAD");
    expect(again.changed).toBe(false);
  });

  it("restore で戻したノードの、消えた画像・添付をその時点から書き戻す", async () => {
    const file = path.join(base, "見積.pdf");
    fs.writeFileSync(file, "PDF");
    await tm(["attach", "t1", file]);
    await git("commit");
    const [withFile] = await gitJson("log", "-n", "1");
    await tm(["archive", "t1"]);
    // 人がフォルダーごと消した。
    fs.rmSync(path.join(workspace, "p1", "t1"), { recursive: true, force: true });
    // 次の tm は新しいプロセス（読み込み済みの状態を持たない）。
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
    expect(reload().nodes.t1).toBeUndefined();
    const restoredRun = await git("--json", "restore", `--source=${withFile.short}`, "--", "t1");
    if (restoredRun.code) throw new Error(restoredRun.err());
    const restored = restoredRun.json();
    expect(restored.changes).toEqual([expect.objectContaining({ id: "t1", change: "added" })]);
    const graph = reload();
    expect(graph.nodes.t1.attachments).toHaveLength(1);
    const location = loadWorkspaceSync(workspace).locations.get("t1");
    expect(
      fs.readFileSync(path.join(workspace, location.dir, "attachments", "見積.pdf"), "utf8")
    ).toBe("PDF");
  });

  it("一部だけ戻すとき、親子のつながりが切れるなら断る", async () => {
    const [start] = await gitJson("log", "-n", "1");
    const added = (await tm(["add", "親", "--to", "営業"])).json();
    await tm(["add", "子", "--to", added.results[0].id]);
    // 親だけを「無かった時点」へ戻すと、子の親が無くなる。
    const refused = await git(
      "--json",
      "restore",
      `--source=${start.short}`,
      "--",
      added.results[0].id
    );
    expect(refused.code).toBe(EXIT.CONFLICT);
    expect(refused.error().message).toContain("子の「子」の親が無くなります");
    expect(reload().nodes[added.results[0].id]).toBeDefined();
    expect((await git("restore", `--source=${start.short}`, "--", "無いノード")).code).toBe(
      EXIT.NOT_FOUND
    );
  });

  it("revert はその記録の変更だけを取り消し、その後に変わったノードがあれば断る", async () => {
    await tm(["set", "t1", "--name", "見積", "--reason", "名前を短く"]);
    await git("commit");
    await tm(["tag", "t2", "+重要"]);
    const reverted = await gitJson("revert", "HEAD~1");
    expect(reverted.changes).toEqual([
      expect.objectContaining({ id: "t1", change: "changed", fields: ["name"] }),
    ]);
    expect(reload().nodes.t1.name).toBe("見積書を送る");
    expect(reload().nodes.t2.tags).toEqual(["重要"]);
    const [latest] = await gitJson("log", "-n", "1");
    expect(latest.message).toBe("取り消し: 「名前を短く」");
    expect(latest.revertOf).toBe(reverted.commit);

    await tm(["set", "t2", "--name", "認証（新）"]);
    await git("commit");
    await tm(["set", "t2", "--name", "認証（改）"]);
    const conflict = await git("revert", "HEAD~1", "--json");
    expect(conflict.code).toBe(EXIT.CONFLICT);
    expect(conflict.error().conflicts).toEqual([
      expect.objectContaining({ id: "t2", fields: ["name"] }),
    ]);
    expect(reload().nodes.t2.name).toBe("認証（改）");
    expect((await git("revert", "HEAD~99")).code).toBe(EXIT.NOT_FOUND);
  });

  it("決まったサブコマンド・オプション・時点の形だけを受け付ける", async () => {
    for (const argv of [
      ["commit", "--amend"],
      ["commit", "-m", "x", "t1"],
      ["reset", "--hard", "HEAD~1"],
      ["checkout", "HEAD~1"],
      ["config", "core.pager", "sh"],
      ["log", "--exec=sh"],
      ["log", "--output=/tmp/x"],
      ["diff", "--ext-diff", "HEAD"],
      ["log", "HEAD;rm -rf /"],
      ["log", "--all"],
      ["show", "../../etc/passwd:t1"],
      ["log", "-c", "core.pager=sh"],
      ["grep", "--open-files-in-pager=sh", "x"],
    ]) {
      const result = await git(...argv);
      expect([argv, result.code]).toEqual([argv, EXIT.USAGE]);
    }
    expect((await git("log", "@{2001-01-01}")).code).toBe(EXIT.NOT_FOUND);
    // パターンは -e で渡すので、- で始まる文字も探せる。
    await tm(["set", "t1", "--body", "--open-files-in-pager=x"]);
    await git("commit");
    expect((await gitJson("grep", "-F", "-e", "--open-files-in-pager=x")).length).toBe(1);
    expect((await git("help")).out()).toContain("tm git restore --source=<時点>");
  });

  it("利用者の git の設定・環境変数・ワークスペースの .git に左右されず、触れもしない", async () => {
    const { execFileSync } = await import("child_process");
    const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: base };
    const hooks = path.join(base, "hooks");
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const globalConfig = path.join(base, "gitconfig");
    fs.writeFileSync(
      globalConfig,
      `[commit]\n\tgpgsign = true\n[core]\n\thooksPath = ${hooks}\n\tautocrlf = true\n[user]\n\tname = 利用者\n`
    );
    // ワークスペースそのものを、利用者が git で管理している。
    execFileSync("git", ["init", "-q", workspace], { env: gitEnv });
    execFileSync("git", ["-C", workspace, "add", "-A"], { env: gitEnv });
    execFileSync(
      "git",
      [
        "-C",
        workspace,
        "-c",
        "user.email=u@x",
        "-c",
        "user.name=u",
        "commit",
        "-q",
        "--no-verify",
        "--no-gpg-sign",
        "-m",
        "利用者の記録",
      ],
      { env: gitEnv }
    );
    const userHead = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { env: gitEnv })
      .toString()
      .trim();
    const saved = { ...process.env };
    Object.assign(process.env, {
      GIT_CONFIG_GLOBAL: globalConfig,
      GIT_DIR: path.join(workspace, ".git"),
      GIT_WORK_TREE: base,
      GIT_INDEX_FILE: path.join(base, "index"),
      GIT_AUTHOR_NAME: "環境",
    });
    try {
      const result = await tm(["set", "t1", "--body", "一行目\n二行目", "--actor", "Claude"]);
      expect(result.code).toBe(EXIT.OK);
      expect((await git("commit")).code).toBe(EXIT.OK);
      const [latest] = await gitJson("log", "-n", "1");
      expect(latest).toMatchObject({ author: "Claude", origin: "cli" });
      const shown = (await git("show", "HEAD:t1")).out();
      expect(shown).toContain("一行目\n二行目");
      expect(shown).not.toContain("\r");
      // 記録に .git の中身は入らない。
      const files = (await gitJson("show", "HEAD~1")).nodes;
      expect(files.every((item) => !String(item.id).includes(".git"))).toBe(true);
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
    // 利用者のリポジトリには記録を足さない。
    expect(
      execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { env: gitEnv }).toString().trim()
    ).toBe(userHead);
    const internal = path.join(base, "data", "history", "root.git");
    const tracked = execFileSync(
      "git",
      ["--git-dir", internal, "ls-tree", "-r", "--name-only", "HEAD"],
      {
        env: { ...gitEnv, GIT_CONFIG_GLOBAL: "/dev/null" },
      }
    ).toString();
    expect(tracked).not.toMatch(/(^|\n)\.git\//);
    expect(tracked).not.toMatch(/\.task-manage\//);
  });

  it("--under でノードの配下に絞る（log・restore・revert。親子のつながりで決める）", async () => {
    // Claude が t1 を「営業」から「開発」へ移し、「開発」の t2 の名前も変えた。
    await tm(["move", "t1", "--to", "開発", "--actor", "Claude"]);
    await tm(["set", "t2", "--name", "認証（新）", "--actor", "Claude"]);
    await git("commit", "-m", "整理");
    await tm(["set", "t2", "--name", "認証2", "--actor", "Codex"]);
    await git("commit");
    // 「営業」の配下に触れた記録だけ（t1 は「営業」のフォルダーで作ったので、移したあとも当たる）。
    expect((await gitJson("log", "--under", "営業")).map((item) => item.message)).toEqual([
      "整理",
      "記録を始める",
    ]);
    expect((await gitJson("log", "--under=営業", "-n", "1"))[0].message).toBe("整理");
    // 「営業」の配下だけを戻すと、t1 だけが戻り、「開発」から外れる。
    const preview = await git("restore", "--source=HEAD~2", "--under", "営業", "--dry-run");
    expect(preview.out()).toContain("「営業」の配下で 戻すと変わるもの");
    expect(preview.out()).toContain("配下の外にも影響");
    expect(preview.out()).toContain("> 見積書を送る  t1  「開発」から外れる");
    const reverted = await gitJson("revert", "HEAD~1", "--under=営業");
    expect(reverted.scope).toEqual({ id: "p1", name: "営業" });
    expect(reverted.changes.map((item) => item.id)).toEqual(["t1"]);
    expect(reload().nodes.t1.parents.map((link) => link.id)).toEqual(["p1"]);
    expect(reload().nodes.t2.name).toBe("認証2");
    expect((await gitJson("log", "-n", "1"))[0]).toMatchObject({
      scope: "p1",
      message: "取り消し: 「整理」（「営業」の配下 1 件）",
    });
    expect((await git("restore", "--source=HEAD", "--under", "無いノード")).code).toBe(
      EXIT.NOT_FOUND
    );
    // 外で作って配下へ入れ、また外へ移したノード（Inbox から「営業」へ、「営業」から「開発」へ）も、
    // 親のつながりで当たる。
    await tm(["move", "t2", "--to", "営業"]);
    await git("commit", "-m", "営業へ入れる");
    await tm(["move", "t2", "--to", "開発"]);
    await git("commit", "-m", "開発へ戻す");
    expect(
      (await gitJson("log", "--under", "営業", "-n", "2")).map((item) => item.message)
    ).toEqual(["開発へ戻す", "営業へ入れる"]);
  });

  it("アプリが起動していれば、そろえる・戻すをアプリに頼む", async () => {
    await tm(["done", "t1"]);
    const syncHistory = vi.fn(async () => ({ synced: true }));
    const revision = vi.fn(async () => ({
      changed: true,
      commit: "b".repeat(40),
      source: "b".repeat(40),
      changes: [{ id: "t1", name: "見積書を送る", change: "changed", fields: ["status"] }],
      conflicts: [],
      problems: [],
      unchanged: [],
      revision: 9,
      recorded: { hash: "c".repeat(40), short: "ccccccc" },
    }));
    const bridge = await startCliBridge({
      dataDirectory: env.TASK_MANAGE_DATA_DIR,
      application: { execute: vi.fn(), syncHistory, revision },
    });
    try {
      expect((await gitJson("log")).length).toBe(1);
      expect(syncHistory).toHaveBeenCalledWith({
        workspacePath: workspace,
        cut: false,
        subject: undefined,
      });
      // tm git commit も、アプリに頼む（アプリが待っている変更を持っている）。
      expect((await git("commit", "-m", "区切り")).code).toBe(EXIT.OK);
      expect(syncHistory).toHaveBeenLastCalledWith({
        workspacePath: workspace,
        cut: true,
        subject: "区切り",
      });
      const restored = await gitJson("restore", "--source=HEAD~1", "--actor", "Claude", "--", "t1");
      expect(restored).toMatchObject({ mode: "app", changed: true, revision: 9 });
      expect(revision).toHaveBeenCalledWith({
        workspacePath: workspace,
        action: "restore",
        rev: "HEAD~1",
        nodes: ["t1"],
        dryRun: false,
        source: { actor: "Claude", reason: undefined },
      });
      // 書かずにアプリに任せる。
      expect(reload().nodes.t1.status).toBe("Completed");
      revision.mockRejectedValueOnce(
        Object.assign(new Error("取り消せません"), { code: "CONFLICT" })
      );
      expect((await git("revert", "HEAD")).code).toBe(EXIT.CONFLICT);
      // status はそろえない（アプリに頼まない）。
      syncHistory.mockClear();
      await git("status");
      expect(syncHistory).not.toHaveBeenCalled();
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
    // 消せるのは統合の元だけ（行き先の本文を同じまとまりで書き換えていること）。
    const merged = { type: "delete-node", nodeId: "b", mergedInto: "a" };
    const body = { type: "update-node", nodeId: "a", changes: { body: "…" } };
    expect(() => assertCliCommand(batch([merged, body]))).not.toThrow();
    expect(() => assertCliCommand(batch([merged]))).toThrow();
    expect(() =>
      assertCliCommand(
        batch([
          { ...merged, mergedInto: "b" },
          { ...body, nodeId: "b" },
        ])
      )
    ).toThrow();
    expect(() => assertCliCommand(batch([{ type: "copy" }]))).toThrow();
    expect(() => assertCliCommand(batch([]))).toThrow();
    expect(() => assertCliCommand({ type: "update-node" })).toThrow();
  });
});
