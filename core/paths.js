const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * アプリの小さな状態ファイル（`meta.json` など）を置くフォルダーを、Electron なしで
 * 決める。アプリ（`electron/app-paths.js`）と CLI で同じ順に決まるようにする。
 *
 * 1. `TASK_MANAGE_DATA_DIR`（E2E・エージェント検証・利用者の指定）
 * 2. 配布版で、実行ファイルの隣に `data` フォルダーがあればポータブル版としてそこ
 * 3. 配布版は OS の利用者データ領域（Windows は `%APPDATA%\task-manage`）
 * 4. 開発中は `electron/`（git 管理外のファイル）
 *
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {boolean} [options.isPackaged] 配布版か（Electron の `app.isPackaged`）
 * @param {string} [options.execPath] 実行ファイルの場所
 * @param {NodeJS.Platform} [options.platform]
 * @param {string} [options.homedir]
 * @param {string} [options.devDirectory] 開発中に使うフォルダー
 * @returns {{ directory: string, kind: "custom" | "portable" | "user" | "dev" }}
 */
function appDataDirectory(options = {}) {
  const env = options.env ?? process.env;
  if (env.TASK_MANAGE_DATA_DIR) return { directory: env.TASK_MANAGE_DATA_DIR, kind: "custom" };
  if (options.isPackaged) {
    const portable = path.join(path.dirname(options.execPath ?? process.execPath), "data");
    try {
      if (fs.statSync(portable).isDirectory()) return { directory: portable, kind: "portable" };
    } catch {
      // ポータブル版ではない
    }
    return { directory: userDataDirectory(options), kind: "user" };
  }
  return {
    directory: options.devDirectory ?? path.join(__dirname, "..", "electron"),
    kind: "dev",
  };
}

/** Electron の既定の利用者データ領域（`app.getPath("userData")`）と同じ場所。 */
function userDataDirectory(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.homedir ?? os.homedir();
  const name = "task-manage";
  if (platform === "win32")
    return path.join(env.APPDATA ?? path.join(home, "AppData", "Roaming"), name);
  if (platform === "darwin") return path.join(home, "Library", "Application Support", name);
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, ".config"), name);
}

module.exports = { appDataDirectory, userDataDirectory };
