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
const { searchNodes, searchText } = require("./store/search");
const { READ_CONCURRENCY, mapLimit } = require("./concurrency");
const { normalize } = require("./query");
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
  onlyKnownFiles,
  patchFrom,
  rewriteNodes,
  absolute,
} = require("./store/writer");
const { migrateGraphJson, GRAPH_JSON } = require("./store/migrate-graph-json");
const { extensionFromMimeType, safeFileName, uniqueFileName } = require("./store/files");
const recorder = require("./history/recorder");
const historyRepo = require("./history/repo");
const historyFeed = require("./history/feed");
const historyGit = require("./history/git");
const { planSummary } = require("./plan/summary");

const queues = new Map();
/** グラフやファイルを変えうる操作のうち、最後に並べたものの結果が出るまで（読む側が待つ）。 */
const changes = new Map();
/** 読み込み済みのワークスペース（プロセスの間は持ち続ける）。 */
const states = new Map();

/** @type {(message: string) => void} */
let warnHandler = () => {};

/** 書き込みの巻き戻しで戻せなかったものをログに書く（一部だけ書かれたまま残りうる）。 */
function warnUnrolled(workspacePath, unrolled) {
  if (unrolled?.length)
    warnHandler(`${workspacePath}: 書き込みを途中で戻しきれませんでした: ${unrolled.join(" / ")}`);
}

/** applyToDisk を呼び、途中で失敗して戻しきれなかったものがあればログに書く。 */
async function applyToDiskLogged(state, before, after, options) {
  try {
    return await applyToDisk(state, before, after, options);
  } catch (error) {
    warnUnrolled(state.workspacePath, /** @type {any} */ (error)?.unrolled);
    throw error;
  }
}

/** 読み込み時の警告（手で直したファイルの誤りなど）の出し先を決める。 */
function setWarningHandler(handler) {
  warnHandler = typeof handler === "function" ? handler : () => {};
}

/**
 * 変更の記録（`core/history/`）の置き場所を決める。null なら記録しない。
 * アプリと CLI は、アプリのデータの置き場所の `history/` を渡す。
 * @param {string | null} dir
 * @param {{ idleMs?: number, maxMs?: number, now?: () => number, assetsLater?: boolean }} [options]
 *   記録の切れ目（テスト用）。assetsLater: 添付・画像はあとから裏で記録する（アプリ）
 */
