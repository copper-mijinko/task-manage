import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const history = require("../../core/history/repo.js");
const workspaceGraph = require("../../core/workspace-graph.js");
const { writeWorkspaceFiles } = require("../../tools/workspace-fixture.js");
const { loadWorkspaceSync } = require("../../core/store/loader.js");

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
  node("p1", "営業", ["root"]),
  node("t1", "見積書を送る", ["p1"], { status: "Open" }),
  node("t2", "請求書", ["p1"]),
  node("p2", "開発", ["root"]),
  node("t3", "設計", ["p2"]),
];

const MINUTE = 60 * 1000;

describe("変更の記録（core/history）", () => {
  let base;
  let workspace;
  let historyRoot;
  let clock;
  const repoOf = () =>
    history.openRepo({ historyRoot, workspacePath: workspace, workspaceId: "root", create: false });
  const messages = async () =>
    (await history.log(await repoOf())).map((commit) => [commit.origin, commit.message]);
  const gui = (command) => workspaceGraph.executeWorkspaceGraphCommand(workspace, command, "tree");
  const cli = (command, source = { actor: "Claude" }) =>
    workspaceGraph.executeWorkspaceGraphCommand(workspace, command, "cli", undefined, source);
  const rename = (nodeId, name) => ({ type: "update-node", nodeId, changes: { name } });
  /** tm git commit（待っている変更を、いま記録する）。 */
  const cut = (subject) => workspaceGraph.historyFor(workspace, { cut: true, subject });

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-history-"));
    workspace = path.join(base, "ws");
    historyRoot = path.join(base, "history");
    writeWorkspaceFiles(workspace, NODES);
    clock = Date.parse("2026-12-01T09:00:00Z");
    workspaceGraph.setHistoryRoot(historyRoot, { now: () => clock });
  });

  afterEach(async () => {
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
    workspaceGraph.setHistoryRoot(null);
    delete process.env.TASK_MANAGE_GIT;
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("同じ人の続きの変更は 1 件にまとめ、書く人が変わったところで切る", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await gui(rename("t1", "見積"));
    await gui(rename("t2", "請求"));
    // まだ切れ目が来ていないので、記録は「記録を始める」だけ。
    expect(await messages()).toEqual([["start", "記録を始める"]]);
    // 画面 → CLI（Claude）で切れる。Claude の 2 回は 1 件にまとまる。
    await cli(rename("t1", "見積書"), { actor: "Claude", reason: "名前を戻す" });
    await cli(
      { type: "update-node", nodeId: "t2", changes: { body: "本文" } },
      { actor: "Claude", reason: "本文を足す" }
    );
    // Claude → Codex で切れる。
    await cli(rename("t3", "設計書"), { actor: "Codex" });
    expect(await messages()).toEqual([
      ["cli", "名前を戻す・本文を足す（2 回）"],
      ["gui", "画面での変更: 「見積」・「請求」"],
      ["start", "記録を始める"],
    ]);
    const log = await history.log(await repoOf());
    expect(log[0]).toMatchObject({ author: "Claude", actor: "Claude", ops: 2 });
    // tm git commit: 待っている変更を、決めた見出しでいま記録する。
    const { recorded } = await cut("設計の名前を直す");
    expect(recorded.short).toMatch(/^[0-9a-f]{7}$/);
    expect((await messages())[0]).toEqual(["cli", "設計の名前を直す"]);
    // 待っている変更が無ければ何もしない。
    expect((await cut("もう一度")).recorded).toBeNull();
    expect(await messages()).toHaveLength(4);
  });

  it("最後の変更から 5 分・最初の変更から 30 分で切る", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await gui(rename("t1", "a"));
    clock += 4 * MINUTE;
    await gui(rename("t1", "b"));
    expect(await messages()).toHaveLength(1);
    clock += 5 * MINUTE;
    // 5 分止まったので、次の変更の前に記録する。
    await gui(rename("t1", "c"));
    expect(await messages()).toEqual([
      ["gui", "画面での変更: 「a」・「b」"],
      ["start", "記録を始める"],
    ]);
    // 4 分ごとに続けても、最初の変更から 30 分で切る。
    for (let i = 0; i < 8; i += 1) {
      clock += 4 * MINUTE;
      await gui(rename("t1", `d${i}`));
    }
    const log = await history.log(await repoOf());
    expect(log).toHaveLength(3);
    expect(log[0].ops).toBe(8);
    // 記録の日時は、まとめた最後の変更の日時。
    expect(Date.parse(log[1].at)).toBe(Date.parse("2026-12-01T09:04:00Z"));
  });

  it("外の変更は、アプリが書いた変更と混ぜずに別の 1 件にする", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await gui(rename("t1", "見積"));
    // 画面の変更を待っている間に、外でファイルを書き換える。
    fs.appendFileSync(path.join(workspace, "p2", "t3", "_index.md"), "\n外で書いた\n");
    await gui(rename("t2", "請求"));
    await cut();
    expect(await messages()).toEqual([
      ["gui", "画面での変更: 「請求」"],
      ["external", "アプリの外での変更を取り込み"],
      ["gui", "画面での変更: 「見積」"],
      ["start", "記録を始める"],
    ]);
    const repo = await repoOf();
    const ids = async (from, to) =>
      (await history.diffNodes(repo, from, to)).nodes.map((entry) => [entry.id, entry.fields]);
    expect(await ids("HEAD~3", "HEAD~2")).toEqual([["t1", ["name"]]]);
    expect(await ids("HEAD~2", "HEAD~1")).toEqual([["t3", ["body"]]]);
    expect(await ids("HEAD~1", "HEAD")).toEqual([["t2", ["name"]]]);
  });

  it("CLI がその変更のために先に置いたファイル（files）は、外の変更にせずその変更に含める", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    const placed = path.join("p1", "t1", "assets", "図.png");
    fs.mkdirSync(path.join(workspace, path.dirname(placed)), { recursive: true });
    fs.writeFileSync(path.join(workspace, placed), "png");
    await cli(
      { type: "update-node", nodeId: "t1", changes: { body: "![図](./assets/図.png)" } },
      { actor: "Claude", reason: "図を足す", files: [placed] }
    );
    await cut();
    expect(await messages()).toEqual([
      ["cli", "図を足す"],
      ["start", "記録を始める"],
    ]);
    // 挙げていないファイルが増えていれば、外の変更として分ける。
    fs.writeFileSync(path.join(workspace, "p1", "t1", "assets", "別.png"), "png");
    await cli(rename("t1", "見積"), { actor: "Claude", files: [placed] });
    await cut();
    expect((await messages()).slice(0, 2)).toEqual([
      ["cli", "CLI での変更: 「見積」"],
      ["external", "アプリの外での変更を取り込み"],
    ]);
  });

  it("外で変わった分は、開いたときに「外の変更」として記録する", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
    fs.appendFileSync(path.join(workspace, "p1", "t1", "_index.md"), "\n外で書いた\n");
    await workspaceGraph.readWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle();
    expect((await messages())[0]).toEqual(["external", "アプリの外での変更を取り込み"]);
    const repo = await repoOf();
    const diff = await history.diffNodes(repo, "HEAD~1", "HEAD");
    expect(diff.nodes).toEqual([expect.objectContaining({ id: "t1", fields: ["body"] })]);
    // 変わっていなければ足さない。
    workspaceGraph.forgetWorkspace(workspace);
    await workspaceGraph.readWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle();
    expect(await messages()).toHaveLength(2);
  });

  it("待っている変更はプロセスをまたいで続く（CLI はコマンドごとに別のプロセス）", async () => {
    await cli(rename("t1", "見積"), { actor: "Claude", reason: "整理" });
    await workspaceGraph.whenIdle();
    // 別のプロセスの代わりに、覚えていることを捨てる。
    workspaceGraph.forgetWorkspace(workspace);
    expect(workspaceGraph.hasPendingWrites()).toBe(false);
    await cli(rename("t2", "請求"), { actor: "Claude", reason: "整理" });
    workspaceGraph.forgetWorkspace(workspace);
    // 開き直しても、外の変更とは見なさない。
    await workspaceGraph.readWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle();
    expect(await messages()).toEqual([["start", "記録を始める"]]);
    await cut();
    expect(await messages()).toEqual([
      ["cli", "整理（2 回）"],
      ["start", "記録を始める"],
    ]);
  });

  it("アプリを閉じる前に、待っている変更を記録する", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await gui(rename("t1", "見積"));
    expect(workspaceGraph.hasPendingWrites()).toBe(true);
    await workspaceGraph.whenIdle({ record: true });
    expect(workspaceGraph.hasPendingWrites()).toBe(false);
    expect((await messages())[0]).toEqual(["gui", "画面での変更: 「見積」"]);
  });

  it("CLI の操作の前に記録できなければ、書かない", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle();
    await gui(rename("t1", "見積"));
    // 画面の変更の記録は、結果を返したあとに続く。
    await workspaceGraph.whenIdle();
    process.env.TASK_MANAGE_GIT = path.join(base, "no-git");
    await expect(cli(rename("t2", "請求"))).rejects.toMatchObject({ code: "GIT_MISSING" });
    expect(loadWorkspaceSync(workspace).graph.nodes.t2.name).toBe("請求書");
    delete process.env.TASK_MANAGE_GIT;
    await cli(rename("t2", "請求"));
    await cut();
    expect((await messages()).map(([origin]) => origin)).toEqual(["cli", "gui", "start"]);
  });

  it("記録を使わない設定（TASK_MANAGE_HISTORY=off）なら記録しない", async () => {
    process.env.TASK_MANAGE_HISTORY = "off";
    try {
      workspaceGraph.setHistoryRoot(historyRoot);
      await cli(rename("t1", "見積"));
      expect(fs.existsSync(historyRoot)).toBe(false);
      await expect(workspaceGraph.historyFor(workspace)).rejects.toMatchObject({
        code: "HISTORY_OFF",
      });
    } finally {
      delete process.env.TASK_MANAGE_HISTORY;
    }
  });

  it("ワークスペースを移すと記録を引き継ぎ、写すと別の記録にする", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await cli(rename("t1", "見積"));
    await cut();
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
    const repo = await repoOf();

    const copy = path.join(base, "copy");
    fs.cpSync(workspace, copy, { recursive: true });
    const copied = await history.openRepo({
      historyRoot,
      workspacePath: copy,
      workspaceId: "root",
    });
    expect(copied.gitDir).not.toBe(repo.gitDir);
    expect(path.basename(copied.gitDir)).toMatch(/^root-[0-9a-f]{8}\.git$/);

    const moved = path.join(base, "moved");
    fs.renameSync(workspace, moved);
    const adopted = await history.openRepo({
      historyRoot,
      workspacePath: moved,
      workspaceId: "root",
    });
    expect(adopted.gitDir).toBe(repo.gitDir);
    expect(await history.log(adopted)).toHaveLength(2);
    fs.renameSync(moved, workspace);
  });

  it("時点の指定は決まった形だけを受け付ける", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await cli(rename("t1", "見積"));
    await cut();
    const repo = await repoOf();
    const head = await history.headCommit(repo);
    expect(await history.resolveRev(repo, "HEAD")).toBe(head);
    expect(await history.resolveRev(repo, "latest")).toBe(head);
    expect(await history.resolveRev(repo, head.slice(0, 7))).toBe(head);
    expect(await history.resolveRev(repo, "HEAD~1")).not.toBe(head);
    expect(await history.resolveRev(repo, "@{2099-01-01 09:00}")).toBe(head);
    await expect(history.resolveRev(repo, "@{2000-01-01}")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    for (const bad of ["--all", "HEAD..main", "HEAD:x", "main@{-1}", "-n", "a b", "HEAD;ls", ":/x"])
      await expect(history.resolveRev(repo, bad)).rejects.toMatchObject({ code: "USAGE" });
    await expect(history.resolveRev(repo, "HEAD~5")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(history.addTag(repo, "abcdef", head)).rejects.toMatchObject({ code: "USAGE" });
    await expect(history.addTag(repo, "../x", head)).rejects.toMatchObject({ code: "USAGE" });
  });

  it("戻すのは元に戻す履歴の 1 段で、それだけで 1 件の記録になり、画面の「元に戻す」で戻る", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await cli(rename("t1", "見積"));
    await cli({ type: "update-node", nodeId: "t2", changes: { body: "本文" } });
    const result = await workspaceGraph.restoreWorkspaceRevision(
      workspace,
      { rev: "HEAD~1" },
      { actor: "Claude" }
    );
    expect(result.changes.map((entry) => entry.id).sort()).toEqual(["t1", "t2"]);
    expect(result.delta.nodes.t1.name).toBe("見積書を送る");
    expect(result.graph.history.undo).toBeGreaterThan(0);
    // 戻す前に、待っていた Claude の変更を記録してから、戻したことを 1 件で記録する。
    expect((await messages()).slice(0, 2)).toEqual([
      ["cli", expect.stringMatching(/の時点に戻す$/)],
      ["cli", "CLI での変更: 「見積」・「請求書」（2 回）"],
    ]);
    const undone = await workspaceGraph.undoWorkspaceGraph(workspace);
    expect(undone.graph.nodes.t1.name).toBe("見積");
    await workspaceGraph.whenIdle({ record: true });
    expect((await messages())[0]).toEqual(["gui", "画面で元に戻す: 「見積」・「請求書」"]);
  });

  it("あるノードの配下だけを戻す・取り消す（親子のつながりで決める）", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle();
    // AI が t1 を「営業」から「開発」へ移し、「開発」の t3 の名前も変えた。
    await cli(
      { type: "move", childId: "t1", fromParentId: "p1", toParentId: "p2" },
      { actor: "Claude", reason: "整理" }
    );
    await cli(rename("t3", "設計書"), { actor: "Claude", reason: "整理" });
    await cut();
    // 「営業」の配下だけを戻す: t1 は「営業」に戻り（「開発」から外れる）、t3 はそのまま。
    const dry = await workspaceGraph.restoreWorkspaceRevision(
      workspace,
      { rev: "HEAD~1", scope: "p1", dryRun: true },
      { actor: "Claude" }
    );
    expect(dry.scope).toEqual({ id: "p1", name: "営業" });
    expect(dry.changes.map((entry) => entry.id)).toEqual(["t1"]);
    expect(dry.outside).toEqual([
      expect.objectContaining({ id: "t1", leaves: [{ id: "p2", name: "開発" }], joins: [] }),
    ]);
    // 記録の取り消しも、配下で絞れる。
    const reverted = await workspaceGraph.revertWorkspaceRevision(
      workspace,
      { rev: "HEAD", scope: "p1" },
      { actor: "Claude" }
    );
    expect(reverted.changes.map((entry) => entry.id)).toEqual(["t1"]);
    const graph = loadWorkspaceSync(workspace).graph;
    expect(graph.nodes.t1.parents.map((link) => link.id)).toEqual(["p1"]);
    expect(graph.nodes.t3.name).toBe("設計書");
    const [latest] = await history.log(await repoOf());
    expect(latest).toMatchObject({ scope: "p1" });
    expect(latest.message).toMatch(/^取り消し: 「整理（2 回）」（「営業」の配下 1 件）$/);
    await expect(
      workspaceGraph.restoreWorkspaceRevision(workspace, { rev: "HEAD~1", scope: "nope" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("配布物の git（MinGit）", () => {
  it("アプリのフォルダー（PATH に足す場所）ではなく resources/mingit に置く", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"));
    const resources = [].concat(pkg.build.extraResources ?? []);
    expect(resources).toContainEqual(
      expect.objectContaining({ from: "vendor/mingit", to: "mingit" })
    );
    // アプリのフォルダーへ置くもの（tm.cmd）に、git の実行ファイル・DLL を混ぜない。
    for (const entry of [].concat(pkg.build.extraFiles ?? [])) {
      const text = JSON.stringify(entry).toLowerCase();
      expect(text).not.toMatch(/mingit|git\.exe|git\.cmd|\.dll/);
    }
    const resolved = require("../../core/history/git.js").resolveGitBinary;
    expect(resolved()).toBe(process.env.TASK_MANAGE_GIT || "git");
  });

  it("Windows では cmd\\git.exe を通さず mingw64\\bin\\git.exe を直接呼び、PATH にその置き場所を足す", () => {
    const git = require("../../core/history/git.js");
    const resources = fs.mkdtempSync(path.join(os.tmpdir(), "tm-mingit-"));
    const root = path.join(resources, "mingit");
    for (const rel of ["cmd/git.exe", "mingw64/bin/git.exe"]) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), "");
    }
    const saved = {
      platform: Object.getOwnPropertyDescriptor(process, "platform"),
      resourcesPath: /** @type {any} */ (process).resourcesPath,
      override: process.env.TASK_MANAGE_GIT,
    };
    try {
      delete process.env.TASK_MANAGE_GIT;
      /** @type {any} */ (process).resourcesPath = resources;
      Object.defineProperty(process, "platform", { value: "win32" });
      const binary = git.resolveGitBinary();
      expect(binary).toBe(path.join(root, "mingw64", "bin", "git.exe"));
      const env = git.withBundledPath({ Path: "C:\\Windows" }, binary);
      expect(env.Path.split(path.delimiter).slice(0, 2)).toEqual([
        path.join(root, "mingw64", "bin"),
        path.join(root, "usr", "bin"),
      ]);
      expect(env.Path.endsWith("C:\\Windows")).toBe(true);
      // 中の git.exe が無い古い同梱物なら、これまでどおり cmd\git.exe。
      fs.rmSync(path.join(root, "mingw64"), { recursive: true });
      expect(git.resolveGitBinary()).toBe(path.join(root, "cmd", "git.exe"));
      expect(git.withBundledPath({ PATH: "x" }, git.resolveGitBinary())).toEqual({ PATH: "x" });
    } finally {
      if (saved.platform) Object.defineProperty(process, "platform", saved.platform);
      /** @type {any} */ (process).resourcesPath = saved.resourcesPath;
      if (saved.override !== undefined) process.env.TASK_MANAGE_GIT = saved.override;
      fs.rmSync(resources, { recursive: true, force: true });
    }
  });
});
