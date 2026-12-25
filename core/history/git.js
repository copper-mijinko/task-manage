/**
 * 内部の git を呼ぶ（変更の記録。`docs/history.md`）。
 *
 * - 配布版（Windows）は同梱の MinGit（`resources/mingit/cmd/git.exe`）を絶対パスで呼ぶ。
 *   PATH は使わず、変えない（利用者の git と取り違えない）
 * - それ以外は PATH の git を呼ぶ（開発中・Linux）
 * - シェルを通さず、引数は配列で渡す。利用者の git の設定（システム・利用者全体）は
 *   読まない。呼び出し元の `GIT_*` の環境変数は引き継がない
 */
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

/** これより長くかかった git はログに書く（ミリ秒）。 */
const SLOW_MS = 5000;
/** 遅い git の知らせ先（アプリはログに書く）。 */
let slowHandler = (/** @type {string} */ _message) => {};
function setSlowHandler(handler) {
  slowHandler = typeof handler === "function" ? handler : () => {};
}

class GitError extends Error {
  constructor(message, { code = "ERROR", stderr = "", exitCode = null } = {}) {
    super(message);
    this.code = code;
    this.stderr = stderr;
    this.exitCode = exitCode;
  }
}

/** 同梱の MinGit の置き場所（配布版）。無ければ null。 */
function bundledMinGit() {
  // `tm.cmd` は Electron を Node として動かす。そのとき resourcesPath が無くても、asar の隣を見る。
  const [beforeAsar, inAsar] = __dirname.split(`${path.sep}app.asar${path.sep}`);
  const resources =
    /** @type {any} */ (process).resourcesPath ?? (inAsar === undefined ? null : beforeAsar);
  if (typeof resources !== "string") return null;
  const root = path.join(resources, "mingit");
  return fs.existsSync(root) ? root : null;
}

/**
 * git の実行ファイル。Windows の同梱版は `cmd\git.exe`（中でもう 1 つ git.exe を起動する
 * 入り口）を通さず、`mingw64\bin\git.exe` を直接呼ぶ（起動 1 回が重いので、プロセスを半分にする）。
 */
function resolveGitBinary() {
  if (process.env.TASK_MANAGE_GIT) return process.env.TASK_MANAGE_GIT;
  const root = bundledMinGit();
  if (root) {
    const candidates =
      process.platform === "win32"
        ? [path.join(root, "mingw64", "bin", "git.exe"), path.join(root, "cmd", "git.exe")]
        : [path.join(root, "cmd", "git")];
    for (const exe of candidates) if (fs.existsSync(exe)) return exe;
  }
  return "git";
}

/**
 * 同梱の git を直接呼ぶときに PATH の先頭に足すフォルダー（`cmd\git.exe` が足すのと同じ）。
 * @param {string} binary
 */
function bundledPath(binary) {
  const root = bundledMinGit();
  if (!root || !binary.startsWith(path.join(root, "mingw64"))) return null;
  return [path.join(root, "mingw64", "bin"), path.join(root, "usr", "bin")].join(path.delimiter);
}

/**
 * どの呼び出しにも付ける設定。利用者の設定（改行の変換・署名・フック・ファイル監視・
 * 外部 diff・ページャーなど）に左右されないようにする。
 * @param {string} gitDir
 */
function baseArgs(gitDir) {
  const pairs = [
    ["core.quotepath", "false"],
    ["core.autocrlf", "false"],
    ["core.safecrlf", "false"],
    ["core.filemode", "false"],
    ["core.symlinks", "false"],
    ["core.longpaths", "true"],
    ["core.fsmonitor", "false"],
    // ファイルの日時・大きさをフォルダーごとにまとめて、並べて調べる（fscache は Windows の
    // git だけの設定。システムの設定を読まないので、ここで付ける）。
    ["core.fscache", "true"],
    ["core.preloadIndex", "true"],
    ["core.untrackedCache", "false"],
    ["core.hooksPath", path.join(gitDir, "tm-no-hooks")],
    ["core.pager", "cat"],
    ["commit.gpgSign", "false"],
    ["tag.gpgSign", "false"],
    ["gc.auto", "0"],
    ["diff.external", ""],
    ["safe.directory", "*"],
    ["init.defaultBranch", "main"],
    ["i18n.logOutputEncoding", "UTF-8"],
    ["i18n.commitEncoding", "UTF-8"],
  ];
  return pairs.flatMap(([key, value]) => ["-c", `${key}=${value}`]);
}

