/**
 * ワークスペースのグラフの保存。
 *
 * 正本は、ワークスペースのフォルダーの中の Markdown ファイル（旧 Markdown 形式。
 * 1 ノード = 1 ファイル）。グラフの機能（複数の親・循環・親ごとの並び順・辺だけの
 * アーカイブ）は各ファイルの `parents:` に入り、操作の処理は
 * `workspace-graph-engine.js` がメモリ上のグラフに対して行う。
 *
 * 操作のたびに書くのは、変わったノードのファイルと、履歴の 1 段（`.task-manage/
 * history/`）だけ。ワークスペースの大きさに関係なく、1 回の編集は数個の小さな
 * ファイルの書き込みで済む。
 *
 * 形式の詳細は `docs/data.md`、ファイルの読み書きは `store/` の各モジュール。
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { executeGraphCommand, validateGraph } = require("./workspace-graph-engine");
const { STORE_DIR, WORKSPACE_FILE, loadWorkspace, sha1 } = require("./store/loader");
const { readBody, bodyHashSource } = require("./store/body");
const {
  HISTORY_LIMIT,
  loadHistoryIndex,
  readStep,
  writeStep,
  removeStep,
  makeStep,
} = require("./store/history");
const { collectTrash } = require("./store/trash");
const {
  ExternalChangeError,
  applyGraphPatch,
  applyToDisk,
  patchFrom,
  rewriteNodes,
  absolute,
} = require("./store/writer");
const { migrateGraphJson, GRAPH_JSON } = require("./store/migrate-graph-json");
const { extensionFromMimeType, safeFileName, uniqueFileName } = require("./store/files");
const recorder = require("./history/recorder");
const historyRepo = require("./history/repo");

const queues = new Map();
/** 読み込み済みのワークスペース（プロセスの間は持ち続ける）。 */
const states = new Map();

/** @type {(message: string) => void} */
let warnHandler = () => {};

/** 読み込み時の警告（手で直したファイルの誤りなど）の出し先を決める。 */
function setWarningHandler(handler) {
  warnHandler = typeof handler === "function" ? handler : () => {};
}

/**
 * 変更の記録（`core/history/`）の置き場所を決める。null なら記録しない。
 * アプリと CLI は、アプリのデータの置き場所の `history/` を渡す。
 * @param {string | null} dir
 */
function setHistoryRoot(dir) {
  recorder.configure(dir, { onWarn: (message) => warnHandler(message), enqueue });
}

/** 記録できなかったときの、書き込みを止める誤り。 */
function historyError(error) {
  return Object.assign(
    new Error(
      `変更の記録ができなかったため、書き込みをやめました（${error.message}）。` +
        "記録を使わずに書くときは、環境変数 TASK_MANAGE_HISTORY=off を付けてください"
    ),
    { code: error.code === "GIT_MISSING" ? "GIT_MISSING" : "HISTORY" }
  );
}

/** 記録を試み、失敗したら警告だけ出す（画面の操作・開くとき）。 */
async function recordQuietly(label, operation) {
  try {
    return await operation();
  } catch (error) {
    warnHandler(`${label}: ${error.message}`);
    return null;
  }
}

