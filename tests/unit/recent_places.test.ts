import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

const meta = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@lib/ipc/platform", () => ({
  getMetaData: vi.fn(async (key: string) => meta.get(key)),
  setMetaData: vi.fn((key: string, value: unknown) => meta.set(key, value)),
}));

import {
  loadRecentPlaces,
  recent_places,
  rememberPlace,
  resetRecentPlaces,
} from "@features/tasks/stores/recent_places";
import { workspace_store } from "@features/workspace/stores/workspace";

const use = (path: string | null) =>
  workspace_store.set({ workspaces: [], activeWorkspacePath: path } as never);

describe("最近の置き場所", () => {
  beforeEach(() => {
    meta.clear();
    resetRecentPlaces();
    use("/a");
  });

  it("新しい順に覚え（同じものは先頭へ）、6 件まで。ワークスペースごとに設定へ書く", () => {
    for (const id of ["p1", "p2", "p3", "p1", "p4", "p5", "p6", "p7"]) rememberPlace(id);
    expect(get(recent_places)).toEqual(["p7", "p6", "p5", "p4", "p1", "p3"]);
    use("/b");
    expect(get(recent_places)).toEqual([]);
    expect(Object.keys(meta.get("recent_places") as object)).toEqual(["/a"]);
  });

  it("起動時に設定から読み、形の違うものは読まない", async () => {
    meta.set("recent_places", { "/a": ["x"], "/b": [1] });
    loadRecentPlaces();
    await vi.waitFor(() => expect(get(recent_places)).toEqual(["x"]));
    use("/b");
    expect(get(recent_places)).toEqual([]);
  });
});
