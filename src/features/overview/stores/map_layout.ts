import { writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";

/**
 * マップの 1 段目の置き方。アプリの設定に覚える。
 * - `both`（既定）: 左右に振り分ける
 * - `right`: すべて右へ
 */
export type MapLayout = "both" | "right";
const KEY = "map.layout";

function createMapLayoutStore() {
  const { subscribe, set } = writable<MapLayout>("both");
  let loaded = false;
  return {
    subscribe,
    set(value: MapLayout) {
      set(value);
      platform.setMetaData(KEY, value);
    },
    load() {
      if (loaded) return;
      loaded = true;
      void platform.getMetaData(KEY).then((value) => {
        if (value === "both" || value === "right") set(value);
      });
    },
  };
}

export const map_layout = createMapLayoutStore();
