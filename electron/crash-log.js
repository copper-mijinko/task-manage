/**
 * 落ちた・固まった・画面でエラーが出た、をログ（electron-log の main.log）に残す。
 * 利用者の手元で起きたことを、あとからログで追えるようにする。
 */
const { app } = require("electron");
const log = require("electron-log/main");

/** 同じ画面のエラーを書き続けない（1 つの画面で、この数まで）。 */
const RENDERER_ERRORS_PER_PAGE = 50;

function describe(error) {
  if (error instanceof Error) return error.stack || `${error.name}: ${error.message}`;
  return String(error);
}

/** 画面（webContents）ごとに、異常終了・応答なし・エラーを書く。 */
function watchContents(contents) {
  let written = 0;
  contents.on("console-message", (event) => {
    const details = /** @type {any} */ (event);
    if (details.level !== "error" || written >= RENDERER_ERRORS_PER_PAGE) return;
    written += 1;
    const where = details.sourceId ? ` (${details.sourceId}:${details.lineNumber})` : "";
    log.error(`画面のエラー: ${details.message}${where}`);
  });
  contents.on("did-navigate", () => {
    written = 0;
  });
  contents.on("render-process-gone", (_event, details) => {
    log.error(`画面のプロセスが終了しました: ${details.reason}（終了コード ${details.exitCode}）`);
  });
  contents.on("unresponsive", () => log.warn("画面が応答しません"));
  contents.on("responsive", () => log.info("画面が応答するようになりました"));
  contents.on("preload-error", (_event, preloadPath, error) => {
    log.error(`preload を読めませんでした: ${preloadPath}: ${describe(error)}`);
  });
}

/** アプリ全体の見張りを始める（一度だけ呼ぶ）。 */
function startCrashLog() {
  // monitor は書くだけで、既定の動き（エラーの画面を出す）は変えない。
  process.on("uncaughtExceptionMonitor", (error) => {
    log.error(`捕まえていない例外: ${describe(error)}`);
  });
  process.on("unhandledRejection", (reason) => {
    log.error(`捕まえていない Promise の失敗: ${describe(reason)}`);
  });
  app.on("web-contents-created", (_event, contents) => watchContents(contents));
  app.on("child-process-gone", (_event, details) => {
    if (details.reason === "clean-exit") return;
    log.error(
      `子プロセスが終了しました: ${details.type}（${details.reason}、終了コード ${details.exitCode}）`
    );
  });
}

module.exports = { startCrashLog, watchContents, describe };
