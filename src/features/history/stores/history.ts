import { writable } from "svelte/store";

/**
 * 変更の履歴（段階 20）を開いているか。ヘッダーの「履歴」（Ctrl+H）・ノードの「⋯」・
 * 属性の欄の「すべて見る」から開く。`nodeId` があれば、そのノード（と配下）に絞る。
 */
export interface HistoryViewState {
  open: boolean;
  nodeId: string | null;
}

export const history_view = writable<HistoryViewState>({ open: false, nodeId: null });

export function openHistoryView(nodeId: string | null = null) {
  history_view.set({ open: true, nodeId });
}

export function closeHistoryView() {
  history_view.update((state) => ({ ...state, open: false }));
}

/**
 * 履歴が増えたかもしれない（画面で戻した・CLI や外の変更が届いた）。開いている履歴と
 * 属性の欄の「履歴」は、これが変わったら読み直す。
 */
export const history_epoch = writable(0);

export function bumpHistoryEpoch() {
  history_epoch.update((value) => value + 1);
}
