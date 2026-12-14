import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { run, EXIT } = require("../../cli/tm.js");
const { factsOf, factIndex, linesOf } = require("../../core/plan/facts.js");
const { checkAnswer } = require("../../core/plan/review.js");
const { planSummary } = require("../../core/plan/summary.js");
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
  node("a", "見積", ["p1"], {
    dueDate: "2026-12-20",
    tags: ["客先"],
    body: "見積の本文。金額は 12,000 円。\n詳細は https://example.com/q を見る。\n",
  }),
  node("b", "見積もり", ["p1"], {
    tags: ["急ぎ"],
    body: "重複した本文。\n締切は 12/10。\n",
  }),
  node("m", "打ち合わせメモ", ["p1"], {
    body: "出席: 山田・佐藤\n候補日は 2026-10-03 と 2026-10-05。\n決定: 2026-10-05 に実施する。\n担当は山田さん。\n",
  }),
];

describe("硬い事実（core/plan/facts）", () => {
  it("URL・2 桁以上の数・日付・コードを取り出し、書き方の揺れをそろえる", () => {
    const facts = factsOf(
      "金額は １２，０００ 円、3 個。https://example.com/a?b=1 を見る。\n" +
        "締切 2026/12/10、打ち合わせは 12月3日 と 1/15。`npm run build`\n" +
        "[[12/10 定例]] と ![](./assets/2026-01.png)"
    );
    const pick = (kind) => facts.filter((fact) => fact.kind === kind).map((fact) => fact.value);
    expect(pick("url")).toEqual(["https://example.com/a?b=1"]);
    expect(pick("number")).toEqual(["12000"]); // 1 桁の 3 は数えない
    expect(pick("date")).toEqual(["2026-12-10"]);
    expect(pick("day")).toEqual(["12-03", "01-15"]);
    expect(pick("code")).toEqual(["npm run build"]);
  });

  it("行き先に同じ事実があるかを、書き方の違いを除いて答える", () => {
    const index = factIndex(["12000 円。締切は 2026-12-10。`npm  run build` を流す"]);
    expect(index.has({ kind: "number", value: "12000" })).toBe(true);
    expect(index.has({ kind: "day", value: "12-10" })).toBe(true); // 年のある日付の月日でも当たる
    expect(index.has({ kind: "code", value: "npm run build" })).toBe(true);
    expect(index.has({ kind: "number", value: "13000" })).toBe(false);
  });

  it("逐語の比較では、リンク・画像の参照・見出しの # と空白の違いを無視する", () => {
    expect(
      linesOf("## 決めたこと\n- [[認証]] を見る\n![](./assets/a-2.png)\n\n- [[宿題]]")
    ).toEqual(["決めたこと", "- [[]] を見る", "![](./...)"]);
  });

  it("確認の答えの引用を、後の本文と照合する", () => {
    const items = [
      {
        from: "m",
        name: "メモ",
        before: "A は 5 日",
        after: [{ id: "m", name: "メモ", body: "**A は** 5 日に実施" }],
      },
    ];
    const ok = checkAnswer(
      {
        answers: [
          { from: "m", points: [{ text: "A は 5 日", status: "kept", quote: "A は 5 日に実施" }] },
        ],
      },
      items
    );
    expect(ok.errors).toEqual([]);
    const ng = checkAnswer(
      {
        answers: [
          { from: "m", points: [{ text: "A は 5 日", status: "kept", quote: "A は 6 日" }] },
        ],
      },
      items
    );
    expect(ng.errors.map((error) => error.code)).toEqual(["REVIEW_QUOTE"]);
  });
});

