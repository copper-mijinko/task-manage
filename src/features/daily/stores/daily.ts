import { writable } from "svelte/store";
import { closeSearchView, search_view } from "@features/search/stores/search";

/**
 * 「日ごと」の一覧を、一覧のペインに出しているか。「探す」と同じく、ツリーは残したまま
 * 上に重ねる（閉じたら選択とスクロールのまま戻る）。「探す」とは同時に開かない。
 */
export const daily_view = writable<{ open: boolean }>({ open: false });

export function openDailyView() {
  closeSearchView();
  daily_view.set({ open: true });
}

export function closeDailyView() {
  daily_view.set({ open: false });
}

export function toggleDailyView() {
  let open = false;
  daily_view.update((state) => {
    open = !state.open;
    return { open };
  });
  if (open) closeSearchView();
}

// 「探す」を開いたら、こちらは閉じる（同じペインに重ねるため）。
search_view.subscribe((state) => {
  if (state.open) daily_view.set({ open: false });
});
