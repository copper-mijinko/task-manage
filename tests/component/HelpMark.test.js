import { fireEvent, render, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import HelpMark from "@features/help/components/HelpMark.svelte";
import { help_view } from "@features/help/stores/help";

/** ペインのタイトルの横の「?」: 章の要点を出し、外を押す・Esc で閉じ、「ヘルプで詳しく」で章を開く。 */
describe("HelpMark", () => {
  beforeEach(() => help_view.set({ open: false, section: "start" }));

  test("shows the brief of its help section and closes on Escape or outside", async () => {
    render(HelpMark, { label: "マップの操作", section: "map" });
    const button = screen.getByRole("button", { name: "マップの操作" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("note")).toBeNull();

    await fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const note = screen.getByRole("note", { name: "マップの操作" });
    expect(note).toHaveTextContent("ダブルクリック");
    expect(note).toHaveTextContent("そのノードを中心に描き直す");

    await fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("note")).toBeNull();

    await fireEvent.click(button);
    await fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("note")).toBeNull();
  });

  test("with item, shows only that item's description", async () => {
    render(HelpMark, { label: "旧形式の変換について", section: "workspace", item: "convert" });
    await fireEvent.click(screen.getByRole("button", { name: "旧形式の変換について" }));
    const note = screen.getByRole("note", { name: "旧形式の変換について" });
    expect(note).toHaveTextContent("今の形式で書き出す");
    expect(note).not.toHaveTextContent("画面をディスクの内容にする");
    await fireEvent.click(screen.getByRole("button", { name: "ヘルプで詳しく" }));
    expect(get(help_view)).toEqual({ open: true, section: "workspace" });
  });

  test("「ヘルプで詳しく」 opens the help at the same section", async () => {
    render(HelpMark, { label: "日ごとの見方", section: "daily" });
    await fireEvent.click(screen.getByRole("button", { name: "日ごとの見方" }));
    await fireEvent.click(screen.getByRole("button", { name: "ヘルプで詳しく" }));
    expect(get(help_view)).toEqual({ open: true, section: "daily" });
    expect(screen.queryByRole("note")).toBeNull();
  });
});
