/**
 * いつ記録するか（`docs/history.md` の「記録の切れ目」）。
 *
 * アプリ（画面・CLI）が書いた変更は、すぐには記録せず「記録を待っている変更」として
 * まとめる。次のどれかで、それまでの分を 1 件の記録にする（切れ目）。
 *
 * - 書いたのが誰か・どこからかが変わった（画面 → CLI、Claude → Codex など）
 * - アプリの外での変更が見つかった（外の変更は、それだけで 1 件にする）
 * - 最後の変更から IDLE_MS たった・最初の変更から MAX_MS たった
 * - 戻す（restore・revert）・名前を付ける（tag）・tm git commit の前
 * - アプリを閉じる前
 *
 * 待っている変更はリポジトリの中の `tm-pending.json` に置く（CLI はコマンドごとに別の
 * プロセスなので、プロセスをまたいで続ける）。アプリが書いたあとの姿（tree）も覚えて
 * おき、いまのファイルがそれと違えば、その差は外の変更として分けて記録する。
 *
 * 記録は、ワークスペースの書き込みの列（`core/workspace-graph.js` の enqueue）の中で
 * 行う。ファイルを書いている途中の姿を記録しない。
 *
 * 画面（`assetsLater`）では、添付・画像の中身を列の外で読む。列の中ではノードのファイルだけを
 * 取り込み、読み終えた添付は、短い 1 回の仕事で記録に足す（編集を待たせない）。
 */
const repo = require("./repo");

/** 最後の変更からこれだけ変更が無ければ記録する。 */
const IDLE_MS = 5 * 60 * 1000;
/** 最初の変更からこれだけたてば、続いていても記録する。 */
const MAX_MS = 30 * 60 * 1000;
/** この件数ごとに、空いているときに記録を詰める。 */
const COMPACT_EVERY = 200;

/** @type {string | null} */
let historyRoot = null;
/** @type {(message: string) => void} */
let warn = () => {};
let idleMs = IDLE_MS;
let maxMs = MAX_MS;
let assetsLater = false;
/** いまの時刻（テストで差し替える）。 */
let now = () => Date.now();

/**
 * @typedef {object} Recording
 * @property {{ gitDir: string, workTree: string } | null} [repo]
 * @property {ReturnType<typeof setTimeout> | null} timer
 * @property {number} commits
 * @property {boolean} waiting 記録を待っている変更がある（このプロセスが知っている限り）
 * @property {number | null} scannedAt 全体を取り込み終えた時刻。null なら、次は全体を取り込む
 *   （まだ取り込んでいない・途中で失敗した）
 * @property {import("./repo").Late} late まだ取り込んでいない添付・画像（`assetsLater` のとき）
 * @property {{ stop: AbortController, done: Promise<void> } | null} job 添付・画像の読み込み
 * @property {Set<string>} tried 前の読み込みで試したもの（読めないものを、くり返し試さない）
 */

/** @type {Map<string, Recording>} */
const recordings = new Map();
/** 列に並べる関数（循環を避けるため渡してもらう）。 */
/** @type {(workspacePath: string, operation: () => Promise<any>) => Promise<any>} */
let enqueue = async (_path, operation) => operation();

/**
 * 記録の置き場所を決める。null なら記録しない（テストや、記録を使わない呼び出し）。
 * @param {string | null} dir
 * @param {{ onWarn?: (message: string) => void, enqueue?: typeof enqueue,
 *   idleMs?: number, maxMs?: number, now?: () => number, assetsLater?: boolean }} [options]
 *   assetsLater: 添付・画像はあとから裏で記録する（続けて動いているアプリだけ）
 */
function configure(dir, options = {}) {
  historyRoot = dir && process.env.TASK_MANAGE_HISTORY !== "off" ? dir : null;
  if (options.onWarn) warn = options.onWarn;
  if (options.enqueue) enqueue = options.enqueue;
  idleMs = options.idleMs ?? IDLE_MS;
  maxMs = options.maxMs ?? MAX_MS;
  assetsLater = options.assetsLater ?? false;
  now = options.now ?? (() => Date.now());
}

