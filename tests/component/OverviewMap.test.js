import { fireEvent, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import OverviewMap from "@features/overview/components/OverviewMap.svelte";
import { table_selected_id } from "@stores";
import { active_row_path, clearSelection, show_completed } from "@stores/ui";
import { map_trail } from "@features/overview/stores/map_trail";
import { map_layout } from "@features/overview/stores/map_layout";
import { map_filter_mode } from "@features/search/stores/filter_mode";
import { filter } from "@features/search/stores/search";
import { renderWithGraph, settle } from "../helpers/render_with_graph.js";
import { expectNodeMenuOrder } from "../helpers/node_menu_order.js";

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
    active_row_path.set(undefined);
    // 終わったもの（Nested Task は完了）も出して見る（隠すのは別のテスト）。
    show_completed.set(true);
    // 中心の道はアプリ全体で持つので、テストごとに戻す。
    map_trail.set({ scope: undefined, trail: [] });
    map_layout.set("both");
    // 絞り込みと「隠す／薄くする」は一覧と共有の 1 つ（テストごとに外す）。ここでは「薄くする」で見る。
    filter.set({});
    map_filter_mode.set("dim");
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

  test("opens the way to the node selected in the list when the map is shown", async () => {
    // 一覧で深いノードを選んだままマップに切り替えると、そこまでの枝が開いて見える。
    table_selected_id.set("task-1-1");
    active_row_path.set("project-1/task-1/task-1-1");
    await renderWithGraph(OverviewMap, { tree: project() });
    await settle();
    const map = screen.getByRole("tree", { name: "俯瞰マップ" });
    expect(map).toHaveTextContent("Nested Task");
    expect(map).toHaveTextContent("Sample Project");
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
    // 凡例の「完了」は、一覧と同じステータスの絞り込み（完了・キャンセル）を書く。
    expect(get(filter).status).toEqual(["Completed", "Canceled"]);
    // First Task（進行中）は完了の Nested Task に至る道として残り、一致の数を出す。
    expect(map).toHaveTextContent("一致 1");
    // 合わないものの出し方は帯で選ぶ（マップの既定は薄くする）。
    const hide = screen.getByRole("radio", { name: "隠す" });
    expect(screen.getByRole("radio", { name: "薄くする" })).toHaveAttribute("aria-checked", "true");
    await fireEvent.click(hide);
    expect(hide).toHaveAttribute("aria-checked", "true");
    await fireEvent.click(screen.getByRole("button", { name: "すべてクリア" }));
    expect(done).toHaveAttribute("aria-pressed", "false");
    expect(get(filter).status ?? []).toEqual([]);

    await fireEvent.click(screen.getByRole("button", { name: "縮小" }));
    await settle();
    expect(screen.getByRole("button", { name: /^拡大率 80%/ })).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: /^拡大率 80%/ }));
    await settle();
    expect(screen.getByRole("button", { name: /^拡大率 100%/ })).toBeInTheDocument();
  });

  test("matches like the list: a name match also counts its descendants", async () => {
    show_completed.set(true);
    await renderWithGraph(OverviewMap, { tree: project() });
    const map = screen.getByRole("tree", { name: "俯瞰マップ" });
    // 一覧と同じく、名前で合った First Task の子（Nested Task）も合う扱いになる。
    filter.set({ full_text: ["First"] });
    await settle();
    expect(map).toHaveTextContent("一致 2 件");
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

  test("zooms with + − 0 inside the map", async () => {
    await renderWithGraph(OverviewMap, { tree: project() });
    const label = screen.getByRole("button", { name: "First Task" });
    await fireEvent.keyDown(label, { key: "-" });
    await settle();
    expect(screen.getByRole("button", { name: /^拡大率 80%/ })).toBeInTheDocument();
    await fireEvent.keyDown(label, { key: "0" });
    await settle();
    expect(screen.getByRole("button", { name: /^拡大率 100%/ })).toBeInTheDocument();
  });

  test("hides completed nodes unless 完了・キャンセルを表示 is on, and filters by text", async () => {
    show_completed.set(false);
    await renderWithGraph(OverviewMap, { tree: project() });
    const map = screen.getByRole("tree", { name: "俯瞰マップ" });
    // Nested Task（完了）だけが子の First Task は、開く枝が無い。
    expect(screen.queryByRole("button", { name: "First Taskの子 1 件を開く" })).toBeNull();
    const toggleDone = screen.getByRole("button", { name: "完了・キャンセルを表示" });
    expect(toggleDone).toHaveAttribute("aria-pressed", "false");
    await fireEvent.click(toggleDone);
    await settle();
    await fireEvent.click(screen.getByRole("button", { name: "First Taskの子 1 件を開く" }));
    expect(map).toHaveTextContent("Nested Task");

    // 文字で絞る（一覧と同じ欄。打つのが止まってから効き、一覧の絞り込みにも入る）。
    const text = screen.getByRole("textbox", { name: "マップを絞る" });
    await fireEvent.input(text, { target: { value: "Nested" } });
    await new Promise((resolve) => setTimeout(resolve, 250));
    await settle();
    expect(map).toHaveTextContent("一致 1 件");
    expect(get(filter).full_text).toEqual(["Nested"]);
  });

  // 行・詳細・マップの「…」は、まとまりと順番・区切り・アイコンをそろえる（node_menu.ts）。
  test("the map menu follows the shared node-menu order", async () => {
    await renderWithGraph(OverviewMap, { tree: project() });
    const stage = screen.getByRole("tree", { name: "俯瞰マップ" });
    await fireEvent.click(stage.querySelector('[aria-label="First Taskの操作"]'));
    const groups = expectNodeMenuOrder(screen.getByRole("menu", { name: "ノードの操作" }));
    expect(groups.at(0)).toBe("name");
    expect(groups.at(-1)).toBe("remove");
  });

  test("adds a child from a label's menu and names it in place", async () => {
    const { backend } = await renderWithGraph(OverviewMap, { tree: project() });
    const stage = screen.getByRole("tree", { name: "俯瞰マップ" });
    const menuButton = stage.querySelector('[aria-label="First Taskの操作"]');
    await fireEvent.click(menuButton);
    await fireEvent.click(screen.getByRole("menuitem", { name: /子ノードを追加/ }));
    await settle();
    const input = await screen.findByRole("textbox", { name: "新しいノードの名前" });
    await fireEvent.input(input, { target: { value: "Map Child" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await settle();
    const names = Object.values(backend.graph().nodes).map((node) => node.name);
    expect(names).toContain("Map Child");
    expect(stage).toHaveTextContent("Map Child");
  });

  // 名前の入力を Enter・Esc で終えたら、そのノードの名前へフォーカスを戻す
  // （以前はページの外へ落ち、続けて押したキーが画面全体のショートカットに効いた）。
  test("returns the focus to the node after renaming with Enter or Esc", async () => {
    const { backend } = await renderWithGraph(OverviewMap, { tree: project() });
    const stage = screen.getByRole("tree", { name: "俯瞰マップ" });
    for (const [key, typed, expected] of [
      ["Escape", "Discarded", "First Task"],
      ["Enter", "Renamed", "Renamed"],
    ]) {
      const current = Object.values(backend.graph().nodes).find((n) => n.id === "task-1").name;
      await fireEvent.click(stage.querySelector(`[aria-label="${current}の操作"]`));
      await fireEvent.click(screen.getByRole("menuitem", { name: /名前を変更/ }));
      await settle();
      const input = await screen.findByRole("textbox", { name: `${current}の名前` });
      await fireEvent.input(input, { target: { value: typed } });
      await fireEvent.keyDown(input, { key });
      await settle();
      expect(Object.values(backend.graph().nodes).find((n) => n.id === "task-1").name).toBe(
        expected
      );
      expect(document.activeElement).toHaveClass("NodeName");
      expect(document.activeElement).toHaveTextContent(expected);
    }
  });

  // 子の数の上限より後ろに足しても、名前の欄が出る（以前は見えないまま何も起きなかった）。
  test("names a child added past the shown limit of a branch", async () => {
    const tree = project();
    tree.data.children[0].children = Array.from({ length: 14 }, (_, i) => ({
      id: `many-${i}`,
      data: { name: `Many ${i}`, status: "Open" },
      children: [],
    }));
    await renderWithGraph(OverviewMap, { tree });
    const stage = screen.getByRole("tree", { name: "俯瞰マップ" });
    await fireEvent.click(stage.querySelector('[aria-label="First Taskの操作"]'));
    await fireEvent.click(screen.getByRole("menuitem", { name: /子ノードを追加/ }));
    await settle();
    const input = await screen.findByRole("textbox", { name: "新しいノードの名前" });
    await fireEvent.input(input, { target: { value: "Past Limit" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await settle();
    expect(stage).toHaveTextContent("Past Limit");
  });

  test("lays every first-level branch on the right in 右だけ mode", async () => {
    const tree = project();
    tree.data.children.push(
      { id: "task-2", data: { name: "Second", status: "Open" }, children: [] },
      { id: "task-3", data: { name: "Third", status: "Open" }, children: [] }
    );
    const { container } = await renderWithGraph(OverviewMap, { tree });
    expect(container.querySelectorAll(".LeftBranch").length).toBeGreaterThan(0);
    await fireEvent.click(screen.getByRole("button", { name: "右だけに広げる" }));
    await settle();
    expect(screen.getByRole("button", { name: "右だけに広げる" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(container.querySelectorAll(".LeftBranch").length).toBe(0);
  });
});
