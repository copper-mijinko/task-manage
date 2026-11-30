import { derived, get, writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";
import { workspace_store } from "@features/workspace/stores/workspace";

/**
 * 最近の置き場所（移した・置いた先）。Inbox の仕分けで、同じ置き場所を何度も探さずに
 * 選べるようにする。アプリの設定（meta.json）にワークスペースごとに持つ（新しい順）。
 */
const KEY = "recent_places";
const LIMIT = 6;

const all = writable<Record<string, string[]>>({});
let loaded = false;

export function loadRecentPlaces() {
  if (loaded) return;
  loaded = true;
  void platform.getMetaData(KEY).then((value) => {
    if (!value || typeof value !== "object") return;
    all.set(
      Object.fromEntries(
        Object.entries(value as Record<string, unknown>).filter(
          ([, list]) => Array.isArray(list) && list.every((id) => typeof id === "string")
        )
      ) as Record<string, string[]>
    );
  });
}

/** いま開いているワークスペースの、最近の置き場所（ノードの id、新しい順）。 */
export const recent_places = derived([all, workspace_store], ([$all, $workspace]) => {
  const path = $workspace?.activeWorkspacePath;
  return path ? ($all[path] ?? []) : [];
});

/** 置き場所を使ったことを覚える。 */
export function rememberPlace(id: string) {
  const path = get(workspace_store)?.activeWorkspacePath;
  if (!path || !id) return;
  all.update((current) => {
    const list = [id, ...(current[path] ?? []).filter((item) => item !== id)].slice(0, LIMIT);
    const next = { ...current, [path]: list };
    platform.setMetaData(KEY, next);
    return next;
  });
}

/** テスト用。 */
export function resetRecentPlaces() {
  loaded = false;
  all.set({});
}