function workspaceQueueKey(workspacePath) {
  const resolved = path.resolve(workspacePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function enqueue(workspacePath, operation) {
  const key = workspaceQueueKey(workspacePath);
  const previous = queues.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  const tail = next.then(
    () => undefined,
    () => undefined
  );
  queues.set(key, tail);
  tail.finally(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}

/**
 * @typedef {object} WorkspaceState
 * @property {string} workspacePath
 * @property {any} graph
 * @property {Map<string, { dir: string, file: string, memo?: boolean }>} locations
 * @property {Map<string, { fmHash?: string, bodyHash?: string, attachmentKey: boolean }>} fileInfo
 * @property {{ undo: number[], redo: number[], nextSeq: number }} history
 */

/**
 * レンダラーへ渡す graph に、永続化しない「元に戻す / やり直しの残り段数」を
 * 添える。`state.graph` 自体には足さない（浅い写しを作るだけで、ノードは共有する）。
 */
function withHistoryDepth(state) {
  return {
    ...state.graph,
    history: { undo: state.history.undo.length, redo: state.history.redo.length },
  };
}

/**
 * 操作の結果を、レンダラーへ差分で伝える形にする。
 * 画面は、持っているグラフ（`baseRevision`）にこれを当てて新しいグラフを作る。
 */
function makeDelta(state, before, changedIds, fieldKeys) {
  /** @type {Record<string, any>} */
  const nodes = {};
  for (const id of changedIds) nodes[id] = state.graph.nodes[id] ?? null;
  /** @type {Record<string, any>} */
  const fields = {};
  for (const key of fieldKeys) fields[key] = state.graph[key] ?? null;
  return {
    baseRevision: before.revision,
    revision: state.graph.revision,
    nodes,
    fields,
    history: { undo: state.history.undo.length, redo: state.history.redo.length },
  };
}

const STORE_GITIGNORE = `# アプリの作業用（元に戻す履歴・削除したノードのごみ箱・変換前の退避）。
# ワークスペースを git で管理するときは、これらを入れない。
history/
trash/
backup/
migration.json
`;

/** ワークスペースを git で管理しても作業用のファイルが入らないようにする（なくても困らない）。 */
async function ensureStoreGitignore(workspacePath) {
  const file = path.join(workspacePath, STORE_DIR, ".gitignore");
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, STORE_GITIGNORE, { flag: "wx" });
  } catch {
    // すでにある、または書けない。前の版が書いたものには、後から増えた行を足す
    // （利用者が書き足した行はそのまま）。
    try {
      const current = await fs.promises.readFile(file, "utf8");
      const lines = new Set(current.split(/\r?\n/).map((line) => line.trim()));
      const missing = STORE_GITIGNORE.split("\n").filter(
        (line) => line && !line.startsWith("#") && !lines.has(line)
      );
      if (missing.length)
        await fs.promises.appendFile(
          file,
          `${current.endsWith("\n") ? "" : "\n"}${missing.join("\n")}\n`
        );
    } catch {
      // 書けない。なくても困らない。
    }
  }
}

/** ワークスペースを開く（旧形式からの変換・読み込み・修復・履歴の読み込み）。 */
async function openWorkspace(workspacePath, revision = 0) {
  await migrateGraphJson(workspacePath, { onWarn: warnHandler });
  // frontmatter までしか読まない。本文は、選んだとき・書き戻すときに読む（`bodyLoaded: false`）。
  const loaded = await loadWorkspace(workspacePath, { lazy: true });
  /** @type {WorkspaceState} */
  const state = {
    workspacePath,
    graph: { ...loaded.graph, revision },
    locations: loaded.locations,
    fileInfo: loaded.fileInfo,
    history: { undo: [], redo: [], nextSeq: 1 },
  };
  for (const message of loaded.warnings) warnHandler(`${workspacePath}: ${message}`);

  // 読み込みで直したもの（新しいワークスペースのルート・重複 id の振り直し）をファイルに残す。
  const repairs = new Set(loaded.dirtyIds);
  if (loaded.rootCreated) repairs.add(state.graph.rootId);
  if (repairs.size > 0) await rewriteNodes(state, [...repairs]);

  const index = await loadHistoryIndex(workspacePath);
  state.history.undo = index.undo;
  state.history.redo = index.redo;
  state.history.nextSeq = Math.max(0, ...index.undo, ...index.redo) + 1;
  await collectTrash(workspacePath, new Set([...index.undo, ...index.redo]));
  await ensureStoreGitignore(workspacePath);
  // 前回の記録から外で変わった分を記録する（初めてなら「記録を始める」）。開くのを
  // 待たせないよう、列の次の仕事にする（次の操作より前に行う）。
  if (recorder.enabled())
    enqueue(workspacePath, () =>
      recordQuietly("変更を記録できませんでした", () =>
        recorder.commitPending(workspaceQueueKey(workspacePath), state)
      )
    );
  return state;
}

/** 読み込み済みのワークスペース。無ければ開く。操作の列の中で呼ぶこと。 */
async function getState(workspacePath) {
  const key = workspaceQueueKey(workspacePath);
  let state = states.get(key);
  if (!state) {
    state = await openWorkspace(workspacePath);
    states.set(key, state);
  }
  return state;
}

function checkRevision(state, expectedRevision) {
  if (Number.isFinite(expectedRevision) && state.graph.revision !== expectedRevision) {
    throw new Error(
      `Workspace graph changed (expected revision ${expectedRevision}, found ${state.graph.revision})`
    );
  }
}

async function readWorkspaceGraph(workspacePath) {
  return enqueue(workspacePath, async () => withHistoryDepth(await getState(workspacePath)));
}

/**
 * ディスクから読み直す（外で書き換えられたファイルを取り込む）。
 * 画面が持っているリビジョンより小さくならないよう、リビジョンは引き継いで進める。
 */
async function reloadWorkspaceGraph(workspacePath) {
  return enqueue(workspacePath, async () => {
    const key = workspaceQueueKey(workspacePath);
    const previous = states.get(key);
    // 画面の操作でまだ記録していないものを、外の変更と分けて先に記録する。
    if (previous)
      await recordQuietly("変更を記録できませんでした", () =>
        recorder.commitPending(key, previous)
      );
    const state = await openWorkspace(workspacePath, (previous?.graph.revision ?? 0) + 1);
    states.set(key, state);
    return withHistoryDepth(state);
  });
}

/** 読み込み済みの状態を捨てる（次に読むときにディスクから開き直す）。 */
function forgetWorkspace(workspacePath) {
  states.delete(workspaceQueueKey(workspacePath));
}

/** 履歴から外れた段のごみ箱を片付ける（失敗しても操作には影響しない）。 */
async function tidyHistory(state, droppedSeqs) {
  for (const seq of droppedSeqs) {
    await removeStep(state.workspacePath, "undo", seq).catch(() => {});
    await removeStep(state.workspacePath, "redo", seq).catch(() => {});
  }
  await collectTrash(
    state.workspacePath,
    new Set([...state.history.undo, ...state.history.redo])
  ).catch(() => {});
}

const BODY_READ_CONCURRENCY = 16;

/** 同時に `limit` 個まで走らせて、全部の結果を待つ。 */
async function mapLimit(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * 本文を読んでいないノードの本文を読み、グラフのそのノードを本文つきにする（リビジョンは
 * 変えない）。操作の前に呼ぶ。読めなければ投げて、操作ごと止める（本文が空のまま
 * 履歴やコピーに入らないように）。
 *
 * @param {WorkspaceState} state
 * @param {Iterable<string>} ids
 */
async function hydrateBodies(state, ids) {
  const targets = [...new Set(ids)].filter((id) => state.graph.nodes[id]?.bodyLoaded === false);
  if (targets.length === 0) return;
  /** @type {Map<string, { body: any, text: string }>} */
  const loaded = new Map();
  await mapLimit(targets, BODY_READ_CONCURRENCY, async (id) => {
    const location = state.locations.get(id);
    if (!location) throw new Error(`本文を読めませんでした（置き場所が分かりません）: ${id}`);
    loaded.set(id, await readBody(state.workspacePath, state.graph.nodes[id], location));
  });
  const nodes = { ...state.graph.nodes };
  for (const [id, { body, text }] of loaded) {
    const { bodyLoaded: _unloaded, ...rest } = nodes[id];
    nodes[id] = { ...rest, body };
    const info = state.fileInfo.get(id);
    // 読んだ本文を、保存の直前の照合に使う（読んだあとに外で変えられたら止める）。
    if (info) info.bodyHash = sha1(bodyHashSource(text));
  }
  state.graph = { ...state.graph, nodes };
}

/** `nodeId` とその子孫（子の方向に辿れるノード）。 */
function descendantsOf(graph, nodeId) {
  const children = new Map();
  for (const node of Object.values(graph.nodes))
    for (const link of node.parents ?? []) {
      if (!children.has(link.id)) children.set(link.id, []);
      children.get(link.id).push(node.id);
    }
  const seen = new Set();
  const queue = [nodeId];
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(children.get(id) ?? []));
  }
  return seen;
}

