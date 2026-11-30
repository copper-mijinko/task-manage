import { fireEvent, screen, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
import SearchResults from "@features/search/components/SearchResults.svelte";
import { search_view, openSearchView } from "@features/search/stores/search";
import { table_selected_id } from "@stores";
import { clearSelection } from "@stores/ui";
import { renderWithGraph, settle } from "../helpers/render_with_graph.js";
import { resetSavedSearches, saved_searches } from "@features/search/stores/saved_searches";
import { workspace_store } from "@features/workspace/stores/workspace";
import { TEST_WORKSPACE } from "../helpers/graph_backend.js";

/** 「探す」ビュー：本文も含めて探し、結果を押すとそのノードを開く。 */
function project() {
  return {
    data: {
      id: "project-1",
      data: { name: "Sample Project", status: "Open" },
      children: [
        {
          id: "task-1",
          data: {
            name: "First Task",
            status: "Open",
            body: "見積の宛先は営業の山田さん",
            format: "markdown",
          },
          children: [],
        },
        { id: "task-2", data: { name: "Second Task", status: "Pending" }, children: [] },
      ],
    },
  };
}

describe("SearchResults", () => {
  beforeEach(() => {
    clearSelection();
    table_selected_id.set(undefined);
  });
  afterEach(() => search_view.set({ open: false, query: "" }));

  test("finds by body text, shows where it is and the matched part, and opens the node", async () => {
    openSearchView("");
    await renderWithGraph(SearchResults, { tree: project() });
    const input = screen.getByRole("searchbox", { name: /ノードを探す/ });
    expect(input).toHaveFocus();
    await fireEvent.input(input, { target: { value: "山田" } });
    await settle();

    const results = screen.getByRole("list", { name: "探した結果" });
    await waitFor(() => expect(results).toHaveTextContent("First Task"));
    expect(results).toHaveTextContent("Sample Project");
    expect(results.querySelector("mark")).toHaveTextContent("山田");
    expect(results).toHaveTextContent("本文で一致");
    expect(results).not.toHaveTextContent("Second Task");

    await fireEvent.click(screen.getByRole("button", { name: /First Task/ }));
    await settle();
    expect(get(table_selected_id)).toBe("task-1");
    expect(get(search_view).open).toBe(false);
  });

  test("Escape closes the view", async () => {
    openSearchView("Task");
    await renderWithGraph(SearchResults, { tree: project() });
    await fireEvent.keyDown(screen.getByRole("searchbox", { name: /ノードを探す/ }), {
      key: "Escape",
    });
    expect(get(search_view).open).toBe(false);
  });

  test("saves the words so they can be found again from the sidebar", async () => {
    resetSavedSearches();
    workspace_store.set({ workspaces: [], activeWorkspacePath: TEST_WORKSPACE });
    openSearchView("山田");
    await renderWithGraph(SearchResults, { tree: project() });
    await fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(get(saved_searches)).toEqual([{ name: "山田", query: "山田" }]);
    expect(screen.getByRole("button", { name: "保存済み" })).toBeDisabled();
    workspace_store.set({ workspaces: [], activeWorkspacePath: null });
  });
});
