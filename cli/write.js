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
const { absoluteDir } = require("../core/store/body");
const { safeFileName } = require("../core/store/files");
const { resolveRef } = require("../core/query");
const { readNextStep } = require("../core/store/history");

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

/** スナップショットを取る・戻すときの待ち時間（初めての 1 回は全部のファイルを写す）。 */
const SNAPSHOT_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * アプリに頼む。起動していなければ `null`。応答しない・断られたら WriteError。
 * @param {string} dataDirectory
 * @param {Record<string, any>} request
 * @param {{ timeout?: number, refused?: string }} [options]
 */
async function askApp(dataDirectory, request, { timeout, refused = "CONFLICT" } = {}) {
  let response;
  try {
    response = await requestApp(dataDirectory, request, timeout ? { timeout } : undefined);
  } catch (error) {
    // アプリは動いているのに応答しない。直接書くと、アプリの持っている内容とずれる。
    throw new WriteError(
      "CONFLICT",
      `${error.message}。アプリを閉じるか、応答するようになってからもう一度実行してください`
    );
  }
  if (response && !response.ok)
    throw new WriteError(
      ["USAGE", "CONFLICT", "NOT_FOUND"].includes(response.error?.code)
        ? response.error.code
        : refused,
      `アプリが断りました: ${response.error?.message ?? "理由が分かりません"}`,
      response.error?.detail ?? {}
    );
  return response;
}

/** スナップショットの要約から、CLI が返す形にする。 */
const snapshotRef = (result) => ({
  id: result.snapshot.id,
  at: result.snapshot.at,
  created: result.created,
});

/**
 * 書く操作の前のスナップショット（`kind: "auto"`）をアプリに頼む。アプリが起動して
 * いなければ `null`（呼ぶ側が、書き込みの印を取ってから直接取る）。取れなければ書かない。
 */
async function snapshotBeforeViaApp(ctx, source, dataDirectory) {
  const response = await askApp(
    dataDirectory,
    { type: "snapshot", kind: "auto", workspacePath: ctx.workspace.path, source },
    { timeout: SNAPSHOT_TIMEOUT_MS }
  );
  return response ? snapshotRef(response.result) : null;
}

/** 直接書くときの、書く前のスナップショット（書き込みの印を取ってから呼ぶ）。 */
async function snapshotBeforeDirect(ctx, source) {
  const workspaceGraph = require("../core/workspace-graph");
  try {
    return snapshotRef(
      await workspaceGraph.snapshotWorkspace(ctx.workspace.path, { kind: "auto", ...source })
    );
  } catch (error) {
    throw new WriteError(
      "ERROR",
      `書く前のスナップショットを取れなかったので、書きませんでした: ${error.message}`
    );
  }
}

/**
 * @param {object} ctx `openContext` の結果
 * @param {any[]} ops
 * @param {{ dryRun?: boolean, actor?: string, reason?: string, dataDirectory: string }} options
 */
async function applyOps(ctx, ops, options) {
  /** @type {string[]} この実行で置いたファイル（失敗したら消す） */
  const placed = [];
  try {
    return await applyPrepared(ctx, ops, options, placed);
  } catch (error) {
    for (const file of placed) fs.rmSync(file, { force: true });
    throw error;
  }
}

/** 操作の列の前処理で断るとき、何件目かを添える。 */
function opError(error, index, op) {
  return new WriteError(
    error.code ?? "ERROR",
    `${index + 1} 件目（${op?.op ?? "?"}）: ${error.message}`,
    { index, ...(error.detail ?? {}) }
  );
}

/**
 * attach の前処理。ファイルをノードのフォルダー（添付は attachments/、画像は assets/）へ
 * 置き、置いた場所を操作に入れる。--dry-run では置かずに、置く名前だけを決める。
 */
async function stageFiles(ctx, op, index, dryRun, placed) {
  let id;
  try {
    if (String(op.node ?? "").startsWith("$"))
      throw Object.assign(
        new Error("同じ実行で足すノードには添付できません（先に add を実行する）"),
        {
          code: "USAGE",
        }
      );
    id = resolveRef(ctx.graph, op.node);
  } catch (error) {
    throw opError(error, index, op);
  }
  const location = ctx.loaded.locations.get(id);
  if (!location || location.memo)
    throw opError(
      Object.assign(new Error("このノードには添付できません"), { code: "USAGE" }),
      index,
      op
    );
  const folder = op.image ? "assets" : "attachments";
  const dir = path.join(absoluteDir(ctx.workspace.path, location), folder);
  const sources = [].concat(op.files ?? []).map(String);
  if (!sources.length)
    throw opError(
      Object.assign(new Error("ファイルを指定してください"), { code: "USAGE" }),
      index,
      op
    );
  const taken = new Set();
  const files = [];
  for (const source of sources) {
    const from = path.resolve(source);
    let stat;
    try {
      stat = fs.statSync(from);
    } catch {
      stat = null;
    }
    if (!stat?.isFile())
      throw opError(
        Object.assign(new Error(`ファイルがありません: ${source}`), { code: "NOT_FOUND" }),
        index,
        op
      );
    // 画像は本文の Markdown（![](./assets/名前)）で指すので、空白・括弧を名前に残さない。
    const safe = safeFileName(path.basename(from), "attachment");
    const name = op.image
      ? safe.replace(/[\s()[\]<>]+/g, "-").replace(/-+(?=\.[^.]*$)|^-+/g, "") || "image"
      : safe;
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length) || "attachment";
    // 同じ名前があれば、アプリと同じく name-2.ext、name-3.ext…
    let unique = name;
    for (let n = 2; taken.has(unique) || fs.existsSync(path.join(dir, unique)); n += 1)
      unique = `${stem}-${n}${ext}`;
    taken.add(unique);
    if (!dryRun) {
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, unique);
      fs.copyFileSync(from, target, fs.constants.COPYFILE_EXCL);
      placed.push(target);
    }
    files.push({ name, relativePath: `./${folder}/${unique}`, size: stat.size, source: from });
  }
  return { ...op, node: id, files };
}

