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

class GitError extends Error {
  constructor(message, { code = "ERROR", stderr = "", exitCode = null } = {}) {
    super(message);
    this.code = code;
    this.stderr = stderr;
    this.exitCode = exitCode;
  }
}

/** git の実行ファイル。 */
function resolveGitBinary() {
  if (process.env.TASK_MANAGE_GIT) return process.env.TASK_MANAGE_GIT;
  const resources = /** @type {any} */ (process).resourcesPath;
  if (typeof resources === "string") {
    const exe = path.join(
      resources,
      "mingit",
      "cmd",
      process.platform === "win32" ? "git.exe" : "git"
    );
    if (fs.existsSync(exe)) return exe;
  }
  return "git";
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

/**
 * git を実行する。
 * @param {{ gitDir: string, workTree?: string }} repo
 * @param {string[]} args
 * @param {{ input?: string | Buffer, env?: Record<string, string>, allowExit?: number[],
 *   encoding?: "utf8" | "buffer" }} [options]
 * @returns {Promise<{ stdout: any, stderr: string, exitCode: number }>}
 */
function runGit(repo, args, { input, env = {}, allowExit = [], encoding = "utf8" } = {}) {
  const binary = resolveGitBinary();
  return new Promise((resolve, reject) => {
    const child = execFile(
      binary,
      [...baseArgs(repo.gitDir), ...args],
      {
        cwd: repo.workTree ?? repo.gitDir,
        env: cleanEnv(repo.gitDir, repo.workTree, env),
        encoding: "buffer",
        maxBuffer: 512 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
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
    if (input !== undefined) child.stdin?.end(input);
    else child.stdin?.end();
  });
}

module.exports = { GitError, resolveGitBinary, runGit, baseArgs, cleanEnv };
