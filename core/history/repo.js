/**
 * 変更の記録（内部の git リポジトリ）。`docs/history.md`。
 *
 * - リポジトリはアプリのデータの置き場所の `history/<ワークスペースの id>.git`。
 *   作業ツリーはワークスペースのフォルダー（`.task-manage/` は記録しない）
 * - 履歴は一本道（`refs/heads/main`）。戻すのも 1 件の記録として足す
 * - 記録の情報は、本文（1 行目）と trailer（`Origin:`・`Actor:` など）に入れる
 *
 * ここは git の読み書きだけを行う。いつ記録するか（書き込みの列との順番）は
 * `core/workspace-graph.js` が決める。
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { runGit, GitError } = require("./git");
const { parseNodeFile } = require("../store/node-file");

const BRANCH = "refs/heads/main";
const REPO_INFO = "tm-workspace.json";
/** 記録しないもの（作業ツリーの直下からの相対）。`.git` は git が自分で外す。 */
const EXCLUDES = ["/.task-manage/", "/node_modules/", ".*.tmp", "Thumbs.db", ".DS_Store"];

/** 記録の種類。 */
const ORIGINS = new Set(["start", "gui", "cli", "external"]);

class HistoryError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const sha1 = (text) => crypto.createHash("sha1").update(text).digest("hex");
const samePath = (a, b) => {
  const norm = (p) => {
    const resolved = path.resolve(p);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  return norm(a) === norm(b);
};

/**
 * ワークスペースのリポジトリの場所を決める（無ければ `create` で作る）。
 *
 * id でひも付けるので、ワークスペースのフォルダーを移しても同じ記録が続く。
 * ただし、元のフォルダーも残っている（写した）ときは、写した側に別の記録を作る
 * （2 つのフォルダーが 1 つの記録を取り合わないように）。
 *
 * @param {{ historyRoot: string, workspacePath: string, workspaceId?: string, create?: boolean }} options
 * @returns {Promise<{ gitDir: string, workTree: string } | null>}
 */
async function openRepo({ historyRoot, workspacePath, workspaceId, create = true }) {
  const id = String(workspaceId || sha1(path.resolve(workspacePath)).slice(0, 16));
  const safe = /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : sha1(id).slice(0, 16);
  const workTree = path.resolve(workspacePath);
  const candidates = [
    path.join(historyRoot, `${safe}.git`),
    path.join(historyRoot, `${safe}-${sha1(workTree.toLowerCase()).slice(0, 8)}.git`),
  ];
  for (const [index, gitDir] of candidates.entries()) {
    const info = await readInfo(gitDir);
    if (!info) {
      if (!fs.existsSync(gitDir)) {
        if (!create) continue;
        return initRepo(gitDir, workTree);
      }
      continue;
    }
    if (samePath(info.path, workTree)) return { gitDir, workTree };
    // 別のフォルダーの記録。元のフォルダーがもう無ければ移したものとして引き継ぐ。
    const stillThere =
      index === 0 && fs.existsSync(path.join(info.path, "_workspace.md")) && info.path;
    if (!stillThere) {
      if (create) await writeInfo(gitDir, workTree);
      return { gitDir, workTree };
    }
  }
  return null;
}

/** 記録の作業ファイルが壊れていたときの知らせ先（アプリはログに書く）。 */
let warnBroken = (/** @type {string} */ _message) => {};
function setWarningHandler(handler) {
  warnBroken = typeof handler === "function" ? handler : () => {};
}

/** 無いのは普通（まだ作っていない）。あるのに読めないときだけ知らせる。 */
function noteBroken(file, error) {
  if (/** @type {any} */ (error)?.code === "ENOENT") return;
  warnBroken(
    `${file} を読めないので、無いものとして扱います: ${/** @type {any} */ (error)?.message}`
  );
}

async function readInfo(gitDir) {
  const file = path.join(gitDir, REPO_INFO);
  try {
    return JSON.parse(await fs.promises.readFile(file, "utf8"));
  } catch (error) {
    noteBroken(file, error);
    return null;
  }
}

async function writeInfo(gitDir, workTree) {
  await fs.promises.writeFile(
    path.join(gitDir, REPO_INFO),
    JSON.stringify({ path: workTree, updatedAt: new Date().toISOString() }) + "\n"
  );
}

async function initRepo(gitDir, workTree) {
  await fs.promises.mkdir(gitDir, { recursive: true });
  await fs.promises.writeFile(path.join(gitDir, "tm-empty-config"), "");
  const repo = { gitDir, workTree };
  await runGit({ gitDir }, ["init", "--quiet", "--initial-branch=main", gitDir]);
  await fs.promises.mkdir(path.join(gitDir, "info"), { recursive: true });
  await fs.promises.writeFile(path.join(gitDir, "info", "exclude"), EXCLUDES.join("\n") + "\n");
  await fs.promises.mkdir(path.join(gitDir, "tm-no-hooks"), { recursive: true });
  await writeInfo(gitDir, workTree);
  return repo;
}

/** いちばん新しい記録。まだ無ければ null。 */
async function headCommit(repo) {
  const { stdout, exitCode } = await runGit(repo, ["rev-parse", "--verify", "--quiet", BRANCH], {
    allowExit: [1],
  });
  return exitCode === 0 ? stdout.trim() : null;
}

/** いちばん新しい記録と、その tree（1 回で聞く）。まだ無ければ null。 */
async function headInfo(repo) {
  const { stdout } = await runGit(repo, ["for-each-ref", "--format=%(objectname) %(tree)", BRANCH]);
  const [commit, tree] = stdout.trim().split(" ");
  return commit && tree ? { commit, tree } : null;
}

async function treeOf(repo, rev) {
  return (await runGit(repo, ["rev-parse", "--verify", `${rev}^{tree}`])).stdout.trim();
}

/**
 * いまのファイルの姿を tree にする（記録の索引は変えない。読むだけの用途）。
 */
async function worktreeTree(repo) {
  const temp = path.join(repo.gitDir, `tm-index-${process.pid}-${crypto.randomUUID()}`);
  try {
    try {
      await fs.promises.copyFile(path.join(repo.gitDir, "index"), temp);
    } catch {
      // 索引がまだ無い。空から作る。
    }
    const env = { GIT_INDEX_FILE: temp };
    // アプリが裏で添付を読んでいる間は、その中身を待たない。
    if (readByOther(await readLate(repo))) return (await snapshotText(repo, { env })).tree;
    await runGit(repo, ["add", "--all", "--", "."], { env });
    return (await runGit(repo, ["write-tree"], { env })).stdout.trim();
  } finally {
    await fs.promises.rm(temp, { force: true });
  }
}

const clean = (text, max = 200) =>
  String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .replaceAll("\0", "")
    .trim()
    .slice(0, max);

/**
 * いまのファイルの姿を tree にする（記録の索引をいまのファイルにそろえる）。
 * 索引はファイルの更新日時を覚えているので、変わっていなければ速い。
 * @param {{ gitDir: string, workTree: string }} repo
 */
async function snapshotTree(repo) {
  await runGit(repo, ["add", "--all", "--", "."]);
  return (await runGit(repo, ["write-tree"])).stdout.trim();
}

/**
 * 挙げたファイルだけを索引に取り込んで tree にする（ワークスペース全体を調べない）。
 * ほかのファイルが前に取り込んだ姿のままなのは、呼ぶ側が確かめておく。
 * @param {{ gitDir: string, workTree: string }} repo
 * @param {string[]} files 作業ツリーからの相対（無くなったものは外す）
 */
async function snapshotFiles(repo, files) {
  if (files.length)
    await runGit(repo, ["update-index", "--add", "--remove", "-z", "--stdin"], {
      input: files.map((file) => `${file}\0`).join(""),
    });
  return (await runGit(repo, ["write-tree"])).stdout.trim();
}

// ── 添付・画像をあとから取り込む（画面） ─────────────────────────────────────

/** 先に取り込むもの（ノードのファイル）。ほかは大きいことがあるので、あとから裏で取り込む。 */
const TEXT_SPEC = ":(top,icase,glob)**/*.md";
/** 裏で読み終えた分を控える、別の索引。途中で閉じても、次はここから続ける。 */
const ASSETS_INDEX = "tm-assets-index";
/** 裏で一度に読む量（ここまでごとに控える）。 */
const ASSETS_BATCH_FILES = 200;
const ASSETS_BATCH_BYTES = 32 * 1024 * 1024;

const nulList = (stdout) => stdout.split("\0").filter(Boolean);

/**
 * 索引と違う、ノードのファイル以外のもの。中身は読まない（大きさと日時だけで見る）。
 * @returns {Promise<{ late: string[], deleted: string[] }>} late: 増えた・変わった
 */
async function assetChanges(repo, options = {}) {
  const [changed, others] = await Promise.all([
    runGit(repo, ["diff-files", "--name-status", "--no-renames", "-z"], options),
    runGit(repo, ["ls-files", "--others", "--exclude-standard", "-z"], options),
  ]);
  const parts = nulList(changed.stdout);
  const late = nulList(others.stdout).filter((file) => !isMarkdown(file));
  const deleted = [];
  for (let i = 0; i + 1 < parts.length; i += 2)
    if (!isMarkdown(parts[i + 1])) (parts[i] === "D" ? deleted : late).push(parts[i + 1]);
  return { late, deleted };
}

/**
 * ノードのファイルと、消えたものだけを取り込んで tree にする。添付・画像の中身は読まず、
 * まだ取り込んでいないものを `late` に挙げる。
 * @param {{ gitDir: string, workTree: string }} repo
 * @param {{ env?: Record<string, string> }} [options] env: 別の索引を使うとき
 * @returns {Promise<{ tree: string, late: string[] }>}
 */
async function snapshotText(repo, options = {}) {
  await runGit(repo, ["add", "--all", "--", TEXT_SPEC], options);
  const { late, deleted } = await assetChanges(repo, options);
  if (deleted.length)
    await runGit(repo, ["update-index", "--force-remove", "-z", "--stdin"], {
      ...options,
      input: deleted.map((file) => `${file}\0`).join(""),
    });
  return { tree: (await runGit(repo, ["write-tree"], options)).stdout.trim(), late };
}

/**
 * 添付・画像の中身を読み、別の索引に控える（記録の索引には触らないので、書き込みの列の外で
 * 行える）。`signal` で止められ、次に呼ぶと続きから読む。
 * @param {{ gitDir: string, workTree: string }} repo
 * @param {AbortSignal} signal
 */
async function readAssets(repo, signal) {
  const index = path.join(repo.gitDir, ASSETS_INDEX);
  // 前に途中で止まったときの鍵。ここを使うのはアプリだけ。
  await fs.promises.rm(`${index}.lock`, { force: true });
  if (!fs.existsSync(index)) {
    const source = path.join(repo.gitDir, "index");
    const temp = `${index}.tmp`;
    const stat = await fs.promises.stat(source);
    await fs.promises.copyFile(source, temp);
    // git は索引の日時で、控えた直後の書き換えを疑う。写しても新しくしない。
    const time = (stat.mtimeMs - 1) / 1000;
    await fs.promises.utimes(temp, time, time);
    await fs.promises.rename(temp, index);
  }
  const options = { env: { GIT_INDEX_FILE: index }, signal };
  const add = (files) =>
    runGit(repo, ["update-index", "--add", "--remove", "-z", "--stdin"], {
      ...options,
      input: files.map((file) => `${file}\0`).join(""),
    });
  const addBatch = async (files) => {
    try {
      await add(files);
    } catch (error) {
      if (signal.aborted) throw error;
      // 読めないファイル（ほかのアプリが開いているなど）だけを飛ばす。次に調べたときに試す。
      for (const file of files)
        await add([file]).catch((failed) => {
          if (signal.aborted) throw failed;
          warnBroken(`添付を記録できませんでした（${file}）: ${failed.message}`);
        });
    }
  };
  let batch = [];
  let bytes = 0;
  for (const file of (await assetChanges(repo, options)).late) {
    signal.throwIfAborted();
    const stat = await fs.promises.stat(path.join(repo.workTree, file)).catch(() => null);
    if (
      batch.length &&
      (batch.length >= ASSETS_BATCH_FILES || bytes + (stat?.size ?? 0) > ASSETS_BATCH_BYTES)
    ) {
      await addBatch(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(file);
    bytes += stat?.size ?? 0;
  }
  if (batch.length) await addBatch(batch);
}

/**
 * `readAssets` の結果を、記録の索引にする（書き込みの列の中で呼ぶ）。読んでいる間に編集された
 * ノードを取り込んでから入れ替えるので、同時に動く CLI が古い本文を見ない。
 */
async function adoptAssets(repo) {
  const index = path.join(repo.gitDir, ASSETS_INDEX);
  try {
    // 控えた中身が残っていないとき（長く途中のままだと、git が片付けることがある）も、ここで分かる。
    await snapshotText(repo, { env: { GIT_INDEX_FILE: index } });
  } catch (error) {
    await fs.promises.rm(index, { force: true });
    throw error;
  }
  await fs.promises.rename(index, path.join(repo.gitDir, "index"));
}

/**
 * `from` → `to` の違いのうち、選んだファイルだけを `base` に重ねた tree。
 * @param {(file: string) => boolean} pick
 */
async function overlayTree(repo, base, from, to, pick) {
  const { stdout } = await runGit(repo, ["diff-tree", "-r", "-z", "--no-renames", from, to]);
  const parts = nulList(stdout);
  let input = "";
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode, , id] = parts[i].split(" ");
    if (pick(parts[i + 1])) input += `${mode} ${id}\t${parts[i + 1]}\0`;
  }
  if (!input) return base;
  const temp = path.join(repo.gitDir, `tm-index-${process.pid}-${crypto.randomUUID()}`);
  const env = { GIT_INDEX_FILE: temp };
  try {
    await runGit(repo, ["read-tree", base], { env });
    await runGit(repo, ["update-index", "-z", "--index-info"], { env, input });
    return (await runGit(repo, ["write-tree"], { env })).stdout.trim();
  } finally {
    await fs.promises.rm(temp, { force: true });
  }
}

const LATE_FILE = "tm-late.json";

/**
 * まだ取り込んでいない添付・画像と、誰が足したか（null は外の変更）。閉じても次に続ける。
 * pid は、それを裏で読むアプリのプロセス。
 * @typedef {{ initial: boolean, pid?: number,
 *   files: Record<string, { origin: string, actor: string } | null> }} Late
 * @returns {Promise<Late>}
 */
async function readLate(repo) {
  try {
    const value = JSON.parse(await fs.promises.readFile(path.join(repo.gitDir, LATE_FILE), "utf8"));
    return { initial: Boolean(value.initial), pid: value.pid, files: { ...value.files } };
  } catch {
    return { initial: false, files: {} };
  }
}

/** ほかのプロセス（アプリ）が、いま裏で読んでいるか。 */
function readByOther(late) {
  if (!late.pid || late.pid === process.pid || !Object.keys(late.files).length) return false;
  try {
    process.kill(late.pid, 0);
    return true;
  } catch (error) {
    return /** @type {any} */ (error).code === "EPERM";
  }
}

/** 記録を始めたときの添付・画像をあとから足した記録に付ける trailer。 */
const LATE_START = "Late-Assets";

/**
 * 記録を始めたときの添付・画像を、`rev` よりあとに足した記録（`rev` には、あったのに
 * 入っていない）。無ければ null。
 */
async function lateAssetsOf(repo, rev) {
  const { stdout } = await runGit(repo, [
    "log",
    "-1",
    "--format=%H",
    `--grep=^${LATE_START}: start$`,
    `${rev}..${BRANCH}`,
  ]);
  return stdout.trim() || null;
}

/** @param {Late} late */
async function writeLate(repo, late) {
  const file = path.join(repo.gitDir, LATE_FILE);
  if (!Object.keys(late.files).length) {
    await fs.promises.rm(file, { force: true });
    return;
  }
  const temp = `${file}.${process.pid}.tmp`;
  await fs.promises.writeFile(temp, JSON.stringify(late));
  await fs.promises.rename(temp, file);
}

/**
 * tree を 1 件の記録にする。前の記録と同じ tree なら記録せず null。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {string} tree
 * @param {{ origin: string, actor?: string, reason?: string, subject?: string, body?: string,
 *   trailers?: Record<string, string | number | undefined>, at?: string }} meta
 *   at: 変更の日時（まとめた記録は最後の変更の日時。無ければいま）
 */
async function commitTree(repo, tree, meta) {
  const info = await headInfo(repo);
  if (info?.tree === tree) return null;
  const head = info?.commit;
  const origin = ORIGINS.has(meta.origin) ? meta.origin : "cli";
  const subject = clean(meta.subject || meta.reason || DEFAULT_SUBJECT[origin], 300);
  const trailers = {
    Origin: origin,
    Actor: meta.actor ? clean(meta.actor, 80) : undefined,
    ...(meta.trailers ?? {}),
  };
  const lines = Object.entries(trailers)
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}: ${clean(value, 300)}`);
  // 本文（計画の意図・捨てたものなど）。見出しと trailer のあいだの段落。
  const body = String(meta.body ?? "")
    .replaceAll("\0", "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd().slice(0, 300))
    .filter((line) => !/^[A-Za-z-]+:\s/.test(line))
    .slice(0, 200)
    .join("\n")
    .trim();
  const message = `${subject}\n\n${body ? `${body}\n\n` : ""}${lines.join("\n")}\n`;
  const author = clean(meta.actor || DEFAULT_AUTHOR[origin], 80) || "task-manage";
  const date = meta.at && !Number.isNaN(Date.parse(meta.at)) ? meta.at : undefined;
  const { stdout } = await runGit(
    repo,
    ["commit-tree", tree, ...(head ? ["-p", head] : []), "-F", "-"],
    {
      input: message,
      env: {
        GIT_AUTHOR_NAME: author,
        GIT_AUTHOR_EMAIL: `${origin}@task-manage`,
        GIT_COMMITTER_NAME: "task-manage",
        GIT_COMMITTER_EMAIL: "task-manage@localhost",
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
      },
    }
  );
  const commit = stdout.trim();
  await runGit(repo, ["update-ref", BRANCH, commit, ...(head ? [head] : [])]);
  return { hash: commit, short: commit.slice(0, 7) };
}

/**
 * いまのファイルを記録する。前の記録と同じなら記録せず null。
 * @param {{ gitDir: string, workTree: string }} repo
 * @param {Parameters<typeof commitTree>[2]} meta
 */
async function commitAll(repo, meta) {
  return commitTree(repo, await snapshotTree(repo), meta);
}

// ── 記録に添えるもの（計画） ───────────────────────────────────────────────

const NOTES_REF = "refs/notes/tm-plans";

/**
 * 記録に、計画ファイル（と検査の結果・意味の確認の答え）を添える。記録の本体（ツリー）は
 * 変えない。git の notes（`refs/notes/tm-plans`）に置き、記録と同じく消さない。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {string} commit
 * @param {string} text
 */
async function addNote(repo, commit, text) {
  await runGit(repo, ["notes", `--ref=${NOTES_REF}`, "add", "-f", "-F", "-", commit], {
    input: text,
    env: {
      GIT_AUTHOR_NAME: "task-manage",
      GIT_AUTHOR_EMAIL: "task-manage@localhost",
      GIT_COMMITTER_NAME: "task-manage",
      GIT_COMMITTER_EMAIL: "task-manage@localhost",
    },
  });
}

/**
 * 記録に添えた計画。無ければ null。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {string} commit
 * @returns {Promise<string | null>}
 */
async function readNote(repo, commit) {
  const { stdout, exitCode } = await runGit(repo, ["notes", `--ref=${NOTES_REF}`, "show", commit], {
    allowExit: [1, 128],
  });
  return exitCode === 0 ? stdout : null;
}

// ── 記録を待っている変更 ────────────────────────────────────────────────

const PENDING_FILE = "tm-pending.json";

/**
 * まだ記録していない、アプリ（画面・CLI）が書いた変更のまとめ。プロセスをまたいで
 * 続ける（CLI はコマンドごとに別のプロセス）ので、リポジトリの中に置く。
 * @typedef {object} Pending
 * @property {string} origin gui・cli
 * @property {string} actor
 * @property {string} first 最初の変更の日時
 * @property {string} last 最後の変更の日時
 * @property {string} tree 最後にアプリが書いたあとの姿（外の変更を分けるため）
 * @property {number} ops
 * @property {string[]} names 変わったノードの名前
 * @property {string[]} kinds edit・undo・redo
 * @property {string[]} reasons CLI の --reason
 * @property {number[]} seqs 元に戻す履歴の段の番号
 */

/** @returns {Promise<Pending | null>} */
async function readPending(repo) {
  const file = path.join(repo.gitDir, PENDING_FILE);
  try {
    const value = JSON.parse(await fs.promises.readFile(file, "utf8"));
    if (value && typeof value.tree === "string" && typeof value.origin === "string") return value;
    // 記録を待っていた変更は、次の記録に「外の変更」として入る（変更そのものは失わない）。
    if (value) warnBroken(`${file} の形が正しくないので、待っている変更の書き手と見出しを捨てます`);
    return null;
  } catch (error) {
    noteBroken(file, error);
    return null;
  }
}

/** @param {Pending | null} pending */
async function writePending(repo, pending) {
  const file = path.join(repo.gitDir, PENDING_FILE);
  if (!pending) {
    await fs.promises.rm(file, { force: true });
    return;
  }
  const temp = `${file}.${process.pid}.tmp`;
  await fs.promises.writeFile(temp, JSON.stringify(pending) + "\n");
  await fs.promises.rename(temp, file);
}

/** tree が記録の中にあるか（詰めたときに消えていないか）。 */
async function hasObject(repo, hash) {
  const { exitCode } = await runGit(repo, ["cat-file", "-e", `${hash}^{tree}`], {
    allowExit: [1, 128],
  });
  return exitCode === 0;
}

const DEFAULT_SUBJECT = {
  start: "記録を始める",
  gui: "画面での変更",
  cli: "CLI での変更",
  external: "アプリの外での変更を取り込み",
};
const DEFAULT_AUTHOR = { start: "task-manage", gui: "画面", cli: "CLI", external: "外の変更" };

// ── 時点の指定 ──────────────────────────────────────────────────────────

const SUFFIX = "((~\\d{1,6})|\\^{1,6})*";
/** タグの名前（git の参照名として安全な形。「..」は範囲の書き方になるので使わない）。 */
const TAG_PATTERN = /^(?!.*\.\.)[\p{L}\p{N}][\p{L}\p{N}._-]{0,62}$/u;
const DATE_PATTERN = /^[\p{L}\p{N}:\-.+/ ,]{3,40}$/u;

/**
 * 時点の指定を記録のハッシュにする。受け付けるのは、ハッシュ（4 桁以上）・`HEAD`・
 * `latest`・タグの名前（それぞれ `~n`・`^` を後ろに付けてよい）・`@{日時}`。
 * それ以外の形（オプションや git の範囲の書き方など）は断る。
 */
async function resolveRev(repo, text) {
  const spec = String(text ?? "").trim();
  const date = /^@\{(.+)\}$/.exec(spec);
  if (date) {
    if (!DATE_PATTERN.test(date[1]))
      throw new HistoryError("USAGE", `日時の書き方が分かりません: ${spec}`);
    const head = await headCommit(repo);
    if (!head) throw new HistoryError("NOT_FOUND", "まだ記録がありません");
    const { stdout } = await runGit(repo, ["rev-list", "-1", `--before=${date[1]}`, head]);
    if (!stdout.trim())
      throw new HistoryError("NOT_FOUND", `その日時より前の記録がありません: ${spec}`);
    return stdout.trim();
  }
  const match = new RegExp(`^(.+?)(${SUFFIX})$`, "u").exec(spec);
  const [base, suffix] = match ? [match[1], match[2]] : [spec, ""];
  let ref;
  if (base === "HEAD" || base === "latest") ref = BRANCH;
  else if (/^[0-9a-f]{4,40}$/.test(base)) ref = base;
  else if (TAG_PATTERN.test(base) && !base.endsWith(".lock")) ref = `refs/tags/${base}`;
  else throw new HistoryError("USAGE", `時点の書き方が分かりません: ${spec}`);
  const { stdout, exitCode } = await runGit(
    repo,
    ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}${suffix}^{commit}`],
    { allowExit: [1, 128] }
  );
  if (exitCode !== 0 || !stdout.trim())
    throw new HistoryError("NOT_FOUND", `その時点の記録がありません: ${spec}`);
  return stdout.trim();
}