function enabled() {
  return historyRoot !== null;
}

function recordingOf(key) {
  let entry = recordings.get(key);
  if (!entry) {
    entry = {
      timer: null,
      commits: 0,
      waiting: false,
      scannedAt: null,
      late: { initial: false, files: {} },
      job: null,
      tried: new Set(),
    };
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

// ── 添付・画像をあとから記録する ─────────────────────────────────────────────

/**
 * いまの姿を tree にする。`assetsLater` のとき（と、アプリが裏で読んでいる間の CLI）は、添付・
 * 画像の中身を読まない。ふだんの CLI は、アプリが途中で閉じて残した分も含めて、すべて読む。
 * @param {Recording} entry
 * @returns {Promise<{ tree: string, late: string[] | null }>} late: まだ取り込んでいないもの
 *   （null は、あとに残すものがもともと無い）
 */
async function snapshot(entry, target) {
  entry.late = await repo.readLate(target);
  if (assetsLater || repo.readByOther(entry.late)) return repo.snapshotText(target);
  const some = Object.keys(entry.late.files).length > 0;
  return { tree: await repo.snapshotTree(target), late: some ? [] : null };
}

/**
 * まだ取り込んでいないものを覚える。前から覚えているものの書いた人は変えない。
 * @param {(file: string) => Author | null} authorOfFile 新しく見つけたものを書いた人
 */
async function rememberLate(entry, target, late, authorOfFile) {
  if (!late) return;
  const known = entry.late.files;
  const files = Object.fromEntries(
    late.map((file) => [file, Object.hasOwn(known, file) ? known[file] : authorOfFile(file)])
  );
  entry.late = {
    initial: entry.late.initial && late.length > 0,
    pid: assetsLater ? process.pid : entry.late.pid,
    files,
  };
  await repo.writeLate(target, entry.late);
}

/** 添付・画像を裏で読み、読み終えたら列の中で記録に足す。 */
function readAssetsLater(key, state, target) {
  const entry = recordingOf(key);
  const files = Object.keys(entry.late.files);
  if (!assetsLater || entry.job || !files.some((file) => !entry.tried.has(file))) return;
  const stop = new AbortController();
  entry.tried = new Set(files);
  const work = async () => {
    await repo.readAssets(target, stop.signal);
    await enqueue(state.workspacePath, async () => {
      if (stop.signal.aborted) return;
      await repo.adoptAssets(target);
      await sync(key, state);
    });
  };
  const done = work()
    .catch((error) => {
      if (!stop.signal.aborted) warn(`添付を記録できませんでした: ${error.message}`);
    })
    .then(() => {
      entry.job = null;
      // 読んでいる間に増えた分。
      if (!stop.signal.aborted) readAssetsLater(key, state, target);
    });
  entry.job = { stop, done };
}

/** 添付・画像の読み込みを止める（アプリを閉じる前）。続きは次に開いたときに読む。 */
async function stopAssets() {
  const jobs = [...recordings.values()].map((entry) => entry.job).filter((job) => job !== null);
  for (const job of jobs) job.stop.abort();
  await Promise.all(jobs.map((job) => job.done));
}

/** 添付・画像の読み込みが終わるまで待つ。 */
async function assetsIdle() {
  for (;;) {
    const jobs = [...recordings.values()].flatMap((entry) => (entry.job ? [entry.job.done] : []));
    if (!jobs.length) return;
    await Promise.all(jobs);
  }
}

/**
 * 読み終えた添付・画像を、書いた人ごとに記録へ足す。いま待っている変更と同じ人の分は、
 * その変更に含める。待っている変更は切らない。
 * @returns {Promise<{ pending: import("./repo").Pending | null, last: any }>}
 */
async function settleAssets(key, state, target, { head, pending, current }) {
  const { late } = recordingOf(key);
  const expected = pending ? pending.tree : head.tree;
  const arrived =
    current === expected
      ? []
      : (await repo.changedFiles(target, expected, current))
          .filter(([status, file]) => status !== "D" && Object.hasOwn(late.files, file))
          .map(([, file]) => file);
  if (!arrived.length) return { pending, last: null };
  /** @type {Map<string, { author: Author | null, files: Set<string> }>} */
  const groups = new Map();
  for (const file of arrived) {
    const author = /** @type {Author | null} */ (late.files[file]);
    if (pending && author && sameAuthor(pending, author)) continue;
    const id = JSON.stringify(author);
    if (!groups.has(id)) groups.set(id, { author, files: new Set() });
    groups.get(id)?.files.add(file);
  }
  let last = null;
  let tree = head.tree;
  for (const { author, files } of groups.values()) {
    tree = await repo.overlayTree(target, tree, expected, current, (file) => files.has(file));
    const meta = author
      ? { ...author, subject: "添付と画像の変更" }
      : late.initial
        ? {
            origin: "start",
            subject: "添付と画像の記録を始める",
            trailers: { [repo.LATE_START]: "start" },
          }
        : { origin: "external", actor: "外の変更", subject: "アプリの外での変更を取り込み" };
    const result = await repo.commitTree(target, tree, meta);
    if (result) {
      afterCommit(key, state, target);
      last = result;
    }
  }
  if (pending) {
    const all = new Set(arrived);
    const whole = await repo.overlayTree(target, expected, expected, current, (file) =>
      all.has(file)
    );
    pending = { ...pending, tree: whole };
    await repo.writePending(target, pending);
  }
  return { pending, last };
}

/**
 * 書いた人（どこから・誰が）。同じ人の変更だけを 1 件にまとめる。
 * @typedef {{ origin: "gui" | "cli", actor: string }} Author
 */

const sameAuthor = (pending, author) =>
  pending.origin === author.origin && pending.actor === author.actor;

const quote = (names) =>
  names
    .slice(0, 3)
    .map((name) => `「${String(name).slice(0, 40)}」`)
    .join("・") + (names.length > 3 ? ` ほか ${names.length - 3} 件` : "");

/**
 * 待っている変更の、記録の見出し。
 * @param {import("./repo").Pending} pending
 */
function subjectOf(pending) {
  const names = pending.names.filter(Boolean);
  if (pending.origin === "gui") {
    // まとめた操作が全部「元に戻す」（または全部「やり直す」）なら、そう書く。
    const kinds = pending.kinds;
    const label =
      kinds.length === 1 && kinds[0] === "undo"
        ? "画面で元に戻す"
        : kinds.length === 1 && kinds[0] === "redo"
          ? "画面でやり直す"
          : "画面での変更";
    return names.length ? `${label}: ${quote(names)}` : label;
  }
  const reasons = pending.reasons.filter(Boolean);
  const times = pending.ops > 1 ? `（${pending.ops} 回）` : "";
  if (reasons.length)
    return (
      reasons.slice(0, 2).join("・") +
      (reasons.length > 2 ? ` ほか ${reasons.length - 2} 件` : "") +
      times
    );
  return `CLI での変更${names.length ? `: ${quote(names)}` : ""}${times}`;
}

/** 待っている変更の、記録の trailer。 */
function trailersOf(pending) {
  const seqs = [...pending.seqs].sort((a, b) => a - b);
  return {
    Ops: pending.ops,
    ...(seqs.length
      ? { "Undo-Seq": seqs.length > 1 ? `${seqs[0]}-${seqs.at(-1)}` : String(seqs[0]) }
      : {}),
  };
}

/**
 * 待っている変更を、1 件の記録にする（アプリが最後に書いたあとの姿で）。
 * @param {string} key
 * @param {{ workspacePath: string, graph: any }} state
 * @param {{ gitDir: string, workTree: string }} target
 * @param {{ subject?: string, body?: string, trailers?: Record<string, string> }} [options]
 *   subject: 見出しを決める（tm git commit -m）。body・trailers: 記録に足す（計画の意図など）
 */
async function commitWaiting(key, state, target, options = {}) {
  const pending = await repo.readPending(target);
  if (!pending) return null;
  let tree = pending.tree;
  // 詰めたときに消えていたら（とても古い待ち）、いまの姿で記録する。
  if (!(await repo.hasObject(target, tree))) tree = (await snapshot(recordingOf(key), target)).tree;
  const result = await repo.commitTree(target, tree, {
    origin: pending.origin,
    actor: pending.actor,
    subject: options.subject || subjectOf(pending),
    ...(options.body ? { body: options.body } : {}),
    at: pending.last,
    trailers: { ...trailersOf(pending), ...(options.trailers ?? {}) },
  });
  await repo.writePending(target, null);
  recordingOf(key).waiting = false;
  if (result) afterCommit(key, state, target);
  return result;
}

const overdue = (pending, at) =>
  at - Date.parse(pending.last) >= idleMs || at - Date.parse(pending.first) >= maxMs;

/**
 * 記録をいまのファイルにそろえる（書く前・読む前・開いたとき）。
 *
 * - まだ記録が無ければ「記録を始める」
 * - 待っている変更が時間切れなら記録する
 * - 外の変更があれば、待っている変更を先に記録してから、外の変更を 1 件にする
 * - `author` を挙げたとき、待っている変更の書いた人と違えば記録する（切れ目）
 * - `cut` のとき、待っている変更を必ず記録する（`subject` でその見出しを決められる）
 *
 * @param {string} key
 * @param {{ workspacePath: string, graph: any }} state
 * @param {{ author?: Author, cut?: boolean, subject?: string, body?: string,
 *   trailers?: Record<string, string>, staged?: string[] }} [options]
 *   staged: これから書く変更のために CLI が先に置いたファイル（作業ツリーからの相対）。
 *   それだけが増えているなら外の変更にしない
 * @returns {Promise<{ hash: string, short: string } | null>} 最後に足した記録
 */
async function sync(key, state, options = {}) {
  if (!enabled()) return null;
  const entry = recordingOf(key);
  const target = await repoFor(key, state);
  if (!target) return null;
  entry.scannedAt = null;
  const result = await scan(key, state, target, options);
  entry.scannedAt = Date.now();
  return result;
}

/**
 * 画面のふつうの操作で書く前（全体は調べない）。書くファイルが外で変わっていないことは、
 * 呼ぶ側が確かめておく。書いた人が変わった・時間切れなら、待っている変更を記録する。
 * ほかのファイルの外の変更は、次に全体を取り込むとき（`sync`）に分けて記録する。
 * @param {string} key
 * @param {{ workspacePath: string, graph: any }} state
 * @param {Author} author
 */
async function syncLight(key, state, author) {
  const entry = recordingOf(key);
  const target = await repoFor(key, state);
  if (!target) return;
  const pending = await repo.readPending(target);
  if (!pending || (!overdue(pending, now()) && sameAuthor(pending, author))) return;
  const { scannedAt } = entry;
  entry.scannedAt = null;
  await commitWaiting(key, state, target);
  entry.scannedAt = scannedAt;
  clearTimer(entry);
}

/** 全体を取り込み終えていて、そのあと失敗していないか。`maxAge` ならその時間内に。 */
function scanned(key, maxAge = Infinity) {
  const at = recordings.get(key)?.scannedAt;
  return enabled() && at != null && Date.now() - at <= maxAge;
}

/**
 * `sync` の本体。
 * @param {string} key
 * @param {{ workspacePath: string, graph: any }} state
 * @param {{ gitDir: string, workTree: string }} target
 * @param {Parameters<typeof sync>[2]} options
 */
async function scan(key, state, target, options = {}) {
  const entry = recordingOf(key);
  let before = await repo.headInfo(target);
  if (!before) {
    await repo.writePending(target, null);
    const { tree, late } = await snapshot(entry, target);
    const started = await repo.commitTree(target, tree, {
      origin: "start",
      subject: "記録を始める",
    });
    if (started) afterCommit(key, state, target);
    entry.late = { initial: true, files: {} };
    await rememberLate(entry, target, late, () => null);
    readAssetsLater(key, state, target);
    return started;
  }
  let last = null;
  let waited = false;
  let pending = await repo.readPending(target);
  if (pending && overdue(pending, now())) {
    waited = true;
    last = (await commitWaiting(key, state, target)) ?? last;
    pending = null;
  }
  const { tree: current, late } = await snapshot(entry, target);
  // 待っている変更を記録したときだけ、いちばん新しい記録が変わりうる。
  if (waited) before = (await repo.headInfo(target)) ?? before;
  if (late) {
    const settled = await settleAssets(key, state, target, { head: before, pending, current });
    pending = settled.pending;
    if (settled.last) {
      last = settled.last;
      before = (await repo.headInfo(target)) ?? before;
    }
    const staged = new Set(options.staged ?? []);
    await rememberLate(entry, target, late, (file) =>
      staged.has(file) ? (options.author ?? null) : null
    );
    readAssetsLater(key, state, target);
  }
  const expected = pending ? pending.tree : before.tree;
  // CLI がこの変更のために先に置いたファイル（統合の画像のコピーなど）だけが増えているなら、
  // 外の変更にせず、これから書く変更に含める（書いたあとの姿に入る）。
  const onlyStaged =
    current !== expected &&
    options.staged?.length &&
    (await repo.changedFiles(target, expected, current)).every(
      ([status, file]) => status === "A" && options.staged.includes(file)
    );
  if (current !== expected && !onlyStaged) {
    if (pending) last = (await commitWaiting(key, state, target)) ?? last;
    pending = null;
    const external = await repo.commitTree(target, current, {
      origin: "external",
      actor: "外の変更",
      subject: "アプリの外での変更を取り込み",
    });
    if (external) {
      afterCommit(key, state, target);
      last = external;
    }
  }
  if (pending && (options.cut || (options.author && !sameAuthor(pending, options.author)))) {
    last =
      (await commitWaiting(key, state, target, {
        subject: options.subject,
        body: options.body,
        trailers: options.trailers,
      })) ?? last;
    pending = null;
  }
  entry.waiting = Boolean(pending);
  if (pending) armTimer(key, state, pending);
  else clearTimer(entry);
  return last;
}

/**
 * アプリが書いたことを覚える（書いたあと、列の中で）。すぐには記録しない。
 * 書く前に `sync`（`author` 付き）を呼んでおくこと。
 * @param {string} key
 * @param {{ workspacePath: string, graph: any }} state
 * @param {Author} author
 * @param {{ names?: string[], kind?: string, reason?: string, seq?: number,
 *   files?: string[] | null }} [change] files: 書いたファイル（作業ツリーからの相対）。
 *   それだけを取り込む。null なら（フォルダーを動かしたときなど）全体を取り込む
 */
async function noteWrite(key, state, author, change = {}) {
  if (!enabled()) return;
  const entry = recordingOf(key);
  const target = await repoFor(key, state);
  if (!target) return;
  const at = new Date(now()).toISOString();
  const { scannedAt } = entry;
  // 途中で失敗したら、索引がどこまで進んだか分からないので、次は全体を取り込む。
  entry.scannedAt = null;
  const assets = assetsLater ? (change.files ?? []).filter((file) => !repo.isMarkdown(file)) : [];
  if (assets.length) {
    entry.late = { ...(await repo.readLate(target)), pid: process.pid };
    for (const file of assets) {
      entry.late.files[file] = author;
      entry.tried.delete(file);
    }
    await repo.writeLate(target, entry.late);
  }
  let tree = null;
  if (change.files && scannedAt !== null)
    try {
      tree = await repo.snapshotFiles(
        target,
        change.files.filter((file) => !assets.includes(file))
      );
    } catch (error) {
      warn(`書いたファイルだけを取り込めないので、全体を取り込みます: ${error.message}`);
    }
  if (!tree) {
    const whole = await snapshot(entry, target);
    tree = whole.tree;
    // 書く前に全体を調べてあるので、新しく見つかったものは、この操作で写した・戻したもの。
    await rememberLate(entry, target, whole.late, () => author);
  }
  readAssetsLater(key, state, target);
  const previous = await repo.readPending(target);
  /** @type {import("./repo").Pending} */
  const pending =
    previous && sameAuthor(previous, author)
      ? previous
      : {
          origin: author.origin,
          actor: author.actor,
          first: at,
          last: at,
          tree,
          ops: 0,
          names: [],
          kinds: [],
          reasons: [],
          seqs: [],
        };
  pending.last = at;
  pending.tree = tree;
  pending.ops += 1;
  for (const name of change.names ?? [])
    if (name && !pending.names.includes(name) && pending.names.length < 50)
      pending.names.push(name);
  const kind = change.kind ?? "edit";
  if (!pending.kinds.includes(kind)) pending.kinds.push(kind);
  if (change.reason && !pending.reasons.includes(change.reason) && pending.reasons.length < 20)
    pending.reasons.push(change.reason);
  if (Number.isFinite(change.seq)) pending.seqs.push(/** @type {number} */ (change.seq));
  await repo.writePending(target, pending);
  entry.scannedAt = scannedAt;
  entry.waiting = true;
  armTimer(key, state, pending);
}

/**
 * 1 件の操作を、待たずにそれだけで記録する（戻す・取り消す）。前に待っている変更は
 * 先に記録しておくこと（`sync` の `cut`）。
 * @param {string} key
 * @param {{ workspacePath: string, graph: any }} state
 * @param {Parameters<typeof repo.commitAll>[1]} meta
 */
async function commitOperation(key, state, meta) {
  if (!enabled()) return null;
  const target = await repoFor(key, state);
  if (!target) return null;
  const { tree, late } = await snapshot(recordingOf(key), target);
  const result = await repo.commitTree(target, tree, meta);
  if (result) afterCommit(key, state, target);
  await rememberLate(recordingOf(key), target, late, () => ({
    origin: meta.origin === "cli" ? "cli" : "gui",
    actor: meta.actor ?? "",
  }));
  readAssetsLater(key, state, target);
  return result;
}

/** 待っている変更（`tm git status`）。 */
async function pendingOf(key, state) {
  if (!enabled()) return null;
  const target = await repoFor(key, state);
  return target ? repo.readPending(target) : null;
}

function clearTimer(entry) {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
}

/** 時間切れの時刻に、待っている変更を記録する（このプロセスが動いている間）。 */
function armTimer(key, state, pending) {
  const entry = recordingOf(key);
  clearTimer(entry);
  const at = now();
  const due = Math.min(
    Date.parse(pending.last) + idleMs - at,
    Date.parse(pending.first) + maxMs - at
  );
  entry.timer = setTimeout(
    () => {
      entry.timer = null;
      enqueue(state.workspacePath, () => sync(key, state)).catch((error) =>
        warn(`変更を記録できませんでした: ${error.message}`)
      );
    },
    Math.max(0, due)
  );
  entry.timer.unref?.();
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

/** 記録を待っている変更・裏で読んでいる添付があるか（このプロセスが知っている限り）。 */
function hasPending() {
  for (const entry of recordings.values()) if (entry.waiting || entry.job) return true;
  return false;
}

/**
 * 待っている変更を、いま記録する（アプリを閉じる前）。
 * @param {(key: string) => { workspacePath: string, graph: any } | undefined} stateOf
 */
async function flushAll(stateOf) {
  const waits = [];
  for (const [key, entry] of recordings) {
    if (!entry.waiting) continue;
    clearTimer(entry);
    const state = stateOf(key);
    if (!state) continue;
    waits.push(
      enqueue(state.workspacePath, () => sync(key, state, { cut: true })).catch((error) =>
        warn(`変更を記録できませんでした: ${error.message}`)
      )
    );
  }
  await Promise.all(waits);
}

/** 覚えていることを捨てる（ワークスペースを閉じた・テスト）。待っている変更はファイルに残る。 */
function forget(key) {
  const entry = recordings.get(key);
  if (entry) clearTimer(entry);
  entry?.job?.stop.abort();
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
  sync,
  syncLight,
  scanned,
  noteWrite,
  commitOperation,
  pendingOf,
  hasPending,
  flushAll,
  stopAssets,
  assetsIdle,
  forget,
  repoOf,
  subjectOf,
  IDLE_MS,
  MAX_MS,
};
