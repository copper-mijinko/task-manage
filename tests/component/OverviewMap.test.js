import { fireEvent, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import OverviewMap from "@features/overview/components/OverviewMap.svelte";
import { table_selected_id } from "@stores";
import { clearSelection } from "@stores/ui";
import { renderWithGraph, settle } from "../helpers/render_with_graph.js";

/** 俯瞰マップ：畳んだ枝を開き、カードを押すとそのノードを開く。 */
function project() {
  return {
    data: {
      id: "project-1",
      data: { name: "Sample Project", status: "Open" },
      children: [
        {
          id: "task-1",
          data: { name: "First Task", status: "In Progress" },
          children: [
            { id: "task-1-1", data: { name: "Nested Task", status: "Completed" }, children: [] },
          ],
        },
      ],
    },
  };
}

describe("OverviewMap", () => {
  beforeEach(() => {
    clearSelection();
    table_selected_id.set(undefined);
  });

  test("shows the first level, opens a folded branch and opens a node from its card", async () => {
    await renderWithGraph(OverviewMap, { tree: project() });
    const map = screen.getByRole("tree", { name: "俯瞰マップ" });
    // 根（いまの範囲 = Sample Project）の 1 段だけが開いている。
    expect(map).toHaveTextContent("Sample Project");
    expect(map).toHaveTextContent("First Task");
    expect(map).not.toHaveTextContent("Nested Task");
    expect(screen.getByRole("img", { name: /子孫 1 件の状態：完了 1/ })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "First Taskの子 1 件を開く" }));
    expect(map).toHaveTextContent("Nested Task");

    await fireEvent.click(screen.getByRole("button", { name: "すべて畳む" }));
    expect(map).not.toHaveTextContent("Nested Task");

    await fireEvent.click(screen.getByRole("button", { name: "First Task" }));
    await settle();
    expect(get(table_selected_id)).toBe("task-1");
  });
});