// ── 記録の一覧 ──────────────────────────────────────────────────────────

/** trailer（`Key: value` の行）を読む。 */
function parseTrailers(text) {
  /** @type {Record<string, string>} */
  const result = {};
  for (const line of String(text).split("\n")) {
    const match = /^([A-Za-z-]+):\s*(.*)$/.exec(line.trim());
    if (match) result[match[1]] = match[2];
  }
  return result;
}

/** 記録の本文（見出しのあと、trailer の段落を除く）。計画の意図など。 */
function bodyOf(text) {
  const paragraphs = String(text ?? "")
    .trim()
    .split(/\n\s*\n/);
  const last = paragraphs.at(-1) ?? "";
  if (last && last.split("\n").every((line) => /^[A-Za-z-]+:\s/.test(line.trim())))
    paragraphs.pop();
  return paragraphs.join("\n\n").trim();
}

/**
 * 記録の一覧（新しい順）。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {{ limit?: number, since?: string, until?: string, author?: string, grep?: string,
 *   pickaxe?: string, pickaxeRegex?: string, paths?: string[], range?: string,
 *   ignoreCase?: boolean, head?: string, withChanges?: boolean,
 *   prepare?: (commits: { hash: string, parent: string | null, paths: string[] }[]) => Promise<void>,
 *   touches?: (commit: { hash: string, paths: string[], origin: string | null,
 *     actor: string | null, message: string }) => boolean | Promise<boolean> }} [options]
 *   touches: これに当たる記録だけにする（ノードの配下で絞る）。paths は変わったファイル
 *   head: いちばん新しい記録が分かっていれば渡す（聞き直さない）
 *   withChanges: 各記録に changes（[状態, パス]）も付ける
 *   prepare: touches の前に、記録 100 件ずつ渡す（絞り込みが中身をまとめて読むため）
 */