/**
 * コマンドが本文を使うノード。本文を変える・形式を変えるノードは、元の本文が履歴
 * （元に戻す）に要る。コピーは、コピー元の本文を写す。
 *
 * @param {any} graph
 * @param {any} command
 * @returns {Set<string>}
 */
function bodiesNeededBy(graph, command) {
  const ids = new Set();
  const visit = (item) => {
    if (item?.type === "batch") {
      for (const inner of item.commands ?? []) visit(inner);
    } else if (item?.type === "update-node") {
      if (item.changes && ("body" in item.changes || "format" in item.changes))
        ids.add(item.nodeId);
    } else if (item?.type === "copy") {
      const sources = item.mode === "subgraph" ? descendantsOf(graph, item.nodeId) : [item.nodeId];
      for (const id of sources) ids.add(id);
    }
  };
  visit(command);
  return ids;
}

/**
 * 操作 1 回ぶんを、ファイルと履歴に反映する。
 *
 * 変更の記録（`core/history/`）: CLI の操作は、書く前にまだ記録していない変更を記録し
 * （できなければ書かない）、書いたあとにその操作を 1 件として記録する。画面の操作は、
 * 少し待ってまとめて記録する。
 *
 * @param {string} workspacePath
 * @param {number | undefined} expectedRevision
 * @param {(state: WorkspaceState) => Promise<{ after: any, selectedNodeIds?: string[], copiedFrom?: Record<string, string> }>} action
 * @param {(state: WorkspaceState) => Iterable<string> | Promise<Iterable<string>>} [bodiesNeeded] 操作の前に本文を読むノード
 * @param {object} [meta] 履歴の段に残す「誰が・なぜ」
 * @param {{ commit?: { subject?: string, trailers?: Record<string, string | number | undefined> },
 *   afterApply?: (state: WorkspaceState) => Promise<void> }} [hooks]
 */
