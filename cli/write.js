/**
 * CLI の書く操作の実行。
 *
 * 1. 操作の列をグラフのコマンドにする（`core/ops`。ここで循環・重複・保護を確かめる）
 * 2. `--dry-run` なら、ここで結果だけを返す（何も書かない）
 * 3. アプリが起動していれば、アプリに渡す（`core/cli-endpoint`）。画面にすぐ出て、
 *    アプリの「元に戻す」で戻せる
 * 4. 起動していなければ、アプリと同じ保存の手順（`core/workspace-graph`）で直接書く。
 *    履歴に残るので、次にアプリを開いたときに「元に戻す」で戻せる
 */
const fs = require("fs");
const path = require("path");
const { planOps, ORIGIN } = require("../core/ops");
const { requestApp, isAlive } = require("../core/cli-endpoint");
const { STORE_DIR } = require("../core/store/loader");

class WriteError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const LOCK_FILE = "cli.lock";

/** 直接書くあいだ、ほかの CLI が同じワークスペースに書かないようにする。 */
function acquireLock(workspacePath) {
  const file = path.join(workspacePath, STORE_DIR, LOCK_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), {
        flag: "wx",
      });
      return () => fs.rmSync(file, { force: true });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let holder = null;
      try {
        holder = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        // 書きかけ・壊れたもの
      }
      if (holder && isAlive(holder.pid))
        throw new WriteError("CONFLICT", "ほかの tm がこのワークスペースに書き込み中です");
      // 落ちた CLI が残したもの。消してもう一度。
      fs.rmSync(file, { force: true });
    }
  }
  throw new WriteError("CONFLICT", "書き込みの印を作れませんでした");
}

/**
 * @param {object} ctx `openContext` の結果
 * @param {any[]} ops
 * @param {{ dryRun?: boolean, actor?: string, reason?: string, dataDirectory: string }} options
 */
async function applyOps(ctx, ops, { dryRun = false, actor, reason, dataDirectory }) {
  let plan;
  try {
    plan = planOps(ctx.graph, ops);
  } catch (error) {
    throw new WriteError(error.code ?? "ERROR", error.message, error.detail);
  }
  const source = { actor: actor || "CLI", ...(reason ? { reason } : {}) };
  const base = { workspace: ctx.workspace.path, results: plan.results };
  if (dryRun) return { mode: "dry-run", ...base };

  let response;
  try {
    response = await requestApp(dataDirectory, {
      type: "apply",
      workspacePath: ctx.workspace.path,
      command: plan.command,
      source,
    });
  } catch (error) {
    // アプリは動いているのに応答しない。直接書くと、アプリの持っている内容とずれる。
    throw new WriteError(
      "CONFLICT",
      `${error.message}。アプリを閉じるか、応答するようになってからもう一度実行してください`
    );
  }
  if (response) {
    if (!response.ok)
      throw new WriteError(
        response.error?.code === "USAGE" ? "USAGE" : "CONFLICT",
        `アプリが断りました: ${response.error?.message ?? "理由が分かりません"}`
      );
    return {
      mode: "app",
      ...base,
      revision: response.result?.revision ?? null,
      undo: "アプリの「元に戻す」（Ctrl+Z）で戻せます",
    };
  }

  // アプリは起動していない。アプリと同じ手順で書く（履歴にも残る）。
  const workspaceGraph = require("../core/workspace-graph");
  const release = acquireLock(ctx.workspace.path);
  try {
    await workspaceGraph.executeWorkspaceGraphCommand(
      ctx.workspace.path,
      plan.command,
      ORIGIN,
      undefined,
      source
    );
    await workspaceGraph.whenIdle();
  } catch (error) {
    throw new WriteError("CONFLICT", `書けませんでした: ${error.message}`);
  } finally {
    release();
  }
  return {
    mode: "direct",
    ...base,
    undo: "次にアプリで開いたとき、「元に戻す」（Ctrl+Z）で戻せます",
  };
}

module.exports = { applyOps, WriteError, LOCK_FILE };
