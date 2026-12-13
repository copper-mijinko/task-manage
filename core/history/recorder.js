/**
 * いつ記録するか（`docs/history.md` の「記録の時機」）。
 *
 * - 画面の操作: 区切りのよいところでまとめて記録する（最後の操作から数秒）
 * - CLI の操作: 書く前に、まだ記録していない変更（画面の操作・外の変更）を記録し、
 *   書いたあとにその操作だけを 1 件として記録する
 * - 開くとき: 前回の記録から外で変わった分を「外の変更」として記録する
 *
 * 記録は、ワークスペースの書き込みの列（`core/workspace-graph.js` の enqueue）の中で
 * 行う。ファイルを書いている途中の姿を記録しない。
 */
const repo = require("./repo");

const GUI_DELAY_MS = 4000;
/** この件数ごとに、空いているときに記録を詰める。 */
const COMPACT_EVERY = 200;

/** @type {string | null} */
let historyRoot = null;
/** @type {(message: string) => void} */
let warn = () => {};

/**
 * @typedef {object} Recording
 * @property {Promise<{ gitDir: string, workTree: string } | null>} [opening]
 * @property {{ gitDir: string, workTree: string } | null} [repo]
 * @property {Error} [error]
 * @property {boolean} dirty 記録していない画面の変更がある
 * @property {Set<string>} names 記録していない変更のノードの名前
 * @property {Set<string>} kinds 記録していない操作の種類（edit・undo・redo）
 * @property {number} ops
 * @property {ReturnType<typeof setTimeout> | null} timer
 * @property {number} commits
 */

/** @type {Map<string, Recording>} */
const recordings = new Map();
/** 列に並べる関数（循環を避けるため渡してもらう）。 */
/** @type {(workspacePath: string, operation: () => Promise<any>) => Promise<any>} */
let enqueue = async (_path, operation) => operation();

/**
 * 記録の置き場所を決める。null なら記録しない（テストや、記録を使わない呼び出し）。
 * @param {string | null} dir
 * @param {{ onWarn?: (message: string) => void, enqueue?: typeof enqueue }} [options]
 */
function configure(dir, options = {}) {
  historyRoot = dir && process.env.TASK_MANAGE_HISTORY !== "off" ? dir : null;
  if (options.onWarn) warn = options.onWarn;
  if (options.enqueue) enqueue = options.enqueue;
}

function enabled() {
  return historyRoot !== null;
}

function recordingOf(key) {
  let entry = recordings.get(key);
  if (!entry) {
    entry = { dirty: false, names: new Set(), kinds: new Set(), ops: 0, timer: null, commits: 0 };
    recordings.set(key, entry);
  }
  return entry;
}

/**
 * ワークスペースのリポジトリ（無ければ作る）。
 * @param {string} key
 * @param {{ workspacePath: string, graph: any }} state
 */
async function repoFor(key, state) {
  const entry = recordingOf(key);
  if (entry.repo) return entry.repo;
  entry.repo = await repo.openRepo({
    historyRoot: /** @type {string} */ (historyRoot),
    workspacePath: state.workspacePath,
    workspaceId: state.graph.workspaceId,
  });
  return entry.repo;
}

/** 記録の 1 件の見出し（画面の操作をまとめたもの）。 */
function guiSubject(entry) {
  const names = [...entry.names].filter(Boolean);
  // まとめた操作が全部「元に戻す」（または全部「やり直す」）なら、そう書く。
  const kinds = [...entry.kinds];
  const label =
    kinds.length === 1 && kinds[0] === "undo"
      ? "画面で元に戻す"
      : kinds.length === 1 && kinds[0] === "redo"
        ? "画面でやり直す"
        : "画面での変更";
  if (!names.length) return label;
  const shown = names.slice(0, 3).map((name) => `「${name.slice(0, 40)}」`);
  const rest = names.length - shown.length;
  return `${label}: ${shown.join("・")}${rest > 0 ? ` ほか ${rest} 件` : ""}`;
}

