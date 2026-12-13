import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { run, EXIT } = require("../../cli/tm.js");
const { planOps } = require("../../core/ops/index.js");
const { headingsOf } = require("../../core/ops/restructure.js");
const { loadWorkspaceSync } = require("../../core/store/loader.js");
const workspaceGraph = require("../../core/workspace-graph.js");
const { writeWorkspaceFiles } = require("../../tools/workspace-fixture.js");

const node = (id, name, parents, extra = {}) => ({
  id,
  name,
  parents: parents.map((parent, order) => ({ id: parent, order })),
  createdAt: "2026-11-01T09:00:00+09:00",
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
  node("a", "見積", ["p1"], {
    status: "Open",
    dueDate: "2026-12-20",
    tags: ["客先"],
    body: "見積の本文\n",
  }),
  node("b", "見積もり", ["p2"], {
    status: "In Progress",
    startDate: "2026-12-01",
    tags: ["急ぎ", "客先"],
    body: "重複した本文。[[認証]] を見る\n",
  }),
  node("c", "認証", ["p2"], { body: "[[見積もり]] と [[見積もり|あの件]] と [[開発/見積もり]]\n" }),
  node("d", "子", ["b"], { body: "" }),
  node("e", "議事録", ["p1"], {
    tags: ["会議"],
    body: "前書き\n\n## 決めたこと\n\n- A にする\n- [[認証]]\n\n## 宿題\n\n```\n# コードの中は見出しではない\n```\n\n# 付録\n\n残る\n",
  }),
];

function memoryGraph(nodes = NODES) {
  return {
    schemaVersion: 1,
    workspaceId: "w",
    rootId: "root",
    inboxId: "inbox",
    revision: 1,
    nodes: Object.fromEntries(nodes.map((item) => [item.id, structuredClone(item)])),
  };
}

let counter = 0;
const newId = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;
const plan = (ops, graph = memoryGraph()) => planOps(graph, ops, { newId });

describe("rename・merge・split（planOps）", () => {
  beforeEach(() => {
    counter = 0;
  });

  it("rename は名前を変え、そのノードを指すリンクを書き換える（表示の文字は残す）", () => {
    const { graph, results } = plan([{ op: "rename", node: "b", name: "見積書" }]);
    expect(graph.nodes.b.name).toBe("見積書");
    expect(graph.nodes.c.body).toBe("[[見積書]] と [[見積書|あの件]] と [[見積書]]\n");
    expect(results[0]).toMatchObject({
      op: "rename",
      id: "b",
      from: "見積もり",
      relinked: [{ id: "c", count: 3 }],
    });
  });

  it("rename で名前が重なると、リンクは [[親/名前]] になり、ほかのノードへのリンクも保つ", () => {
    const graph0 = memoryGraph();
    graph0.nodes.c.body = "[[見積]] と [[見積もり]]\n";
    const { graph } = plan([{ op: "rename", node: "b", name: "見積" }], graph0);
    // [[見積]] は営業の見積（a。並び順が同じなら id の順で先）のまま。[[見積もり]] は
    // 開発の b を指すよう [[開発/見積]] になる。
    expect(graph.nodes.c.body).toBe("[[見積]] と [[開発/見積]]\n");
  });

  it("merge は本文を「## 元の名前」で足し、タグを合わせ、無い値だけ移し、子を移して元を消す", () => {
    const { graph, results, command } = plan([{ op: "merge", nodes: ["b"], into: "a" }]);
    expect(graph.nodes.b).toBeUndefined();
    const target = graph.nodes.a;
    expect(target.tags).toEqual(["客先", "急ぎ"]);
    expect(target.status).toBe("Open"); // 行き先の値を残す
    expect(target.startDate).toBe("2026-12-01"); // 行き先に無いので移す
    expect(target.body).toBe(
      "見積の本文\n\n## 見積もり\n\n> 統合前: 状態 進行中（行き先は 未着手）・置き場所 開発・作成 2026-11-01\n\n重複した本文。[[認証]] を見る\n"
    );
    expect(graph.nodes.d.parents.map((parent) => parent.id)).toEqual(["a"]);
    // 元へのリンクは行き先へ（[[開発/見積もり]] の形も）。
    expect(graph.nodes.c.body).toBe("[[見積]] と [[見積|あの件]] と [[見積]]\n");
    expect(results[0]).toMatchObject({ op: "merge", id: "a", merged: [{ id: "b" }] });
    expect(command.commands.some((cmd) => cmd.type === "delete-node" && cmd.nodeId === "b")).toBe(
      true
    );
  });

  it("merge で行き先も置かれている所は、置き場所として書き残さない", () => {
    const graph0 = memoryGraph();
    graph0.nodes.b.parents = [{ id: "p1", order: 1 }];
    const { graph } = plan([{ op: "merge", nodes: ["b"], into: "a" }], graph0);
    expect(graph.nodes.a.body).toContain(
      "> 統合前: 状態 進行中（行き先は 未着手）・作成 2026-11-01"
    );
  });

  it("merge --keep-places は元の親の下にも行き先を置き、置き場所を 1 行に残さない", () => {
    const { graph } = plan([{ op: "merge", nodes: ["b"], into: "a", keepPlaces: true }]);
    expect(graph.nodes.a.parents.map((parent) => parent.id)).toEqual(["p1", "p2"]);
    expect(graph.nodes.a.body).not.toContain("置き場所");
  });

  it("merge は保護されたノード・行き先が元の下・リッチテキスト・コピーしていない添付を断る", () => {
    expect(() => plan([{ op: "merge", nodes: ["inbox"], into: "a" }])).toThrow(/Inbox/);
    expect(() => plan([{ op: "merge", nodes: ["b"], into: "d" }])).toThrow(/下にあります/);
    const graph = memoryGraph();
    graph.nodes.b.format = "quill";
    expect(() => plan([{ op: "merge", nodes: ["b"], into: "a" }], graph)).toThrow(/リッチテキスト/);
    const withFile = memoryGraph();
    withFile.nodes.b.body = "![図](./assets/図.png)";
    expect(() => plan([{ op: "merge", nodes: ["b"], into: "a" }], withFile)).toThrow(/コピー/);
  });

  it("merge は前処理でコピーした画像の参照を書き換え、添付を足し、見つからないものを残す", () => {
    const graph0 = memoryGraph();
    graph0.nodes.b.body = "![図](./assets/図.png)";
    const { graph } = plan(
      [
        {
          op: "merge",
          nodes: ["b"],
          into: "a",
          staged: {
            b: {
              paths: { "./assets/図.png": "./assets/図-2.png" },
              attachments: [{ name: "仕様.pdf", relativePath: "./attachments/仕様.pdf", size: 3 }],
              missing: ["古い.xlsx"],
            },
          },
        },
      ],
      graph0
    );
    expect(graph.nodes.a.body).toContain("![図](./assets/図-2.png)");
    expect(graph.nodes.a.body).toContain("見つからなかったファイル 古い.xlsx");
    expect(graph.nodes.a.attachments).toMatchObject([
      { name: "仕様.pdf", relativePath: "./attachments/仕様.pdf" },
    ]);
  });

  it("見出しはコードブロックの中を数えない", () => {
    expect(headingsOf(NODES[8].body.split("\n")).map((item) => item.text)).toEqual([
      "決めたこと",
      "宿題",
      "付録",
    ]);
  });

  it("split は既定でいちばん浅い見出しで分け、--level で深さを選ぶ。元の本文はリンクの行になる", () => {
    const { graph, results } = plan([{ op: "split", node: "e", level: 2 }]);
    const created = results[0].created;
    expect(created.map((item) => item.name)).toEqual(["決めたこと", "宿題"]);
    const [decided, todo] = created.map((item) => graph.nodes[item.id]);
    expect(decided.parents[0].id).toBe("e");
    expect(decided.tags).toEqual(["会議"]);
    expect(decided.body).toBe("- A にする\n- [[認証]]\n");
    expect(todo.body).toBe("```\n# コードの中は見出しではない\n```\n");
    expect(graph.nodes.e.body).toBe("前書き\n\n- [[決めたこと]]\n- [[宿題]]\n# 付録\n\n残る\n");
    // 既定（いちばん浅い見出し = 1）は「付録」だけ。
    const top = plan([{ op: "split", node: "e" }]);
    expect(top.results[0].created.map((item) => item.name)).toEqual(["付録"]);
  });

  it("split --as siblings は同じ親の下、元の直後に置く。名前が重なれば (2)", () => {
    const graph0 = memoryGraph();
    graph0.nodes.z = node("z", "宿題", ["p1"]);
    const { graph, results } = plan([{ op: "split", node: "e", level: 2, as: "siblings" }], graph0);
    const [first, second] = results[0].created;
    expect(second.name).toBe("宿題 (2)");
    const order = (id) => graph.nodes[id].parents.find((parent) => parent.id === "p1").order;
    expect(order(first.id)).toBe(order("e") + 1);
    expect(order(second.id)).toBe(order("e") + 2);
    expect(graph.nodes.e.body).toContain("- [[決めたこと]]\n- [[宿題 (2)]]");
  });

  it("split は見出しが無い・画像の参照がある・リッチテキストを断る", () => {
    expect(() => plan([{ op: "split", node: "a" }])).toThrow(/見出し/);
    const graph = memoryGraph();
    graph.nodes.e.body = "## 図\n\n![図](./assets/図.png)\n";
    expect(() => plan([{ op: "split", node: "e" }], graph)).toThrow(/画像・添付/);
  });
});

describe("tm rename・merge・split・move-attachment・links（アプリが起動していないとき）", () => {
  let base;
  let workspace;
  let env;
  const tm = async (argv) => {
    let out = "";
    let err = "";
    const code = await run(argv, {
      env,
      stdout: (text) => (out += text),
      stderr: (text) => (err += text),
      readStdin: () => "",
    });
    return { code, json: () => JSON.parse(out), error: () => JSON.parse(err).error };
  };
  const reload = () => loadWorkspaceSync(workspace).graph;
  const undoInApp = async () => {
    workspaceGraph.forgetWorkspace(workspace);
    await workspaceGraph.undoWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
  };

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-cli-restructure-"));
    workspace = path.join(base, "ws");
    writeWorkspaceFiles(workspace, NODES, { inboxId: "inbox" });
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

  const folderOf = (id) => {
    const { locations } = loadWorkspaceSync(workspace);
    return path.join(workspace, locations.get(id).dir);
  };

  it("名前の中の / は \\/ で指す。出力の path も同じ書き方。JSON では名前の列でも指せる", async () => {
    await tm(["add", "12/10 定例", "--to", "営業"]);
    const shown = (await tm(["show", "営業/12\\/10 定例"])).json();
    expect(shown).toMatchObject({ name: "12/10 定例", path: "営業/12\\/10 定例" });
    // 出力の path をそのまま指定に使える。
    expect((await tm(["show", shown.path])).json().id).toBe(shown.id);
    // エスケープせずに書くと当てず、書き方を候補で返す。
    const missed = await tm(["show", "12/10 定例"]);
    expect(missed.code).toBe(EXIT.NOT_FOUND);
    expect(missed.error()).toMatchObject({
      candidates: [{ id: shown.id, path: "営業/12\\/10 定例" }],
    });
    const applied = await tm([
      "apply",
      JSON.stringify([{ op: "tag", node: { path: ["12/10 定例"] }, add: ["会議"] }]),
    ]);
    expect(applied.code).toBe(EXIT.OK);
    expect(reload().nodes[shown.id].tags).toEqual(["会議"]);
  });

  it("links はこのノードから・このノードへのリンクと、行き先の無いリンクを返す", async () => {
    const links = (await tm(["links", "b"])).json();
    expect(links.out).toEqual([{ text: "認証", id: "c", name: "認証", line: 1 }]);
    expect(links.in.map((item) => [item.id, item.text])).toEqual([
      ["c", "見積もり"],
      ["c", "見積もり"],
      ["c", "開発/見積もり"],
    ]);
    await tm(["set", "a", "--body", "[[無いもの]]"]);
    expect((await tm(["links", "--broken"])).json()).toEqual([
      { id: "a", name: "見積", text: "無いもの", line: 1 },
    ]);
    const tree = (await tm(["tree", "p2", "--with", "links"])).json();
    expect(tree.children.find((item) => item.id === "b").links).toEqual(["c"]);
  });

  it("rename はファイルに書き、1 回の元に戻すでリンクも戻る", async () => {
    const result = await tm(["rename", "b", "見積書", "--actor", "Claude"]);
    expect(result.code).toBe(EXIT.OK);
    expect(reload().nodes.c.body).toBe("[[見積書]] と [[見積書|あの件]] と [[見積書]]");
    expect((await tm(["log"])).json()[0]).toMatchObject({ actor: "Claude", nodes: 2 });
    await undoInApp();
    const graph = reload();
    expect(graph.nodes.b.name).toBe("見積もり");
    expect(graph.nodes.c.body).toBe("[[見積もり]] と [[見積もり|あの件]] と [[開発/見積もり]]");
  });

  it("merge は画像・添付を行き先へコピーし、元をごみ箱へ。元に戻すで元のファイルごと戻る", async () => {
    const source = folderOf("b");
    fs.mkdirSync(path.join(source, "assets"), { recursive: true });
    fs.mkdirSync(path.join(source, "attachments"), { recursive: true });
    fs.writeFileSync(path.join(source, "assets", "図.png"), "png");
    fs.writeFileSync(path.join(source, "attachments", "仕様.pdf"), "pdf");
    await tm(["set", "b", "--body", "![図](./assets/図.png)"]);
    workspaceGraph.forgetWorkspace(workspace);
    // 添付の一覧は画面で付けたものとして書く。
    await workspaceGraph.executeWorkspaceGraphCommand(
      workspace,
      {
        type: "update-node",
        nodeId: "b",
        changes: {
          attachments: [
            { id: "f1", name: "仕様.pdf", relativePath: "./attachments/仕様.pdf", size: 3 },
            { id: "f2", name: "無い.pdf", relativePath: "./attachments/無い.pdf", size: 3 },
          ],
        },
      },
      "tree"
    );
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);

    const dry = await tm(["merge", "b", "--into", "a", "--dry-run"]);
    expect(dry.code).toBe(EXIT.OK);
    expect(fs.existsSync(path.join(folderOf("a"), "assets"))).toBe(false);

    const result = await tm(["merge", "見積もり", "--into", "a", "--actor", "Claude"]);
    expect(result.code).toBe(EXIT.OK);
    const graph = reload();
    expect(graph.nodes.b).toBeUndefined();
    const target = folderOf("a");
    expect(fs.readFileSync(path.join(target, "assets", "図.png"), "utf8")).toBe("png");
    expect(fs.readFileSync(path.join(target, "attachments", "仕様.pdf"), "utf8")).toBe("pdf");
    expect(graph.nodes.a.body).toContain("![図](./assets/図.png)");
    expect(graph.nodes.a.body).toContain("見つからなかったファイル 無い.pdf");
    expect(graph.nodes.a.attachments.map((item) => item.name)).toEqual(["仕様.pdf"]);
    expect(graph.nodes.d.parents[0].id).toBe("a");

    await undoInApp();
    const back = reload();
    expect(back.nodes.b.name).toBe("見積もり");
    expect(fs.readFileSync(path.join(folderOf("b"), "assets", "図.png"), "utf8")).toBe("png");
    expect(back.nodes.d.parents[0].id).toBe("b");
  });

  it("split は子を作り、元の本文をリンクの行にする", async () => {
    const result = await tm(["split", "議事録", "--level", "2"]);
    expect(result.code).toBe(EXIT.OK);
    const created = result.json().results[0].created;
    const graph = reload();
    expect(created.map((item) => graph.nodes[item.id].parents[0].id)).toEqual(["e", "e"]);
    expect(graph.nodes.e.body).toContain("- [[決めたこと]]\n- [[宿題]]");
    expect((await tm(["split", "a"])).code).toBe(EXIT.USAGE);
  });

  it("move-attachment は添付を移動先へコピーして一覧を移す（元のファイルは消さない）", async () => {
    const file = path.join(base, "提案書.pdf");
    fs.writeFileSync(file, "pdf");
    await tm(["attach", "a", file]);
    expect((await tm(["move-attachment", "a", "--to", "c"])).code).toBe(EXIT.USAGE);
    expect((await tm(["move-attachment", "a", "無い.pdf", "--to", "c"])).code).toBe(EXIT.NOT_FOUND);
    const result = await tm(["move-attachment", "a", "提案書.pdf", "--to", "c"]);
    expect(result.code).toBe(EXIT.OK);
    expect(result.json().results[0].files).toEqual([
      { name: "提案書.pdf", from: "./attachments/提案書.pdf", to: "./attachments/提案書.pdf" },
    ]);
    const graph = reload();
    expect(graph.nodes.a.attachments).toEqual([]);
    expect(graph.nodes.c.attachments.map((item) => item.name)).toEqual(["提案書.pdf"]);
    expect(fs.existsSync(path.join(folderOf("c"), "attachments", "提案書.pdf"))).toBe(true);
    expect(fs.existsSync(path.join(folderOf("a"), "attachments", "提案書.pdf"))).toBe(true);
    // --all（a には元のファイルが残っているので、名前は重ならないように -2 を付ける）
    await tm(["attach", "c", file]);
    expect((await tm(["move-attachment", "c", "--all", "--to", "a"])).code).toBe(EXIT.OK);
    expect(reload().nodes.a.attachments.map((item) => item.relativePath)).toEqual([
      "./attachments/提案書-2.pdf",
      "./attachments/提案書-2-2.pdf",
    ]);
  });
});