/** 追記する操作のために、本文を読んでいないノードのいまの本文を読む。 */
async function bodiesFor(ctx, ops) {
  /** @type {Record<string, string>} */
  const bodies = {};
  for (const op of ops) {
    const appends =
      (op.op === "set" && op.bodyAppend !== undefined) ||
      (op.op === "attach" && op.image && op.append);
    if (!appends || String(op.node ?? "").startsWith("$")) continue;
    let id;
    try {
      id = resolveRef(ctx.graph, op.node);
    } catch {
      continue; // planOps が同じ誤りを何件目かつきで返す
    }
    if (ctx.graph.nodes[id].bodyLoaded === false && !(id in bodies))
      bodies[id] = await ctx.bodyOf(id);
  }
  return bodies;
}

/**
 * @param {any} ctx
 * @param {any[]} ops
 * @param {{ dryRun?: boolean, actor?: string, reason?: string, dataDirectory: string }} options
 * @param {string[]} placed
 */
async function applyPrepared(ctx, ops, { dryRun = false, actor, reason, dataDirectory }, placed) {
  const prepared = [];
  if (Array.isArray(ops))
    for (const [index, op] of ops.entries())
      prepared.push(op?.op === "attach" ? await stageFiles(ctx, op, index, dryRun, placed) : op);
  let plan;
  try {
    plan = planOps(ctx.graph, Array.isArray(ops) ? prepared : ops, {
      bodies: await bodiesFor(ctx, prepared),
    });
  } catch (error) {
    throw new WriteError(error.code ?? "ERROR", error.message, error.detail);
  }
  const source = { actor: actor || "CLI", ...(reason ? { reason } : {}) };
  const base = { workspace: ctx.workspace.path, results: plan.results };
  if (dryRun) return { mode: "dry-run", ...base };
  // 画像を置いただけ（本文には足さない）なら、グラフは変えない。
  if (plan.command.commands.length === 0) return { mode: "files", ...base };

  // 書く前の姿をスナップショットに取る（大きな整理も、まるごと前へ戻せるように）。
  const snapshot = await snapshotBeforeViaApp(ctx, source, dataDirectory);
  if (snapshot) {
    const response = await askApp(dataDirectory, {
      type: "apply",
      workspacePath: ctx.workspace.path,
      command: plan.command,
      source,
    });
    if (response)
      return {
        mode: "app",
        ...base,
        revision: response.result?.revision ?? null,
        snapshot,
        undo: "アプリの「元に戻す」（Ctrl+Z）で戻せます",
      };
  }

  // アプリは起動していない。アプリと同じ手順で書く（履歴にも残る）。
  const workspaceGraph = require("../core/workspace-graph");
  const release = acquireLock(ctx.workspace.path);
  let direct;
  try {
    direct = await snapshotBeforeDirect(ctx, source);
    await workspaceGraph.executeWorkspaceGraphCommand(
      ctx.workspace.path,
      plan.command,
      ORIGIN,
      undefined,
      source
    );
    await workspaceGraph.whenIdle();
  } catch (error) {
    if (error instanceof WriteError) throw error;
    throw new WriteError("CONFLICT", `書けませんでした: ${error.message}`);
  } finally {
    release();
  }
  return {
    mode: "direct",
    ...base,
    snapshot: direct,
    undo: "次にアプリで開いたとき、「元に戻す」（Ctrl+Z）で戻せます",
  };
}

/**
 * 元に戻す・やり直す（CLI の操作の段だけ）。
 *
 * 戻す段は、アプリと同じ履歴（.task-manage/history）のいちばん上。人の操作が上にあれば
 * 断る（AI が人の操作を戻さないため）。--seq を渡すと、その番号の段がいちばん上のときだけ戻す。
 *
 * @param {any} ctx
 * @param {"undo" | "redo"} direction
 * @param {{ seq?: number, dryRun?: boolean, actor?: string, reason?: string, dataDirectory: string }} options
 */