/**
 * まだ記録していない変更を記録する。画面の操作があればその名前で、無ければ
 * 「外の変更」として（変わっていなければ何もしない）。
 * @param {string} key
 * @param {{ workspacePath: string, graph: any }} state
 * @returns {Promise<{ hash: string, short: string } | null>}
 */
async function commitPending(key, state) {
  if (!enabled()) return null;
  const entry = recordingOf(key);
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  const target = await repoFor(key, state);
  if (!target) return null;
  const head = await repo.headCommit(target);
  const meta = !head
    ? { origin: "start", subject: "記録を始める" }
    : entry.dirty
      ? { origin: "gui", actor: "画面", subject: guiSubject(entry) }
      : { origin: "external", actor: "外の変更", subject: "アプリの外での変更を取り込み" };
  const result = await repo.commitAll(target, meta);
  entry.dirty = false;
  entry.names.clear();
  entry.kinds.clear();
  entry.ops = 0;
  if (result) afterCommit(key, state, target);
  return result;
}

/**
 * 操作 1 件を記録する（CLI の操作・戻す操作）。
 * @param {string} key
 * @param {{ workspacePath: string, graph: any }} state
 * @param {Parameters<typeof repo.commitAll>[1]} meta
 */
async function commitOperation(key, state, meta) {
  if (!enabled()) return null;
  const target = await repoFor(key, state);
  if (!target) return null;
  const result = await repo.commitAll(target, meta);
  if (result) afterCommit(key, state, target);
  return result;
}

function afterCommit(key, state, target) {
  const entry = recordingOf(key);
  entry.commits += 1;
  if (entry.commits % COMPACT_EVERY !== 0) return;
  // 空いているときに詰める（失敗しても記録には影響しない）。
  setTimeout(() => {
    enqueue(state.workspacePath, () => repo.compact(target)).catch((error) =>
      warn(`記録を詰められませんでした: ${error.message}`)
    );
  }, 1000).unref?.();
}

/**
 * 画面の操作があったことを覚え、少し待ってから記録する。
 * @param {string} key
 * @param {{ workspacePath: string, graph: any }} state
 * @param {string[]} names 変わったノードの名前
 */
function markGuiChange(key, state, names = [], kind = "edit") {
  if (!enabled()) return;
  const entry = recordingOf(key);
  entry.dirty = true;
  entry.ops += 1;
  entry.kinds.add(kind);
  for (const name of names) if (entry.names.size < 50) entry.names.add(name);
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    enqueue(state.workspacePath, () => commitPending(key, state)).catch((error) =>
      warn(`変更を記録できませんでした: ${error.message}`)
    );
  }, GUI_DELAY_MS);
  entry.timer.unref?.();
}

/** 待っている記録があるか。 */
function hasPending() {
  for (const entry of recordings.values()) if (entry.timer) return true;
  return false;
}

/**
 * 待っている記録を、いますぐ行う（終了の前）。
 * @param {(key: string) => { workspacePath: string, graph: any } | undefined} stateOf
 */
async function flushAll(stateOf) {
  const waits = [];
  for (const [key, entry] of recordings) {
    if (!entry.timer) continue;
    clearTimeout(entry.timer);
    entry.timer = null;
    const state = stateOf(key);
    if (!state) continue;
    waits.push(
      enqueue(state.workspacePath, () => commitPending(key, state)).catch((error) =>
        warn(`変更を記録できませんでした: ${error.message}`)
      )
    );
  }
  await Promise.all(waits);
}

/** 覚えていることを捨てる（ワークスペースを閉じた・テスト）。 */
function forget(key) {
  const entry = recordings.get(key);
  if (entry?.timer) clearTimeout(entry.timer);
  recordings.delete(key);
}

/** 記録のリポジトリ（読むだけの用途。無ければ作る）。 */
async function repoOf(key, state) {
  if (!enabled()) return null;
  return repoFor(key, state);
}

module.exports = {
  configure,
  enabled,
  commitPending,
  commitOperation,
  markGuiChange,
  hasPending,
  flushAll,
  forget,
  repoOf,
  GUI_DELAY_MS,
};
