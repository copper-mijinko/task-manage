import { fireEvent, render, screen } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import HelpMark from "@lib/primitives/HelpMark.svelte";

/** ペインのタイトルの横の「?」: 押すと説明を出し、外を押す・Esc で閉じる。 */
const children = createRawSnippet(() => ({ render: () => "<p>ダブルクリックで中心に</p>" }));

describe("HelpMark", () => {
  test("opens the explanation on click and closes on Escape or outside", async () => {
    render(HelpMark, { label: "マップの操作", children });
    const button = screen.getByRole("button", { name: "マップの操作" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("note")).toBeNull();

    await fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("note", { name: "マップの操作" })).toHaveTextContent(
      "ダブルクリックで中心に"
    );

    await fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("note")).toBeNull();

    await fireEvent.click(button);
    await fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("note")).toBeNull();
  });
});