/** 絞り込みのために中身をまとめて読む単位（記録の数）。 */
const LOG_CHUNK = 100;

async function log(repo, options = {}) {
  const head = options.head ?? (await headCommit(repo));
  if (!head) return [];
  // 親（%P）と変わったファイル（状態つき）も一緒にもらう。記録ごとに git を呼び直さない
  // （Windows では git の起動 1 回が重い）。
  const format = ["%H", "%h", "%aI", "%an", "%s", "%(trailers:only,unfold)", "%D", "%P", "%b"].join(
    "%x1f"
  );
  const args = ["log", `--format=%x1e${format}%x1f`, "--name-status", "--no-renames", "-z"];
  if (options.limit && !options.touches) args.push(`--max-count=${options.limit}`);
  if (options.since) args.push(`--since=${options.since}`);
  if (options.until) args.push(`--until=${options.until}`);
  if (options.author) args.push(`--author=${options.author}`, "--fixed-strings");
  if (options.grep) args.push(`--grep=${options.grep}`, "--fixed-strings");
  if (options.ignoreCase) args.push("--regexp-ignore-case");
  if (options.pickaxe) args.push(`-S${options.pickaxe}`);
  if (options.pickaxeRegex) args.push(`-G${options.pickaxeRegex}`);
  args.push(options.range ?? BRANCH, "--");
  if (options.paths?.length) args.push(...options.paths);
  const { stdout } = await runGit(repo, args);
  const commits = stdout
    .split("\x1e")
    .filter((chunk) => chunk.trim())
    .map((chunk) => {
      const parts = chunk.split("\x1f");
      const [hash, short, at, author, subject, trailerText, decorations, parentText, bodyText] =
        parts;
      const fields = (parts.slice(9).join("\x1f") ?? "")
        .split(/[\0\n]/)
        .map((name) => name.trim())
        .filter(Boolean);
      /** @type {[string, string][]} */
      const changes = [];
      for (let i = 0; i + 1 < fields.length; i += 2) changes.push([fields[i][0], fields[i + 1]]);
      const names = changes.map(([, rel]) => rel);
      const parent =
        String(parentText ?? "")
          .trim()
          .split(/\s+/)[0] || null;
      const trailers = parseTrailers(trailerText ?? "");
      const tags = String(decorations ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.startsWith("tag: "))
        .map((item) => item.slice(5));
      const nodeFiles = new Set(names.filter((name) => name.toLowerCase().endsWith(".md")));
      return {
        paths: names,
        changes,
        parent,
        hash,
        short,
        at,
        author,
        origin: trailers.Origin ?? null,
        actor: trailers.Actor ?? null,
        message: subject,
        ...(bodyOf(bodyText) ? { body: bodyOf(bodyText) } : {}),
        tags,
        nodes: nodeFiles.size,
        files: names.length,
        ...(trailers.Ops ? { ops: Number(trailers.Ops) } : {}),
        ...(trailers["Undo-Seq"] ? { seqs: trailers["Undo-Seq"] } : {}),
        ...(trailers.History ? { history: trailers.History } : {}),
        ...(trailers["Restore-Source"] ? { restoreOf: trailers["Restore-Source"] } : {}),
        ...(trailers["Revert-Of"] ? { revertOf: trailers["Revert-Of"] } : {}),
        ...(trailers.Scope ? { scope: trailers.Scope } : {}),
        ...(trailers.Plan ? { plan: trailers.Plan } : {}),
      };
    });
  const result = [];
  for (let at = 0; at < commits.length; at += LOG_CHUNK) {
    const chunk = commits.slice(at, at + LOG_CHUNK);
    // 絞り込みが中身を読むなら、この先の記録の分をまとめて先に読ませる（1 件ずつ git を呼ばない）。
    if (options.touches && options.prepare)
      await options.prepare(chunk.map(({ changes: _changes, ...commit }) => commit));
    for (const { paths, changes, ...commit } of chunk) {
      if (options.touches && !(await options.touches({ ...commit, paths }))) continue;
      result.push(options.withChanges ? { ...commit, changes } : commit);
      if (options.limit && result.length >= options.limit) return result;
    }
  }
  return result;
}

