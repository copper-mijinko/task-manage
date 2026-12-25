import { fireEvent, render, screen } from "@testing-library/svelte";
import HelpModal from "@features/help/components/HelpModal.svelte";
import { help_view, openHelp } from "@features/help/stores/help";
import { settle } from "../helpers/render_with_graph.js";

/** ヘルプ: 章を選んで読む。ショートカットキーの章は各章のキーを集めて出す。 */
describe("HelpModal", () => {
  beforeEach(() => help_view.set({ open: false, section: "start" }));

  test("opens at a section, switches sections and collects the shortcuts", async () => {
    render(HelpModal);
    expect(screen.queryByRole("dialog", { name: "ヘルプ" })).toBeNull();
    openHelp("map");
    await settle();
    const dialog = screen.getByRole("dialog", { name: "ヘルプ" });
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("マップ");
    expect(dialog).toHaveTextContent("何も無い所をダブルクリック");
    const chapters = screen.getByRole("navigation", { name: "ヘルプの章" });
    expect(chapters.querySelector('[aria-current="page"]')).toHaveTextContent("マップ");

    await fireEvent.click(screen.getByRole("button", { name: "ショートカットキー" }));
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("ショートカットキー");
    // 各章のキーを、章ごとの見出しで集める。マウスだけの操作は出さない。
    expect(dialog).toHaveTextContent("一覧（ツリー）");
    expect(dialog).toHaveTextContent("名前・タグ・本文・添付ファイル名から探す");
    expect(dialog).not.toHaveTextContent("何も無い所をドラッグ");

    await fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("dialog", { name: "ヘルプ" })).toBeNull();
  });
});
