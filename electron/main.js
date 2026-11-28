/**
 * アプリの入口。`--cli` が付いていれば、ウィンドウを作らずに CLI（`cli/tm.js`）を実行して
 * 終わる。配布版では `task-manage.exe --cli <command> ...`（Windows は同梱の `tm.cmd`）。
 *
 * CLI はアプリと同じ実行ファイルで動く（Node を別に入れなくてよい）。アプリが起動中でも
 * 動く（読むだけのコマンドは、アプリと同じファイルを読むだけ）。
 */
const cliIndex = process.argv.indexOf("--cli");
if (cliIndex === -1) {
  require("./index");
} else {
  const { app } = require("electron");
  const { run } = require("../cli/tm");
  run(process.argv.slice(cliIndex + 1), {
    isPackaged: app.isPackaged,
    execPath: process.execPath,
  }).then(
    // 出力を書き切ってから終える（パイプ先に途中までしか届かないことがある）。
    (code) => process.stdout.write("", () => process.stderr.write("", () => app.exit(code))),
    () => app.exit(1)
  );
}
