import { fireEvent, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import DailyView from "@features/daily/components/DailyView.svelte";
import {
  daily_grouping,
  daily_view,
  openDailyView,
  toggleDailyView,
} from "@features/daily/stores/daily";
import { openSearchView, closeSearchView, search_view } from "@features/search/stores/search";
import { isoDate } from "@lib/utils/datetime_shortcuts";
import { table_selected_id } from "@stores";
import { clearSelection } from "@stores/ui";
import { renderWithGraph, settle } from "../helpers/render_with_graph.js";

/** 「日ごと」の一覧：今日のものを出し、押すとそのノードを開く（一覧はそのまま）。 */
function project(today) {
  return {
    data: {
      id: "project-1",
      data: { name: "Sample Project", status: "Open" },
      children: [
        { id: "task-1", data: { name: "First Task", status: "Open", today }, children: [] },
        { id: "task-2", data: { name: "Second Task", status: "Pending" }, children: [] },
      ],
    },
  };
}

describe("DailyView", () => {
  beforeEach(() => {
    clearSelection();
    table_selected_id.set(undefined);
  });
  afterEach(() => {
    daily_view.set({ open: false });
    search_view.set({ open: false, query: "" });
  });

  test("lists what was put into today and opens it, keeping the view open", async () => {
    openDailyView();
    await renderWithGraph(DailyView, { tree: project(isoDate(new Date())) });
    const today = screen.getByRole("region", { name: /今日$/ });
    expect(today).toHaveTextContent("First Task");
    expect(today).toHaveTextContent("今日");
    expect(today).not.toHaveTextContent("Second Task");

    await fireEvent.click(screen.getByRole("button", { name: /First Task/ }));
    await settle();
    expect(get(table_selected_id)).toBe("task-1");
    expect(get(daily_view).open).toBe(true);
  });

  test("says how to put things into today when there is nothing", async () => {
    openDailyView();
    await renderWithGraph(DailyView, { tree: project(undefined) });
    expect(screen.getByRole("region", { name: /今日$/ })).toHaveTextContent("今日に入れる");
  });

  test("stays open under the 探す modal, and toggles back to the list", () => {
    toggleDailyView();
    expect(get(daily_view).open).toBe(true);
    // 探すはモーダルなので、日ごとはそのまま（閉じたら日ごとに戻る）。
    openSearchView("x");
    expect(get(daily_view).open).toBe(true);
    closeSearchView();
    toggleDailyView();
    expect(get(daily_view).open).toBe(false);
    openDailyView();
    expect(get(daily_view).open).toBe(true);
    toggleDailyView();
  });

  test("groups a day by project when chosen, and remembers the choice", async () => {
    openDailyView();
    const { backend } = await renderWithGraph(DailyView, { tree: project(isoDate(new Date())) });
    expect(screen.getByRole("radio", { name: "並べる" })).toHaveAttribute("aria-checked", "true");
    await fireEvent.click(screen.getByRole("radio", { name: "プロジェクトごと" }));
    const group = screen.getByRole("group", { name: "Sample Project" });
    expect(group).toHaveTextContent("First Task");
    // まとまりの見出しに件数を添える。
    expect(group.querySelector("h4")).toHaveTextContent("Sample Project1 件");
    expect(get(daily_grouping)).toBe("project");
    expect(backend.api.setMetaData).toHaveBeenCalledWith("daily.grouping", "project");
    daily_grouping.set("none");
  });

  // どの項目も同じ形（繰り返し）: 状態の点、名前、右端の種類、下に状態・場所の順。
  test("lays every entry out the same way: status mark, name, kinds, then status and place", async () => {
    openDailyView();
    await renderWithGraph(DailyView, { tree: project(isoDate(new Date())) });
    const entry = screen.getByRole("button", { name: /First Task/ });
    expect([...entry.children].map((child) => child.className.split(" ")[0])).toEqual([
      "Dot",
      "EntryName",
      "Kinds",
      "EntryMeta",
    ]);
    expect(entry).toHaveAttribute("data-status", "Open");
    expect(entry.querySelector(".Kinds")).toHaveTextContent("今日");
    expect(entry.querySelector(".EntryMeta").firstElementChild).toHaveTextContent("未着手");
  });
});
