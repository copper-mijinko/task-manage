import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const meta = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@lib/ipc/platform", () => ({
  getMetaData: vi.fn(async (key: string) => meta.get(key)),
  setMetaData: vi.fn((key: string, value: unknown) => meta.set(key, value)),
}));

import {
  loadSavedSearches,
  removeSavedSearch,
  resetSavedSearches,
  saveSearch,
  saved_searches,
} from "@features/search/stores/saved_searches";
import { workspace_store } from "@features/workspace/stores/workspace";

const use = (path: string | null) =>
  workspace_store.set({ workspaces: [], activeWorkspacePath: path } as never);

describe("保存した検索", () => {
  beforeEach(() => {
    meta.clear();
    resetSavedSearches();
    use("/a");
  });
  afterEach(() => use(null));

  it("語を保存し（同じ語は 1 つ）、消せる。設定（meta.json）にワークスペースごとに書く", () => {
    expect(saveSearch("  見積 ")).toBe(true);
    expect(saveSearch("見積")).toBe(false);
    expect(saveSearch("   ")).toBe(false);
    expect(get(saved_searches)).toEqual([{ name: "見積", query: "見積" }]);
    expect(meta.get("saved_searches")).toEqual({ "/a": [{ name: "見積", query: "見積" }] });

    use("/b");
    expect(get(saved_searches)).toEqual([]);
    saveSearch("認証");
    use("/a");
    removeSavedSearch("見積");
    expect(get(saved_searches)).toEqual([]);
    expect(meta.get("saved_searches")).toEqual({
      "/a": [],
      "/b": [{ name: "認証", query: "認証" }],
    });
  });

  it("起動時に設定から読み、形の違うものは読まない", async () => {
    meta.set("saved_searches", { "/a": [{ name: "x", query: "x" }], "/b": "壊れた値" });
    loadSavedSearches();
    await vi.waitFor(() => expect(get(saved_searches)).toEqual([{ name: "x", query: "x" }]));
    use("/b");
    expect(get(saved_searches)).toEqual([]);
  });
});
