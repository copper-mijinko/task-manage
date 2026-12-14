/**
 * `tm plan` — 生成 AI の整理を、計画として書き、確かめてから 1 回で実行する。
 *
 *   tm plan init [<ファイル>]              雛形を作る（base にいまの時点を入れる）。ファイルが
 *                                          あれば base だけをいまにする
 *   tm plan check <ファイル>               書かずに当ててみて、欠落と前提を確かめる
 *   tm plan review <ファイル> [--prompt]   意味の確認を別の AI に頼むための手順と入力
 *   tm plan review <ファイル> --answer <答え>  確認の答えを確かめて計画に入れる
 *   tm plan apply <ファイル>               check を通してから 1 回の操作として書き、
 *                                          計画を記録に添える
 *   tm plan show [<時点>]                  記録に添えた計画を読む
 *
 * 検査の中身は `core/plan/`。ここは、ワークスペースと変更の記録を読み、結果を返す。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { readPlan, checkPlan, placeOf } = require("../core/plan/check");
const { checkAnswer } = require("../core/plan/review");
const { applyOps, simulateOps, syncHistory, WriteError } = require("./write");
const history = require("../core/history/repo");
const { historyRootOf } = require("./git");

/** 計画ファイルを読む。 */
function readFile(file) {
  if (!file) throw new WriteError("USAGE", "計画ファイルを指定してください（tm plan init で作る）");
  let text;
  try {
    text = fs.readFileSync(path.resolve(file), "utf8");
  } catch (error) {
    throw new WriteError("NOT_FOUND", `計画ファイルを読めません: ${error.message}`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new WriteError("USAGE", `計画ファイルが JSON ではありません: ${error.message}`);
  }
}

function writeFile(file, data) {
  fs.writeFileSync(path.resolve(file), `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function repoOptions(ctx) {
  return {
    historyRoot: historyRootOf(ctx.workspace.dataDirectory),
    workspacePath: ctx.workspace.path,
    workspaceId: ctx.graph.workspaceId,
    create: false,
  };
}

/** 変更の記録を開く（そろえてから）。記録が使えなければ、理由をつけて断る。 */
async function openHistory(ctx, { cut = false } = {}) {
  try {
    await syncHistory(ctx, { dataDirectory: ctx.workspace.dataDirectory, cut });
  } catch (error) {
    throw new WriteError(
      "ERROR",
      `変更の記録を使えないので、計画は使えません（前提を確かめられない）: ${error.message}`
    );
  }
  const repo = await history.openRepo(repoOptions(ctx));
  if (!repo || !(await history.headCommit(repo)))
    throw new WriteError(
      "ERROR",
      "変更の記録がまだありません。もう一度 tm plan init を実行してください"
    );
  return repo;
}

/** base のあとに変わったノード（いまのファイルと比べる）。 */
async function changedSinceBase(ctx, base) {
  const repo = await openHistory(ctx);
  let from;
  try {
    from = await history.resolveRev(repo, base);
  } catch {
    throw new WriteError(
      "NOT_FOUND",
      `計画の base（${base}）が変更の記録にありません。tm plan init <ファイル> で base をいまにする`
    );
  }
  const to = await history.worktreeTree(repo);
  const diff = await history.diffNodes(repo, from, to);
  return new Map(diff.nodes.map((entry) => [entry.id, { fields: entry.fields ?? [] }]));
}

/**
 * 計画を確かめる（check・review・apply の共通）。
 * @returns {Promise<{ data: any, ops: any[], report: any }>}
 */
async function inspect(ctx, file) {
  const data = readFile(file);
  let shaped;
  try {
    shaped = readPlan(data);
  } catch (error) {
    throw new WriteError(error.code ?? "USAGE", error.message, error.detail ?? {});
  }
  const { ops, owners } = shaped;
  let simulated;
  try {
    simulated = await simulateOps(ctx, ops);
  } catch (error) {
    const index = error.detail?.index;
    if (typeof index === "number" && owners[index]) {
      const message = String(error.message).replace(/^\d+ 件目/, placeOf(owners, index));
      throw new WriteError(error.code ?? "ERROR", message, {
        ...error.detail,
        group: owners[index].group,
        op: owners[index].op,
      });
    }
    throw error;
  }
  const { planned, bodies } = simulated;
  const before = ctx.graph;
  const after = planned.graph;
  const bodyOf = (graph, id) => {
    const node = graph.nodes[id];
    if (!node || node.format === "quill") return null;
    if (node.bodyLoaded !== false) return typeof node.body === "string" ? node.body : "";
    return bodies[id] ?? "";
  };
  const report = checkPlan({
    data,
    file,
    before,
    after,
    bodyBefore: (id) => bodyOf(before, id),
    bodyAfter: (id) => bodyOf(after, id),
    results: planned.results,
    ops,
    owners,
    changedSinceBase: await changedSinceBase(ctx, data.base),
  });
  return { data, ops, report };
}

/** 記録の本文（人と、段階 23 の画面が読む）。 */
function recordBody(data, report) {
  const lines = [
    `計画 ${data.id ?? "（id なし）"}（base ${String(data.base).slice(0, 7)}）`,
    "意図:",
  ];
  for (const group of report.groups)
    lines.push(
      `- ${group.intent}（操作 ${group.ops}${group.sources ? `・元 ${group.sources}` : ""}）`
    );
  if (report.explain.drops.length) {
    lines.push("捨てたもの:");
    for (const drop of report.explain.drops)
      lines.push(
        `- ${drop.name}: ${drop.all ? "ノードごと" : (drop.fact ?? drop.point)} — ${drop.why}`
      );
  }
  lines.push(
    report.review.required.length
      ? `書き換えた本文: ${report.review.required.length} 件。意味の確認: ${report.review.by ?? "?"}（要点 ${report.review.points ?? 0}）`
      : "書き換えた本文: なし（そのまま運んだだけ）"
  );
  return lines.join("\n");
}

/** 結果から、意味の確認に渡す中身を外す（大きいので check には出さない）。 */
function withoutPack(report) {
  const { reviewPack: _pack, ...rest } = report;
  return rest;
}

/** 人が読む形の検査の結果。 */
function prettyReport(report) {
  const lines = [
    report.ok ? "計画は通ります" : `計画は通りません（問題 ${report.problems.length} 件）`,
  ];
  const c = report.counts;
  lines.push(
    `  変わるノード ${c.changed}・足す ${c.added}・消す ${c.removed}・元 ${c.sources}・書き換え ${c.rewritten}`
  );
  for (const problem of report.problems) {
    lines.push(`✗ ${problem.code}  ${problem.message}`);
    if (problem.fix) lines.push(`    直し方: ${problem.fix}`);
  }
  for (const warning of report.warnings) lines.push(`! ${warning.message}`);
  lines.push("意図:");
  for (const group of report.groups) lines.push(`  - ${group.intent}（操作 ${group.ops}）`);
  if (report.explain.drops.length) {
    lines.push("捨てるもの:");
    for (const drop of report.explain.drops)
      lines.push(
        `  - ${drop.name}: ${drop.all ? "ノードごと" : (drop.fact ?? drop.point)} — ${drop.why}`
      );
  }
  if (report.explain.conflicts.length) {
    lines.push("食い違い:");
    for (const item of report.explain.conflicts)
      lines.push(`  - ${item.name}: ${item.text}${item.note ? `（${item.note}）` : ""}`);
  }
  if (report.explain.rewritten.length) {
    lines.push("書き換えた本文:");
    for (const item of report.explain.rewritten)
      lines.push(
        `  - ${item.name}: 減った行 ${item.removedLines.length}${item.removedLines.length ? `（${item.removedLines.slice(0, 2).join(" / ")}…）` : ""}`
      );
  }
  if (report.explain.carried.length)
    lines.push(`そのまま運んだもの: ${report.explain.carried.map((item) => item.name).join("・")}`);
  lines.push("次に:");
  for (const step of report.next) lines.push(`  ${step}`);
  return lines.join("\n");
}

/**
 * `tm plan <サブコマンド> …`
 * @param {string[]} args
 * @param {Record<string, any>} options
 * @param {any} ctx
 */
async function planCommand(args, options, ctx) {
  const [sub, file] = args;
  const actor = options.actor ?? ctx.env.TM_ACTOR;
  switch (sub) {
    case "init": {
      const repo = await openHistory(ctx, { cut: true });
      const base = /** @type {string} */ (await history.headCommit(repo));
      if (file && fs.existsSync(path.resolve(file))) {
        const data = readFile(file);
        const previous = data.base;
        data.base = base;
        if (!data.id) data.id = newPlanId();
        // base が変わったら、前の確認は使えない（check がやり直しを求める）。
        writeFile(file, data);
        return { file, id: data.id, base, previous: previous ?? null };
      }
      const data = {
        version: 1,
        id: newPlanId(),
        base,
        actor: actor === undefined ? "" : String(actor),
        reason: "",
        groups: [{ intent: "", ops: [], map: [], drop: [] }],
      };
      if (file) {
        writeFile(file, data);
        return { file, id: data.id, base };
      }
      return data;
    }
    case "check": {
      const { report } = await inspect(ctx, file);
      if (!report.ok) ctx.exitCode = 5;
      if (options.pretty) ctx.raw = true;
      return options.pretty ? prettyReport(report) : withoutPack(report);
    }
    case "review": {
      const { data, report } = await inspect(ctx, file);
      const pack = report.reviewPack;
      if (options.answer !== undefined) {
        if (!pack)
          return {
            file,
            required: [],
            message: "書き換えた本文が無いので、意味の確認は要りません",
          };
        const answer = readFile(String(options.answer));
        const checked = checkAnswer(answer, pack.items);
        if (checked.errors.length)
          throw new WriteError(
            "USAGE",
            "確認の答えに誤りがあります。確認した AI に伝えて答え直してもらってください",
            {
              errors: checked.errors,
            }
          );
        data.review = {
          by: String(answer.by ?? "").trim() || "（名前なし）",
          digest: pack.digest,
          at: new Date().toISOString(),
          answers: answer.answers,
        };
        writeFile(file, data);
        return {
          file,
          by: data.review.by,
          points: checked.points,
          issues: checked.issues,
          next: checked.issues.length
            ? [
                `確認で挙がった問題が ${checked.issues.length} 件あります。本文を直して残すか、捨ててよいものは drop に {"from","point","why"} で書く`,
                `tm plan check ${file}`,
              ]
            : [`tm plan check ${file}`],
        };
      }
      if (!pack)
        return { file, required: [], message: "書き換えた本文が無いので、意味の確認は要りません" };
      if (options.prompt) {
        ctx.raw = true;
        return `${pack.instructions}\n\nitems:\n${JSON.stringify(pack.items, null, 2)}`;
      }
      return pack;
    }
    case "apply": {
      const { data, ops, report } = await inspect(ctx, file);
      if (!report.ok)
        throw new WriteError(
          "CONFLICT",
          `計画が通りません（問題 ${report.problems.length} 件）。tm plan check ${file} で確かめて直してください`,
          {
            problems: report.problems,
            next: report.next,
          }
        );
      const who = options.actor ?? (data.actor || undefined) ?? ctx.env.TM_ACTOR;
      const dataDirectory = ctx.workspace.dataDirectory;
      // 計画の前の、記録を待っている変更を先に記録する（計画をそれだけで 1 件にする）。
      await syncHistory(ctx, { dataDirectory, cut: true });
      const applied = await applyOps(ctx, ops, {
        actor: who === undefined ? undefined : String(who),
        reason: String(data.reason),
        dataDirectory,
      });
      const subject = `計画: ${String(data.reason).slice(0, 200)}`;
      const { recorded } = await syncHistory(ctx, {
        dataDirectory,
        cut: true,
        subject,
        body: recordBody(data, report),
        ...(data.id ? { plan: String(data.id) } : {}),
      });
      let noted = false;
      if (recorded) {
        const repo = await history.openRepo(repoOptions(ctx));
        const note = {
          version: 1,
          id: data.id ?? null,
          actor: who ?? null,
          reason: data.reason,
          base: data.base,
          appliedAt: new Date().toISOString(),
          groups: data.groups,
          review: data.review ?? null,
          report: withoutPack(report),
        };
        if (repo) {
          await history.addNote(repo, recorded.hash, `${JSON.stringify(note, null, 2)}\n`);
          noted = true;
        }
      }
      return {
        ...applied,
        plan: data.id ?? null,
        counts: report.counts,
        ...(recorded ? { recorded } : {}),
        ...(noted ? { show: `tm plan show ${recorded.short}` } : {}),
      };
    }
    case "show": {
      const repo = await openHistory(ctx);
      let commit;
      try {
        commit = await history.resolveRev(repo, file ?? "HEAD");
      } catch (error) {
        throw new WriteError("NOT_FOUND", error.message);
      }
      const text = await history.readNote(repo, commit);
      if (!text)
        throw new WriteError(
          "NOT_FOUND",
          `この記録（${commit.slice(0, 7)}）は計画の実行ではありません`
        );
      return { recorded: { hash: commit, short: commit.slice(0, 7) }, ...JSON.parse(text) };
    }
    default:
      throw new WriteError(
        "USAGE",
        `tm plan のあとに init・check・review・apply・show のどれかを書いてください${sub ? `（${sub} は知りません）` : ""}`
      );
  }
}

function newPlanId() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `plan-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}-${crypto.randomBytes(2).toString("hex")}`;
}

module.exports = { planCommand, prettyReport, recordBody };