async function mutate(workspacePath, expectedRevision, action, bodiesNeeded, meta, hooks = {}) {
  return enqueue(workspacePath, async () => {
    const key = workspaceQueueKey(workspacePath);
    const state = await getState(workspacePath);
    checkRevision(state, expectedRevision);
    const fromCli = meta?.origin === "cli";
    if (fromCli) await recordBeforeCli(key, state);
    if (bodiesNeeded) await hydrateBodies(state, await bodiesNeeded(state));
    const before = state.graph;
    const { after, selectedNodeIds = [], copiedFrom = {} } = await action(state);
    const seq = state.history.nextSeq;
    const transaction = await applyToDisk(state, before, after, { seq, copiedFrom });
    try {
      const patch = patchFrom(before, transaction.changedIds, transaction.fieldKeys);
      await writeStep(workspacePath, "undo", makeStep(seq, patch, transaction.trashed, meta));
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
    // ここから先は確定。
    await transaction.finalize();
    const droppedRedo = state.history.redo;
    state.graph = after;
    state.history.undo = [...state.history.undo, seq];
    state.history.redo = [];
    state.history.nextSeq = seq + 1;
    const droppedUndo = state.history.undo.splice(
      0,
      Math.max(0, state.history.undo.length - HISTORY_LIMIT)
    );
    if (droppedRedo.length > 0 || droppedUndo.length > 0)
      await tidyHistory(state, [...droppedRedo, ...droppedUndo]);
    if (hooks.afterApply)
      await hooks
        .afterApply(state)
        .catch((error) =>
          warnHandler(`${workspacePath}: ファイルの一部を戻せませんでした: ${error.message}`)
        );
    const names = changedNames(before, after, transaction.changedIds);
    const commit = fromCli
      ? await recordAfterCli(key, state, meta, names, {
          ...hooks.commit,
          trailers: { "Undo-Seq": seq, ...hooks.commit?.trailers },
        })
      : (recorder.markGuiChange(key, state, names), null);
    return {
      selectedNodeIds,
      graph: withHistoryDepth(state),
      delta: makeDelta(state, before, transaction.changedIds, transaction.fieldKeys),
      ...(commit ? { commit } : {}),
    };
  });
}

/** 変わったノードの名前（記録の見出しに使う）。 */
function changedNames(before, after, ids) {
  return ids
    .map((id) => after.nodes[id]?.name ?? before.nodes[id]?.name)
    .filter((name) => typeof name === "string" && name.trim())
    .slice(0, 50);
}

/** CLI で書く前: まだ記録していない変更を記録する。できなければ書かない。 */
async function recordBeforeCli(key, state) {
  if (!recorder.enabled()) return;
  try {
    await recorder.commitPending(key, state);
  } catch (error) {
    throw historyError(error);
  }
}

/** CLI で書いたあと: その操作を 1 件として記録する。失敗しても書いたものは残す。 */
async function recordAfterCli(key, state, meta, names, commit = {}) {
  if (!recorder.enabled()) return null;
  const subject =
    commit.subject ??
    (meta?.reason ||
      (names.length
        ? `CLI での変更: ${names
            .slice(0, 3)
            .map((name) => `「${name.slice(0, 40)}」`)
            .join("・")}${names.length > 3 ? ` ほか ${names.length - 3} 件` : ""}`
        : "CLI での変更"));
  try {
    return await recorder.commitOperation(key, state, {
      origin: "cli",
      actor: meta?.actor || "CLI",
      subject,
      trailers: {
        ...(meta?.reason && commit.subject ? { Reason: meta.reason } : {}),
        ...commit.trailers,
      },
    });
  } catch (error) {
    // 次の記録でまとめて入る。
    recorder.markGuiChange(key, state, names);
    warnHandler(`${state.workspacePath}: 変更を記録できませんでした: ${error.message}`);
    return null;
  }
}

const SOURCE_TEXT_LIMIT = 200;

/** 履歴の段に残す「誰が・なぜ」。長すぎる値は切る。 */
function historyMeta(origin, source) {
  const text = (value) =>
    typeof value === "string" && value.trim()
      ? value.trim().slice(0, SOURCE_TEXT_LIMIT)
      : undefined;
  return {
    origin,
    ...(text(source.actor) ? { actor: text(source.actor) } : {}),
    ...(text(source.reason) ? { reason: text(source.reason) } : {}),
    at: new Date().toISOString(),
  };
}

/**
 * @param {string} workspacePath
 * @param {any} command
 * @param {string} origin
 * @param {number} [expectedRevision]
 * @param {{ actor?: string, reason?: string }} [source] 誰が・なぜ（履歴の段に残す）
 */
async function executeWorkspaceGraphCommand(
  workspacePath,
  command,
  origin,
  expectedRevision,
  source
) {
  const bodiesNeeded = (state) => bodiesNeededBy(state.graph, command);
  return mutate(
    workspacePath,
    expectedRevision,
    async (state) => {
      const result = executeGraphCommand(state.graph, command, origin);
      return {
        after: result.graph,
        selectedNodeIds: result.selectedNodeIds,
        copiedFrom: result.copiedFrom,
      };
    },
    bodiesNeeded,
    source ? historyMeta(origin, source) : undefined
  );
}

/**
 * ノードの本文を読む（詳細を開いたとき）。すでに本文を持っていればそれを、無ければ
 * ディスクから読む。グラフは変えない。
 */
async function readNodeBody(workspacePath, nodeId) {
  const state = await enqueue(workspacePath, () => getState(workspacePath));
  const node = state.graph.nodes[nodeId];
  if (!node) throw new Error(`Unknown node: ${nodeId}`);
  if (node.bodyLoaded !== false)
    return { body: node.body ?? "", format: node.format ?? "markdown" };
  const location = state.locations.get(nodeId);
  if (!location) throw new Error(`本文を読めませんでした（置き場所が分かりません）: ${nodeId}`);
  const { body, format } = await readBody(workspacePath, node, location);
  return { body, format };
}

/**
 * 全ノードの本文を読む（本文の検索・全メモの形式変換のとき）。グラフは変えない。
 *
 * @returns {Promise<Record<string, { body: any, format: string }>>}
 */
async function readAllNodeBodies(workspacePath) {
  const state = await enqueue(workspacePath, () => getState(workspacePath));
  /** @type {Record<string, { body: any, format: string }>} */
  const bodies = {};
  const unloaded = [];
  for (const node of Object.values(state.graph.nodes)) {
    if (node.bodyLoaded === false) unloaded.push(node);
    else bodies[node.id] = { body: node.body ?? "", format: node.format ?? "markdown" };
  }
  await mapLimit(unloaded, BODY_READ_CONCURRENCY, async (node) => {
    const location = state.locations.get(node.id);
    if (!location) return;
    const { body, format } = await readBody(workspacePath, node, location);
    bodies[node.id] = { body, format };
  });
  return bodies;
}

/**
 * @param {string} workspacePath
 * @param {"undo" | "redo"} direction
 * @param {number} [expectedRevision]
 * @param {{ cliOnly?: boolean, expectSeq?: number, source?: { actor?: string, reason?: string } }} [guard] CLI から戻すときの確かめ。
 *   cliOnly: 戻す段が CLI の操作（meta.origin が "cli"）のときだけ。expectSeq: 戻す段がその番号のときだけ。
 *   どちらも、順番待ちの列の中で確かめる（確かめてから戻すまでに、ほかの操作が入らない）
 */
async function changeHistory(workspacePath, direction, expectedRevision, guard = {}) {
  return enqueue(workspacePath, async () => {
    const key = workspaceQueueKey(workspacePath);
    const state = await getState(workspacePath);
    checkRevision(state, expectedRevision);
    const fromCli = Boolean(guard.cliOnly || guard.source);
    if (fromCli) await recordBeforeCli(key, state);
    const source = state.history[direction];
    if (source.length === 0) return { graph: withHistoryDepth(state), changed: false, delta: null };
    const seq = source[source.length - 1];
    let step;
    try {
      step = await readStep(workspacePath, direction, seq);
    } catch (error) {
      // 読めない段は、いつまでも残すと毎回失敗するので捨てる。
      await removeStep(workspacePath, direction, seq).catch(() => {});
      state.history[direction] = source.slice(0, -1);
      throw new Error(
        `履歴の 1 段を読めなかったため、破棄しました。もう一度操作してください。（${error.message}）`
      );
    }
    const refuse = (message) =>
      Object.assign(new Error(message), {
        code: "CONFLICT",
        detail: { step: { seq, ...(step.meta ? { meta: step.meta } : {}) } },
      });
    if (Number.isFinite(guard.expectSeq) && seq !== guard.expectSeq)
      throw refuse(
        `次に${direction === "undo" ? "元に戻す" : "やり直す"}のは ${seq} 番の変更です（${guard.expectSeq} 番ではありません）`
      );
    if (guard.cliOnly && step.meta?.origin !== "cli")
      throw refuse(
        `次に${direction === "undo" ? "元に戻す" : "やり直す"}のは画面での操作です。CLI では戻せません（アプリの「${direction === "undo" ? "元に戻す" : "やり直し"}」で）`
      );
    const before = state.graph;
    // パッチはノードの表と最上位の欄を置き換えるだけなので、浅い写しで足りる。
    const restored = { ...before, nodes: { ...before.nodes } };
    const inverse = applyGraphPatch(restored, step.patch);
    restored.revision = before.revision + 1;
    validateGraph(restored);

    const transaction = await applyToDisk(state, before, restored, {
      seq,
      trashedIn: step.trashed ?? {},
    });
    const other = direction === "undo" ? "redo" : "undo";
    try {
      await writeStep(workspacePath, other, makeStep(seq, inverse, transaction.trashed, step.meta));
      await removeStep(workspacePath, direction, seq);
    } catch (error) {
      await removeStep(workspacePath, other, seq).catch(() => {});
      await transaction.rollback();
      throw error;
    }
    await transaction.finalize();
    state.graph = restored;
    state.history[direction] = source.slice(0, -1);
    state.history[other] = [...state.history[other], seq];
    const names = changedNames(before, restored, transaction.changedIds);
    const label = direction === "undo" ? "元に戻す" : "やり直す";
    const commit = fromCli
      ? await recordAfterCli(
          key,
          state,
          { origin: "cli", actor: guard.source?.actor, reason: guard.source?.reason },
          names,
          {
            subject: `${label}: ${
              step.meta?.reason ||
              (names.length
                ? names
                    .slice(0, 3)
                    .map((name) => `「${name.slice(0, 40)}」`)
                    .join("・")
                : `${seq} 番の変更`)
            }`,
            trailers: { History: direction, "Undo-Seq": seq },
          }
        )
      : (recorder.markGuiChange(key, state, names, direction), null);
    return {
      graph: withHistoryDepth(state),
      changed: true,
      ...(commit ? { commit } : {}),
      step: { seq, ...(step.meta ? { meta: step.meta } : {}) },
      delta: makeDelta(state, before, transaction.changedIds, transaction.fieldKeys),
    };
  });
}

// ── 画像と添付 ───────────────────────────────────────────────────────────

const ASSET_KINDS = { image: "assets", attachment: "attachments" };

/**
 * 画像（本文に貼るもの）と添付ファイルを、ノードのフォルダーへ保存する。
 * 画像は `./assets/<file>`、添付は `./attachments/<file>`。本文からは相対パスで
 * 参照するので、ふつうの Markdown ビューアでも表示できる。
 */
async function saveNodeAsset(workspacePath, nodeId, fileName, bytes, kind = "attachment") {
  const { location } = await enqueue(workspacePath, async () => {
    const state = await getState(workspacePath);
    if (!state.graph.nodes[nodeId]) throw new Error("Unknown node");
    return { location: state.locations.get(nodeId) };
  });
  if (!location) throw new Error("Unknown node");
  const folder = ASSET_KINDS[kind] ?? ASSET_KINDS.attachment;
  const dir = path.join(absolute(workspacePath, location), folder);
  await fs.promises.mkdir(dir, { recursive: true });
  let name = safeFileName(fileName, "attachment");
  // 貼り付けた画像は名前が決まっている（pasted-image.png）ので、衝突しない名前にする。
  if (kind === "image" && /^(pasted-image|image)\.[A-Za-z0-9]+$/i.test(name)) {
    const extension = path.extname(name).slice(1) || extensionFromMimeType("");
    name = `pasted-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${extension}`;
  }
  const unique = await uniqueFileName(dir, name);
  await fs.promises.writeFile(path.join(dir, unique), Buffer.from(bytes));
  const state = states.get(workspaceQueueKey(workspacePath));
  if (state)
    recorder.markGuiChange(workspaceQueueKey(workspacePath), state, [
      state.graph.nodes[nodeId]?.name ?? "",
    ]);
  return { relativePath: `./${folder}/${unique}` };
}

/** 本文・添付が指すファイルの、ディスク上の場所。ノードのフォルダーの外は拒否する。 */
async function resolveNodeAsset(workspacePath, nodeId, relativePath) {
  const { location } = await enqueue(workspacePath, async () => {
    const state = await getState(workspacePath);
    if (!state.graph.nodes[nodeId]) throw new Error("Unknown node");
    return { location: state.locations.get(nodeId) };
  });
  if (!location) throw new Error("Unknown node");
  const base = path.resolve(absolute(workspacePath, location));
  const raw = String(relativePath || "");
  // 本文の画像の参照は、Markdown の表示で URL の形（%E6%A7… や %20）になって届く。
  // まずそのままの名前で探し、無ければ戻した名前で探す（ファイル名に % を含むものもあるため）。
  const candidates = [raw];
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded !== raw) candidates.push(decoded);
  } catch {
    // % の後が URL の形でない（そのままの名前で探す）
  }
  let lastError;
  for (const candidate of candidates) {
    try {
      return await resolveInside(base, candidate);
    } catch (error) {
      lastError = error;
      if (error.code !== "ENOENT") throw error;
    }
  }
  throw lastError;
}