async function changeHistory(
  ctx,
  direction,
  { seq, dryRun = false, actor, reason, dataDirectory }
) {
  const verb = direction === "undo" ? "元に戻す" : "やり直す";
  const next = await readNextStep(ctx.workspace.path, direction);
  if (!next) throw new WriteError("CONFLICT", `${verb}変更がありません`);
  const describe = (step) => ({
    seq: step.seq,
    at: step.meta?.at ?? null,
    origin: step.meta?.origin ?? null,
    actor: step.meta?.actor ?? null,
    reason: step.meta?.reason ?? null,
    nodes: step.nodes?.length ?? null,
  });
  if (seq !== undefined && next.seq !== seq)
    throw new WriteError(
      "CONFLICT",
      `次に${verb}のは ${next.seq} 番の変更です（${seq} 番ではありません）`,
      {
        step: describe(next),
      }
    );
  if (next.meta?.origin !== "cli")
    throw new WriteError(
      "CONFLICT",
      `次に${verb}のは画面での操作です。CLI では戻せません（アプリの「${direction === "undo" ? "元に戻す" : "やり直し"}」で）`,
      { step: describe(next) }
    );
  const base = { workspace: ctx.workspace.path, history: direction, step: describe(next) };
  if (dryRun) return { mode: "dry-run", ...base };
  const source = { actor: actor || "CLI", ...(reason ? { reason } : {}) };

  const snapshot = await snapshotBeforeViaApp(ctx, source, dataDirectory);
  if (snapshot) {
    const response = await askApp(
      dataDirectory,
      {
        type: "history",
        direction,
        workspacePath: ctx.workspace.path,
        expectSeq: next.seq,
        source,
      },
      { refused: "ERROR" }
    );
    if (response)
      return { mode: "app", ...base, revision: response.result?.revision ?? null, snapshot };
  }

  const workspaceGraph = require("../core/workspace-graph");
  const release = acquireLock(ctx.workspace.path);
  let direct;
  try {
    direct = await snapshotBeforeDirect(ctx, source);
    await workspaceGraph[direction === "undo" ? "undoWorkspaceGraph" : "redoWorkspaceGraph"](
      ctx.workspace.path,
      undefined,
      { cliOnly: true, expectSeq: next.seq }
    );
    await workspaceGraph.whenIdle();
  } catch (error) {
    if (error instanceof WriteError) throw error;
    throw new WriteError(
      "CONFLICT",
      `${verb}ことができませんでした: ${error.message}`,
      error.detail ?? {}
    );
  } finally {
    release();
  }
  return { mode: "direct", ...base, snapshot: direct };
}

/**
 * スナップショットを手で取る（`tm snapshot create`）。アプリが起動していればアプリに
 * 頼み（書き込みの列に並ぶ）、起動していなければ書き込みの印を取ってから直接取る。
 * @param {any} ctx
 * @param {{ label?: string, actor?: string, reason?: string, dataDirectory: string }} options
 */
async function takeSnapshot(ctx, { label, actor, reason, dataDirectory }) {
  const source = { actor: actor || "CLI", ...(reason ? { reason } : {}) };
  const response = await askApp(
    dataDirectory,
    { type: "snapshot", kind: "manual", label, workspacePath: ctx.workspace.path, source },
    { timeout: SNAPSHOT_TIMEOUT_MS }
  );
  if (response) return { mode: "app", ...response.result };
  const workspaceGraph = require("../core/workspace-graph");
  const release = acquireLock(ctx.workspace.path);
  try {
    return {
      mode: "direct",
      ...(await workspaceGraph.snapshotWorkspace(ctx.workspace.path, {
        kind: "manual",
        label,
        ...source,
      })),
    };
  } finally {
    release();
  }
}

/**
 * スナップショットの時点へ戻す（`tm snapshot restore`）。戻す前の姿もスナップショットに
 * 取る（`before`。それを restore すれば戻す前に戻る）。元に戻す履歴は消える（戻した
 * ファイルと合わなくなるため）。
 * @param {any} ctx
 * @param {string} id
 * @param {{ actor?: string, reason?: string, dataDirectory: string }} options
 */
async function restoreSnapshot(ctx, id, { actor, reason, dataDirectory }) {
  const source = { actor: actor || "CLI", ...(reason ? { reason } : {}) };
  const response = await askApp(
    dataDirectory,
    { type: "restore", id, workspacePath: ctx.workspace.path, source },
    { timeout: SNAPSHOT_TIMEOUT_MS }
  );
  if (response)
    return {
      mode: "app",
      restored: id,
      before: response.result.before,
      files: response.result.restored,
      revision: response.result.revision,
    };
  const workspaceGraph = require("../core/workspace-graph");
  const release = acquireLock(ctx.workspace.path);
  try {
    const result = await workspaceGraph.restoreWorkspaceSnapshot(ctx.workspace.path, id, source);
    await workspaceGraph.whenIdle();
    return { mode: "direct", restored: id, before: result.before, files: result.restored };
  } finally {
    release();
  }
}

module.exports = {
  takeSnapshot,
  restoreSnapshot,
  changeHistory,
  applyOps,
  WriteError,
  LOCK_FILE,
};