function setHistoryRoot(dir, options = {}) {
  recorder.configure(dir, {
    ...options,
    onWarn: (message) => warnHandler(message),
    enqueue: (workspacePath, operation) => enqueue(workspacePath, operation, RECORD_ONLY),
  });
  historyGit.setSlowHandler((message) => warnHandler(`変更の記録: ${message}`));
  historyRepo.setWarningHandler((message) => warnHandler(`変更の記録: ${message}`));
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

/**
 * ワークスペースごとの列に並べる。`operation` には、結果を返したあとも列を占めたまま続ける
 * 仕事（変更の記録）を渡す関数が来る。次の操作は、それが終わってから始まる。
 *
 * @template T
 * @param {string} workspacePath
 * @param {(followUp: (work: () => Promise<any>) => void) => T | Promise<T>} operation
 * @param {{ recordOnly?: boolean }} [options] recordOnly: 記録を読み書きするだけで、グラフも
 *   ファイルも変えない（読む側を待たせない）
 * @returns {Promise<T>}
 */
function enqueue(workspacePath, operation, { recordOnly = false } = {}) {
  const key = workspaceQueueKey(workspacePath);
  const previous = queues.get(key) || Promise.resolve();
  /** @type {(() => Promise<any>) | undefined} */
  let rest;
  const next = previous
    .catch(() => {})
    .then(() =>
      operation((work) => {
        rest = work;
      })
    );
  const tail = next
    .then(
      () => rest?.(),
      () => undefined
    )
    .then(
      () => undefined,
      () => undefined
    );
  if (!recordOnly) {
    const change = next.then(
      () => undefined,
      () => undefined
    );
    changes.set(key, change);
    change.finally(() => {
      if (changes.get(key) === change) changes.delete(key);
    });
  }
  queues.set(key, tail);
  tail.finally(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}

const RECORD_ONLY = { recordOnly: true };
/** 読み込んでから、結果を索引に控えるまで（画面が出るのを邪魔しない）。 */
const SAVE_INDEX_AFTER_MS = 3000;

/**
 * @typedef {object} WorkspaceState
 * @property {string} workspacePath
 * @property {any} graph
 * @property {Map<string, { dir: string, file: string, memo?: boolean }>} locations
 * @property {Map<string, { fmHash?: string, bodyHash?: string, attachmentKey: boolean }>} fileInfo
 * @property {{ undo: number[], redo: number[], nextSeq: number }} history
 * @property {Map<string, string>} stats ファイルごとの、最後に見た大きさと更新日時
 * @property {Map<string, string | null>} [signatures] 読み込んだときの、索引と比べる印
 * @property {{ now: () => Promise<any>, cancel: () => void } | null} indexSave まだ索引に
 *   控えていない、読み込みの結果
 * @property {{ ready: boolean, dirty: Set<string>, texts: Map<string, string> | null,
 *   last: Promise<any> }} search 検索。ready: 読み込んだノードを全部登録した。dirty: そのあと
 *   変わったノード。texts: 索引を使えないときの本文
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
/**
 * 読み込みの結果を、画面が出てから索引に控える（初めて開くときは全ノード分で、書く間は
 * ほかの処理が止まる）。その前に検索するときは、先に控える（`now`）。
 */
function saveIndexLater(save) {
  let running;
  const now = () => {
    clearTimeout(timer);
    running ??= save().catch((error) =>
      warnHandler(`索引に控えられませんでした: ${error.message}`)
    );
    return running;
  };
  const timer = setTimeout(now, SAVE_INDEX_AFTER_MS);
  timer.unref?.();
  return { now, cancel: () => clearTimeout(timer) };
}

async function openWorkspace(workspacePath, { revision = 0, fresh = false } = {}) {
  await migrateGraphJson(workspacePath, { onWarn: warnHandler });
  // frontmatter までしか読まない。本文は、選んだとき・書き戻すときに読む（`bodyLoaded: false`）。
  const loaded = await loadWorkspace(workspacePath, { lazy: true, fresh, saveLater: true });
  /** @type {WorkspaceState} */
  const state = {
    workspacePath,
    graph: { ...loaded.graph, revision },
    locations: loaded.locations,
    fileInfo: loaded.fileInfo,
    history: { undo: [], redo: [], nextSeq: 1 },
    stats: loaded.stats ?? new Map(),
    signatures: loaded.signatures,
    indexSave: loaded.saveIndex ? saveIndexLater(loaded.saveIndex) : null,
    search: { ready: false, dirty: new Set(), texts: null, last: Promise.resolve() },
  };
  for (const message of loaded.warnings) warnHandler(`${workspacePath}: ${message}`);

  // 読み込みで直したもの（新しいワークスペースのルート・重複 id の振り直し）をファイルに残す。
  const repairs = new Set(loaded.dirtyIds);
  if (loaded.rootCreated) repairs.add(state.graph.rootId);
  if (repairs.size > 0) {
    // 読み直しでは、外の変更を、アプリが直した分と分けて記録する。
    if (fresh)
      await recordQuietly("変更を記録できませんでした", () =>
        recorder.sync(workspaceQueueKey(workspacePath), state)
      );
    await rewriteNodes(state, [...repairs]);
    for (const id of repairs) state.search.dirty.add(id);
  }

  const index = await loadHistoryIndex(workspacePath);
  state.history.undo = index.undo;
  state.history.redo = index.redo;
  state.history.nextSeq = Math.max(0, ...index.undo, ...index.redo) + 1;
  await collectTrash(workspacePath, new Set([...index.undo, ...index.redo]));
  await ensureStoreGitignore(workspacePath);
  // 前回の記録から外で変わった分を記録する（初めてなら「記録を始める」）。開くのを
  // 待たせないよう、列の次の仕事にする（次の操作より前に行う）。開いたのと同じ操作の中で
  // もう取り込んでいれば（CLI の 1 回の実行）、くり返さない。読み直しでは必ず取り込む（読み込みの前に
  // 取り込んだだけだと、その間の外の変更が、次の画面の変更に混ざる）。
  const key = workspaceQueueKey(workspacePath);
  if (recorder.enabled())
    enqueue(
      workspacePath,
      async () => {
        if (repairs.size === 0 && !fresh && recorder.scanned(key)) return;
        await recordQuietly("変更を記録できませんでした", () => recorder.sync(key, state));
      },
      RECORD_ONLY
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

/**
 * 読むだけの操作のための状態。先に並んだ変更の結果は待つが、変更の記録（git）は待たない
 * （開いた直後の全体の取り込みの間も、ノードの本文を開けるように）。
 */
async function stateForRead(workspacePath) {
  const key = workspaceQueueKey(workspacePath);
  const open = () => enqueue(workspacePath, () => getState(workspacePath));
  if (!states.has(key)) return open();
  await changes.get(key);
  return states.get(key) ?? open();
}

function checkRevision(state, expectedRevision) {
  if (Number.isFinite(expectedRevision) && state.graph.revision !== expectedRevision) {
    throw new Error(
      `Workspace graph changed (expected revision ${expectedRevision}, found ${state.graph.revision})`
    );
  }
}

async function readWorkspaceGraph(workspacePath) {
  return withHistoryDepth(await stateForRead(workspacePath));
}

/**
 * ディスクから読み直す（外で書き換えられたファイルを取り込む）。
 * 画面が持っているリビジョンより小さくならないよう、リビジョンは引き継いで進める。
 */
async function reloadWorkspaceGraph(workspacePath) {
  return enqueue(workspacePath, async () => {
    const key = workspaceQueueKey(workspacePath);
    const previous = states.get(key);
    const state = await openWorkspace(workspacePath, {
      revision: (previous?.graph.revision ?? 0) + 1,
      fresh: true,
    });
    previous?.indexSave?.cancel();
    states.set(key, state);
    return withHistoryDepth(state);
  });
}

/** 読み込み済みの状態を捨てる（次に読むときにディスクから開き直す）。 */
function forgetWorkspace(workspacePath) {
  states.get(workspaceQueueKey(workspacePath))?.indexSave?.cancel();
  states.delete(workspaceQueueKey(workspacePath));
  recorder.forget(workspaceQueueKey(workspacePath));
}

/** 履歴から外れた段のごみ箱を片付ける（失敗しても操作には影響しない）。 */
async function tidyHistory(state, droppedSeqs) {
  const note = (error) =>
    warnHandler(
      `${state.workspacePath}: 古い「元に戻す」の段を片付けられませんでした: ${error.message}`
    );
  for (const seq of droppedSeqs) {
    await removeStep(state.workspacePath, "undo", seq).catch(note);
    await removeStep(state.workspacePath, "redo", seq).catch(note);
  }
  await collectTrash(
    state.workspacePath,
    new Set([...state.history.undo, ...state.history.redo])
  ).catch((error) =>
    warnHandler(`${state.workspacePath}: ごみ箱を片付けられませんでした: ${error.message}`)
  );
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
  await mapLimit(targets, READ_CONCURRENCY, async (id) => {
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
 * @param {{ operation?: boolean, commit?: { subject?: string, trailers?: Record<string, string | number | undefined> },
 *   afterApply?: (state: WorkspaceState) => Promise<void>, staged?: string[] }} [hooks]
 *   operation: それだけで 1 件の記録にする（戻す・取り消す。見出しは commit）
 */
async function mutate(workspacePath, expectedRevision, action, bodiesNeeded, meta, hooks = {}) {
  return enqueue(workspacePath, async (followUp) => {
    const key = workspaceQueueKey(workspacePath);
    const state = await getState(workspacePath);
    checkRevision(state, expectedRevision);
    const fromCli = meta?.origin === "cli";
    const author = authorOf(meta);
    // 戻す・取り消すは、待っている変更を先に記録し、それだけで 1 件の記録にする。
    const operation = Boolean(hooks.operation || hooks.commit);
    const whole = fromCli || operation;
    if (whole)
      await recordBefore(key, state, author, {
        strict: fromCli,
        cut: operation,
        staged: hooks.staged,
      });
    if (bodiesNeeded) await hydrateBodies(state, await bodiesNeeded(state));
    const before = state.graph;
    const { after, selectedNodeIds = [], copiedFrom = {} } = await action(state);
    if (!whole) await recordBeforeEdit(key, state, author, before, after, { copiedFrom });
    const seq = state.history.nextSeq;
    const transaction = await applyToDiskLogged(state, before, after, { seq, copiedFrom });
    try {
      const patch = patchFrom(before, transaction.changedIds, transaction.fieldKeys);
      await writeStep(workspacePath, "undo", makeStep(seq, patch, transaction.trashed, meta));
    } catch (error) {
      await transaction.rollback();
      warnUnrolled(state.workspacePath, transaction.unrolled);
      throw error;
    }
    // ここから先は確定。
    await transaction.finalize();
    noteChangedBodies(state, transaction.changedIds);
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
    const change = { names, reason: meta?.reason, seq, files: transaction.files };
    const commit = operation
      ? await recordOperation(key, state, author, {
          ...hooks.commit,
          trailers: { "Undo-Seq": seq, ...hooks.commit?.trailers },
        })
      : await recordWritten(followUp, key, state, author, change);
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

/**
 * 書いた人（記録をまとめる単位）。画面は「画面」、CLI は --actor（無ければ「CLI」）。
 * @returns {{ origin: "gui" | "cli", actor: string }}
 */
function authorOf(meta) {
  return meta?.origin === "cli"
    ? { origin: "cli", actor: meta.actor || "CLI" }
    : { origin: "gui", actor: "画面" };
}

/**
 * 書く前: 記録をいまのファイルにそろえる（外の変更・書いた人が変わったら切れ目）。
 * CLI（strict）は、できなければ書かない。画面は警告だけ出して書く。
 * @param {string} key
 * @param {WorkspaceState} state
 * @param {{ origin: "gui" | "cli", actor: string }} author
 * @param {{ strict?: boolean, cut?: boolean, staged?: string[] }} [options] staged: この変更の
 *   ために CLI が先に置いたファイル（外の変更にしない）
 */
async function recordBefore(key, state, author, { strict = false, cut = false, staged } = {}) {
  if (!recorder.enabled()) return;
  try {
    await recorder.sync(key, state, { author, cut, staged });
  } catch (error) {
    if (strict) throw historyError(error);
    warnHandler(`${state.workspacePath}: 変更を記録できませんでした: ${error.message}`);
  }
}

/**
 * 画面の操作で書く前。書くファイルが、アプリが最後に見たときのままなら、ワークスペース全体は
 * 調べない（OneDrive などでは、全ファイルの日時を調べるだけでも遅い）。
 * @param {string} key
 * @param {WorkspaceState} state
 * @param {{ origin: "gui" | "cli", actor: string }} author
 * @param {any} before
 * @param {any} after
 * @param {Parameters<typeof onlyKnownFiles>[3]} [options]
 */
async function recordBeforeEdit(key, state, author, before, after, options) {
  if (!recorder.enabled()) return;
  if (!recorder.scanned(key) || !(await onlyKnownFiles(state, before, after, options)))
    return recordBefore(key, state, author);
  await recordQuietly(`${state.workspacePath}: 変更を記録できませんでした`, () =>
    recorder.syncLight(key, state, author)
  );
}

/** 書いたあとの記録。画面は待たせず、列を占めたまま続ける。CLI は終わるまで待つ。 */
async function recordWritten(followUp, key, state, author, change) {
  if (author.origin === "cli") return recordAfter(key, state, author, change);
  followUp(() => recordAfter(key, state, author, change));
  return null;
}

/** 書いたあと: 記録を待っている変更に足す（切れ目まで記録しない）。 */
async function recordAfter(key, state, author, change) {
  if (!recorder.enabled()) return null;
  await recordQuietly(`${state.workspacePath}: 変更を記録できませんでした`, () =>
    recorder.noteWrite(key, state, author, change)
  );
  return null;
}

/** 戻す・取り消す: それだけで 1 件の記録にする。失敗しても書いたものは残す。 */
async function recordOperation(key, state, author, commit) {
  if (!recorder.enabled()) return null;
  return recordQuietly(`${state.workspacePath}: 変更を記録できませんでした`, () =>
    recorder.commitOperation(key, state, {
      origin: author.origin,
      actor: author.actor,
      subject: commit.subject,
      trailers: commit.trailers,
    })
  );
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
 * @param {{ actor?: string, reason?: string, files?: string[] }} [source] 誰が・なぜ（履歴の段に
 *   残す）。files は、この変更のために CLI が先に置いたファイル（ワークスペースからの相対。
 *   変更の記録で、アプリの外の変更ではなくこの変更に含める）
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
    source ? historyMeta(origin, source) : undefined,
    { staged: stagedFiles(source?.files) }
  );
}

/** CLI が置いたファイルの一覧（ワークスペースの中の相対パスだけ）。 */
function stagedFiles(files) {
  if (!Array.isArray(files)) return undefined;
  const list = files
    .filter((file) => typeof file === "string" && file && !path.isAbsolute(file))
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => !file.split("/").includes(".."));
  return list.length ? list : undefined;
}

/**
 * ノードの本文を読む（詳細を開いたとき）。すでに本文を持っていればそれを、無ければ
 * ディスクから読む。グラフは変えない。
 */
async function readNodeBody(workspacePath, nodeId) {
  const state = await stateForRead(workspacePath);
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
  const state = await stateForRead(workspacePath);
  /** @type {Record<string, { body: any, format: string }>} */
  const bodies = {};
  const unloaded = [];
  for (const node of Object.values(state.graph.nodes)) {
    if (node.bodyLoaded === false) unloaded.push(node);
    else bodies[node.id] = { body: node.body ?? "", format: node.format ?? "markdown" };
  }
  await mapLimit(unloaded, READ_CONCURRENCY, async (node) => {
    const location = state.locations.get(node.id);
    if (!location) return;
    const { body, format } = await readBody(workspacePath, node, location);
    bodies[node.id] = { body, format };
  });
  return bodies;
}

/** 書いたノードを、次の検索で登録し直す。 */
function noteChangedBodies(state, ids) {
  for (const id of ids) {
    state.search.dirty.add(id);
    state.search.texts?.delete(id);
  }
}

/**
 * 本文に語を含むノード（画面の「探す」・リンク元）。索引で探し、使えなければ全部の本文を
 * 読んで探す。グラフは変えない。
 *
 * @param {string} workspacePath
 * @param {string[]} words
 * @param {{ read?: boolean }} [options] read: 当たったノードの本文も返す
 * @returns {Promise<{ hits: Record<string, string[]>,
 *   bodies?: Record<string, { body: any, format: string }> }>}
 */
async function searchNodeBodies(workspacePath, words, { read = false } = {}) {
  const state = await stateForRead(workspacePath);
  const found = state.search.last.then(() => findInBodies(state, words));
  state.search.last = found.catch(() => {});
  const hits = await found;
  if (!read) return { hits };
  /** @type {Record<string, { body: any, format: string }>} */
  const bodies = {};
  await mapLimit([...new Set(Object.values(hits).flat())], READ_CONCURRENCY, async (id) => {
    // 探したあとで消えたノードは飛ばす。
    if (state.graph.nodes[id]) bodies[id] = await readNodeBody(workspacePath, id);
  });
  return { hits, bodies };
}

/** @param {WorkspaceState} state @param {string[]} words */
async function findInBodies(state, words) {
  const { search, graph, workspacePath } = state;
  // 前後の空白も語のうち（`"…"` で囲んだ語）なので、`normalize` は使わない。
  const wanted = new Map(words.map((word) => [String(word), String(word).toLocaleLowerCase()]));
  await state.indexSave?.now();
  const { signatures } = state;
  const source = { workspacePath, graph, locations: new Map(state.locations), signatures };
  const changed = search.dirty;
  search.dirty = new Set();
  // 前の検索で読んでいる間に書かれたものを、残さない。
  for (const id of changed) search.texts?.delete(id);
  let found = null;
  try {
    found = await searchNodes(source, [...wanted.values()], {
      columns: ["body"],
      changed,
      whole: !search.ready,
    });
  } finally {
    if (found) search.ready = true;
    else for (const id of changed) search.dirty.add(id);
  }
  found ??= await scanBodies(state, source, [...wanted.values()]);
  return Object.fromEntries([...wanted].map(([word, key]) => [word, [...(found.get(key) ?? [])]]));
}

/** 索引を使えないとき: 本文を全部読んで探す（読んだ文字は、変わるまで持つ）。 */
async function scanBodies(state, { workspacePath, graph, locations }, words) {
  state.search.texts ??= new Map();
  const texts = state.search.texts;
  await mapLimit(Object.values(graph.nodes), READ_CONCURRENCY, async (node) => {
    if (node.bodyLoaded !== false) texts.set(node.id, normalize(searchText(node.body)));
    else if (!texts.has(node.id) && locations.has(node.id)) {
      const { body } = await readBody(workspacePath, node, locations.get(node.id));
      texts.set(node.id, normalize(searchText(body)));
    }
  });
  const ids = Object.keys(graph.nodes);
  return new Map(
    words.map((word) => [
      word,
      new Set(word ? ids.filter((id) => texts.get(id)?.includes(word)) : []),
    ])
  );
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
  return enqueue(workspacePath, async (followUp) => {
    const key = workspaceQueueKey(workspacePath);
    const state = await getState(workspacePath);
    checkRevision(state, expectedRevision);
    const fromCli = Boolean(guard.cliOnly || guard.source);
    const author = authorOf(fromCli ? { origin: "cli", actor: guard.source?.actor } : undefined);
    if (fromCli) await recordBefore(key, state, author, { strict: true });
    const source = state.history[direction];
    if (source.length === 0) return { graph: withHistoryDepth(state), changed: false, delta: null };
    const seq = source[source.length - 1];
    let step;
    try {
      step = await readStep(workspacePath, direction, seq);
    } catch (error) {
      // 読めない段は、いつまでも残すと毎回失敗するので捨てる。
      warnHandler(
        `${workspacePath}: 読めない「${direction === "undo" ? "元に戻す" : "やり直す"}」の段 ${seq} を捨てます: ${/** @type {any} */ (error)?.message}`
      );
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
    const trashedIn = step.trashed ?? {};
    if (!fromCli) await recordBeforeEdit(key, state, author, before, restored, { trashedIn });

    const transaction = await applyToDiskLogged(state, before, restored, {
      seq,
      trashedIn,
    });
    const other = direction === "undo" ? "redo" : "undo";
    try {
      await writeStep(workspacePath, other, makeStep(seq, inverse, transaction.trashed, step.meta));
      await removeStep(workspacePath, direction, seq);
    } catch (error) {
      await removeStep(workspacePath, other, seq).catch(() => {});
      await transaction.rollback();
      warnUnrolled(state.workspacePath, transaction.unrolled);
      throw error;
    }
    await transaction.finalize();
    noteChangedBodies(state, transaction.changedIds);
    state.graph = restored;
    state.history[direction] = source.slice(0, -1);
    state.history[other] = [...state.history[other], seq];
    const names = changedNames(before, restored, transaction.changedIds);
    await recordWritten(followUp, key, state, author, {
      names,
      kind: direction,
      files: transaction.files,
      reason: fromCli
        ? `${direction === "undo" ? "元に戻す" : "やり直す"}: ${
            step.meta?.reason || (names.length ? `「${names[0].slice(0, 40)}」` : `${seq} 番`)
          }`
        : undefined,
      seq,
    });
    return {
      graph: withHistoryDepth(state),
      changed: true,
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
  // 記録と順番をそろえるため、書き込みの列の中で書く（書く前に外の変更を分ける）。
  return enqueue(workspacePath, async (followUp) => {
    const key = workspaceQueueKey(workspacePath);
    const state = await getState(workspacePath);
    if (!state.graph.nodes[nodeId]) throw new Error("Unknown node");
    const location = state.locations.get(nodeId);
    if (!location) throw new Error("Unknown node");
    const author = authorOf(undefined);
    // 新しいファイルを置くだけなので、ほかのファイルは調べない。
    await recordBeforeEdit(key, state, author, state.graph, state.graph);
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
    await recordWritten(followUp, key, state, author, {
      names: [state.graph.nodes[nodeId]?.name ?? ""],
      files: [[location.dir, folder, unique].filter(Boolean).join("/")],
    });
    return { relativePath: `./${folder}/${unique}` };
  });
}

/** 本文・添付が指すファイルの、ディスク上の場所。ノードのフォルダーの外は拒否する。 */
async function resolveNodeAsset(workspacePath, nodeId, relativePath) {
  const state = await stateForRead(workspacePath);
  if (!state.graph.nodes[nodeId]) throw new Error("Unknown node");
  const location = state.locations.get(nodeId);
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
  const state = await stateForRead(workspacePath);
  if (!state.graph.nodes[nodeId]) throw new Error("Unknown node");
  const location = state.locations.get(nodeId);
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
 * @param {{ sync?: boolean, maxAge?: number, cut?: boolean, subject?: string, body?: string, plan?: string }} [options]
 *   sync: 記録をいまのファイルにそろえる（外の変更・時間切れの待ち）。
 *   maxAge: この時間（ms）のうちに全体を取り込んでいれば、取り込まない。
 *   cut: 記録を待っている変更も、いま記録する（tag・tm git commit）。subject でその見出し、
 *   body でその本文、plan で計画の id（trailer の Plan）
 */
async function historyFor(
  workspacePath,
  { sync = true, maxAge = 0, cut = false, subject, body, plan } = {}
) {
  const asked = Date.now();
  return enqueue(
    workspacePath,
    async () => {
      const timing = { queued: Date.now() - asked, synced: 0 };
      const key = workspaceQueueKey(workspacePath);
      const state = await getState(workspacePath);
      if (!recorder.enabled())
        throw coded("HISTORY_OFF", "変更の記録を使わない設定です（TASK_MANAGE_HISTORY=off）");
      let repo;
      let recorded = null;
      const syncing = Date.now();
      try {
        // 列の中で決める（外で決めると、前の編集を記録している途中が「まだ」に見える）。
        if (cut || (sync && !(maxAge && recorder.scanned(key, maxAge))))
          recorded = await recorder.sync(key, state, {
            cut,
            subject,
            ...(cut && body ? { body } : {}),
            ...(cut && plan ? { trailers: { Plan: plan } } : {}),
          });
        repo = await recorder.repoOf(key, state);
      } catch (error) {
        throw historyError(error);
      }
      timing.synced = Date.now() - syncing;
      if (!repo) throw coded("HISTORY_OFF", "変更の記録がありません");
      return {
        timing,
        repo,
        graph: state.graph,
        locations: state.locations,
        workspacePath,
        recorded,
        pending: await recorder.pendingOf(key, state),
      };
    },
    RECORD_ONLY
  );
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
 * @param {{ kind: "restore" | "revert", rev: string, nodes?: string[], scope?: string }} request
 *   scope: そのノードの配下（子孫すべて）だけにする。いま・その時点のどちらかで配下にいた
 *   ノードが対象（ファイルの場所ではなく、親子のつながりで決める）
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
  /** @type {{ id: string, name: string, ids: Set<string> } | null} */
  let scope = null;
  if (request.scope) {
    const graphs = [state.graph, source.graph, compare?.graph].filter(Boolean);
    const owner = graphs.map((graph) => graph.nodes[request.scope]).find(Boolean);
    if (!owner) throw coded("NOT_FOUND", `その時点にも、いまにも無いノードです: ${request.scope}`);
    const inside = new Set();
    for (const graph of graphs)
      for (const id of descendantsOf(graph, request.scope)) inside.add(id);
    scope = { id: request.scope, name: owner.name ?? "", ids: inside };
    ids = ids.filter((id) => inside.has(id));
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
    scope,
    partial: Boolean(request.nodes?.length || scope),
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
  // 範囲を絞ったとき: 範囲の外の親から外れる・外の親に入るノード（外にも影響する）。
  const outside = [];
  if (plan.scope) {
    const nameOf = (id) =>
      nodes[id]?.name ?? current.nodes[id]?.name ?? plan.source.graph.nodes[id]?.name ?? id;
    for (const entry of applied) {
      const was = new Set((current.nodes[entry.id]?.parents ?? []).map((link) => link.id));
      const will = new Set((nodes[entry.id]?.parents ?? []).map((link) => link.id));
      const leaves = [...was].filter((id) => !will.has(id) && !plan.scope.ids.has(id));
      const joins = [...will].filter((id) => !was.has(id) && !plan.scope.ids.has(id));
      if (leaves.length || joins.length)
        outside.push({
          id: entry.id,
          name: entry.name,
          leaves: leaves.map((id) => ({ id, name: nameOf(id) })),
          joins: joins.map((id) => ({ id, name: nameOf(id) })),
        });
    }
  }
  return {
    after,
    applied,
    conflicts,
    outside,
    problems: [...new Set(problems)].slice(0, 20),
  };
}

/** 戻したノードの画像・添付のうち、いま無いものをその時点から書き戻す。 */
async function restoreAssets(state, plan, applied) {
  /** @type {Map<string, [string, string][]>} */
  const pairs = new Map();
  /** @type {[string, string[]][] | null} 時点と、そのファイルの一覧 */
  let sources = null;
  for (const entry of applied) {
    if (entry.change === "removed") continue;
    const from = plan.source.locations.get(entry.id);
    const to = state.locations.get(entry.id);
    if (!from || !to || from.memo || to.memo || !from.dir) continue;
    if (!sources) {
      sources = [];
      // 記録を始めたときの添付は、少しあとの記録に入っている。
      const late = await historyRepo.lateAssetsOf(plan.repo, plan.sourceRev);
      for (const rev of [plan.sourceRev, late])
        if (rev) sources.push([rev, await historyRepo.listFiles(plan.repo, rev)]);
    }
    const prefix = `${from.dir}/`;
    for (const [rev, files] of sources)
      for (const rel of files) {
        if (!rel.startsWith(prefix)) continue;
        const inner = rel.slice(prefix.length);
        if (!/^(assets|attachments)\//.test(inner)) continue;
        if (!pairs.has(rev)) pairs.set(rev, []);
        pairs
          .get(rev)
          ?.push([rel, path.join(absolute(state.workspacePath, to), ...inner.split("/"))]);
      }
  }
  for (const [rev, list] of pairs) await historyRepo.restoreMissingFiles(plan.repo, rev, list);
}

/**
 * ワークスペース（または挙げたノード）を、記録のある時点の姿に戻す。
 * 戻すことも 1 件の操作として記録し、元に戻す（Ctrl+Z）の 1 段になる。
 * 前の記録は消さない（戻したことを戻すには、戻す前の記録へもう一度戻す）。
 *
 * @param {string} workspacePath
 * @param {{ rev: string, nodes?: string[], scope?: string, dryRun?: boolean }} request
 * @param {{ actor?: string, reason?: string }} [source]
 */
async function restoreWorkspaceRevision(workspacePath, request, source = {}) {
  return changeToRevision(workspacePath, { ...request, kind: "restore" }, source);
}

/**
 * ある記録の変更だけを取り消す。その後に同じノードが変わっていれば断る。
 * @param {string} workspacePath
 * @param {{ rev: string, dryRun?: boolean, scope?: string }} request
 * @param {{ actor?: string, reason?: string }} [source]
 */
async function revertWorkspaceRevision(workspacePath, request, source = {}) {
  return changeToRevision(
    workspacePath,
    { rev: request.rev, dryRun: request.dryRun, scope: request.scope, kind: "revert" },
    source
  );
}

function summaryOf(plan, computed) {
  return {
    commit: plan.commit,
    source: plan.sourceRev,
    ...(plan.scope ? { scope: { id: plan.scope.id, name: plan.scope.name } } : {}),
    changes: computed.applied,
    conflicts: computed.conflicts,
    outside: computed.outside,
    problems: computed.problems,
    unchanged: plan.unchanged,
  };
}

async function changeToRevision(workspacePath, request, source) {
  const key = workspaceQueueKey(workspacePath);
  // 画面（変更の履歴）から戻したときは「画面」の記録にする。
  const fromGui = source.origin === "gui";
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
      await recordBefore(
        key,
        state,
        authorOf({ origin: fromGui ? "history" : "cli", actor: source.actor }),
        {
          strict: !fromGui,
          cut: true,
        }
      );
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
    operation: true,
    afterApply: async (state) => {
      if (plan && computed) await restoreAssets(state, plan, computed.applied);
    },
  };
  const meta = historyMeta(fromGui ? "history" : "cli", source);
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
        const within = p.scope ? `「${String(p.scope.name).slice(0, 40)}」の配下 ` : "";
        hooks.commit =
          request.kind === "revert"
            ? {
                subject: `取り消し: ${source.reason || (p.subject ? `「${p.subject}」` : `${short(p.commit)} の変更`)}${within ? `（${within}${computed.applied.length} 件）` : ""}`,
                trailers: { "Revert-Of": p.commit, Scope: p.scope?.id },
              }
            : {
                subject: `${source.reason || `${short(p.commit)} の時点に戻す`}${p.partial ? `（${within}${computed.applied.length} 件）` : ""}`,
                trailers: { "Restore-Source": p.commit, Scope: p.scope?.id },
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

// ── 変更の履歴（画面） ──────────────────────────────────────────────

/** 空のツリー（最初の記録の「前」）。 */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const HISTORY_PAGE = 20;
const HISTORY_CHANGES_LIMIT = 200;
const OBJECT_ID = /^[0-9a-f]{40}$/;
const SEARCH_NODE_LIMIT = 50;

/**
 * 変更の履歴（新しい順）。記録 1 件ごとに、ノードの何がどう変わったかを値で返す。
 * まだ記録していない変更（記録を待っている変更）は、最初のページの先頭に出す。
 *
 * @param {string} workspacePath
 * @param {{ cursor?: string, limit?: number, query?: string,
 *   who?: { origin: "gui" | "cli" | "external", actor?: string },
 *   nodeId?: string, descendants?: boolean, passive?: boolean }} [options]
 *   cursor: この記録より前を読む（前のページの最後）。query: 件名・ノード名・本文の文字。
 *   nodeId: そのノード（descendants なら配下も）に触れた記録だけ。passive: 頼まれずに出す
 *   一覧（詳細の右の欄）。一度取り込んでいれば、外の変更を探しに全体を調べ直さない
 */
async function listWorkspaceHistory(workspacePath, options = {}) {
  const started = Date.now();
  const {
    repo: target,
    graph,
    locations,
    pending,
    timing,
  } = await historyFor(workspacePath, {
    // 続きのページと、取り込んだばかりのときは、ワークスペースを調べ直さない。
    sync: !options.cursor,
    maxAge: options.passive ? Infinity : FRESH_MS,
  });
  const report = (count) => {
    const ms = Date.now() - started;
    if (ms < historyGit.SLOW_MS) return;
    const sec = (value) => `${(value / 1000).toFixed(1)} 秒`;
    warnHandler(
      `変更の記録: 履歴の一覧に ${sec(ms)}（順番待ち ${sec(timing.queued)}・取り込み ${sec(timing.synced)}・一覧づくり ${sec(ms - timing.queued - timing.synced)}、${count} 件）: ${workspacePath}`
    );
  };
  const limit = Math.min(Math.max(Number(options.limit) || HISTORY_PAGE, 1), 100);
  const nameNow = (id) => graph.nodes[id]?.name ?? null;
  const head = await historyRepo.headCommit(target);
  if (!head) {
    report(0);
    return { entries: [], more: false };
  }
  if (options.cursor !== undefined && !OBJECT_ID.test(String(options.cursor)))
    throw coded("USAGE", "履歴の位置が正しくありません");
  let range;
  if (options.cursor) {
    const parent = await historyRepo.parentOf(target, options.cursor);
    if (!parent) return { entries: [], more: false };
    range = parent;
  }
  const query = typeof options.query === "string" ? options.query.trim() : "";
  const who = options.who && typeof options.who === "object" ? options.who : null;
  const node =
    options.nodeId && graph.nodes[options.nodeId]
      ? historyFeed.nodeMatcher(target, graph, locations, options.nodeId, {
          descendants: options.descendants !== false,
        })
      : null;
  if (options.nodeId && !node) throw coded("NOT_FOUND", `ノードがありません: ${options.nodeId}`);
  /** @type {Set<string> | null} */
  let found = null;
  /** @type {any} */
  let named = null;
  if (query) {
    const [byMessage, byContent] = await Promise.all([
      historyRepo.log(target, { grep: query, ignoreCase: true, range }),
      // 本文などの中身（大文字・小文字を区別しない。文字をそのまま探すよう記号を逃がす）。
      historyRepo.log(target, {
        pickaxeRegex: query.replace(/[\\.[\]*^$]/g, "\\$&"),
        ignoreCase: true,
        range,
      }),
    ]);
    found = new Set([...byMessage, ...byContent].map((commit) => commit.hash));
    const lower = query.toLowerCase();
    const ids = Object.values(graph.nodes)
      .filter((item) =>
        String(/** @type {any} */ (item).name ?? "")
          .toLowerCase()
          .includes(lower)
      )
      .slice(0, SEARCH_NODE_LIMIT)
      .map((item) => /** @type {any} */ (item).id);
    if (ids.length)
      named = historyFeed.nodeMatcher(target, graph, locations, ids, { descendants: false });
  }
  const whoMatches = (origin, actor) =>
    !who ||
    (who.origin === "gui"
      ? origin === "gui"
      : who.origin === "external"
        ? origin === "external"
        : origin === "cli" && (!who.actor || actor === who.actor));
  const commits = await historyRepo.log(target, {
    limit: limit + 1,
    range,
    head,
    withChanges: true,
    prepare: async (chunk) => {
      const asked = chunk.filter((commit) => whoMatches(commit.origin, commit.actor));
      if (named) await named.prepare(asked.filter((commit) => !found?.has(commit.hash)));
      if (node) await node.prepare(asked);
    },
    touches: async (commit) => {
      if (!whoMatches(commit.origin, commit.actor)) return false;
      // 「記録を始める」は中身を並べないので、文字やノードで絞るときは出さない。
      if ((query || node) && commit.origin === "start") return false;
      if (query && !found?.has(commit.hash) && !(named && (await named(commit)))) return false;
      if (node && !(await node(commit))) return false;
      return true;
    },
  });
  const more = commits.length > limit;
  /** @type {any[]} */
  const entries = [];
  if (!options.cursor && pending?.tree) {
    const author = { origin: pending.origin, actor: pending.actor };
    const described = await historyFeed.describeChanges(target, head, pending.tree, nameNow);
    const subject = recorder.subjectOf(pending);
    const text = (value) => String(value ?? "").toLowerCase();
    const keep =
      described.nodes.length > 0 &&
      whoMatches(author.origin, author.actor) &&
      (!query ||
        text(subject).includes(query.toLowerCase()) ||
        described.nodes.some((item) => text(item.name).includes(query.toLowerCase()))) &&
      (!node || described.nodes.some((item) => node.ids.has(item.id)));
    if (keep)
      entries.push({
        pending: true,
        hash: null,
        from: head,
        to: pending.tree,
        at: pending.last,
        origin: author.origin,
        actor: author.actor,
        subject,
        tags: [],
        changes: described.nodes.slice(0, HISTORY_CHANGES_LIMIT),
        total: described.nodes.length,
      });
  }
  const page = commits.slice(0, limit);
  const isStart = (commit) => commit.origin === "start" || !commit.parent;
  // 記録ごとの変化は、中身をまとめて 1 回で読む（Windows では git の起動 1 回が重い）。
  const describedAll = await historyFeed.describeChangesMany(
    target,
    page
      .filter((commit) => !isStart(commit))
      .map((commit) => ({ from: commit.parent, to: commit.hash, changes: commit.changes })),
    nameNow
  );
  let describedAt = 0;
  for (const commit of page) {
    const parent = commit.parent;
    const described = isStart(commit) ? { nodes: [] } : describedAll[describedAt++];
    entries.push({
      hash: commit.hash,
      from: parent ?? EMPTY_TREE,
      to: commit.hash,
      at: commit.at,
      origin: commit.origin ?? "cli",
      actor: commit.actor,
      subject: commit.message,
      tags: commit.tags,
      first: !parent,
      ...(commit.restoreOf ? { restoreOf: commit.restoreOf } : {}),
      ...(commit.revertOf ? { revertOf: commit.revertOf } : {}),
      ...(commit.scope ? { scope: { id: commit.scope, name: nameNow(commit.scope) } } : {}),
      ...(commit.plan ? { plan: await planOf(target, commit, nameNow) } : {}),
      changes: described.nodes.slice(0, HISTORY_CHANGES_LIMIT),
      total: described.nodes.length,
    });
  }
  report(entries.length);
  return {
    entries,
    more,
    ...(commits.length ? { cursor: commits[Math.min(commits.length, limit) - 1].hash } : {}),
  };
}

/**
 * 計画の実行の記録に添えた計画を、画面で読む形にする。計画が読めなければ、記録の本文
 * （意図・捨てたもの・確認の要約）だけを返す。
 */
async function planOf(target, commit, nameNow) {
  try {
    const note = await historyRepo.readNote(target, commit.hash);
    if (note) return { ...planSummary(JSON.parse(note), nameNow), id: commit.plan };
  } catch (error) {
    warnHandler(
      `変更の記録: 計画 ${commit.plan} のメモを読めませんでした: ${/** @type {any} */ (error)?.message}`
    );
    // 読めない計画は、本文で代える。
  }
  return { id: commit.plan, missing: true, text: commit.body ?? "" };
}

/**
 * 履歴の 1 件の、あるノードの本文の行の差分（「本文を見る」）。
 * @param {string} workspacePath
 * @param {{ from: string, to: string, nodeId: string }} request from・to は履歴の 1 件のもの
 */
async function readHistoryBody(workspacePath, { from, to, nodeId }) {
  if (!OBJECT_ID.test(String(from)) || !OBJECT_ID.test(String(to)))
    throw coded("USAGE", "履歴の位置が正しくありません");
  const { repo: target } = await historyFor(workspacePath, { sync: false });
  return historyFeed.bodyChange(target, from === EMPTY_TREE ? null : from, to, String(nodeId));
}

/**
 * 履歴の 1 件に印（名前）を付ける・外す。記録そのものは変わらない。
 * @param {string} workspacePath
 * @param {{ commit: string, name: string, remove?: boolean }} request
 */
async function markWorkspaceHistory(workspacePath, { commit, name, remove = false }) {
  const label = String(name ?? "").trim();
  if (!label) throw coded("USAGE", "印の名前を入れてください");
  const { repo: target } = await historyFor(workspacePath, { sync: false });
  if (remove) return historyRepo.removeTag(target, label);
  if (!OBJECT_ID.test(String(commit))) throw coded("USAGE", "履歴の位置が正しくありません");
  return historyRepo.addTag(target, label, commit, { actor: "画面", message: label });
}

/** 履歴を続けて見る間は、この時間のうちに取り込んでいれば、もう一度は調べない。 */
const FRESH_MS = 30 * 1000;

/** 書き込み待ちのグラフ操作（と、記録を待っている変更）があるか。 */
function hasPendingWrites() {
  return queues.size > 0 || recorder.hasPending();
}

/**
 * いま待ち行列にあるグラフ操作がすべて終わるまで待つ。
 * `record` のとき、記録を待っている変更もいま記録する（アプリを閉じる前）。
 * 裏で読んでいる添付は待たずに止め、次に開いたときに続ける。`assets` なら読み終えるまで待つ。
 * @param {{ record?: boolean, assets?: boolean }} [options]
 */
async function whenIdle({ record = false, assets = false } = {}) {
  const drain = async () => {
    while (queues.size) await Promise.all([...queues.values()]);
  };
  // 書いたあとの記録は結果を返したあとに続くので、それを待ってから、待っている変更を記録する。
  await drain();
  if (assets) {
    await recorder.assetsIdle();
    await drain();
  }
  for (const state of [...states.values()]) await state.indexSave?.now();
  if (!record) return;
  await recorder.stopAssets();
  await recorder.flushAll((key) => states.get(key));
  await drain();
  // 上の記録で、また読み始めていることがある。
  await recorder.stopAssets();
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
  searchNodeBodies,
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
  listWorkspaceHistory,
  readHistoryBody,
  markWorkspaceHistory,
  restoreWorkspaceRevision,
  revertWorkspaceRevision,
};
