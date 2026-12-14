const log = require("electron-log/main");
const { serveEndpoint } = require("../core/cli-endpoint");

/** CLI から受け取るコマンドの種類（CLI の書く操作が作るものだけ）。 */
const CLI_COMMAND_TYPES = new Set([
  "create-node",
  "update-node",
  "move",
  "link",
  "detach",
  "archive-edge",
]);

/**
 * CLI がノードを消せるのは統合（tm merge）の元だけ。消すコマンドに行き先（mergedInto）が
 * あり、同じまとまりで行き先の本文を書き換えていること（元の本文を行き先に移している）。
 */
function mergedDelete(item, commands) {
  return (
    item?.type === "delete-node" &&
    typeof item.mergedInto === "string" &&
    item.mergedInto !== item.nodeId &&
    commands.some(
      (other) =>
        other?.type === "update-node" &&
        other.nodeId === item.mergedInto &&
        typeof other.changes?.body === "string"
    )
  );
}

/** CLI から届いたコマンドの形を確かめる（中身の正しさはエンジンが確かめる）。 */
function assertCliCommand(command) {
  if (
    command?.type !== "batch" ||
    !Array.isArray(command.commands) ||
    command.commands.length === 0 ||
    command.commands.some(
      (item) => !CLI_COMMAND_TYPES.has(item?.type) && !mergedDelete(item, command.commands)
    )
  )
    throw Object.assign(new Error("CLI から受け取れない操作です"), { code: "USAGE" });
}

const text = (value) => (typeof value === "string" ? value : undefined);

/**
 * 起動中のアプリが、CLI の書く操作を受け取る（`core/cli-endpoint.js`）。
 *
 * 受け取った操作は、画面からの操作と同じアプリケーション層（認可・順番待ちの列・
 * 履歴）を通す。結果は画面にも差分で送り、画面は「（誰）が整理しました」の通知と
 * 「元に戻す」を出す。
 *
 * @param {object} deps
 * @param {string} deps.dataDirectory 設定の置き場所（CLI が通り道を見つける場所）
 * @param {{ execute: (request: any) => Promise<any>, history: (request: any) => Promise<any>,
 *   syncHistory: (request: any) => Promise<any>, revision: (request: any) => Promise<any> }} deps.application
 */
async function startCliBridge({ dataDirectory, application }) {
  try {
    return await serveEndpoint({
      dataDirectory,
      onError: (error) => log.warn("CLI bridge error:", error.message),
      handle: async (request) => {
        if (request?.type === "ping") return { pid: process.pid };
        if (request?.type === "history") {
          if (typeof request.workspacePath !== "string")
            throw Object.assign(new Error("ワークスペースがありません"), { code: "USAGE" });
          // 戻せるのは CLI の操作の段だけ（人の操作は戻さない）。確かめはアプリの列の中で行う。
          const seq = Number(request.expectSeq);
          const result = await application.history({
            workspacePath: request.workspacePath,
            direction: request.direction,
            guard: { cliOnly: true, ...(Number.isFinite(seq) ? { expectSeq: seq } : {}) },
            source: { actor: text(request.source?.actor), reason: text(request.source?.reason) },
          });
          return {
            changed: result.changed,
            revision: result.delta?.revision ?? null,
            step: result.step ?? null,
            ...(result.recorded ? { recorded: result.recorded } : {}),
          };
        }
        if (request?.type === "git") {
          if (typeof request.workspacePath !== "string")
            throw Object.assign(new Error("ワークスペースがありません"), { code: "USAGE" });
          if (request.action === "sync")
            return application.syncHistory({
              workspacePath: request.workspacePath,
              cut: request.cut === true,
              subject: text(request.subject),
              body: text(request.body),
              plan: text(request.plan),
            });
          if (request.action !== "restore" && request.action !== "revert")
            throw Object.assign(new Error("知らない依頼です"), { code: "USAGE" });
          if (typeof request.rev !== "string")
            throw Object.assign(new Error("時点がありません"), { code: "USAGE" });
          const nodes = Array.isArray(request.nodes)
            ? request.nodes.filter((item) => typeof item === "string")
            : [];
          const source = {
            actor: text(request.source?.actor),
            reason: text(request.source?.reason),
          };
          const result = await application.revision({
            workspacePath: request.workspacePath,
            action: request.action,
            rev: request.rev,
            nodes,
            ...(typeof request.under === "string" ? { under: request.under } : {}),
            dryRun: request.dryRun === true,
            source,
          });
          if (result.changed && !request.dryRun)
            log.info(
              `CLI ${request.action} ${String(result.commit).slice(0, 7)} (${result.changes.length} node(s))`
            );
          return result;
        }
        if (request?.type !== "apply")
          throw Object.assign(new Error("知らない依頼です"), { code: "USAGE" });
        if (typeof request.workspacePath !== "string")
          throw Object.assign(new Error("ワークスペースがありません"), { code: "USAGE" });
        assertCliCommand(request.command);
        const files = Array.isArray(request.source?.files)
          ? request.source.files.filter((file) => typeof file === "string").slice(0, 1000)
          : [];
        const source = {
          actor: text(request.source?.actor),
          reason: text(request.source?.reason),
          ...(files.length ? { files } : {}),
        };
        const result = await application.execute({
          workspacePath: request.workspacePath,
          command: request.command,
          origin: "cli",
          source,
        });
        log.info(
          `CLI applied ${request.command.commands.length} command(s)` +
            (source.actor ? ` by ${source.actor.slice(0, 40)}` : "")
        );
        return {
          revision: result.delta?.revision ?? null,
          selectedNodeIds: result.selectedNodeIds,
          ...(result.recorded ? { recorded: result.recorded } : {}),
        };
      },
    });
  } catch (error) {
    // 開けなくてもアプリは使える（CLI は、アプリが起動していないものとして扱えない
    // ので、書く操作は断られる）。
    log.warn("Could not start the CLI bridge:", error.message);
    return null;
  }
}

module.exports = { startCliBridge, assertCliCommand };