describe("記録に添えた計画の要約（core/plan/summary）", () => {
  it("いまは無いノードは押せない印を付け、古い記録（食い違いだけ）も読む", () => {
    const summary = planSummary(
      {
        id: "plan-x",
        reason: "片付け",
        report: {
          counts: { changed: 1, added: 0, removed: 1, rewritten: 1 },
          groups: [{ intent: "まとめる", ops: 1, nodes: [{ id: "a", name: "見積" }] }],
          explain: {
            drops: [{ from: "b", name: "見積もり", all: true, why: "重複" }],
            conflicts: [{ from: "a", name: "見積", text: "期限が 2 つ", why: "新しい方を残した" }],
          },
          review: { status: "ok", by: "Codex", points: 2 },
          warnings: [{ code: "MAP_UNUSED", message: "対応表は要りません" }],
        },
      },
      (id) => (id === "a" ? "見積（改）" : null)
    );
    expect(summary).toMatchObject({
      groups: [{ nodes: [{ id: "a", name: "見積（改）", exists: true }] }],
      drops: [{ node: { id: "b", name: "見積もり", exists: false }, what: null, why: "重複" }],
      flagged: [{ type: "conflict", text: "期限が 2 つ", why: "新しい方を残した" }],
      issues: 1,
      warnings: ["対応表は要りません"],
    });
  });
});