/**
 * 記録で、変わったノードの親（その記録の前と後）。親のつながりが変わったかを調べる。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {string} commit
 * @param {string[]} rels
 * @param {{ split?: boolean, parent?: string | null, blobs?: Map<string, Buffer | null> }} [options]
 *   split: 前と後を分けて返す（{ before, after }）。parent: 1 つ前の記録が分かっていれば渡す。
 *   blobs: 中身を先に読んでいれば渡す
 * @returns {Promise<Map<string, any>>} パス → 前後の親の id
 */
async function parentsAround(repo, commit, rels, { split = false, parent, blobs } = {}) {
  if (parent === undefined) parent = await parentOf(repo, commit);
  if (!blobs) {
    const specs = [];
    for (const rel of rels) {
      specs.push(`${commit}:${rel}`);
      if (parent) specs.push(`${parent}:${rel}`);
    }
    blobs = await readBlobs(repo, specs);
  }
  const idsAt = (rev, rel) => {
    const data = rev ? blobs.get(`${rev}:${rel}`) : null;
    try {
      const node = data ? parseNodeFile(data.toString("utf8"))?.node : null;
      return (node?.parents ?? []).map((link) => link.id);
    } catch {
      // ノードとして読めないファイルは親を持たない。
      return [];
    }
  };
  /** @type {Map<string, any>} */
  const result = new Map();
  for (const rel of rels) {
    const after = idsAt(commit, rel);
    const before = idsAt(parent, rel);
    result.set(rel, split ? { before, after } : [...after, ...before]);
  }
  return result;
}

