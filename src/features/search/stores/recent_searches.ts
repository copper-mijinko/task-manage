import { get, writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";

/**
 * 最近探した語（「探す」で結果を開いたときの語。新しい順に 8 件）。探す語の候補に出す。
 * アプリの設定（`search.recent`）に覚える。
 */
const KEY = "search.recent";
const LIMIT = 8;

export const recent_searches = writable<string[]>([]);
let loaded = false;

export function loadRecentSearches() {
  if (loaded) return;
  loaded = true;
  void platform.getMetaData(KEY).then((value) => {
    if (Array.isArray(value)) recent_searches.set(value.filter((item) => typeof item === "string"));
  });
}

export function rememberSearch(query: string) {
  const value = query.trim();
  if (!value) return;
  const next = [value, ...get(recent_searches).filter((item) => item !== value)].slice(0, LIMIT);
  recent_searches.set(next);
  platform.setMetaData(KEY, next);
}
