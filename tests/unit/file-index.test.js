import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { setIndexRoot, withIndex, FileIndex } = require("../../core/store/file-index.js");
const { loadWorkspace } = require("../../core/store/loader.js");
const { searchNodes } = require("../../core/store/search.js");
const query = require("../../core/query/index.js");
const history = require("../../core/history/repo.js");
const workspaceGraph = require("../../core/workspace-graph.js");
const { writeWorkspaceFiles } = require("../../tools/workspace-fixture.js");
const { run } = require("../../cli/tm.js");

const node = (id, name, parent, extra = {}) => ({
  id,
  name,
  parents: parent ? [{ id: parent, order: 0 }] : [],
  createdAt: "2026-11-01",
  body: "",
  format: "markdown",
  tags: [],
  ...extra,
});
const file = (name) => ({
  id: `./attachments/${name}`,
  name,
  relativePath: `./attachments/${name}`,
  size: 1,
});
const NODES = [
  node("root", "WS"),
  node("p1", "営業", "root", { body: "契約書を送る。API_v2 (draft)" }),
  node("t1", "見積書 V2", "p1", { body: "業務の契約 書類\nsee [[設計]]", tags: ["至急"] }),
  node("t2", "設計", "p1", {
    body: "😀絵文字😀です。a-b_c.md 100%",
    attachments: [file("契約_35.xlsx")],
  }),
  node("t3", "Quill", "p1", {
    format: "quill",
    body: { ops: [{ insert: "太字の" }, { insert: "見積\n" }] },
  }),
  node("t4", "空", "p1"),
];
const WORDS =
  "営 業 営業 契約 契約書 約書 書類 api API_V2 (draft) 😀 😀絵 です。 _35.xlsx 見積 v2 b_c. 100% [[ 太字の見 無い語 xlsx".split(
    " "
  );