/**
 * いくつもの記録の parentsAround を、中身を 1 回で読んで作る。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {{ commit: string, parent: string | null, rels: string[] }[]} items
 * @returns {Promise<Map<string, Map<string, { before: string[], after: string[] }>>>} 記録 → パス → 前後の親
 */
async function parentsAroundMany(repo, items) {
  const specs = [];
  for (const { commit, parent, rels } of items)
    for (const rel of rels) {
      specs.push(`${commit}:${rel}`);
      if (parent) specs.push(`${parent}:${rel}`);
    }
  const blobs = await readBlobs(repo, [...new Set(specs)]);
  const result = new Map();
  for (const { commit, parent, rels } of items)
    result.set(commit, await parentsAround(repo, commit, rels, { split: true, parent, blobs }));
  return result;
}

/** 名前を付けた時点（タグ）の一覧。 */
async function listTags(repo) {
  const { stdout } = await runGit(repo, [
    "for-each-ref",
    "--sort=-creatordate",
    "--format=%(refname:strip=2)%1f%(*objectname)%(objectname)%1f%(creatordate:iso-strict)%1f%(taggername)%1f%(contents:subject)",
    "refs/tags",
  ]);
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, objects, at, actor, message] = line.split("\x1f");
      return { name, commit: objects.slice(0, 40), at, actor: actor || null, message };
    });
}

