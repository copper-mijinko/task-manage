import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const history = require("../../core/history/repo.js");
const feed = require("../../core/history/feed.js");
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
  node("p1", "営業", ["root"]),
  node("t1", "見積書を送る", ["p1"], { status: "Open", body: "一行目\n二行目\n三行目" }),
  node("t2", "請求書", ["p1"]),
  node("p2", "開発", ["root"]),
  node("t3", "設計", ["p2"]),
];

describe("変更の履歴（画面用の読み方）", () => {
  let base;
  let workspace;
  let historyRoot;
  let clock;
  const gui = (command) => workspaceGraph.executeWorkspaceGraphCommand(workspace, command, "tree");
  const cli = (command, source = { actor: "Claude" }) =>
    workspaceGraph.executeWorkspaceGraphCommand(workspace, command, "cli", undefined, source);
  const update = (nodeId, changes) => ({ type: "update-node", nodeId, changes });
  const list = (options) => workspaceGraph.listWorkspaceHistory(workspace, options);
  const repoOf = () =>
    history.openRepo({ historyRoot, workspacePath: workspace, workspaceId: "root", create: false });

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-feed-"));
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
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("記録ごとに、何がどう変わったかを値で返す（記録を待っている変更は先頭）", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await gui(update("t1", { name: "見積書", status: "In Progress" }));
    await gui({ type: "move", childId: "t2", fromParentId: "p1", toParentId: "p2" });
    await cli(update("t1", { body: "一行目\n2 行目\n三行目\n四行目" }), {
      actor: "Claude",
      reason: "本文を直す",
    });
    const { entries, more } = await list();
    expect(more).toBe(false);
    expect(entries.map((entry) => [entry.origin, entry.subject, Boolean(entry.pending)])).toEqual([
      ["cli", "本文を直す", true],
      ["gui", "画面での変更: 「見積書」・「請求書」", false],
      ["start", "記録を始める", false],
    ]);
    const [pending, screen, start] = entries;
    expect(pending.actor).toBe("Claude");
    expect(pending.changes).toEqual([
      expect.objectContaining({
        id: "t1",
        kind: "changed",
        fields: [{ field: "body", added: 2, removed: 1 }],
      }),
    ]);
    const byId = Object.fromEntries(screen.changes.map((change) => [change.id, change]));
    expect(byId.t1.fields).toEqual([
      { field: "name", before: "見積書を送る", after: "見積書" },
      { field: "status", before: "Open", after: "In Progress" },
    ]);
    expect(byId.t2.fields).toEqual([
      { field: "parents", from: [{ id: "p1", name: "営業" }], to: [{ id: "p2", name: "開発" }] },
    ]);
    // 最初の記録は、全ノードを「追加」と並べない。
    expect(start).toMatchObject({ first: true, changes: [], total: 0 });
    // 本文の行の差分（本文を見る）。
    const body = await workspaceGraph.readHistoryBody(workspace, {
      from: pending.from,
      to: pending.to,
      nodeId: "t1",
    });
    expect(body.lines).toEqual([
      { type: "same", text: "一行目" },
      { type: "del", text: "二行目" },
      { type: "add", text: "2 行目" },
      { type: "same", text: "三行目" },
      { type: "add", text: "四行目" },
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "一覧・絞り込み・本文の差分は、記録の数によらず git を数回だけ呼ぶ（Windows では起動 1 回が重い）",
    async () => {
      await workspaceGraph.readWorkspaceGraph(workspace);
      for (let i = 0; i < 6; i += 1) {
        // 本文の変更と、移動（親のつながりだけが変わる）を混ぜる。
        await cli(update("t1", { body: `本文 ${i}` }), { actor: "Claude", reason: `直す ${i}` });
        await workspaceGraph.historyFor(workspace, { cut: true });
        await cli(
          i % 2
            ? { type: "move", childId: "t2", fromParentId: "p2", toParentId: "p1" }
            : { type: "move", childId: "t2", fromParentId: "p1", toParentId: "p2" },
          { actor: "Codex", reason: `移す ${i}` }
        );
        await workspaceGraph.historyFor(workspace, { cut: true });
      }
      const calls = path.join(base, "calls.log");
      const wrapper = path.join(base, "git-wrap.sh");
      fs.writeFileSync(wrapper, `#!/bin/sh\necho "$*" >> "${calls}"\nexec git "$@"\n`, {
        mode: 0o755,
      });
      const saved = process.env.TASK_MANAGE_GIT;
      process.env.TASK_MANAGE_GIT = wrapper;
      /** その操作で呼んだ git の命令の名前。 */
      const counted = async (run) => {
        fs.writeFileSync(calls, "");
        const result = await run();
        const commands = fs
          .readFileSync(calls, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => line.replace(/-c \S+ /g, "").split(" ")[0]);
        return {
          result,
          commands,
          count: (name) => commands.filter((item) => item === name).length,
        };
      };
      try {
        const all = await counted(() => list());
        expect(all.result.entries.filter((entry) => !entry.first)).toHaveLength(12);
        expect(all.result.entries[0].changes).toEqual([
          expect.objectContaining({
            id: "t2",
            fields: [expect.objectContaining({ field: "parents" })],
          }),
        ]);
        // 記録ごとの rev-parse（1 つ前）・diff-tree（変わったファイル）・cat-file（中身）はしない。
        expect(all.count("diff-tree")).toBe(0);
        expect(all.count("cat-file")).toBeLessThanOrEqual(1);
        expect(all.commands.length).toBeLessThanOrEqual(8);

        // 詳細ペインの「履歴」（そのノードだけ）・ノードと配下で絞る。p2 は t2 の出入りで当たる。
        for (const options of [{ nodeId: "p2", descendants: false, limit: 3 }, { nodeId: "p2" }]) {
          const byNode = await counted(() => list(options));
          expect(byNode.result.entries.map((entry) => entry.subject)).toEqual(
            expect.arrayContaining(["移す 5", "移す 4"])
          );
          expect(byNode.result.entries.every((entry) => entry.subject.startsWith("移す"))).toBe(
            true
          );
          expect(byNode.count("cat-file")).toBeLessThanOrEqual(2);
          expect(byNode.commands.length).toBeLessThanOrEqual(9);
        }

        // 文字で探す（ノード名に当たる記録も）。
        const byText = await counted(() => list({ query: "請求書" }));
        expect(byText.result.entries.length).toBeGreaterThan(0);
        expect(byText.commands.length).toBeLessThanOrEqual(13);

        // 本文を見る: 画像・添付を調べない。
        const entry = all.result.entries.find((item) => item.subject === "直す 5");
        const body = await counted(() =>
          workspaceGraph.readHistoryBody(workspace, {
            from: entry.from,
            to: entry.to,
            nodeId: "t1",
          })
        );
        expect(body.result.lines).toEqual([
          { type: "del", text: "本文 4" },
          { type: "add", text: "本文 5" },
        ]);
        expect(body.count("ls-tree")).toBe(0);
        expect(body.commands.length).toBeLessThanOrEqual(4);
      } finally {
        if (saved === undefined) delete process.env.TASK_MANAGE_GIT;
        else process.env.TASK_MANAGE_GIT = saved;
      }
    }
  );

  it("記録の作業ファイルが壊れていたらログに書く（無いのは普通なので書かない）", async () => {
    const warnings = [];
    workspaceGraph.setWarningHandler((message) => warnings.push(message));
    try {
      await workspaceGraph.readWorkspaceGraph(workspace);
      await list();
      expect(warnings).toEqual([]);
      const target = await repoOf();
      fs.writeFileSync(path.join(target.gitDir, "tm-pending.json"), "{ 壊れた");
      await list();
      expect(warnings.some((message) => message.includes("tm-pending.json を読めない"))).toBe(true);
    } finally {
      workspaceGraph.setWarningHandler(null);
    }
  });

  it("誰が・文字・ノードで絞り、ページを送れる", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await gui(update("t1", { name: "見積" }));
    await cli(update("t3", { body: "API を決める" }), { actor: "Claude", reason: "設計を書く" });
    await cli(update("t2", { status: "Completed" }), { actor: "Codex", reason: "請求を閉じる" });
    await workspaceGraph.historyFor(workspace, { cut: true });
    const subjects = async (options) => (await list(options)).entries.map((entry) => entry.subject);
    expect(await subjects({ who: { origin: "gui" } })).toEqual(["画面での変更: 「見積」"]);
    expect(await subjects({ who: { origin: "cli", actor: "Codex" } })).toEqual(["請求を閉じる"]);
    // 件名・本文・ノード名のどれでも当たる。
    expect(await subjects({ query: "api" })).toEqual(["設計を書く"]);
    expect(await subjects({ query: "請求書" })).toEqual(["請求を閉じる"]);
    // ノードとその配下。
    expect(await subjects({ nodeId: "p2" })).toEqual(["設計を書く"]);
    expect(await subjects({ nodeId: "p1" })).toEqual(["請求を閉じる", "画面での変更: 「見積」"]);
    expect(await subjects({ nodeId: "p1", descendants: false })).toEqual([]);
    // 2 件ずつ送る。
    const first = await list({ limit: 2 });
    expect(first.entries).toHaveLength(2);
    expect(first.more).toBe(true);
    const second = await list({ limit: 2, cursor: first.cursor });
    expect(second.entries.map((entry) => entry.subject)).toEqual([
      "画面での変更: 「見積」",
      "記録を始める",
    ]);
    expect(second.more).toBe(false);
    await expect(list({ cursor: "../x" })).rejects.toMatchObject({ code: "USAGE" });
  });

  it("画面から戻すと「画面」の 1 件になり、印を付け・外せる", async () => {
    await workspaceGraph.readWorkspaceGraph(workspace);
    await cli(update("t1", { name: "見積" }), { actor: "Claude", reason: "名前を整理" });
    await workspaceGraph.historyFor(workspace, { cut: true });
    const [target] = (await list()).entries;
    // 「この変更の前に戻す」= その記録の親の時点へ戻す。
    const preview = await workspaceGraph.restoreWorkspaceRevision(
      workspace,
      { rev: target.from, dryRun: true },
      { origin: "gui" }
    );
    expect(preview.changes).toEqual([expect.objectContaining({ id: "t1", name: "見積書を送る" })]);
    const done = await workspaceGraph.restoreWorkspaceRevision(
      workspace,
      { rev: target.from },
      { origin: "gui", reason: "「名前を整理」の前に戻す" }
    );
    expect(done.changed).toBe(true);
    const [latest] = (await list()).entries;
    expect(latest).toMatchObject({
      origin: "gui",
      actor: "画面",
      subject: "「名前を整理」の前に戻す",
      restoreOf: target.from,
    });
    await workspaceGraph.markWorkspaceHistory(workspace, { commit: target.hash, name: "整理前" });
    expect((await list()).entries[1].tags).toEqual(["整理前"]);
    await workspaceGraph.markWorkspaceHistory(workspace, { name: "整理前", remove: true });
    expect((await list()).entries[1].tags).toEqual([]);
    expect((await history.log(await repoOf())).length).toBe(3);
  });

  it("行の差分は、同じ行を残して消した行・足した行を並べる", () => {
    expect(feed.lineDiff("a\nb\nc", "a\nc\nd")).toEqual([
      { type: "same", text: "a" },
      { type: "del", text: "b" },
      { type: "same", text: "c" },
      { type: "add", text: "d" },
    ]);
    expect(feed.lineDiff("", "x")).toEqual([{ type: "add", text: "x" }]);
  });
});
