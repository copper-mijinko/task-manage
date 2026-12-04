import { writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";

/**
 * 「日ごと」の一覧を、一覧のペインに出しているか。ツリーは残したまま上に重ねる（閉じたら
 * 選択とスクロールのまま戻る）。「探す」はモーダルなので、日ごとを開いたままでも使える。
 */
export const daily_view = writable<{ open: boolean }>({ open: false });

export function openDailyView() {
  daily_view.set({ open: true });
}

export function closeDailyView() {
  daily_view.set({ open: false });
}

export function toggleDailyView() {
  daily_view.update((state) => ({ open: !state.open }));
}

/**
 * 日ごとの一覧のまとめ方。`none` は 1 日の中をそのまま並べる（今日まず何をやるかが上から
 * 読める）、`project` は 1 日の中を最上位の場所（プロジェクト）ごとにまとめる（件数が多い
 * 日や振り返りに）。アプリの設定に覚える。
 */
export type DailyGrouping = "none" | "project";
const GROUPING_KEY = "daily.grouping";

function createGroupingStore() {
  const { subscribe, set } = writable<DailyGrouping>("none");
  let loaded = false;
  return {
    subscribe,
    set(value: DailyGrouping) {
      set(value);
      platform.setMetaData(GROUPING_KEY, value);
    },
    load() {
      if (loaded) return;
      loaded = true;
      void platform.getMetaData(GROUPING_KEY).then((value) => {
        if (value === "none" || value === "project") set(value);
      });
    },
  };
}

export const daily_grouping = createGroupingStore();
