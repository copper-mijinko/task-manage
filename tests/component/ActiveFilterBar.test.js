import { fireEvent, render, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import { vi } from "vitest";

vi.mock("@lib/ipc/platform", () => ({
  wsReadGraph: vi.fn(),
  wsSearchBodies: vi.fn(async () => ({ hits: {} })),
  onWorkspaceGraphUpdated: vi.fn(),
  getMetaData: vi.fn(async () => undefined),
  setMetaData: vi.fn(),
}));

import ActiveFilterBar from "@features/search/components/ActiveFilterBar.svelte";
import { filter } from "@features/search/stores/search";
import * as platform from "@lib/ipc/platform";
import { body_search_slow, body_search_status } from "@features/search/stores/body_search";
import { workspace_graph_store } from "@features/workspace/stores/graph";

/**
 * 本文の検索は、探し終えるまで結果（件数）が確定しない。探している途中・失敗を、
 * 絞り込みの表示に出す。
 */
describe("ActiveFilterBar body search status", () => {
  beforeEach(() => {
    filter.set({ full_text: ["needle"], search_memo: ["1"] });
    body_search_status.set("idle");
    body_search_slow.set(false);
  });

  test("says the result is not final while the bodies are being searched", async () => {
    body_search_status.set("loading");
    body_search_slow.set(true);
    render(ActiveFilterBar);
    const status = await screen.findByTestId("body-search-loading");
    expect(status).toHaveTextContent("本文を探しています");
    expect(status).toHaveAttribute("title", expect.stringContaining("探し終えると確定"));
    body_search_status.set("idle");
    await Promise.resolve();
    expect(screen.queryByTestId("body-search-loading")).toBeNull();
  });

  // 速く探せるときに、表示が一瞬出て消える（画面がちらつく）のを避ける。
  test("says nothing yet while the search is still quick", () => {
    body_search_status.set("loading");
    body_search_slow.set(false);
    render(ActiveFilterBar);
    expect(screen.queryByTestId("body-search-loading")).toBeNull();
  });

  test("does not say anything when the body search is off", () => {
    filter.set({ full_text: ["needle"] });
    body_search_status.set("loading");
    body_search_slow.set(true);
    render(ActiveFilterBar);
    expect(screen.queryByTestId("body-search-loading")).toBeNull();
  });

  test("tells that the bodies could not be searched, and offers to search again", async () => {
    vi.mocked(platform.wsReadGraph).mockResolvedValue({
      schemaVersion: 1,
      workspaceId: "w",
      rootId: "root",
      revision: 1,
      nodes: { root: { id: "root", name: "Root", parents: [], createdAt: "2026-01-01" } },
    });
    await workspace_graph_store.load("w");
    body_search_status.set("error");
    render(ActiveFilterBar);
    expect(await screen.findByTestId("body-search-error")).toHaveTextContent(
      "本文を探せませんでした"
    );
    await fireEvent.click(screen.getByRole("button", { name: "もう一度探す" }));
    expect(platform.wsSearchBodies).toHaveBeenLastCalledWith("w", ["needle"]);
    await vi.waitFor(() => expect(get(body_search_status)).toBe("idle"));
  });
});

/**
 * 合わないものを「隠す／薄くする」は帯で切り替える。ツリー・カラム・マップで同じ 1 つを
 * 使う（マップの帯で切り替えると一覧にも効く）。
 */
describe("ActiveFilterBar hide or dim", () => {
  test("one setting serves the list and the map", async () => {
    const { list_filter_mode, map_filter_mode } =
      await import("@features/search/stores/filter_mode");
    expect(map_filter_mode).toBe(list_filter_mode);
    list_filter_mode.set("dim");
    filter.set({ full_text: ["needle"] });
    render(ActiveFilterBar, { props: { mode: map_filter_mode } });
    const hide = screen.getByRole("radio", { name: "隠す" });
    const dim = screen.getByRole("radio", { name: "薄くする" });
    expect(dim).toHaveAttribute("aria-checked", "true");
    await fireEvent.click(hide);
    expect(get(list_filter_mode)).toBe("hide");
    expect(platform.setMetaData).toHaveBeenCalledWith("list.filter_mode", "hide");
    expect(hide).toHaveAttribute("aria-checked", "true");
  });
});
