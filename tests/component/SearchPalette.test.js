import { fireEvent, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import SearchPalette from "@features/search/components/SearchPalette.svelte";
import { closeSearchView, openSearchView, search_view } from "@features/search/stores/search";
import { table_selected_id } from "@stores";
import { clearSelection } from "@stores/ui";
import { list_view } from "@features/overview/stores/list_view";
import { map_trail } from "@features/overview/stores/map_trail";
import { renderWithGraph, settle } from "../helpers/render_with_graph.js";

/** 探す（Ctrl+K）: モーダルで探して、Enter で開いて閉じる。語の候補を出す。 */
function project() {
  return {
    data: {
      id: "project-1",
      data: { name: "Sample Project", status: "Open" },
      children: [
        { id: "a", data: { name: "見積書 v2", tags: ["営業"] }, children: [] },
        { id: "b", data: { name: "見積の概算" }, children: [] },
        { id: "c", data: { name: "議事録" }, children: [] },
      ],
    },
  };
}
const waitSearch = () => new Promise((resolve) => setTimeout(resolve, 200));

describe("SearchPalette", () => {
  beforeEach(() => {
    clearSelection();
    table_selected_id.set(undefined);
    openSearchView("");
  });
  afterEach(() => closeSearchView());

  test("finds as you type, suggests terms, and opens the chosen result with Enter", async () => {
    await renderWithGraph(SearchPalette, { tree: project() });
    const dialog = screen.getByRole("dialog", { name: "探す" });
    const input = screen.getByRole("combobox", { name: /ノードを探す/ });
    await fireEvent.input(input, { target: { value: "見" } });
    await waitSearch();
    await settle();
    // 候補（名前・タグ）。
    const suggestions = screen.getByRole("group", { name: "探す語の候補" });
    expect(suggestions).toHaveTextContent("見積書 v2");
    expect(screen.getAllByRole("option")).toHaveLength(2);

    // ↓ で 2 件目を選んで Enter: 開いて閉じる。
    await fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
    await fireEvent.keyDown(input, { key: "Enter" });
    await settle();
    // 並びは「見積の概算」「見積書 v2」。2 件目を開いた。
    expect(get(table_selected_id)).toBe("a");
    expect(get(search_view).open).toBe(false);
    expect(dialog).toBeInTheDocument();
  });

  test("Tab puts the first suggestion into the query and Esc closes", async () => {
    await renderWithGraph(SearchPalette, { tree: project() });
    const input = screen.getByRole("combobox", { name: /ノードを探す/ });
    await fireEvent.input(input, { target: { value: "議" } });
    await fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("議事録 ");
    await fireEvent.keyDown(input, { key: "Escape" });
    expect(get(search_view).open).toBe(false);
  });

  test("in the map view, opening a result centers the map on its parent", async () => {
    list_view.set("map");
    map_trail.set({ scope: undefined, trail: [] });
    const nested = project();
    nested.data.children[2].children = [{ id: "d", data: { name: "深い議事" }, children: [] }];
    await renderWithGraph(SearchPalette, { tree: nested });
    const input = screen.getByRole("combobox", { name: /ノードを探す/ });
    await fireEvent.input(input, { target: { value: "深い" } });
    await waitSearch();
    await fireEvent.keyDown(input, { key: "Enter" });
    await settle();
    expect(get(table_selected_id)).toBe("d");
    expect(get(map_trail).trail).toEqual(["c"]);
    list_view.set("tree");
    map_trail.set({ scope: undefined, trail: [] });
  });
});
