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
      publish(
        workspacePath,
        source ? { delta: result.delta, source: { origin, ...source } } : { delta: result.delta },
        requester
      );
      return { selectedNodeIds: result.selectedNodeIds, delta: result.delta };
    },
    // `guard` と `source` は CLI から（CLI の操作の段だけを戻す・誰が戻したかを画面に出す）。
    async history({ workspacePath, direction, expectedRevision, requester, guard, source }) {
      if (direction !== "undo" && direction !== "redo")
        throw new Error("Invalid history direction");
      await prepare(workspacePath);
      const result = await repository[
        direction === "undo" ? "undoWorkspaceGraph" : "redoWorkspaceGraph"
      ](workspacePath, expectedRevision, ...(guard ? [guard] : []));
      if (!result.changed) return { changed: false, delta: null };
      publish(
        workspacePath,
        source
          ? { delta: result.delta, source: { origin: "cli", ...source, history: direction } }
          : { delta: result.delta },
        requester
      );
      return { changed: true, delta: result.delta, ...(result.step ? { step: result.step } : {}) };
    },
    /** ディスクから読み直す（外で書き換えたファイルを取り込む）。全体を返す。 */
    async reload({ workspacePath, requester }) {
      await authorize(workspacePath);
      const graph = await repository.reloadWorkspaceGraph(workspacePath);
      publish(workspacePath, { graph }, requester);
      return graph;
    },
    /**
     * スナップショットを取る（`core/store/snapshot.js`）。書き込みの列に並ぶので、
     * 書きかけの変更の途中を写さない。
     */
    async snapshot({ workspacePath, kind = "manual", label, source }) {
      await prepare(workspacePath);
      return repository.snapshotWorkspace(workspacePath, {
        kind,
        label,
        actor: source?.actor,
        reason: source?.reason,
      });
    },
    /**
     * スナップショットの時点へ戻す。戻す前の姿もスナップショットに取る。ファイルが
     * 入れ替わるので、画面には差分ではなく全体を送る。
     */
    async restore({ workspacePath, id, requester, source }) {
      await prepare(workspacePath);
      const result = await repository.restoreWorkspaceSnapshot(workspacePath, id, source ?? {});
      publish(
        workspacePath,
        {
          graph: result.graph,
          source: { origin: "cli", ...(source ?? {}), restore: { id, before: result.before.id } },
        },
        requester
      );
      return result;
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
