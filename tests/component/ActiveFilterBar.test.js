import { fireEvent, render, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import { vi } from "vitest";

vi.mock("@lib/ipc/platform", () => ({
  wsReadGraph: vi.fn(),
  wsReadAllNodeBodies: vi.fn(async () => ({})),
  onWorkspaceGraphUpdated: vi.fn(),
  getMetaData: vi.fn(async () => undefined),
  setMetaData: vi.fn(),
}));

import ActiveFilterBar from "@features/search/components/ActiveFilterBar.svelte";
import { filter } from "@features/search/stores/search";
import * as platform from "@lib/ipc/platform";
import {
  bodies_slow,
  bodies_status,
  workspace_graph_store,
} from "@features/workspace/stores/graph";

/**
 * 本文の検索は、全ノードの本文を読み終えるまで結果（件数）が確定しない。
 * 読み込み中・失敗を、絞り込みの表示に出す。
 */
describe("ActiveFilterBar body search status", () => {
  beforeEach(() => {
    filter.set({ full_text: ["needle"], search_memo: ["1"] });
    bodies_status.set("idle");
    bodies_slow.set(false);
  });

  test("says the result is not final while the bodies are being read", async () => {
    bodies_status.set("loading");
    bodies_slow.set(true);
    render(ActiveFilterBar);
    const status = await screen.findByTestId("body-search-loading");
    expect(status).toHaveTextContent("本文を読み込み中");
    expect(status).toHaveAttribute("title", expect.stringContaining("読み込み後に確定"));
    bodies_status.set("idle");
    await Promise.resolve();
    expect(screen.queryByTestId("body-search-loading")).toBeNull();
  });

  // 速い読み込みで、表示が一瞬出て消える（画面がちらつく）のを避ける。
  test("says nothing yet while the loading is still quick", () => {
    bodies_status.set("loading");
    bodies_slow.set(false);
    render(ActiveFilterBar);
    expect(screen.queryByTestId("body-search-loading")).toBeNull();
  });

  test("does not say anything when the body search is off", () => {
    filter.set({ full_text: ["needle"] });
    bodies_status.set("loading");
    bodies_slow.set(true);
    render(ActiveFilterBar);
    expect(screen.queryByTestId("body-search-loading")).toBeNull();
  });

  test("tells that the bodies could not be read, and offers to read them again", async () => {
    vi.mocked(platform.wsReadGraph).mockResolvedValue({
      schemaVersion: 1,
      workspaceId: "w",
      rootId: "root",
      revision: 1,
      nodes: { root: { id: "root", name: "Root", parents: [], createdAt: "2026-01-01" } },
    });
    await workspace_graph_store.load("w");
    bodies_status.set("error");
    render(ActiveFilterBar);
    expect(await screen.findByTestId("body-search-error")).toHaveTextContent(
      "本文を読めませんでした"
    );
    await fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    expect(platform.wsReadAllNodeBodies).toHaveBeenCalledWith("w");
    await vi.waitFor(() => expect(get(bodies_status)).toBe("idle"));
  });
});

/**
 * 合わないものを「隠す／薄くする」は帯で切り替える。一覧とマップで別々に覚える
 * （帯に渡した `mode` の側を書き換える）。
 */
describe("ActiveFilterBar hide or dim", () => {
  test("switches the mode it was given and keeps the other one", async () => {
    const { list_filter_mode, map_filter_mode } =
      await import("@features/search/stores/filter_mode");
    list_filter_mode.set("hide");
    map_filter_mode.set("dim");
    filter.set({ full_text: ["needle"] });
    render(ActiveFilterBar, { props: { mode: map_filter_mode } });
    const hide = screen.getByRole("radio", { name: "隠す" });
    const dim = screen.getByRole("radio", { name: "薄くする" });
    expect(dim).toHaveAttribute("aria-checked", "true");
    await fireEvent.click(hide);
    expect(get(map_filter_mode)).toBe("hide");
    expect(get(list_filter_mode)).toBe("hide");
    expect(platform.setMetaData).toHaveBeenCalledWith("map.filter_mode", "hide");
    expect(hide).toHaveAttribute("aria-checked", "true");
  });
});