/** ノードのフォルダーの assets/・attachments/ の中のファイルだけを返す。 */
async function resolveInside(base, relativePath) {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
  const resolved = path.resolve(base, normalized);
  const inside = ["assets", "attachments"].some((folder) =>
    resolved.startsWith(path.join(base, folder) + path.sep)
  );
  if (!inside) throw new Error("Asset path escapes the node folder");
  const realBase = await fs.promises.realpath(base);
  const real = await fs.promises.realpath(resolved);
  if (!real.startsWith(realBase + path.sep)) throw new Error("Asset escapes the node folder");
  if (!(await fs.promises.lstat(real)).isFile()) throw new Error("Asset is not a file");
  return real;
}

/**
 * ノードの添付（または画像）のフォルダーの、ディスク上の場所。まだ無ければ作る
 * （「フォルダを開く」を押したときに、空でも開けるように）。
 */
async function nodeAssetFolder(workspacePath, nodeId, kind = "attachment") {
  const { location } = await enqueue(workspacePath, async () => {
    const state = await getState(workspacePath);
    if (!state.graph.nodes[nodeId]) throw new Error("Unknown node");
    return { location: state.locations.get(nodeId) };
  });
  if (!location) throw new Error("Unknown node");
  const folder = ASSET_KINDS[kind] ?? ASSET_KINDS.attachment;
  const dir = path.join(absolute(workspacePath, location), folder);
  await fs.promises.mkdir(dir, { recursive: true });
  return dir;
}

