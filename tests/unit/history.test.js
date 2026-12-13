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
];

describe("変更の記録（core/history）", () => {
  let base;
  let workspace;
  let historyRoot;
  const repoOf = () =>
    history.openRepo({ historyRoot, workspacePath: workspace, workspaceId: "root", create: false });
  const messages = async () =>
    (await history.log(await repoOf())).map((commit) => [commit.origin, commit.message]);
  const gui = (command) => workspaceGraph.executeWorkspaceGraphCommand(workspace, command, "tree");
  const cli = (command, source = { actor: "Claude" }) =>
    workspaceGraph.executeWorkspaceGraphCommand(workspace, command, "cli", undefined, source);
  const rename = (nodeId, name) => ({ type: "update-node", nodeId, changes: { name } });

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-history-"));
    workspace = path.join(base, "ws");
    historyRoot = path.join(base, "history");
    writeWorkspaceFiles(workspace, NODES);
    workspaceGraph.setHistoryRoot(historyRoot);
  });

  afterEach(async () => {
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
    workspaceGraph.setHistoryRoot(null);
    delete process.env.TASK_MANAGE_GIT;
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("開いたら記録を始め、画面の操作はまとめて 1 件、CLI の操作は 1 件ずつ記録する", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await gui(rename("t1", "見積"));
    await gui(rename("t2", "請求"));
    // まだ記録していない画面の操作は、CLI が書く前に記録する。
    await cli(rename("t1", "見積書"), { actor: "Claude", reason: "名前を戻す" });
    expect(await messages()).toEqual([
      ["cli", "名前を戻す"],
      ["gui", "画面での変更: 「見積」・「請求」"],
      ["start", "記録を始める"],
    ]);
    await gui(rename("t2", "請求書"));
    expect(workspaceGraph.hasPendingWrites()).toBe(true);
    await workspaceGraph.whenIdle();
    expect(workspaceGraph.hasPendingWrites()).toBe(false);
    expect((await messages())[0]).toEqual(["gui", "画面での変更: 「請求書」"]);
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

  it("CLI の操作の前に記録できなければ、書かない", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle();
    await gui(rename("t1", "見積"));
    process.env.TASK_MANAGE_GIT = path.join(base, "no-git");
    await expect(cli(rename("t2", "請求"))).rejects.toMatchObject({ code: "GIT_MISSING" });
    expect(loadWorkspaceSync(workspace).graph.nodes.t2.name).toBe("請求書");
    delete process.env.TASK_MANAGE_GIT;
    await cli(rename("t2", "請求"));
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
    const repo = await repoOf();
    const head = await history.headCommit(repo);
    expect(await history.resolveRev(repo, "HEAD")).toBe(head);
    expect(await history.resolveRev(repo, "latest")).toBe(head);
    expect(await history.resolveRev(repo, head.slice(0, 7))).toBe(head);
    expect(await history.resolveRev(repo, "HEAD~1")).not.toBe(head);
    expect(await history.resolveRev(repo, "@{2099-01-01 09:00}")).toBe(head);
    await expect(history.resolveRev(repo, "@{yesterday}")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    for (const bad of ["--all", "HEAD..main", "HEAD:x", "main@{-1}", "-n", "a b", "HEAD;ls", ":/x"])
      await expect(history.resolveRev(repo, bad)).rejects.toMatchObject({ code: "USAGE" });
    await expect(history.resolveRev(repo, "HEAD~5")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(history.addTag(repo, "abcdef", head)).rejects.toMatchObject({ code: "USAGE" });
    await expect(history.addTag(repo, "../x", head)).rejects.toMatchObject({ code: "USAGE" });
  });

  it("戻すのは元に戻す履歴の 1 段で、画面の「元に戻す」で戻る", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await cli(rename("t1", "見積"));
    await cli({ type: "update-node", nodeId: "t2", changes: { body: "本文" } });
    const result = await workspaceGraph.restoreWorkspaceRevision(
      workspace,
      { rev: "HEAD~2" },
      { actor: "Claude" }
    );
    expect(result.changes.map((entry) => entry.id).sort()).toEqual(["t1", "t2"]);
    expect(result.delta.nodes.t1.name).toBe("見積書を送る");
    expect(result.graph.history.undo).toBeGreaterThan(0);
    const undone = await workspaceGraph.undoWorkspaceGraph(workspace);
    expect(undone.graph.nodes.t1.name).toBe("見積");
    await workspaceGraph.whenIdle();
    expect((await messages()).slice(0, 2)).toEqual([
      ["gui", "画面で元に戻す: 「見積」・「請求書」"],
      ["cli", expect.stringMatching(/の時点に戻す$/)],
    ]);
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
});
