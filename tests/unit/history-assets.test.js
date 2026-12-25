import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const history = require("../../core/history/repo.js");
const workspaceGraph = require("../../core/workspace-graph.js");
const { writeWorkspaceFiles } = require("../../tools/workspace-fixture.js");

const node = (id, name, parent) => ({
  id,
  name,
  parents: parent ? [{ id: parent, order: 0 }] : [],
  createdAt: "2026-11-01",
  body: "",
  format: "markdown",
  tags: [],
});

describe("添付・画像をあとから記録する（assetsLater）", () => {
  let base;
  let workspace;
  let historyRoot;
  let warnings;
  const open = () => workspaceGraph.readWorkspaceGraph(workspace);
  const start = () => workspaceGraph.setHistoryRoot(historyRoot, { assetsLater: true });
  const gui = (command) => workspaceGraph.executeWorkspaceGraphCommand(workspace, command, "tree");
  const rename = (nodeId, name) => gui({ type: "update-node", nodeId, changes: { name } });
  const asset = (id, name) => path.join(workspace, "p1", id, "attachments", name);
  const put = (id, name, text) => {
    fs.mkdirSync(path.dirname(asset(id, name)), { recursive: true });
    fs.writeFileSync(asset(id, name), text);
  };
  const repoOf = () =>
    history.openRepo({ historyRoot, workspacePath: workspace, workspaceId: "root", create: false });
  const messages = async () =>
    (await history.log(await repoOf())).map((commit) => [commit.origin, commit.message]);
  const files = async (rev = "HEAD") => (await history.listFiles(await repoOf(), rev)).sort();
  /** アプリを閉じて、開き直す。 */
  const quit = async () => {
    await workspaceGraph.whenIdle({ record: true });
    workspaceGraph.forgetWorkspace(workspace);
  };
  /** 裏の読み込みを、放すまで止めておく（止められたら終わる）。 */
  const hold = () => {
    const original = history.readAssets;
    let release = () => {};
    const held = new Promise((resolve) => (release = resolve));
    const spy = vi.spyOn(history, "readAssets").mockImplementationOnce(async (repo, signal) => {
      await Promise.race([
        held,
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
      ]);
      return original(repo, signal);
    });
    return { release, spy };
  };

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-assets-"));
    workspace = path.join(base, "ws");
    historyRoot = path.join(base, "history");
    writeWorkspaceFiles(workspace, [
      node("root", "WS"),
      node("p1", "営業", "root"),
      node("t1", "見積", "p1"),
      node("t2", "請求", "p1"),
    ]);
    put("t1", "資料 1.bin", "one");
    warnings = [];
    workspaceGraph.setWarningHandler((message) => warnings.push(message));
    start();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await quit();
    workspaceGraph.setHistoryRoot(null);
    workspaceGraph.setWarningHandler(() => {});
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("読んでいる間も編集でき、添付は編集と別の記録になる", async () => {
    const { release } = hold();
    await open();
    await rename("t1", "見積 改");
    await workspaceGraph.whenIdle();
    expect(await files()).not.toContain("p1/t1/attachments/資料 1.bin");
    release();
    await workspaceGraph.whenIdle({ assets: true });
    expect(await files()).toContain("p1/t1/attachments/資料 1.bin");
    await quit();
    expect(await messages()).toEqual([
      ["gui", "画面での変更: 「見積 改」"],
      ["start", "添付と画像の記録を始める"],
      ["start", "記録を始める"],
    ]);
    // 添付の記録に、編集が混ざっていない。
    const repo = await repoOf();
    expect(await history.changedFiles(repo, "HEAD~2", "HEAD~1")).toEqual([
      ["A", "p1/t1/attachments/資料 1.bin"],
    ]);
    expect(await history.changedFiles(repo, "HEAD~1", "HEAD")).toEqual([["M", "p1/t1/_index.md"]]);
    expect(warnings).toEqual([]);
  });

  it("アプリで足した添付は、その人の変更に含める", async () => {
    await open();
    await workspaceGraph.whenIdle({ assets: true });
    await workspaceGraph.saveNodeAsset(workspace, "t2", "注文.xlsx", Buffer.from("x"));
    await rename("t2", "請求 改");
    await workspaceGraph.whenIdle({ assets: true });
    await quit();
    expect((await messages())[0][0]).toBe("gui");
    expect(await messages()).toHaveLength(3);
    expect(await files()).toContain("p1/t2/attachments/注文.xlsx");
  });

  it("途中で閉じると待たずに終わり、次に開いたときに、誰の変更かを保って続ける", async () => {
    await open();
    await workspaceGraph.whenIdle({ assets: true });
    hold();
    await workspaceGraph.saveNodeAsset(workspace, "t2", "注文.xlsx", Buffer.from("x"));
    await workspaceGraph.whenIdle();
    expect(workspaceGraph.hasPendingWrites()).toBe(true);
    await quit();
    expect(workspaceGraph.hasPendingWrites()).toBe(false);
    expect(await files()).not.toContain("p1/t2/attachments/注文.xlsx");
    await open();
    await workspaceGraph.whenIdle({ assets: true });
    expect(await files()).toContain("p1/t2/attachments/注文.xlsx");
    expect((await messages())[0]).toEqual(["gui", "添付と画像の変更"]);
    expect(warnings).toEqual([]);
  });

  it("読み終えた分は控えてあり、続きだけを読む", async () => {
    const { spy } = hold();
    await open();
    await workspaceGraph.whenIdle();
    await quit();
    expect(spy).toHaveBeenCalled();
    const repo = await repoOf();
    await history.readAssets(repo, new AbortController().signal);
    const blobs = () => fs.statSync(path.join(repo.gitDir, "tm-assets-index")).mtimeMs;
    const before = blobs();
    fs.writeFileSync(path.join(repo.gitDir, "tm-assets-index.lock"), "");
    // もう読んであるので、控えは書き直されない。残った鍵にも止められない。
    await history.readAssets(repo, new AbortController().signal);
    expect(blobs()).toBe(before);
    await open();
    await workspaceGraph.whenIdle({ assets: true });
    expect(await files()).toContain("p1/t1/attachments/資料 1.bin");
    expect(fs.existsSync(path.join(repo.gitDir, "tm-assets-index"))).toBe(false);
    expect(fs.existsSync(path.join(repo.gitDir, "tm-late.json"))).toBe(false);
    expect((await messages())[0]).toEqual(["start", "添付と画像の記録を始める"]);
  });

  it("読んでいる間に消えた・変わった・増えた添付も、最後はいまの姿になる", async () => {
    put("t1", "消す.bin", "gone");
    put("t2", "変える.bin", "old");
    const { release } = hold();
    await open();
    await workspaceGraph.whenIdle();
    fs.rmSync(asset("t1", "消す.bin"));
    put("t2", "変える.bin", "new value");
    put("t2", "増える.bin", "more");
    release();
    await workspaceGraph.whenIdle({ assets: true });
    const repo = await repoOf();
    expect(await history.treeOf(repo, "HEAD")).toBe(await history.worktreeTree(repo));
    expect(warnings).toEqual([]);
  });

  it("外の変更・ノードの削除と取り消しでも、記録はいまの姿と同じになる", async () => {
    await open();
    await workspaceGraph.whenIdle({ assets: true });
    put("t2", "外から.bin", "ext");
    await workspaceGraph.reloadWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle({ assets: true });
    expect((await messages())[0]).toEqual(["external", "アプリの外での変更を取り込み"]);
    await gui({ type: "delete-node", nodeId: "t1" });
    await workspaceGraph.whenIdle();
    expect(fs.existsSync(asset("t1", "資料 1.bin"))).toBe(false);
    await workspaceGraph.undoWorkspaceGraph(workspace);
    await workspaceGraph.whenIdle({ assets: true });
    await quit();
    const repo = await repoOf();
    expect(await history.treeOf(repo, "HEAD")).toBe(await history.worktreeTree(repo));
    expect(await files()).toContain("p1/t1/attachments/資料 1.bin");
    expect((await messages()).filter(([origin]) => origin === "external")).toHaveLength(1);
  });

  it("アプリが裏で読んでいる間の CLI は、添付を読まずに書く", async () => {
    const { release } = hold();
    await open();
    await workspaceGraph.whenIdle();
    const repo = await repoOf();
    const file = path.join(repo.gitDir, "tm-late.json");
    const late = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(late.pid).toBe(process.pid);
    release();
    await quit();
    // 別の生きているプロセス（親）がアプリだとする。
    fs.writeFileSync(file, JSON.stringify({ ...late, pid: process.ppid }));
    workspaceGraph.setHistoryRoot(historyRoot);
    const whole = vi.spyOn(history, "snapshotTree");
    await workspaceGraph.executeWorkspaceGraphCommand(
      workspace,
      { type: "update-node", nodeId: "t1", changes: { name: "CLI" } },
      "cli",
      undefined,
      { actor: "Claude" }
    );
    expect(whole).not.toHaveBeenCalled();
    expect(await files(await history.worktreeTree(repo))).not.toContain(
      "p1/t1/attachments/資料 1.bin"
    );
    expect(JSON.parse(fs.readFileSync(file, "utf8")).files).toEqual(late.files);
  });

  it("途中で閉じたあとの CLI は、残りを正しい書き手で記録する", async () => {
    await open();
    await workspaceGraph.whenIdle({ assets: true });
    hold();
    await workspaceGraph.saveNodeAsset(workspace, "t2", "注文.xlsx", Buffer.from("x"));
    await quit();
    const repo = await repoOf();
    const file = path.join(repo.gitDir, "tm-late.json");
    const late = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify({ ...late, pid: 2 ** 30 }));
    workspaceGraph.setHistoryRoot(historyRoot);
    await workspaceGraph.historyFor(workspace);
    expect((await messages())[0]).toEqual(["gui", "添付と画像の変更"]);
    expect((await messages()).some(([origin]) => origin === "external")).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("最初の記録へ戻すと、消したノードの添付も戻る", async () => {
    await open();
    await workspaceGraph.whenIdle({ assets: true });
    const first = (await history.log(await repoOf())).at(-1).hash;
    await gui({ type: "delete-node", nodeId: "t1" });
    await workspaceGraph.restoreWorkspaceRevision(workspace, { rev: first });
    expect(fs.readFileSync(asset("t1", "資料 1.bin"), "utf8")).toBe("one");
  });
});