// ── 変更の記録（`core/history/`、`tm git`） ────────────────────────────

const coded = (code, message, detail) =>
  Object.assign(new Error(message), { code, ...(detail ? { detail } : {}) });

/**
 * 変更の記録のリポジトリ（`tm git` の読むだけの操作）。`sync` なら、まだ記録して
 * いない変更を先に記録する（いまのファイルと記録をそろえる）。
 * @param {string} workspacePath
 * @param {{ sync?: boolean }} [options]
 */
async function historyFor(workspacePath, { sync = true } = {}) {
  return enqueue(workspacePath, async () => {
    const key = workspaceQueueKey(workspacePath);
    const state = await getState(workspacePath);
    if (!recorder.enabled())
      throw coded("HISTORY_OFF", "変更の記録を使わない設定です（TASK_MANAGE_HISTORY=off）");
    if (sync) await recordBeforeCli(key, state);
    let repo;
    try {
      repo = await recorder.repoOf(key, state);
    } catch (error) {
      throw historyError(error);
    }
    if (!repo) throw coded("HISTORY_OFF", "変更の記録がありません");
    return { repo, graph: state.graph, workspacePath };
  });
}

/** その時点のワークスペースを読む（Markdown を一時フォルダーへ書き出して読む）。 */
async function graphAt(repo, treeish) {
  const { dir, cleanup } = await historyRepo.extractMarkdown(repo, treeish);
  try {
    const loaded = await loadWorkspace(dir, { lazy: false });
    return { graph: loaded.graph, locations: loaded.locations };
  } finally {
    await cleanup();
  }
}

const sameNode = (a, b) =>
  (!a && !b) || Boolean(a && b && historyRepo.changedFields(a, b).length === 0);

/**
 * 戻す・取り消すの、対象の時点と、変わるノードを決める（本文を読む前）。
 * @param {WorkspaceState} state
 * @param {{ kind: "restore" | "revert", rev: string, nodes?: string[] }} request
 */