describe("tm plan（計画ファイルと欠落の検査）", () => {
  let base;
  let workspace;
  let env;
  let file;
  const tm = async (argv) => {
    let out = "";
    let err = "";
    const code = await run(argv, {
      env,
      stdout: (text) => (out += text),
      stderr: (text) => (err += text),
      readStdin: () => "",
    });
    return {
      code,
      out: () => out,
      json: () => JSON.parse(out),
      error: () => JSON.parse(err).error,
    };
  };
  const reload = () => loadWorkspaceSync(workspace).graph;
  const readPlanFile = () => JSON.parse(fs.readFileSync(file, "utf8"));
  /** 雛形を作り、groups などを入れる。 */
  const writePlan = async (fields) => {
    expect((await tm(["plan", "init", file])).code).toBe(EXIT.OK);
    fs.writeFileSync(file, JSON.stringify({ ...readPlanFile(), actor: "Claude", ...fields }));
  };

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "task-manage-cli-plan-"));
    workspace = path.join(base, "ws");
    writeWorkspaceFiles(workspace, NODES, { inboxId: "inbox" });
    fs.mkdirSync(path.join(base, "data"));
    fs.writeFileSync(
      path.join(base, "data", "meta.json"),
      JSON.stringify({ workspaces: [{ path: workspace, label: "W" }], activeWorkspace: workspace })
    );
    env = { TASK_MANAGE_DATA_DIR: path.join(base, "data") };
    file = path.join(base, "plan.json");
  });

  afterEach(async () => {
    await workspaceGraph.whenIdle();
    workspaceGraph.forgetWorkspace(workspace);
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("init は base（いまの記録）の入った雛形を作り、reason や intent が空なら check が断る", async () => {
    const skeleton = (await tm(["plan", "init"])).json();
    expect(skeleton).toMatchObject({ version: 1, base: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(skeleton.id).toMatch(/^plan-\d{8}-\d{4}-[0-9a-f]{4}$/);
    await tm(["plan", "init", file]);
    const empty = await tm(["plan", "check", file]);
    expect(empty.code).toBe(EXIT.USAGE);
    expect(empty.error().message).toContain("reason");
  });

  it("統合だけの計画は、行き先が自動で決まり、確認なしで通る。apply は 1 件の記録になり、計画が添えられる", async () => {
    await writePlan({
      reason: "見積の重複を片付ける",
      groups: [
        {
          intent: "見積の話が 2 か所にあるので 1 つにまとめる",
          ops: [{ op: "merge", nodes: ["b"], into: "a" }],
        },
      ],
    });
    const report = (await tm(["plan", "check", file])).json();
    expect(report).toMatchObject({
      ok: true,
      problems: [],
      counts: { removed: 1, sources: 1, rewritten: 0 },
    });
    expect(report.explain.carried).toEqual([
      { from: "b", name: "見積もり", deleted: true, to: ["見積"] },
    ]);
    expect(report.review.required).toEqual([]);
    expect(report.next.at(-1)).toBe(`了承を得たら tm plan apply ${file}`);

    const applied = await tm(["plan", "apply", file]);
    expect(applied.code).toBe(EXIT.OK);
    const result = applied.json();
    expect(result).toMatchObject({
      mode: "direct",
      plan: readPlanFile().id,
      show: expect.stringMatching(/^tm plan show [0-9a-f]{7}$/),
    });
    expect(reload().nodes.b).toBeUndefined();

    // 記録: 見出しは「計画: …」、本文に意図。計画ファイル全体が添えてある。
    const shown = (await tm(["git", "show", result.recorded.short])).out();
    expect(shown).toContain("計画: 見積の重複を片付ける");
    expect(shown).toContain("- 見積の話が 2 か所にあるので 1 つにまとめる（操作 1・元 1）");
    expect(shown).toContain(`Plan: ${readPlanFile().id}`);
    const note = (await tm(["plan", "show", result.recorded.short])).json();
    expect(note).toMatchObject({
      id: readPlanFile().id,
      actor: "Claude",
      reason: "見積の重複を片付ける",
      groups: [{ intent: "見積の話が 2 か所にあるので 1 つにまとめる" }],
      report: { ok: true, explain: { carried: [{ from: "b" }] } },
    });
    expect((await tm(["plan", "show", "HEAD~1"])).code).toBe(EXIT.NOT_FOUND);

    // 画面の「変更の履歴」: 計画の 1 回と、その中身。
    const { entries } = await workspaceGraph.listWorkspaceHistory(workspace);
    expect(entries.find((item) => item.plan)?.plan).toMatchObject({
      counts: { removed: 1, rewritten: 0 },
      groups: [{ nodes: [{ id: "a", name: "見積", exists: true }] }],
      drops: [],
      flagged: [],
    });
  });

  it("本文を書き換えると、消えた事実（LOST）と意味の確認（NEEDS_REVIEW）で止まる。drop と確認の答えで通る", async () => {
    const rewrite = {
      reason: "終わった打ち合わせを短くする",
      groups: [
        {
          intent: "決まったことだけ残す",
          ops: [{ op: "set", node: "m", body: "決定: 2026-10-05 に実施する。\n" }],
          drop: [],
        },
      ],
    };
    await writePlan(rewrite);
    const first = await tm(["plan", "check", file]);
    expect(first.code).toBe(EXIT.CONFLICT);
    const report = first.json();
    expect(report.problems.map((problem) => [problem.code, problem.value ?? null])).toEqual([
      ["LOST", "2026-10-03"],
      ["NEEDS_REVIEW", null],
    ]);
    expect(report.problems[0].fix).toContain('drop に {"from":"m","fact":"2026-10-03"');
    expect(report.explain.rewritten[0]).toMatchObject({
      from: "m",
      removedLines: ["出席: 山田・佐藤", "候補日は 2026-10-03 と 2026-10-05。", "担当は山田さん。"],
    });

    // 捨てる事実を書く → 意味の確認だけが残る。
    const plan = readPlanFile();
    plan.groups[0].drop.push({ from: "m", fact: "2026/10/03", why: "候補日。決まった日は残した" });
    fs.writeFileSync(file, JSON.stringify(plan));
    const second = (await tm(["plan", "check", file])).json();
    expect(second.problems.map((problem) => problem.code)).toEqual(["NEEDS_REVIEW"]);
    expect(second.next[0]).toContain(`tm plan review ${file} --prompt`);

    // 確認の手順: 別の AI がそれだけで答えられる。計画の意図は入れない。
    const prompt = (await tm(["plan", "review", file, "--prompt"])).out();
    expect(prompt).toContain("整理した本人ではありません");
    expect(prompt).toContain("出席: 山田・佐藤");
    expect(prompt).not.toContain("決まったことだけ残す");

    // 引用が後の本文に無い答えは入れない。
    const answerFile = path.join(base, "answer.json");
    const answer = (points) =>
      fs.writeFileSync(
        answerFile,
        JSON.stringify({ by: "Codex", answers: [{ from: "m", points }] })
      );
    answer([{ text: "10/5 に実施", status: "kept", quote: "10/5 に実施する" }]);
    const wrong = await tm(["plan", "review", file, "--answer", answerFile]);
    expect(wrong.code).toBe(EXIT.USAGE);
    expect(wrong.error().errors[0].code).toBe("REVIEW_QUOTE");

    answer([
      { text: "出席は山田と佐藤", status: "missing" },
      { text: "候補日は 10/3 と 10/5", status: "changed", note: "10/5 だけになった" },
      { text: "10/5 に実施する", status: "kept", quote: "決定: 2026-10-05 に実施する。" },
      { text: "担当は山田さん", status: "missing" },
    ]);
    const reviewed = (await tm(["plan", "review", file, "--answer", answerFile])).json();
    expect(reviewed).toMatchObject({ by: "Codex", points: 4 });
    expect(reviewed.issues).toHaveLength(3);
    const third = await tm(["plan", "check", file]);
    expect(third.json().problems.map((problem) => problem.code)).toEqual([
      "SEMANTIC",
      "SEMANTIC",
      "SEMANTIC",
    ]);
    // 通らない計画は apply も断る（何も書かない）。
    const refused = await tm(["plan", "apply", file]);
    expect(refused.code).toBe(EXIT.CONFLICT);
    expect(refused.error().problems).toHaveLength(3);
    expect(reload().nodes.m.body).toContain("出席");

    // 「担当」は残すことにして本文を直す → 確認のやり直しを求める。
    const withOwner = readPlanFile();
    withOwner.groups[0].ops[0].body = "決定: 2026-10-05 に実施する。担当は山田さん。\n";
    fs.writeFileSync(file, JSON.stringify(withOwner));
    expect((await tm(["plan", "check", file])).json().problems.map((p) => p.code)).toEqual([
      "REVIEW_STALE",
    ]);
    answer([
      { text: "出席は山田と佐藤", status: "missing" },
      { text: "候補日は 10/3 と 10/5", status: "changed" },
      { text: "10/5 に実施する", status: "kept", quote: "決定: 2026-10-05 に実施する。" },
      { text: "担当は山田さん", status: "kept", quote: "担当は山田さん。" },
    ]);
    await tm(["plan", "review", file, "--answer", answerFile]);
    const final = readPlanFile();
    final.groups[0].drop.push(
      { from: "m", point: "出席は山田と佐藤", why: "終わった会の出席者は要らない" },
      { from: "m", point: "候補日は 10/3 と 10/5", why: "決まった日は残した" }
    );
    fs.writeFileSync(file, JSON.stringify(final));
    const ok = (await tm(["plan", "check", file])).json();
    expect(ok).toMatchObject({ ok: true, review: { status: "ok", by: "Codex", points: 4 } });
    expect(ok.explain.drops.map((drop) => drop.why)).toEqual([
      "候補日。決まった日は残した",
      "終わった会の出席者は要らない",
      "決まった日は残した",
    ]);

    const applied = (await tm(["plan", "apply", file])).json();
    expect(reload().nodes.m.body).toBe("決定: 2026-10-05 に実施する。担当は山田さん。");
    const shown = (await tm(["git", "show", applied.recorded.short])).out();
    expect(shown).toContain("捨てたもの:");
    expect(shown).toContain("- 打ち合わせメモ: 出席は山田と佐藤 — 終わった会の出席者は要らない");
    expect(shown).toContain("書き換えた本文: 1 件。意味の確認: Codex（要点 4）");
    const note = (await tm(["plan", "show"])).json();
    expect(note.review).toMatchObject({ by: "Codex", answers: [{ from: "m" }] });

    // 画面の「変更の履歴」: 計画の 1 回が、意図・件数・捨てたもの・確認で挙がったことで読める。
    const { entries } = await workspaceGraph.listWorkspaceHistory(workspace);
    const entry = entries.find((item) => item.plan);
    expect(entry.subject).toBe("計画: 終わった打ち合わせを短くする");
    expect(entry.plan).toEqual({
      id: final.id,
      reason: "終わった打ち合わせを短くする",
      counts: { changed: 1, added: 0, removed: 0, rewritten: 1 },
      groups: [
        {
          intent: "決まったことだけ残す",
          ops: 1,
          nodes: [{ id: "m", name: "打ち合わせメモ", exists: true }],
        },
      ],
      drops: [
        {
          node: { id: "m", name: "打ち合わせメモ", exists: true },
          what: "2026/10/03",
          why: "候補日。決まった日は残した",
        },
        {
          node: { id: "m", name: "打ち合わせメモ", exists: true },
          what: "出席は山田と佐藤",
          why: "終わった会の出席者は要らない",
          flagged: { type: "missing" },
        },
        {
          node: { id: "m", name: "打ち合わせメモ", exists: true },
          what: "候補日は 10/3 と 10/5",
          why: "決まった日は残した",
          flagged: { type: "changed" },
        },
      ],
      // 確認で挙がったことは、捨てたものに印として付く（ここには残らない）。
      flagged: [],
      issues: 2,
      review: { status: "ok", by: "Codex", points: 4 },
      warnings: [],
    });
  });

  it("ほかのノードへ移した情報は map に書く。書かないと LOST、書けば行き先で照合する", async () => {
    const ops = [
      { op: "set", node: "a", body: "見積の本文。\n" },
      {
        op: "set",
        node: "b",
        bodyAppend: "金額は 12000 円。詳細は https://example.com/q を見る。",
      },
    ];
    await writePlan({ reason: "金額を移す", groups: [{ intent: "金額は見積もりに書く", ops }] });
    const lost = (await tm(["plan", "check", file])).json();
    expect(lost.problems.filter((p) => p.code === "LOST").map((p) => p.value)).toEqual([
      "https://example.com/q",
      "12,000",
    ]);
    const plan = readPlanFile();
    plan.groups[0].map = [{ from: "a", to: ["b"] }];
    fs.writeFileSync(file, JSON.stringify(plan));
    const mapped = (await tm(["plan", "check", file])).json();
    expect(mapped.problems.map((p) => p.code)).toEqual(["NEEDS_REVIEW"]);
  });

  it("計画を作ったあとに人が変えたノードに触れると STALE で止まる。init でファイルの base をいまにできる", async () => {
    await writePlan({
      reason: "整理",
      groups: [{ intent: "タグをそろえる", ops: [{ op: "tag", node: "a", add: ["見積"] }] }],
    });
    await tm(["set", "a", "--due", "2026-12-25", "--actor", "人"]);
    const stale = await tm(["plan", "check", file]);
    expect(stale.code).toBe(EXIT.CONFLICT);
    expect(stale.json().problems).toMatchObject([
      { code: "STALE", from: "a", fix: expect.stringContaining("tm git diff") },
    ]);
    // 触れないノードの変更では止まらない。
    await tm(["plan", "init", file]);
    await tm(["set", "m", "--due", "2026-12-25", "--actor", "人"]);
    expect((await tm(["plan", "check", file])).json().ok).toBe(true);
  });

  it("操作が断られたら、何番目のまとまりの何件目かを返す", async () => {
    await writePlan({
      reason: "整理",
      groups: [
        { intent: "A", ops: [{ op: "tag", node: "a", add: ["x"] }] },
        { intent: "B", ops: [{ op: "move", node: "無いノード", to: "p1" }] },
      ],
    });
    const failed = await tm(["plan", "check", file]);
    expect(failed.code).toBe(EXIT.NOT_FOUND);
    expect(failed.error()).toMatchObject({ group: 1, op: 0 });
    expect(failed.error().message).toMatch(/^まとまり 2 の 1 件目/);
  });

  it("--pretty は、問題と直し方・次にすることを文で返す", async () => {
    await writePlan({
      reason: "整理",
      groups: [{ intent: "削る", ops: [{ op: "set", node: "b", body: "重複した本文。\n" }] }],
    });
    const text = (await tm(["plan", "check", file, "--pretty"])).out();
    expect(text).toContain("計画は通りません");
    expect(text).toContain("✗ LOST");
    expect(text).toContain("直し方:");
    expect(text).toContain("次に:");
  });
});