/** 呼び出し元の git の環境変数を外し、この記録のための値を入れる。 */
function cleanEnv(gitDir, workTree, extra = {}) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.toUpperCase().startsWith("GIT_") && value !== undefined) env[key] = value;
  return {
    ...env,
    GIT_DIR: gitDir,
    ...(workTree ? { GIT_WORK_TREE: workTree } : {}),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(gitDir, "tm-empty-config"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_ADVICE: "0",
    LC_ALL: "C",
    ...extra,
  };
}

/** 同梱の git を直接呼ぶなら、PATH の先頭にその置き場所を足す。 */
function withBundledPath(env, binary) {
  const prefix = bundledPath(binary);
  if (!prefix) return env;
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  return { ...env, [key]: env[key] ? `${prefix}${path.delimiter}${env[key]}` : prefix };
}

/**
 * git を実行する。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {string[]} args
 * @param {{ input?: string | Buffer, env?: Record<string, string>, allowExit?: number[],
 *   encoding?: "utf8" | "buffer", signal?: AbortSignal }} [options] signal: 途中で止める
 * @returns {Promise<{ stdout: any, stderr: string, exitCode: number }>}
 */
function runGit(repo, args, { input, env = {}, allowExit = [], encoding = "utf8", signal } = {}) {
  const binary = resolveGitBinary();
  const started = Date.now();
  const label = `git ${args
    .filter((arg) => !arg.startsWith("-"))
    .slice(0, 2)
    .join(" ")}`;
  // 返ってこない git も分かるよう、遅ければ途中でも書く（打ち切りはしない。戻すなど長い処理がある）。
  const waiting = setInterval(() => {
    slowHandler(
      `${label} が ${Math.round((Date.now() - started) / 1000)} 秒たっても終わりません（${repo.gitDir}）`
    );
  }, 60_000);
  waiting.unref?.();
  const done = () => {
    clearInterval(waiting);
    const ms = Date.now() - started;
    if (ms >= SLOW_MS)
      slowHandler(`${label} に ${(ms / 1000).toFixed(1)} 秒かかりました（${repo.gitDir}）`);
  };
  return new Promise((resolve, reject) => {
    const child = execFile(
      binary,
      [...baseArgs(repo.gitDir), ...args],
      {
        cwd: repo.workTree ?? repo.gitDir,
        env: withBundledPath(cleanEnv(repo.gitDir, repo.workTree, env), binary),
        encoding: "buffer",
        maxBuffer: 512 * 1024 * 1024,
        windowsHide: true,
        signal,
      },
      (error, stdout, stderr) => {
        done();
        const exitCode = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        const errText = Buffer.from(stderr ?? "").toString("utf8");
        if (error && !allowExit.includes(exitCode)) {
          if (/** @type {any} */ (error).code === "ENOENT")
            return reject(
              new GitError(`git が見つかりません（${binary}）`, { code: "GIT_MISSING" })
            );
          return reject(
            new GitError(`git ${args[0]} に失敗しました: ${errText.trim() || error.message}`, {
              stderr: errText,
              exitCode,
            })
          );
        }
        const out = Buffer.from(stdout ?? "");
        resolve({
          stdout: encoding === "buffer" ? out : out.toString("utf8"),
          stderr: errText,
          exitCode,
        });
      }
    );
    // 止めた・先に終わった git に書いても、失敗は上の結果で伝わる。
    child.stdin?.on("error", () => {});
    if (input !== undefined) child.stdin?.end(input);
    else child.stdin?.end();
  });
}

module.exports = {
  GitError,
  resolveGitBinary,
  bundledPath,
  withBundledPath,
  runGit,
  baseArgs,
  cleanEnv,
  setSlowHandler,
  SLOW_MS,
};
