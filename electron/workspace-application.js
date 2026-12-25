/** Canonical workspace application contract. Electron IPC is one transport.
 * All callers pass through authorization, initialization, revision checks and
 * the same domain command/persistence engine. No renderer tree is accepted.
 *
 * 操作の結果は、グラフ全体ではなく差分（変わったノードだけ）で返す。画面は
 * 持っているグラフにそれを当てる（`docs/architecture.md` の「差分で伝える」）。
 */
function createWorkspaceApplication({
  authorize,
  initialize,
  repository,
  publish,
  openAsset,
  openFolder,
  revealFile,
}) {
  async function prepare(workspacePath) {
    await authorize(workspacePath);
    return initialize(workspacePath);
  }
  return {
    read: prepare,
    // `requester` は要求元（Electron では webContents）。結果は戻り値で受け取る
    // ので、同じ変更を通知で二重に送らない。
    // `source` は誰が・なぜ（CLI から）。履歴の段に残し、画面への通知にも添える。
    async execute({
      workspacePath,
      command,
      origin = "tree",
      expectedRevision,
      requester,
      source,
    }) {
      await prepare(workspacePath);
      const result = await repository.executeWorkspaceGraphCommand(
        workspacePath,
        command,
        origin,
        expectedRevision,
        source
      );
      // 置いたファイルの一覧（files）は記録のためだけ。画面には送らない。
      const { files: _files, ...shown } = source ?? {};
      publish(
        workspacePath,
        source ? { delta: result.delta, source: { origin, ...shown } } : { delta: result.delta },
        requester
      );
      return {
        selectedNodeIds: result.selectedNodeIds,
        delta: result.delta,
        ...(result.commit ? { recorded: result.commit } : {}),
      };
    },
    // `guard` と `source` は CLI から（CLI の操作の段だけを戻す・誰が戻したかを画面に出す）。
    async history({ workspacePath, direction, expectedRevision, requester, guard, source }) {
      if (direction !== "undo" && direction !== "redo")
        throw new Error("Invalid history direction");
      await prepare(workspacePath);
      const result = await repository[
        direction === "undo" ? "undoWorkspaceGraph" : "redoWorkspaceGraph"
      ](workspacePath, expectedRevision, ...(guard ? [source ? { ...guard, source } : guard] : []));
      if (!result.changed) return { changed: false, delta: null };
      publish(
        workspacePath,
        source
          ? { delta: result.delta, source: { origin: "cli", ...source, history: direction } }
          : { delta: result.delta },
        requester
      );
      return {
        changed: true,
        delta: result.delta,
        ...(result.step ? { step: result.step } : {}),
        ...(result.commit ? { recorded: result.commit } : {}),
      };
    },
    /** ディスクから読み直す（外で書き換えたファイルを取り込む）。全体を返す。 */
    async reload({ workspacePath, requester }) {
      await authorize(workspacePath);
      const graph = await repository.reloadWorkspaceGraph(workspacePath);
      publish(workspacePath, { graph }, requester);
      return graph;
    },
    /**
     * 変更の記録（`core/history/`）を、いまのファイルにそろえる（外の変更・時間切れの待ちを
     * 記録する）。CLI の `tm git` が読む前に呼ぶ。`cut` のとき、記録を待っている変更も
     * いま記録する（tag・tm git commit。`subject` でその見出し）。
     */
    async syncHistory({ workspacePath, cut = false, subject, body, plan }) {
      await prepare(workspacePath);
      const { recorded } = await repository.historyFor(workspacePath, {
        cut,
        subject,
        body,
        plan,
      });
      return { synced: true, ...(recorded ? { recorded } : {}) };
    },
    /**
     * 記録の時点へ戻す（restore）・ある記録を取り消す（revert）。ふつうの操作と同じく
     * 差分を画面へ送り、画面は通知と「元に戻す」を出す。
     */
    async revision({ workspacePath, action, rev, nodes, under, dryRun, requester, source }) {
      if (action !== "restore" && action !== "revert") throw new Error("Invalid revision action");
      await prepare(workspacePath);
      const method = action === "revert" ? "revertWorkspaceRevision" : "restoreWorkspaceRevision";
      const result = await repository[method](
        workspacePath,
        { rev, nodes, scope: under, dryRun },
        source ?? {}
      );
      if (result.changed && result.delta)
        publish(
          workspacePath,
          {
            delta: result.delta,
            source: {
              origin: "cli",
              ...(source ?? {}),
              [action]: {
                commit: result.commit,
                count: result.changes.length,
                ...(result.scope ? { under: result.scope.name } : {}),
              },
            },
          },
          requester
        );
      const { graph: _graph, delta, ...rest } = result;
      return { ...rest, revision: delta?.revision ?? null };
    },
    /** 変更の履歴（画面）。記録ごとに、ノードの何がどう変わったか。 */
    async listHistory({ workspacePath, ...options }) {
      await prepare(workspacePath);
      return repository.listWorkspaceHistory(workspacePath, options);
    },
    /** 履歴の 1 件の、あるノードの本文の行の差分。 */
    async historyBody({ workspacePath, from, to, nodeId }) {
      await prepare(workspacePath);
      return repository.readHistoryBody(workspacePath, { from, to, nodeId });
    },
    /** 履歴の 1 件に印を付ける・外す。 */
    async markHistory({ workspacePath, commit, name, remove }) {
      await prepare(workspacePath);
      return repository.markWorkspaceHistory(workspacePath, { commit, name, remove });
    },
    /**
     * 画面（変更の履歴）から戻す・取り消す。結果の差分は要求元が当てる。ほかの
     * ウィンドウには差分だけ送る（通知は戻した画面だけに出る）。
     */
    async historyRevision({ workspacePath, action, rev, under, dryRun, reason, requester }) {
      if (action !== "restore" && action !== "revert") throw new Error("Invalid revision action");
      await prepare(workspacePath);
      const method = action === "revert" ? "revertWorkspaceRevision" : "restoreWorkspaceRevision";
      const result = await repository[method](
        workspacePath,
        { rev, scope: under, dryRun },
        { origin: "gui", ...(typeof reason === "string" ? { reason } : {}) }
      );
      if (result.changed && result.delta)
        publish(workspacePath, { delta: result.delta }, requester);
      const { graph: _graph, ...rest } = result;
      return rest;
    },
    /** ノードの本文（読み込みでは本文を読まないので、詳細を開くときに読む）。 */
    async readBody({ workspacePath, nodeId }) {
      await prepare(workspacePath);
      return repository.readNodeBody(workspacePath, nodeId);
    },
    /** 全ノードの本文（本文の検索・全メモの形式変換のとき）。 */
    async readAllBodies({ workspacePath }) {
      await prepare(workspacePath);
      return repository.readAllNodeBodies(workspacePath);
    },
    /** 本文に語を含むノード（「探す」・リンク元）。 */
    async searchBodies({ workspacePath, words, read = false }) {
      await prepare(workspacePath);
      if (!Array.isArray(words)) throw new Error("words must be an array");
      return repository.searchNodeBodies(workspacePath, words.map(String), {
        read: Boolean(read),
      });
    },
    async saveAsset({ workspacePath, nodeId, fileName, bytes, kind }) {
      await prepare(workspacePath);
      return repository.saveNodeAsset(workspacePath, nodeId, fileName, bytes, kind);
    },
    async resolveAsset({ workspacePath, nodeId, relativePath }) {
      await prepare(workspacePath);
      return repository.resolveNodeAsset(workspacePath, nodeId, relativePath);
    },
    async openAsset({ workspacePath, nodeId, relativePath, chooseProgram = false }) {
      await prepare(workspacePath);
      const resolved = await repository.resolveNodeAsset(workspacePath, nodeId, relativePath);
      await openAsset(resolved, chooseProgram === true);
    },
    /**
     * ノードの添付のフォルダーを OS のファイルマネージャーで開く。`relativePath` を
     * 渡すと、そのファイルを選んだ状態で開く。どちらもノードのフォルダーの外は開かない。
     */
    async openAssetFolder({ workspacePath, nodeId, relativePath }) {
      await prepare(workspacePath);
      if (relativePath) {
        const resolved = await repository.resolveNodeAsset(workspacePath, nodeId, relativePath);
        await revealFile(resolved);
        return { success: true };
      }
      const dir = await repository.nodeAssetFolder(workspacePath, nodeId, "attachment");
      return openFolder(dir);
    },
  };
}
module.exports = { createWorkspaceApplication };