async function planRevision(key, state, request) {
  const repo = await recorder.repoOf(key, state);
  if (!repo) throw coded("HISTORY_OFF", "変更の記録がありません");
  const head = await historyRepo.headCommit(repo);
  if (!head) throw coded("NOT_FOUND", "まだ記録がありません");
  const commit = await historyRepo.resolveRev(repo, request.rev);
  let sourceRev = commit;
  let diff;
  /** @type {{ graph: any, locations: Map<string, any> } | null} */
  let compare = null;
  if (request.kind === "revert") {
    const parent = await historyRepo.parentOf(repo, commit);
    if (!parent) throw coded("USAGE", "最初の記録（記録を始める）は取り消せません");
    sourceRev = parent;
    diff = await historyRepo.diffNodes(repo, parent, commit);
    compare = await graphAt(repo, commit);
  } else {
    diff = await historyRepo.diffNodes(repo, head, commit);
  }
  const source = await graphAt(repo, sourceRev);
  let ids = diff.nodes.map((entry) => entry.id);
  /** @type {string[]} */
  const unchanged = [];
  if (request.nodes?.length) {
    const wanted = new Set(request.nodes);
    for (const id of wanted)
      if (!state.graph.nodes[id] && !source.graph.nodes[id])
        throw coded("NOT_FOUND", `その時点にも、いまにも無いノードです: ${id}`);
    unchanged.push(...[...wanted].filter((id) => !ids.includes(id)));
    ids = ids.filter((id) => wanted.has(id));
  }
  ids = ids.filter((id) => id !== state.graph.rootId || source.graph.nodes[id]);
  const [info] = await historyRepo.log(repo, { limit: 1, range: commit });
  return {
    repo,
    commit,
    subject: info?.message ?? "",
    sourceRev,
    ids,
    source,
    compare,
    unchanged,
    partial: Boolean(request.nodes?.length),
  };
}

/**
 * 戻したあとのグラフを作る（本文を読んだあと）。
 * @param {WorkspaceState} state
 * @param {Awaited<ReturnType<typeof planRevision>>} plan
 * @param {"restore" | "revert"} kind
 */
function computeRevision(state, plan, kind) {
  const current = state.graph;
  const nodes = { ...current.nodes };
  const applied = [];
  const conflicts = [];
  for (const id of plan.ids) {
    const now = current.nodes[id];
    const target = plan.source.graph.nodes[id];
    if (sameNode(now, target)) continue;
    if (kind === "revert") {
      const then = plan.compare?.graph.nodes[id];
      if (!sameNode(now, then)) {
        conflicts.push({
          id,
          name: (now ?? then ?? target)?.name ?? "",
          fields: now && then ? historyRepo.changedFields(then, now) : [now ? "added" : "removed"],
        });
        continue;
      }
    }
    if (target) nodes[id] = target;
    else delete nodes[id];
    applied.push({
      id,
      name: (target ?? now)?.name ?? "",
      change: !now ? "added" : !target ? "removed" : "changed",
      fields: now && target ? historyRepo.changedFields(now, target) : [],
    });
  }
  /** @type {any} */
  const after = { ...current, nodes, revision: current.revision + 1 };
  if (kind === "restore" && !plan.partial)
    for (const field of ["inboxId", "knowledgeId"]) {
      const value = plan.source.graph[field];
      if (value && nodes[value] && after[field] !== value) after[field] = value;
    }
  // 一部だけ戻す・取り消すときは、親子のつながりが切れないことを確かめる。
  const problems = [];
  for (const entry of applied) {
    const node = nodes[entry.id];
    if (node)
      for (const link of node.parents ?? [])
        if (!nodes[link.id])
          problems.push(
            `「${entry.name}」の親（${link.id}）がいまはありません。親も一緒に戻してください`
          );
    if (!node)
      for (const other of Object.values(nodes))
        if ((other.parents ?? []).some((link) => link.id === entry.id))
          problems.push(`「${entry.name}」を消すと、子の「${other.name}」の親が無くなります`);
  }
  return { after, applied, conflicts, problems: [...new Set(problems)].slice(0, 20) };
}