/**
 * 時点に名前を付ける。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {string} name
 * @param {string} commit
 * @param {{ actor?: string, message?: string }} [options]
 */
async function addTag(repo, name, commit, { actor, message } = {}) {
  if (!TAG_PATTERN.test(name) || name.endsWith(".lock") || /^[0-9a-f]{4,40}$/.test(name))
    throw new HistoryError(
      "USAGE",
      `名前に使えるのは文字・数字・「.」「_」「-」（64 文字まで。英数字だけの 16 進数の形は使えない）: ${name}`
    );
  const exists = await runGit(repo, ["rev-parse", "--verify", "--quiet", `refs/tags/${name}`], {
    allowExit: [1],
  });
  if (exists.exitCode === 0) throw new HistoryError("CONFLICT", `同じ名前があります: ${name}`);
  await runGit(repo, ["tag", "-a", "-F", "-", name, commit], {
    input: `${clean(message || name, 300)}\n`,
    env: {
      GIT_COMMITTER_NAME: clean(actor || "CLI", 80) || "CLI",
      GIT_COMMITTER_EMAIL: "tag@task-manage",
    },
  });
  return { name, commit };
}

/** 時点の名前を外す（記録そのものは消えない）。 */
async function removeTag(repo, name) {
  const exists = await runGit(repo, ["rev-parse", "--verify", "--quiet", `refs/tags/${name}`], {
    allowExit: [1],
  });
  if (!TAG_PATTERN.test(name) || exists.exitCode !== 0)
    throw new HistoryError("NOT_FOUND", `その名前はありません: ${name}`);
  await runGit(repo, ["tag", "-d", name]);
  return { name };
}

// ── 中身を読む ──────────────────────────────────────────────────────────

/**
 * いくつかの「時点:パス」を 1 回で読む（`git cat-file --batch`）。無いものは null。
 * @returns {Promise<Map<string, Buffer | null>>}
 */
async function readBlobs(repo, specs) {
  /** @type {Map<string, Buffer | null>} */
  const result = new Map();
  if (!specs.length) return result;
  const { stdout } = await runGit(repo, ["cat-file", "--batch"], {
    input: specs.map((spec) => `${spec}\n`).join(""),
    encoding: "buffer",
  });
  let offset = 0;
  for (const spec of specs) {
    const end = stdout.indexOf(0x0a, offset);
    const header = stdout.subarray(offset, end).toString("utf8");
    offset = end + 1;
    if (header.endsWith(" missing") || header.endsWith(" ambiguous")) {
      result.set(spec, null);
      continue;
    }
    const size = Number(header.split(" ")[2]);
    result.set(spec, stdout.subarray(offset, offset + size));
    offset += size + 1;
  }
  return result;
}

/** その時点のファイルの一覧。 */
async function listFiles(repo, treeish) {
  const { stdout } = await runGit(repo, ["ls-tree", "-r", "-z", "--name-only", treeish]);
  return stdout.split("\0").filter(Boolean);
}

/** 2 つの時点で違うファイル（`[状態, パス]`。状態は A・D・M）。 */
async function changedFiles(repo, from, to) {
  const { stdout } = await runGit(repo, [
    "diff-tree",
    "-r",
    "-z",
    "--no-renames",
    "--name-status",
    from,
    to,
  ]);
  const parts = stdout.split("\0").filter(Boolean);
  /** @type {[string, string][]} */
  const result = [];
  for (let i = 0; i + 1 < parts.length; i += 2) result.push([parts[i][0], parts[i + 1]]);
  return result;
}

/**
 * その時点の Markdown を一時フォルダーへ書き出す（ワークスペースとして読むため）。
 * 画像・添付は書き出さない。
 * @returns {Promise<{ dir: string, cleanup: () => Promise<void> }>}
 */
async function extractMarkdown(repo, treeish) {
  const files = (await listFiles(repo, treeish)).filter((rel) => rel.toLowerCase().endsWith(".md"));
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "task-manage-history-"));
  const index = path.join(dir, ".tm-index");
  try {
    // 書き出しは git に任せる（数千のファイルを 1 つずつ書くより速い）。記録の索引は使わない。
    await runGit(repo, ["read-tree", `--index-output=${index}`, treeish]);
    await runGit(
      { gitDir: repo.gitDir, workTree: dir },
      ["checkout-index", "-f", "-z", "--stdin"],
      {
        input: files.map((rel) => `${rel}\0`).join(""),
        env: { GIT_INDEX_FILE: index },
      }
    );
  } finally {
    await fs.promises.rm(index, { force: true });
  }
  return { dir, cleanup: () => fs.promises.rm(dir, { recursive: true, force: true }) };
}

// ── ノードとして比べる ──────────────────────────────────────────────────

const isMarkdown = (rel) => rel.toLowerCase().endsWith(".md");
/** フォルダーを持つノードのファイル（メモは、フォルダーの中の別の .md）。 */
const FOLDER_FILES = new Set(["_index.md", "_project.md", "_workspace.md"]);

/** ファイルが属するノードのフォルダー（`…/<node>/assets/x` なら `…/<node>`）。 */
function ownerDirOf(rel) {
  const parts = rel.split("/");
  const at = parts.findIndex(
    (part, index) => index > 0 && (part === "assets" || part === "attachments")
  );
  return parts.slice(0, at > 0 ? at : parts.length - 1).join("/");
}

const NODE_FIELDS = ["name", "status", "startDate", "dueDate", "today", "archived", "format"];

/** ノードの中身から、比べる欄を取り出す。 */
function comparable(node) {
  return {
    ...Object.fromEntries(NODE_FIELDS.map((key) => [key, node[key] ?? null])),
    tags: [...(node.tags ?? [])].sort().join("\n"),
    parents: (node.parents ?? [])
      .map((p) => `${p.id}:${p.order ?? ""}:${p.archived ? 1 : 0}`)
      .join("\n"),
    attachments: (node.attachments ?? []).map((a) => a.relativePath).join("\n"),
    body: typeof node.body === "string" ? node.body : JSON.stringify(node.body ?? ""),
  };
}

/** 変わった欄の名前。 */
function changedFields(before, after) {
  const a = comparable(before);
  const b = comparable(after);
  return Object.keys(a).filter((key) => a[key] !== b[key]);
}

/**
 * 2 つの時点を、ノードごとに比べる。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {string} from
 * @param {string} to
 * @param {{ withNodes?: boolean, changes?: [string, string][] }} [options]
 *   changes: 変わったファイルが分かっていれば渡す（git に聞き直さない）
 * @returns {Promise<{ nodes: any[], files: any[], counts: Record<string, number> }>}
 */
async function diffNodes(repo, from, to, { withNodes = false, changes } = {}) {
  const [diff] = await diffNodesMany(
    repo,
    [{ from, to, changes: changes ?? (await changedFiles(repo, from, to)) }],
    { withNodes }
  );
  return diff;
}

