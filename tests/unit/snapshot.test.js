import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const snapshots = require("../../core/store/snapshot.js");
const workspaceGraph = require("../../core/workspace-graph.js");
const { loadWorkspaceSync } = require("../../core/store/loader.js");
const { writeWorkspaceFiles } = require("../../tools/workspace-fixture.js");

const node = (id, name, parents, extra = {}) => ({
  id,
  name,
  parents: parents.map((parent, order) => ({ id: parent, order })),
  body: "",
  format: "markdown",
  tags: [],
  ...extra,
});
const NODES = [
  node("root", "WS", []),
  node("inbox", "Inbox", ["root"]),
  node("p1", "営業", ["root"]),
  node("t1", "見積書", ["p1"], { body: "金額は 12 万円" }),
  node("t2", "請求書", ["p1"]),
];

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("スナップショット", () => {
  let base;
  let ws;
  const objects = () =>
    fs
      .readdirSync(path.join(ws, ".task-manage/snapshots/objects"))
      .flatMap((dir) => fs.readdirSync(path.join(ws, ".task-manage/snapshots/objects", dir)));
  const file = (...parts) => path.join(ws, ...parts);

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-snapshot-"));
    ws = path.join(base, "ws");
    writeWorkspaceFiles(ws, NODES, { inboxId: "inbox" });
    fs.mkdirSync(file("p1", "t1", "attachments"), { recursive: true });
    fs.writeFileSync(file("p1", "t1", "attachments", "見積.pdf"), "PDF");
  });
  afterEach(async () => {
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(ws);
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("ファイルの全部を取り、同じ中身は 1 回だけ置く", async () => {
    fs.writeFileSync(file("p1", "t1", "attachments", "写し.pdf"), "PDF");
    const { snapshot, created } = await snapshots.createSnapshot(ws, { label: "前" });
    expect(created).toBe(true);
    expect(snapshot).toMatchObject({ kind: "manual", label: "前", files: 7 });
    expect(snapshot.id).toMatch(/^\d{8}T\d{9}Z$/);
    // 2 つの PDF は同じ中身なので、置く中身は 6 つ。
    expect(objects()).toHaveLength(6);
    const manifest = await snapshots.readManifest(ws, snapshot.id);
    expect(Object.keys(manifest.files)).toContain("p1/t1/attachments/見積.pdf");
    // .task-manage と書きかけの一時ファイルは含めない。
    fs.writeFileSync(file("p1", ".x.tmp"), "half");
    const again = await snapshots.createSnapshot(ws, { kind: "auto" });
    expect(again.created).toBe(false);
    expect(again.snapshot.id).toBe(snapshot.id);
    // 手で取るときは、変わっていなくても取る。
    const manual = await snapshots.createSnapshot(ws);
    expect(manual.created).toBe(true);
    expect(manual.snapshot.id).not.toBe(snapshot.id);
    expect(objects()).toHaveLength(6);
  });

  it("変わったファイルの分だけ中身が増える", async () => {
    await snapshots.createSnapshot(ws);
    fs.appendFileSync(file("p1", "t1", "_index.md"), "\n追記\n");
    const { created } = await snapshots.createSnapshot(ws, { kind: "auto" });
    expect(created).toBe(true);
    expect(objects()).toHaveLength(7);
    expect((await snapshots.listSnapshots(ws)).map((item) => item.kind)).toEqual([
      "auto",
      "manual",
    ]);
  });

  it("違いはノードごとに、変わった欄・増えた・消えた・ファイルで返す", async () => {
    const { snapshot } = await snapshots.createSnapshot(ws);
    const md = file("p1", "t1", "_index.md");
    fs.writeFileSync(md, fs.readFileSync(md, "utf8").replace("金額は 12 万円", "金額は 13 万円"));
    fs.rmSync(file("p1", "t2"), { recursive: true });
    fs.writeFileSync(file("p1", "t1", "attachments", "追加.txt"), "x");
    fs.writeFileSync(file("memo.txt"), "x");
    const diff = await snapshots.diffSnapshots(ws, snapshot.id);
    expect(diff.counts).toEqual({ added: 0, removed: 1, changed: 1, files: 1 });
    const byId = Object.fromEntries(diff.nodes.map((item) => [item.id, item]));
    expect(byId.t1).toMatchObject({
      change: "changed",
      fields: ["body"],
      files: [{ path: "p1/t1/attachments/追加.txt", change: "added" }],
    });
    expect(byId.t2).toMatchObject({ change: "removed", name: "請求書" });
    expect(diff.files).toEqual([{ path: "memo.txt", change: "added" }]);
    // 逆向き
    const back = await snapshots.diffSnapshots(ws, "current", snapshot.id);
    expect(back.counts).toMatchObject({ added: 1, removed: 0, changed: 1 });
  });

  it("その時点のノードを読み、ワークスペースの外にだけ書き出す", async () => {
    const { snapshot } = await snapshots.createSnapshot(ws);
    fs.rmSync(file("p1", "t1"), { recursive: true });
    const found = await snapshots.readSnapshotNode(ws, snapshot.id, "t1");
    expect(found.node).toMatchObject({ id: "t1", name: "見積書", body: "金額は 12 万円" });
    expect(found.files.map((item) => item.path).sort()).toEqual([
      "p1/t1/_index.md",
      "p1/t1/attachments/見積.pdf",
    ]);
    const out = path.join(base, "out");
    const { written } = await snapshots.readSnapshotNode(ws, snapshot.id, "t1", { to: out });
    expect(written).toHaveLength(2);
    expect(fs.readFileSync(path.join(out, "attachments", "見積.pdf"), "utf8")).toBe("PDF");
    await expect(
      snapshots.readSnapshotNode(ws, snapshot.id, "t1", { to: file("restored") })
    ).rejects.toMatchObject({ code: "USAGE" });
    await expect(snapshots.readSnapshotNode(ws, snapshot.id, "none")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("戻すと、変わったファイルを書き、増えたファイルと空のフォルダーを消す", async () => {
    const { snapshot } = await snapshots.createSnapshot(ws);
    fs.writeFileSync(file("p1", "t1", "_index.md"), "壊れた");
    fs.mkdirSync(file("p1", "new", "assets"), { recursive: true });
    fs.writeFileSync(file("p1", "new", "assets", "a.png"), "png");
    fs.rmSync(file("p1", "t1", "attachments", "見積.pdf"));
    const result = await snapshots.restoreFiles(ws, snapshot.id);
    expect(result).toEqual({ written: 2, removed: 1 });
    expect(fs.existsSync(file("p1", "new"))).toBe(false);
    expect(fs.readFileSync(file("p1", "t1", "attachments", "見積.pdf"), "utf8")).toBe("PDF");
    expect(loadWorkspaceSync(ws).graph.nodes.t1.name).toBe("見積書");
  });

  it("中身が欠けていれば、何も書かずに断る", async () => {
    const { snapshot } = await snapshots.createSnapshot(ws);
    fs.writeFileSync(file("p1", "t1", "_index.md"), "変えた");
    const [first] = objects();
    const dir = fs.readdirSync(path.join(ws, ".task-manage/snapshots/objects"))[0];
    fs.rmSync(path.join(ws, ".task-manage/snapshots/objects", dir, first));
    await expect(snapshots.restoreFiles(ws, snapshot.id)).rejects.toMatchObject({
      code: "BROKEN",
    });
    expect(fs.readFileSync(file("p1", "t1", "_index.md"), "utf8")).toBe("変えた");
  });

  it("名前の誤り・無いものは断る", async () => {
    await expect(snapshots.readManifest(ws, "../x")).rejects.toMatchObject({ code: "USAGE" });
    await expect(snapshots.readManifest(ws, "20200101T000000000Z")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(snapshots.createSnapshot(ws, { kind: "weird" })).rejects.toMatchObject({
      code: "USAGE",
    });
  });

  it("間引き: 1 日以内は全部・7 日以内は 1 時間に 1 つ・90 日以内は 1 日に 1 つ・手で取ったものは残す", () => {
    const now = new Date("2026-12-12T12:00:00Z");
    const at = (ms) => new Date(now.getTime() - ms).toISOString();
    const summaries = [
      { id: "a", at: at(1 * HOUR), kind: "auto" },
      { id: "b", at: at(2 * HOUR), kind: "auto" },
      { id: "c", at: at(2 * DAY + 30 * 60 * 1000), kind: "auto" }, // その時間で新しい方
      { id: "d", at: at(2 * DAY + 31 * 60 * 1000), kind: "auto" }, // 同じ時間の古い方
      { id: "e", at: at(20 * DAY), kind: "auto" },
      { id: "f", at: at(20 * DAY + 60 * 1000), kind: "auto" },
      { id: "g", at: at(100 * DAY), kind: "auto" },
      { id: "h", at: at(200 * DAY), kind: "manual" },
    ];
    expect([...snapshots.chooseKept(summaries, now)].sort()).toEqual(["a", "b", "c", "e", "h"]);
  });

  it("間引くと、使われなくなった中身も消す", async () => {
    const old = new Date(Date.now() - 200 * DAY);
    await snapshots.createSnapshot(ws, { kind: "auto", now: old, skipIfUnchanged: false });
    fs.writeFileSync(file("p1", "t2", "_index.md"), "---\nid: t2\nname: 請求書\n---\n");
    const before = objects().length;
    await snapshots.createSnapshot(ws, { kind: "auto" });
    const list = await snapshots.listSnapshots(ws);
    expect(list).toHaveLength(1);
    // 古い方だけが使っていた t2 の中身が消える。
    expect(objects()).toHaveLength(before);
  });

  it("前の版が書いた .gitignore に snapshots/ を足す（書き足した行は残す）", async () => {
    fs.mkdirSync(file(".task-manage"), { recursive: true });
    fs.writeFileSync(file(".task-manage", ".gitignore"), "history/\ntrash/\nmine/");
    await workspaceGraph.readWorkspaceGraph(ws);
    const lines = fs.readFileSync(file(".task-manage", ".gitignore"), "utf8").split("\n");
    expect(lines).toEqual(expect.arrayContaining(["mine/", "snapshots/", "backup/"]));
    expect(lines.filter((line) => line === "history/")).toHaveLength(1);
  });

  it("戻すとグラフを読み直し、元に戻す履歴を消し、戻す前の姿を取る", async () => {
    const { snapshot } = await snapshots.createSnapshot(ws);
    await workspaceGraph.readWorkspaceGraph(ws);
    const graph = await workspaceGraph.readWorkspaceGraph(ws);
    const { delta } = await workspaceGraph.executeWorkspaceGraphCommand(
      ws,
      { type: "update-node", nodeId: "t1", changes: { name: "見積書（済）" } },
      "tree",
      graph.revision
    );
    expect(delta.revision).toBeGreaterThan(graph.revision);
    await workspaceGraph.whenIdle();
    expect(fs.readdirSync(file(".task-manage", "history", "undo")).length).toBeGreaterThan(0);

    const result = await workspaceGraph.restoreWorkspaceSnapshot(ws, snapshot.id, {
      actor: "Claude",
      reason: "やり直し",
    });
    expect(result.graph.nodes.t1.name).toBe("見積書");
    expect(result.graph.revision).toBeGreaterThan(delta.revision);
    expect(result.before).toMatchObject({ kind: "restore", actor: "Claude" });
    expect(fs.existsSync(file(".task-manage", "history"))).toBe(false);
    // 戻す前の姿には、変えた名前が入っている。
    const before = await snapshots.readSnapshotNode(ws, result.before.id, "t1");
    expect(before.node.name).toBe("見積書（済）");
    // 読み込み済みの状態も新しい。
    expect((await workspaceGraph.readWorkspaceGraph(ws)).nodes.t1.name).toBe("見積書");
  });
});
