import { derived, get, writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";
import { workspace_store } from "@features/workspace/stores/workspace";

/**
 * 保存した検索。よく使う「探す」の語を名前を付けて残し、サイドバーに並べる（タグを
 * 付けなくても、棚のように取り出せる）。アプリの設定（meta.json）に、ワークスペース
 * ごとに持つ。
 */
export interface SavedSearch {
  name: string;
  query: string;
}

const KEY = "saved_searches";
const LIMIT = 50;

const all = writable<Record<string, SavedSearch[]>>({});
let loaded = false;

function isList(value: unknown): value is SavedSearch[] {
  return (
    Array.isArray(value) &&
    value.every((item) => item && typeof item.name === "string" && typeof item.query === "string")
  );
}

/** 設定から読む（最初に使うときに 1 回）。 */
export function loadSavedSearches() {
  if (loaded) return;
  loaded = true;
  void platform.getMetaData(KEY).then((value) => {
    if (!value || typeof value !== "object") return;
    const valid = Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(([, list]) => isList(list))
    ) as Record<string, SavedSearch[]>;
    all.set(valid);
  });
}

/** いま開いているワークスペースの、保存した検索。 */
export const saved_searches = derived([all, workspace_store], ([$all, $workspace]) => {
  const path = $workspace?.activeWorkspacePath;
  return path ? ($all[path] ?? []) : [];
});

function change(update: (list: SavedSearch[]) => SavedSearch[]) {
  const path = get(workspace_store)?.activeWorkspacePath;
  if (!path) return;
  all.update((current) => {
    const next = { ...current, [path]: update(current[path] ?? []).slice(0, LIMIT) };
    platform.setMetaData(KEY, next);
    return next;
  });
}

/** 語を保存する（名前は語そのもの）。同じ語がすでにあれば何もしない。 */
export function saveSearch(query: string, name = query) {
  const text = query.trim();
  if (!text) return false;
  let added = false;
  change((list) => {
    if (list.some((item) => item.query === text)) return list;
    added = true;
    return [...list, { name: name.trim() || text, query: text }];
  });
  return added;
}

export function removeSavedSearch(query: string) {
  change((list) => list.filter((item) => item.query !== query));
}

/** テスト用。 */
export function resetSavedSearches() {
  loaded = false;
  all.set({});
}