describe("索引（core/store/file-index）", () => {
  let base;
  let workspace;
  let indexRoot;
  let opened;
  /** 時刻が新しすぎるファイルは控えないので、古くする。 */
  const age = (dir = workspace) => {
    const old = new Date(Date.now() - 60_000);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true }))
      if (entry.isFile()) fs.utimesSync(path.join(entry.parentPath, entry.name), old, old);
  };
  const fileOf = (id) =>
    path.join(workspace, "p1", ...(id === "p1" ? ["_project.md"] : [id, "_index.md"]));
  const plain = async () => {
    setIndexRoot(null);
    const loaded = await loadWorkspace(workspace, { lazy: true });
    setIndexRoot(indexRoot);
    return loaded;
  };
  const search = async (words, options) => {
    const loaded = await loadWorkspace(workspace, { lazy: true });
    return searchNodes({ ...loaded, workspacePath: workspace }, words, options);
  };
  const found = async (word, options) => [...(await search([word], options)).get(word)].sort();

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-index-"));
    workspace = path.join(base, "ws");
    indexRoot = path.join(base, "index");
    writeWorkspaceFiles(workspace, NODES);
    setIndexRoot(indexRoot, { onWarn: () => {} });
    // ctime は変えられないので、時計を進めて「更新したばかり」でなくする。
    age();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    opened = vi.spyOn(fs.promises, "readFile");
  });
  afterEach(async () => {
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
    workspaceGraph.setHistoryRoot(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
    setIndexRoot(null);
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("控えを書けなかったときに、前の登録をいまの内容と取り違えない", async () => {
    expect(await found("契約書")).toEqual(["p1"]);
    fs.writeFileSync(
      fileOf("p1"),
      fs.readFileSync(fileOf("p1"), "utf8").replace("契約書", "請求書")
    );
    age();
    const saveFiles = vi.spyOn(FileIndex.prototype, "saveFiles").mockImplementation(() => {
      throw Object.assign(new Error("busy"), { code: "ERR_SQLITE_ERROR", errcode: 5 });
    });
    expect(await found("契約書")).toEqual([]);
    expect(saveFiles).toHaveBeenCalled();
    expect(await found("請求書")).toEqual(["p1"]);
  });

  it("画面の読み込みは、索引を作るのも控えるのも待たない", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    expect(fs.existsSync(indexRoot)).toBe(false);
    // すぐに検索すると、先に控える。
    expect((await workspaceGraph.searchNodeBodies(workspace, ["契約書"])).hits).toEqual({
      契約書: ["p1"],
    });
    const rows = await withIndex(workspace, (index) => index.rows());
    expect(rows.size).toBe(NODES.length);
    expect([...rows.values()].every((row) => row.sig && row.indexed)).toBe(true);
  });

  it("画面の本文の検索は、囲んだ語の前後の空白も見る", async () => {
    const { hits } = await workspaceGraph.searchNodeBodies(workspace, [" 書類", "書類", "約書類"]);
    expect(hits).toEqual({ " 書類": ["t1"], 書類: ["t1"], 約書類: [] });
  });

  it("2 回目の読み込みは同じ結果で、変わったファイルだけを開く", async () => {
    const want = await plain();
    const open = vi.spyOn(fs, "open");
    const first = await loadWorkspace(workspace, { lazy: true });
    expect(first.graph).toEqual(want.graph);
    const markdown = (spy) => spy.mock.calls.filter(([p]) => String(p).endsWith(".md")).length;
    open.mockClear();
    opened.mockClear();
    expect((await loadWorkspace(workspace, { lazy: true })).graph).toEqual(want.graph);
    expect(markdown(open) + markdown(opened)).toBe(0);

    const target = fileOf("t1");
    fs.writeFileSync(target, fs.readFileSync(target, "utf8").replace("見積書 V2", "見積書 V3"));
    fs.rmSync(path.dirname(fileOf("t4")), { recursive: true });
    const changed = await loadWorkspace(workspace, { lazy: true });
    expect(changed.graph.nodes.t1.name).toBe("見積書 V3");
    expect(changed.graph.nodes.t4).toBeUndefined();
    expect(markdown(open) + markdown(opened)).toBeGreaterThan(0);
    expect(changed.graph).toEqual((await plain()).graph);
  });

  it("大きさと更新日時を保った差し替えも見つける（ctime・ino）", async () => {
    await loadWorkspace(workspace, { lazy: true });
    await search(["営業"]);
    const target = fileOf("t1");
    const stat = fs.statSync(target);
    const text = fs.readFileSync(target, "utf8").replace("見積書 V2", "見積書 V9");
    fs.rmSync(target);
    fs.writeFileSync(target, text);
    fs.utimesSync(target, stat.atime, stat.mtime);
    expect(fs.statSync(target).size).toBe(stat.size);
    expect((await loadWorkspace(workspace, { lazy: true })).graph.nodes.t1.name).toBe("見積書 V9");
    expect(await found("v9")).toEqual(["t1"]);
  });

  it("名前の無い旧メモは、控えずに本文の見出しを名前にする", async () => {
    fs.writeFileSync(
      path.join(workspace, "p1", "memo-a.md"),
      "---\ntags: [x]\n---\n\n# 見出し A\n"
    );
    const want = (await plain()).graph;
    expect((await loadWorkspace(workspace, { lazy: true })).graph).toEqual(want);
    expect((await loadWorkspace(workspace, { lazy: true })).graph).toEqual(want);
  });

  it("検索は、部分一致で探したのと同じ結果になる", async () => {
    const { graph } = await loadWorkspace(workspace, { lazy: false });
    const bodies = Object.fromEntries(
      Object.values(graph.nodes).map((item) => [
        item.id,
        typeof item.body === "string" ? item.body : item.body.ops.map((op) => op.insert).join(""),
      ])
    );
    const words = WORDS.map(query.normalize);
    const hits = await search(words);
    for (const word of WORDS) {
      const text = `"${word}"`;
      const want = query.findIds(graph, { text }, bodies);
      expect([word, query.findIds(graph, { text }, undefined, hits)]).toEqual([word, want]);
    }
    const text = "契約 至急";
    expect(query.findIds(graph, { text }, undefined, await search(["契約", "至急"]))).toEqual([
      "t1",
    ]);
    expect(await found("契約", { columns: ["files"] })).toEqual(["t2"]);
    expect(await found("設計", { columns: ["title"] })).toEqual(["t2"]);
  });

  it("変えた・消したノードが検索に反映され、変わらない本文は開き直さない", async () => {
    await search(["契約"]);
    opened.mockClear();
    expect(await found("契約書")).toEqual(["p1"]);
    expect(opened).not.toHaveBeenCalled();
    fs.appendFileSync(fileOf("t4"), "\n契約書の控え\n");
    expect(await found("契約書")).toEqual(["p1", "t4"]);
    fs.rmSync(path.dirname(fileOf("t4")), { recursive: true });
    expect(await found("契約書")).toEqual(["p1"]);
  });

  it("壊れた索引・版の違う索引は作り直し、開けなければ索引なしで読む", async () => {
    await search(["契約"]);
    const [db] = fs.readdirSync(indexRoot).filter((name) => name.endsWith(".db"));
    for (const suffix of ["-wal", "-shm"])
      fs.rmSync(path.join(indexRoot, db + suffix), { force: true });
    fs.writeFileSync(path.join(indexRoot, db), "これは索引ではない".repeat(500));
    expect(await found("契約書")).toEqual(["p1"]);
    await withIndex(workspace, (index) => index.db.exec("PRAGMA user_version = 99"));
    expect(await found("契約書")).toEqual(["p1"]);

    const blocked = path.join(base, "file");
    fs.writeFileSync(blocked, "");
    const warnings = [];
    setIndexRoot(blocked, { onWarn: (message) => warnings.push(message) });
    expect((await loadWorkspace(workspace, { lazy: true })).graph.nodes.t1.name).toBe("見積書 V2");
    expect(await search(["契約"])).toBeNull();
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("同時に使っても壊れない", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => found("契約書")));
    expect(results).toEqual(Array(6).fill(["p1"]));
  });

  it("画面の検索: 編集した直後の本文も見つけ、索引なしでも同じ", async () => {
    const edit = (body) =>
      workspaceGraph.executeWorkspaceGraphCommand(
        workspace,
        { type: "update-node", nodeId: "t4", changes: { body } },
        "tree"
      );
    const check = async () => {
      await workspaceGraph.readWorkspaceGraph(workspace);
      // 読み込んだあと、初めて探す前の編集。
      await edit("新しい契約書");
      const { hits, bodies } = await workspaceGraph.searchNodeBodies(workspace, ["契約書", "[["], {
        read: true,
      });
      expect(hits["契約書"].sort()).toEqual(["p1", "t4"]);
      expect(hits["[["]).toEqual(["t1"]);
      expect(bodies.t1.body).toContain("[[設計]]");
      await edit("消した");
      const after = await workspaceGraph.searchNodeBodies(workspace, ["契約書"]);
      expect(after.hits["契約書"]).toEqual(["p1"]);
      await edit("");
      workspaceGraph.forgetWorkspace(workspace);
    };
    await check();
    setIndexRoot(null);
    await check();
  });

  it("tm find は添付ファイル名も探し、索引なしと同じ結果を返す", async () => {
    const data = path.join(base, "data");
    fs.mkdirSync(data);
    fs.writeFileSync(
      path.join(data, "meta.json"),
      JSON.stringify({ workspaces: [{ path: workspace, label: "t" }], activeWorkspace: workspace })
    );
    const tm = async (env, ...argv) => {
      let out = "";
      let err = "";
      await run([...argv, "--ws", workspace], {
        env: { TASK_MANAGE_DATA_DIR: data, TASK_MANAGE_HISTORY: "off", ...env },
        stdout: (text) => (out += text),
        stderr: (text) => (err += text),
      });
      expect(err).toBe("");
      return JSON.parse(out);
    };
    for (const argv of [
      ["_35.xlsx"],
      ["契約"],
      ["約"],
      ["契約", "--match", "attachments"],
      ["至急", "--match", "tags,body"],
    ]) {
      const [on, off] = [
        await tm({}, "find", ...argv),
        await tm({ TASK_MANAGE_INDEX: "off" }, "find", ...argv),
      ];
      expect(on).toEqual(off);
      expect(on.length).toBeGreaterThan(0);
    }
    expect(await tm({}, "links", "t1")).toEqual(
      await tm({ TASK_MANAGE_INDEX: "off" }, "links", "t1")
    );
  });

  describe("変更の記録", () => {
    let added;
    const historyRoot = () => path.join(base, "history");
    const rename = (nodeId, name) => ({ type: "update-node", nodeId, changes: { name } });
    const gui = (command) =>
      workspaceGraph.executeWorkspaceGraphCommand(workspace, command, "tree");
    const cli = (command) =>
      workspaceGraph.executeWorkspaceGraphCommand(workspace, command, "cli", undefined, {
        actor: "Claude",
      });
    const repoOf = () =>
      history.openRepo({
        historyRoot: historyRoot(),
        workspacePath: workspace,
        workspaceId: "root",
      });
    const messages = async () =>
      (await history.log(await repoOf())).map((commit) => [commit.origin, commit.message]);
    /** 全体を取り込んだ回数。 */
    const scans = () => added.mock.calls.length;

    beforeEach(async () => {
      added = vi.spyOn(history, "snapshotTree");
      workspaceGraph.setHistoryRoot(historyRoot());
      await workspaceGraph.readWorkspaceGraph(workspace);
      await workspaceGraph.whenIdle();
    });

    it("画面のふつうの編集では、ワークスペース全体を調べない", async () => {
      const before = scans();
      await gui(rename("t1", "見積"));
      await gui({ type: "update-node", nodeId: "t2", changes: { body: "本文" } });
      await gui({ type: "create-node", node: { name: "新規" }, parentId: "p1" });
      await workspaceGraph.whenIdle();
      expect(scans()).toBe(before);
      await workspaceGraph.undoWorkspaceGraph(workspace);
      await workspaceGraph.redoWorkspaceGraph(workspace);
      await workspaceGraph.saveNodeAsset(workspace, "t1", "図.png", Buffer.from("png"), "image");
      await workspaceGraph.whenIdle();
      // 作成の取り消し・やり直し（ファイルを動かす操作）だけ、前後で全体を取り込む。
      expect(scans() - before).toBe(4);
      // 挙げた分だけの取り込みが、全体を取り込んだのと同じ姿になっている。
      const { pending, repo } = await workspaceGraph.historyFor(workspace, { sync: false });
      expect(pending.tree).toBe(await history.worktreeTree(repo));
    });

    it("書くファイルが外で変わっていれば、先に別の 1 件にする", async () => {
      await gui(rename("t1", "見積"));
      await workspaceGraph.whenIdle();
      // 本文だけの外の変更は、保存では上書きしないので書ける。
      fs.appendFileSync(fileOf("t2"), "\n外で書いた\n");
      await gui(rename("t2", "設計 2"));
      await workspaceGraph.whenIdle({ record: true });
      expect(await messages()).toEqual([
        ["gui", "画面での変更: 「設計 2」"],
        ["external", "アプリの外での変更を取り込み"],
        ["gui", "画面での変更: 「見積」"],
        ["start", "記録を始める"],
      ]);
    });

    it("別のファイルの外の変更は、次に全体を取り込むときに分けて記録する", async () => {
      await gui(rename("t1", "見積"));
      fs.appendFileSync(fileOf("t3"), "\n外で書いた\n");
      await gui(rename("t2", "設計 2"));
      await workspaceGraph.whenIdle({ record: true });
      expect(await messages()).toEqual([
        ["external", "アプリの外での変更を取り込み"],
        ["gui", "画面での変更: 「見積」・「設計 2」"],
        ["start", "記録を始める"],
      ]);
    });

    it("画面と CLI が続けて書いても混ざらず、削除と取り消しも記録される", async () => {
      await Promise.all([
        gui(rename("t1", "一")),
        cli(rename("t1", "二")),
        gui(rename("t1", "三")),
      ]);
      await gui({ type: "delete-node", nodeId: "t4" });
      await workspaceGraph.undoWorkspaceGraph(workspace);
      await workspaceGraph.whenIdle({ record: true });
      expect((await messages()).map(([origin]) => origin)).toEqual(["gui", "cli", "gui", "start"]);
      const repo = await repoOf();
      expect(await history.treeOf(repo, "HEAD")).toBe(await history.worktreeTree(repo));
    });

    it("書いたあとの記録に失敗したら、次は全体を取り込んで追いつく", async () => {
      await gui(rename("t1", "一"));
      await workspaceGraph.whenIdle();
      process.env.TASK_MANAGE_GIT = path.join(base, "no-git");
      await gui(rename("t1", "二"));
      await workspaceGraph.whenIdle();
      delete process.env.TASK_MANAGE_GIT;
      const before = scans();
      await gui(rename("t2", "設計 2"));
      await workspaceGraph.whenIdle({ record: true });
      expect(scans()).toBeGreaterThan(before);
      const repo = await repoOf();
      expect(await history.treeOf(repo, "HEAD")).toBe(await history.worktreeTree(repo));
    });

    it("読み直しの途中に外で変わったファイルを、次の画面の変更に混ぜない", async () => {
      let done = false;
      const outside = () => {
        if (!done) fs.appendFileSync(fileOf("t1"), "\n外で書いた\n");
        done = true;
      };
      const open = fs.open;
      vi.spyOn(fs, "open").mockImplementation((file, ...rest) => {
        if (String(file) === fileOf("t1")) outside();
        return open(file, ...rest);
      });
      await workspaceGraph.reloadWorkspaceGraph(workspace);
      expect(done).toBe(true);
      await gui(rename("t1", "画面で改名"));
      await workspaceGraph.whenIdle({ record: true });
      expect((await messages()).map(([origin]) => origin)).toEqual(["gui", "external", "start"]);
    });

    it("本文を開く操作は、記録（git）が終わるのを待たない", async () => {
      let release = () => {};
      const held = new Promise((resolve) => (release = resolve));
      const original = history.snapshotFiles;
      vi.spyOn(history, "snapshotFiles").mockImplementation(async (...args) => {
        await held;
        return original(...args);
      });
      await gui(rename("t1", "見積"));
      // 記録は止まったまま。書いた結果は読める。
      const graph = await workspaceGraph.readWorkspaceGraph(workspace);
      expect(graph.nodes.t1.name).toBe("見積");
      expect((await workspaceGraph.readNodeBody(workspace, "t1")).body).toContain("[[設計]]");
      expect((await workspaceGraph.searchNodeBodies(workspace, ["契約書"])).hits).toEqual({
        契約書: ["p1"],
      });
      expect(workspaceGraph.hasPendingWrites()).toBe(true);
      // 並んでいる変更は待つ（書いた直後に読んでも、古い本文を返さない）。
      const edit = gui({ type: "update-node", nodeId: "t4", changes: { body: "新しい" } });
      const read = workspaceGraph.readNodeBody(workspace, "t4");
      release();
      await edit;
      expect((await read).body).toBe("新しい");
    });

    it("詳細の右の「履歴」は、時間がたっていても全体を調べ直さない", async () => {
      const before = scans();
      vi.setSystemTime(Date.now() + 10 * 60_000);
      // 編集の記録がまだ続いている間に開いても同じ。
      await gui(rename("t1", "見積"));
      await workspaceGraph.listWorkspaceHistory(workspace, { nodeId: "t1", passive: true });
      expect(scans()).toBe(before);
      await workspaceGraph.listWorkspaceHistory(workspace, { nodeId: "t1" });
      expect(scans()).toBe(before + 1);
    });

    it("履歴の一覧は、続けて見る間は調べ直さない", async () => {
      const before = scans();
      await workspaceGraph.listWorkspaceHistory(workspace);
      await workspaceGraph.listWorkspaceHistory(workspace, { limit: 1 });
      expect(scans()).toBe(before);
      vi.setSystemTime(Date.now() + 60_000);
      await workspaceGraph.listWorkspaceHistory(workspace);
      expect(scans()).toBe(before + 1);
    });
  });
});
