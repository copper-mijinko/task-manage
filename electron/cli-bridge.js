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

/** CLI から届いたコマンドの形を確かめる（中身の正しさはエンジンが確かめる）。 */
function assertCliCommand(command) {
  if (
    command?.type !== "batch" ||
    !Array.isArray(command.commands) ||
    command.commands.length === 0 ||
    command.commands.some((item) => !CLI_COMMAND_TYPES.has(item?.type))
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
 * @param {{ execute: (request: any) => Promise<any>, history: (request: any) => Promise<any> }} deps.application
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
          };
        }
        if (request?.type === "snapshot" || request?.type === "restore") {
          if (typeof request.workspacePath !== "string")
            throw Object.assign(new Error("ワークスペースがありません"), { code: "USAGE" });
          const source = {
            actor: text(request.source?.actor),
            reason: text(request.source?.reason),
          };
          if (request.type === "snapshot") {
            // CLI から取れるのは、手で取るものと、書く操作の前に自動で取るものだけ。
            const kind = request.kind === "auto" ? "auto" : "manual";
            return application.snapshot({
              workspacePath: request.workspacePath,
              kind,
              label: text(request.label),
              source,
            });
          }
          if (typeof request.id !== "string")
            throw Object.assign(new Error("スナップショットがありません"), { code: "USAGE" });
          const result = await application.restore({
            workspacePath: request.workspacePath,
            id: request.id,
            source,
          });
          log.info(`CLI restored snapshot ${request.id}`);
          return {
            revision: result.graph?.revision ?? null,
            before: result.before,
            restored: result.restored,
          };
        }
        if (request?.type !== "apply")
          throw Object.assign(new Error("知らない依頼です"), { code: "USAGE" });
        if (typeof request.workspacePath !== "string")
          throw Object.assign(new Error("ワークスペースがありません"), { code: "USAGE" });
        assertCliCommand(request.command);
        const source = {
          actor: text(request.source?.actor),
          reason: text(request.source?.reason),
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
