import { selected_id, selected_type } from "@stores/ui";
import { workspace_store } from "../stores/workspace";

/**
 * ワークスペースを開き、その全体を選んだ状態で出す。
 *
 * 前のワークスペースの選択（ノードの id）を残すと、サイドバーで何も選ばれていない
 * 状態になり、ワークスペースが 1 つも開いていない状態から開いたときは一覧そのものが
 * 出なかった。全体の id は読み込んでから決まるので、空にしておけば一覧のページが
 * 全体を選ぶ。`path` が無ければ（最後の 1 つを外したとき）はじめの画面に戻す。
 */
export async function openWorkspace(path: string | null): Promise<void> {
  if (path) await workspace_store.setActive(path);
  showOpenedWorkspace(path);
}

/** 開いているワークスペースが変わったあと、その全体を選んだ状態にする。 */
export function showOpenedWorkspace(path: string | null): void {
  selected_type.set(path ? "WorkspaceProject" : undefined);
  selected_id.set(undefined);
}