/** 戻したノードの画像・添付のうち、いま無いものをその時点から書き戻す。 */
async function restoreAssets(state, plan, applied) {
  const pairs = [];
  /** @type {string[] | null} */
  let files = null;
  for (const entry of applied) {
    if (entry.change === "removed") continue;
    const from = plan.source.locations.get(entry.id);
    const to = state.locations.get(entry.id);
    if (!from || !to || from.memo || to.memo || !from.dir) continue;
    files ??= await historyRepo.listFiles(plan.repo, plan.sourceRev);
    const prefix = `${from.dir}/`;
    for (const rel of files) {
      if (!rel.startsWith(prefix)) continue;
      const inner = rel.slice(prefix.length);
      if (!/^(assets|attachments)\//.test(inner)) continue;
      pairs.push([rel, path.join(absolute(state.workspacePath, to), ...inner.split("/"))]);
    }
  }
  if (pairs.length) await historyRepo.restoreMissingFiles(plan.repo, plan.sourceRev, pairs);
}

/**
 * ワークスペース（または挙げたノード）を、記録のある時点の姿に戻す。
 * 戻すことも 1 件の操作として記録し、元に戻す（Ctrl+Z）の 1 段になる。
 * 前の記録は消さない（戻したことを戻すには、戻す前の記録へもう一度戻す）。
 *
 * @param {string} workspacePath
 * @param {{ rev: string, nodes?: string[], dryRun?: boolean }} request
 * @param {{ actor?: string, reason?: string }} [source]
 */
async function restoreWorkspaceRevision(workspacePath, request, source = {}) {
  return changeToRevision(workspacePath, { ...request, kind: "restore" }, source);
}

/**
 * ある記録の変更だけを取り消す。その後に同じノードが変わっていれば断る。
 * @param {string} workspacePath
 * @param {{ rev: string, dryRun?: boolean }} request
 * @param {{ actor?: string, reason?: string }} [source]
 */
async function revertWorkspaceRevision(workspacePath, request, source = {}) {
  return changeToRevision(
    workspacePath,
    { rev: request.rev, dryRun: request.dryRun, kind: "revert" },
    source
  );
}

function summaryOf(plan, computed) {
  return {
    commit: plan.commit,
    source: plan.sourceRev,
    changes: computed.applied,
    conflicts: computed.conflicts,
    problems: computed.problems,
    unchanged: plan.unchanged,
  };
}

async function changeToRevision(workspacePath, request, source) {
  const key = workspaceQueueKey(workspacePath);
  if (!recorder.enabled())
    throw coded("HISTORY_OFF", "変更の記録を使わない設定です（TASK_MANAGE_HISTORY=off）");
  const refuseIfNeeded = (plan, computed) => {
    if (computed.conflicts.length)
      throw coded(
        "CONFLICT",
        `取り消すと、その後の変更を上書きするノードがあります: ${computed.conflicts
          .slice(0, 5)
          .map((entry) => `「${entry.name}」`)
          .join(
            "・"
          )}${computed.conflicts.length > 5 ? ` ほか ${computed.conflicts.length - 5} 件` : ""}`,
        summaryOf(plan, computed)
      );
    if (computed.problems.length)
      throw coded("CONFLICT", computed.problems.join("\n"), summaryOf(plan, computed));
  };
  if (request.dryRun) {
    return enqueue(workspacePath, async () => {
      const state = await getState(workspacePath);
      await recordBeforeCli(key, state);
      const plan = await planRevision(key, state, request);
      await hydrateBodies(state, plan.ids);
      const computed = computeRevision(state, plan, request.kind);
      return { dryRun: true, changed: computed.applied.length > 0, ...summaryOf(plan, computed) };
    });
  }
  /** @type {Awaited<ReturnType<typeof planRevision>> | undefined} */
  let plan;
  /** @type {ReturnType<typeof computeRevision> | undefined} */
  let computed;
  const short = (hash) => String(hash).slice(0, 7);
  /** @type {any} */
  const hooks = {
    afterApply: async (state) => {
      if (plan && computed) await restoreAssets(state, plan, computed.applied);
    },
  };
  const meta = historyMeta("cli", source);
  try {
    const result = await mutate(
      workspacePath,
      undefined,
      async (state) => {
        computed = computeRevision(state, /** @type {any} */ (plan), request.kind);
        refuseIfNeeded(plan, computed);
        if (!computed.applied.length) throw coded("UNCHANGED", "変わるノードはありません");
        validateGraph(computed.after);
        const p = /** @type {any} */ (plan);
        hooks.commit =
          request.kind === "revert"
            ? {
                subject: `取り消し: ${source.reason || (p.subject ? `「${p.subject}」` : `${short(p.commit)} の変更`)}`,
                trailers: { "Revert-Of": p.commit },
              }
            : {
                subject: `${source.reason || `${short(p.commit)} の時点に戻す`}${p.partial ? `（${computed.applied.length} 件）` : ""}`,
                trailers: { "Restore-Source": p.commit },
              };
        return { after: computed.after };
      },
      async (state) => {
        plan = await planRevision(key, state, request);
        return plan.ids;
      },
      {
        ...meta,
        reason: meta.reason ?? (request.kind === "revert" ? "記録の取り消し" : "記録の時点に戻す"),
      },
      hooks
    );
    return {
      changed: true,
      ...summaryOf(/** @type {any} */ (plan), /** @type {any} */ (computed)),
      graph: result.graph,
      delta: result.delta,
      ...(result.commit ? { recorded: result.commit } : {}),
    };
  } catch (error) {
    if (error.code === "UNCHANGED" && plan && computed)
      return { changed: false, ...summaryOf(plan, computed) };
    throw error;
  }
}

/** 書き込み待ちのグラフ操作（と、待っている変更の記録）があるか。 */
function hasPendingWrites() {
  return queues.size > 0 || recorder.hasPending();
}

/** いま待ち行列にあるグラフ操作がすべて終わるまで待つ（待っている記録は、いま行う）。 */
async function whenIdle() {
  await recorder.flushAll((key) => states.get(key));
  while (queues.size) await Promise.all([...queues.values()]);
}

/**
 * フォルダーがこのアプリのワークスペースか（選択を受け付けるかの判断）。
 * 新しい形式（`_workspace.md`）と、変換前の `graph-v1.json` のどちらも該当する。
 */
function isWorkspaceFolder(workspacePath) {
  return (
    fs.existsSync(path.join(workspacePath, WORKSPACE_FILE)) ||
    fs.existsSync(path.join(workspacePath, STORE_DIR, GRAPH_JSON))
  );
}

module.exports = {
  ExternalChangeError,
  setWarningHandler,
  readWorkspaceGraph,
  reloadWorkspaceGraph,
  forgetWorkspace,
  executeWorkspaceGraphCommand,
  readNodeBody,
  readAllNodeBodies,
  undoWorkspaceGraph: (workspacePath, revision, guard) =>
    changeHistory(workspacePath, "undo", revision, guard),
  redoWorkspaceGraph: (workspacePath, revision, guard) =>
    changeHistory(workspacePath, "redo", revision, guard),
  saveNodeAsset,
  resolveNodeAsset,
  nodeAssetFolder,
  hasPendingWrites,
  whenIdle,
  isWorkspaceFolder,
  setHistoryRoot,
  historyFor,
  restoreWorkspaceRevision,
  revertWorkspaceRevision,
};
