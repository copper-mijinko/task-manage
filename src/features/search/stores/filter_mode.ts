import { writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";

/**
 * 絞り込んだときの、条件に合わないものの出し方。一覧（ツリー・カラム）とマップで同じ 1 つを
 * 使い、アプリの設定（`list.filter_mode`）に覚える。
 * - `hide`: 合わないものを出さない（合うものへの道は残す）
 * - `dim`: 何も消さずに、合わないものを薄くする（全体の形を保つ）
 *
 * 既定は「隠す」（行が減って探しやすい）。以前はマップだけ別に覚えていた（既定は「薄くする」）
 * が、表示を切り替えると絞り込みの見え方まで変わって分かりにくいので、1 つにまとめた。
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
/** マップも一覧と同じもの（名前は呼ぶ側の読みやすさのために残す）。 */
export const map_filter_mode = list_filter_mode;
