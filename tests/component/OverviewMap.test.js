import { fireEvent, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import OverviewMap from "@features/overview/components/OverviewMap.svelte";
import { table_selected_id } from "@stores";
import { clearSelection } from "@stores/ui";
import { renderWithGraph, settle } from "../helpers/render_with_graph.js";

/** 俯瞰マップ：畳んだ枝を開き、ラベルを押すとそのノードを開く。選んだノード・ダブルクリックで中心にする。 */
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

  test("focuses a selected node, shows the trail and returns to the scope root", async () => {
    await renderWithGraph(OverviewMap, { tree: project() });
    const map = screen.getByRole("tree", { name: "俯瞰マップ" });
    // 選んだノードに「中心に」が出て、押すとそこを中心に描き直す。
    await fireEvent.click(screen.getByRole("button", { name: "First Task" }));
    await settle();
    await fireEvent.click(screen.getByRole("button", { name: "First Taskを中心にする" }));
    await settle();
    expect(map).toHaveTextContent("Nested Task");
    expect(map).not.toHaveTextContent("Sample Project");
    const trail = screen.getByRole("navigation", { name: "マップの中心" });
    expect(trail).toHaveTextContent("Sample Project");
    await fireEvent.click(screen.getByRole("button", { name: "Sample Project" }));
    await settle();
    expect(map).toHaveTextContent("Sample Project");
    expect(screen.queryByRole("navigation", { name: "マップの中心" })).toBeNull();
  });

  test("filters by status from the legend and zooms with the zoom buttons", async () => {
    await renderWithGraph(OverviewMap, { tree: project() });
    const map = screen.getByRole("tree", { name: "俯瞰マップ" });
    const done = screen.getByRole("button", { name: "完了" });
    await fireEvent.click(done);
    expect(done).toHaveAttribute("aria-pressed", "true");
    // First Task（進行中）は完了の Nested Task に至る道として残り、一致の数を出す。
    expect(map).toHaveTextContent("一致 1");
    // 一致しない枝の出し方を選べる（既定は隠す）。
    const dim = screen.getByRole("radio", { name: "薄くする" });
    expect(screen.getByRole("radio", { name: "隠す" })).toHaveAttribute("aria-checked", "true");
    await fireEvent.click(dim);
    expect(dim).toHaveAttribute("aria-checked", "true");
    await fireEvent.click(screen.getByRole("radio", { name: "隠す" }));
    await fireEvent.click(screen.getByRole("button", { name: "絞り込みを外す" }));
    expect(done).toHaveAttribute("aria-pressed", "false");

    await fireEvent.click(screen.getByRole("button", { name: "縮小" }));
    await settle();
    expect(screen.getByRole("button", { name: /^拡大率 80%/ })).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: /^拡大率 80%/ }));
    await settle();
    expect(screen.getByRole("button", { name: /^拡大率 100%/ })).toBeInTheDocument();
  });

  test("double-clicking a label re-centers the map on that node", async () => {
    await renderWithGraph(OverviewMap, { tree: project() });
    const map = screen.getByRole("tree", { name: "俯瞰マップ" });
    await fireEvent.dblClick(screen.getByRole("button", { name: "First Task" }));
    await settle();
    expect(map).toHaveTextContent("Nested Task");
    expect(screen.getByRole("navigation", { name: "マップの中心" })).toHaveTextContent(
      "Sample Project"
    );
  });

  test("shows the controls help from the icon and zooms with + − 0 inside the map", async () => {
    await renderWithGraph(OverviewMap, { tree: project() });
    const help = screen.getByRole("button", { name: "マップの操作" });
    expect(help).toHaveAttribute("aria-expanded", "false");
    await fireEvent.click(help);
    expect(help).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("overview-help")).toHaveTextContent("ダブルクリック");

    const label = screen.getByRole("button", { name: "First Task" });
    await fireEvent.keyDown(label, { key: "-" });
    await settle();
    expect(screen.getByRole("button", { name: /^拡大率 80%/ })).toBeInTheDocument();
    await fireEvent.keyDown(label, { key: "0" });
    await settle();
    expect(screen.getByRole("button", { name: /^拡大率 100%/ })).toBeInTheDocument();
  });
});