/**
 * いくつもの記録の diffNodes を、中身を 1 回で読んで作る（`changes` は log でもらったもの）。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {{ from: string, to: string, changes: [string, string][] }[]} items
 * @param {{ withNodes?: boolean }} [options]
 */
async function diffNodesMany(repo, items, { withNodes = false } = {}) {
  const specs = [];
  for (const { from, to, changes } of items)
    for (const [status, rel] of changes) {
      if (!isMarkdown(rel)) continue;
      if (status !== "A") specs.push(`${from}:${rel}`);
      if (status !== "D") specs.push(`${to}:${rel}`);
    }
  const blobs = await readBlobs(repo, [...new Set(specs)]);
  return items.map(({ from, to, changes }) => buildDiff(changes, blobs, from, to, withNodes));
}

/** 変わったファイルと読んだ中身から、ノードごとの変化を作る。 */
function buildDiff(changes, blobs, from, to, withNodes) {
  const md = changes.filter(([, rel]) => isMarkdown(rel));
  /** @type {Map<string, { before?: any, after?: any, beforeRel?: string, afterRel?: string }>} */
  const byId = new Map();
  /** フォルダー → ノードの id（画像・添付の持ち主）。 */
  const ownerOf = new Map();
  /** ノードとして読めた Markdown。 */
  const nodeRels = new Set();
  const parse = (data) => {
    try {
      return data ? parseNodeFile(data.toString("utf8"))?.node : null;
    } catch {
      return null;
    }
  };
  for (const [status, rel] of md) {
    const before = status !== "A" ? parse(blobs.get(`${from}:${rel}`)) : null;
    const after = status !== "D" ? parse(blobs.get(`${to}:${rel}`)) : null;
    for (const [node, side] of [
      [before, "before"],
      [after, "after"],
    ]) {
      if (!node) continue;
      const entry = byId.get(node.id) ?? {};
      entry[side] = node;
      entry[`${side}Rel`] = rel;
      nodeRels.add(rel);
      byId.set(node.id, entry);
      if (FOLDER_FILES.has(rel.split("/").at(-1)))
        ownerOf.set(rel.split("/").slice(0, -1).join("/"), node.id);
    }
  }
  /** @type {Map<string, any>} */
  const nodes = new Map();
  for (const [id, entry] of byId) {
    const change = !entry.before ? "added" : !entry.after ? "removed" : "changed";
    const fields = change === "changed" ? changedFields(entry.before, entry.after) : [];
    nodes.set(id, {
      id,
      name: (entry.after ?? entry.before)?.name ?? "",
      change,
      fields,
      files: [],
      ...(change === "changed" && entry.beforeRel !== entry.afterRel
        ? { moved: { from: entry.beforeRel, to: entry.afterRel } }
        : {}),
      ...(withNodes ? { before: entry.before ?? null, after: entry.after ?? null } : {}),
    });
  }
  const files = [];
  const statusName = { A: "added", D: "removed", M: "changed" };
  for (const [status, rel] of changes) {
    if (nodeRels.has(rel)) continue;
    const change = statusName[status] ?? "changed";
    const owner = ownerOf.get(ownerDirOf(rel)) ?? ownerFromPath(rel);
    if (owner && !isMarkdown(rel)) {
      if (!nodes.has(owner))
        nodes.set(owner, { id: owner, name: "", change: "changed", fields: [], files: [] });
      nodes.get(owner).files.push({ path: rel, change });
    } else files.push({ path: rel, change });
  }
  const list = [...nodes.values()].filter(
    (entry) =>
      entry.change !== "changed" || entry.fields.length || entry.files.length || entry.moved
  );
  list.sort((a, b) =>
    a.change === b.change ? a.name.localeCompare(b.name) : a.change < b.change ? -1 : 1
  );
  return {
    nodes: list,
    files,
    counts: {
      added: list.filter((entry) => entry.change === "added").length,
      removed: list.filter((entry) => entry.change === "removed").length,
      changed: list.filter((entry) => entry.change === "changed").length,
      files: files.length,
    },
  };
}

/** 画像・添付のパスから、持ち主のノードの id（フォルダー名）を推し量る。 */
function ownerFromPath(rel) {
  const dir = ownerDirOf(rel);
  if (dir === rel.split("/").slice(0, -1).join("/")) return null;
  return dir.split("/").at(-1) || null;
}

const ID_PATTERN = /^[A-Za-z0-9_.-]{1,120}$/;

/**
 * その時点で、ノードの Markdown があるパス（frontmatter の id で探す）。
 * @returns {Promise<string[]>}
 */
async function nodeFilesAt(repo, treeish, id) {
  if (!ID_PATTERN.test(id))
    throw new HistoryError("USAGE", `ノードの id が正しくありません: ${id}`);
  const escaped = id.replace(/[.]/g, "\\.");
  const { stdout, exitCode } = await runGit(
    repo,
    [
      "grep",
      "-l",
      "-z",
      "-E",
      "-e",
      `^id:[[:space:]]*["']?${escaped}["']?[[:space:]]*$`,
      treeish,
      "--",
      ":(top,glob)**/*.md",
    ],
    { allowExit: [1] }
  );
  if (exitCode === 1) return [];
  return stdout
    .split("\0")
    .filter(Boolean)
    .map((item) => (item.startsWith(`${treeish}:`) ? item.slice(treeish.length + 1) : item));
}

/**
 * ノードのファイル（Markdown・画像・添付）を指すパス指定。挙げた時点のどれかで
 * そのノードのものだったパスをすべて含む（移したあとも当たる）。
 * @param {{ gitDir: string }} repo
 * @param {string[]} treeishes
 * @param {string} id
 */
async function nodePathspecs(repo, treeishes, id) {
  const specs = new Set();
  for (const treeish of treeishes) {
    for (const rel of await nodeFilesAt(repo, treeish, id)) {
      specs.add(`:(top,literal)${rel}`);
      const parts = rel.split("/");
      if (FOLDER_FILES.has(parts.at(-1)) && parts.length > 1) {
        const dir = parts.slice(0, -1).join("/");
        specs.add(`:(top,literal)${dir}/assets`);
        specs.add(`:(top,literal)${dir}/attachments`);
      }
    }
  }
  return [...specs];
}

/**
 * その時点の、あるノードのファイル（Markdown・画像・添付）。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {string} treeish
 * @param {string} id
 * @param {{ files?: boolean }} [options] files: false なら画像・添付を調べない（files は空）
 * @returns {Promise<{ rel: string, node: any, files: { path: string, size: number }[] } | null>}
 */
