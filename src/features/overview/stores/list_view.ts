import { writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";

/**
 * 一覧のペインに出すもの: `tree`（一覧・既定）か `map`（俯瞰マップ）。アプリの設定に覚える。
 */
export type ListView = "tree" | "map";
const KEY = "list.view";

function createListViewStore() {
  const { subscribe, set } = writable<ListView>("tree");
  let loaded = false;
  return {
    subscribe,
    set(value: ListView) {
      set(value);
      platform.setMetaData(KEY, value);
    },
    load() {
      if (loaded) return;
      loaded = true;
      void platform.getMetaData(KEY).then((value) => {
        if (value === "tree" || value === "map") set(value);
      });
    },
  };
}

export const list_view = createListViewStore();
