import { writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";

/**
 * マップを状態で絞ったときの、一致しない枝の出し方。アプリの設定に覚える。
 * - `hide`（既定）: 子孫に一致が無い枝は出さない（数が減る。大きいワークスペース向け）
 * - `dim`: 何も消さずに、一致しないものを薄くする（全体の形を保つ）
 */
export type MapFilterMode = "hide" | "dim";
const KEY = "map.filter_mode";

function createMapFilterModeStore() {
  const { subscribe, set } = writable<MapFilterMode>("hide");
  let loaded = false;
  return {
    subscribe,
    set(value: MapFilterMode) {
      set(value);
      platform.setMetaData(KEY, value);
    },
    load() {
      if (loaded) return;
      loaded = true;
      void platform.getMetaData(KEY).then((value) => {
        if (value === "hide" || value === "dim") set(value);
      });
    },
  };
}

export const map_filter_mode = createMapFilterModeStore();