async function nodeAt(repo, treeish, id, { files = true } = {}) {
  const candidates = await nodeFilesAt(repo, treeish, id);
  if (!candidates.length) return null;
  const blobs = await readBlobs(
    repo,
    candidates.map((rel) => `${treeish}:${rel}`)
  );
  for (const rel of candidates) {
    const data = blobs.get(`${treeish}:${rel}`);
    let parsed = null;
    try {
      parsed = data ? parseNodeFile(data.toString("utf8")) : null;
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.node.id !== id) continue;
    // 本文だけ要るときは、画像・添付の一覧と大きさを調べない（git を 2 回減らす）。
    if (!files) return { rel, node: parsed.node, files: [] };
    const parts = rel.split("/");
    const own = [rel];
    if (FOLDER_FILES.has(parts.at(-1)) && parts.length > 1) {
      const dir = parts.slice(0, -1).join("/");
      const { stdout } = await runGit(repo, [
        "ls-tree",
        "-r",
        "-z",
        "--name-only",
        treeish,
        "--",
        `:(top,literal)${dir}/assets`,
        `:(top,literal)${dir}/attachments`,
      ]);
      own.push(...stdout.split("\0").filter(Boolean));
    }
    const sizes = await fileSizes(repo, treeish, own);
    return {
      rel,
      node: parsed.node,
      files: own.map((item) => ({ path: item, size: sizes.get(item) ?? 0 })),
    };
  }
  return null;
}

async function fileSizes(repo, treeish, rels) {
  /** @type {Map<string, number>} */
  const sizes = new Map();
  if (!rels.length) return sizes;
  const { stdout } = await runGit(repo, ["cat-file", "--batch-check"], {
    input: rels.map((rel) => `${treeish}:${rel}\n`).join(""),
  });
  stdout
    .split("\n")
    .filter(Boolean)
    .forEach((line, index) => {
      const size = Number(line.split(" ")[2]);
      if (Number.isFinite(size)) sizes.set(rels[index], size);
    });
  return sizes;
}

/**
 * その時点のファイルを、ワークスペースの外へ書き出す。
 */
async function exportFiles(repo, treeish, rels, fromDir, toDir) {
  const blobs = await readBlobs(
    repo,
    rels.map((rel) => `${treeish}:${rel}`)
  );
  const written = [];
  for (const rel of rels) {
    const data = blobs.get(`${treeish}:${rel}`);
    if (!data) continue;
    const relInDir = fromDir ? rel.slice(fromDir.length + 1) : rel;
    const out = path.join(toDir, ...relInDir.split("/"));
    await fs.promises.mkdir(path.dirname(out), { recursive: true });
    await fs.promises.writeFile(out, data);
    written.push(out);
  }
  return written;
}

/**
 * その時点にあって、いまは無いファイルだけを書き戻す（あるものは上書きしない）。
 * 戻したノードの画像・添付のため。
 */
async function restoreMissingFiles(repo, treeish, pairs) {
  const missing = pairs.filter(([, target]) => !fs.existsSync(target));
  const blobs = await readBlobs(
    repo,
    missing.map(([rel]) => `${treeish}:${rel}`)
  );
  let written = 0;
  for (const [rel, target] of missing) {
    const data = blobs.get(`${treeish}:${rel}`);
    if (!data) continue;
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, data);
    written += 1;
  }
  return written;
}

/**
 * その時点の中を探す。
 * @returns {Promise<{ path: string, line: number, text: string }[]>}
 */
async function grep(
  repo,
  treeish,
  pattern,
  { fixed = false, ignoreCase = false, extended = false, word = false } = {}
) {
  const args = ["grep", "-n", "-z", "--no-color", "-I"];
  if (fixed) args.push("-F");
  else if (extended) args.push("-E");
  if (ignoreCase) args.push("-i");
  if (word) args.push("-w");
  args.push("-e", pattern, treeish, "--", ":(top,glob)**/*.md");
  const { stdout, exitCode } = await runGit(repo, args, { allowExit: [1] });
  if (exitCode === 1) return [];
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const parts = line.split("\0");
      const file = parts[0].startsWith(`${treeish}:`)
        ? parts[0].slice(treeish.length + 1)
        : parts[0];
      let lineNo;
      let text;
      if (parts.length >= 3) [lineNo, text] = [parts[1], parts.slice(2).join("\0")];
      else {
        const at = parts[1].indexOf(":");
        [lineNo, text] = [parts[1].slice(0, at), parts[1].slice(at + 1)];
      }
      return { path: file, line: Number(lineNo), text };
    });
}

/**
 * 本文の差分（git と同じ形の文字）。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {string} from
 * @param {string} to
 * @param {{ paths?: string[], context?: number, wordDiff?: boolean, stat?: boolean,
 *   nameStatus?: boolean }} [options]
 */
async function patchText(
  repo,
  from,
  to,
  { paths = [], context, wordDiff = false, stat = false, nameStatus = false } = {}
) {
  const args = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
  if (stat) args.push("--stat=200");
  else if (nameStatus) args.push("--name-status");
  else {
    if (Number.isInteger(context)) args.push(`-U${context}`);
    if (wordDiff) args.push("--word-diff=plain");
  }
  args.push(from, to, "--", ...paths);
  return (await runGit(repo, args)).stdout;
}

/** 記録の 1 つ前（無ければ null）。 */
async function parentOf(repo, commit) {
  const { stdout, exitCode } = await runGit(
    repo,
    ["rev-parse", "--verify", "--quiet", `${commit}^1`],
    { allowExit: [1, 128] }
  );
  return exitCode === 0 ? stdout.trim() : null;
}

/** 空いているときに記録を詰める（容量を減らす）。 */
async function compact(repo) {
  // 記録を待っている姿（まだどの記録からも指されていない tree）を消さないよう、
  // 指されていないものは git の既定どおり 2 週間は残す。
  await runGit(repo, ["gc", "--quiet"]);
}

module.exports = {
  setWarningHandler,
  BRANCH,
  HistoryError,
  GitError,
  openRepo,
  headCommit,
  headInfo,
  treeOf,
  worktreeTree,
  snapshotTree,
  snapshotFiles,
  isMarkdown,
  snapshotText,
  readAssets,
  adoptAssets,
  overlayTree,
  lateAssetsOf,
  readLate,
  writeLate,
  readByOther,
  LATE_START,
  commitTree,
  commitAll,
  addNote,
  readNote,
  readPending,
  writePending,
  hasObject,
  resolveRev,
  log,
  parentsAround,
  parentsAroundMany,
  listTags,
  addTag,
  removeTag,
  readBlobs,
  listFiles,
  changedFiles,
  extractMarkdown,
  diffNodes,
  diffNodesMany,
  changedFields,
  nodePathspecs,
  nodeFilesAt,
  FOLDER_FILES,
  nodeAt,
  exportFiles,
  restoreMissingFiles,
  grep,
  patchText,
  parentOf,
  compact,
  ownerDirOf,
};
