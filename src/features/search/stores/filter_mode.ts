import { writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";

/**
 * 絞り込んだときの、条件に合わないものの出し方。一覧とマップで別々に、アプリの設定に覚える。
 * - `hide`: 合わないものを出さない（合うものへの道は残す）
 * - `dim`: 何も消さずに、合わないものを薄くする（全体の形を保つ）
 *
 * 既定は一覧が「隠す」（行が減って探しやすい）、マップが「薄くする」（形を保つ）。
 * 切り替えは絞り込みの帯（`ActiveFilterBar`）に出す。
 */
export type FilterMode = "hide" | "dim";

export interface FilterModeStore {
  subscribe: (run: (value: FilterMode) => void) => () => void;
  set(value: FilterMode): void;
  load(): void;
}

export function createFilterModeStore(key: string, initial: FilterMode): FilterModeStore {
  const { subscribe, set } = writable<FilterMode>(initial);
  let loaded = false;
  return {
    subscribe,
    set(value: FilterMode) {
      set(value);
      platform.setMetaData(key, value);
    },
    load() {
      if (loaded) return;
      loaded = true;
      void platform.getMetaData(key).then((value) => {
        if (value === "hide" || value === "dim") set(value);
      });
    },
  };
}

export const list_filter_mode = createFilterModeStore("list.filter_mode", "hide");
export const map_filter_mode = createFilterModeStore("map.filter_mode", "dim");
