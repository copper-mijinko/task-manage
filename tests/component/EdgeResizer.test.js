import { fireEvent, render, screen } from "@testing-library/svelte";
import { vi } from "vitest";
import EdgeResizer from "@lib/layouts/EdgeResizer.svelte";

/** ペインの端の区切り線（属性の欄・サイドバー）。 */
function setup(props = {}) {
  const onpreview = vi.fn();
  const oncommit = vi.fn();
  render(EdgeResizer, {
    width: 272,
    min: 208,
    max: 400,
    defaultWidth: 272,
    pane: "right",
    label: "属性の欄の幅を変更",
    onpreview,
    oncommit,
    ...props,
  });
  return {
    onpreview,
    oncommit,
    handle: screen.getByRole("separator", { name: props.label ?? "属性の欄の幅を変更" }),
  };
}

describe("EdgeResizer", () => {
  test("is a focusable vertical separator that reports its width and range", () => {
    const { handle } = setup();
    expect(handle).toHaveAttribute("aria-orientation", "vertical");
    expect(handle).toHaveAttribute("aria-valuenow", "272");
    expect(handle).toHaveAttribute("aria-valuemin", "208");
    expect(handle).toHaveAttribute("aria-valuemax", "400");
    expect(handle).toHaveAttribute("tabindex", "0");
  });

  // 右にあるペイン（属性の欄）は、左へ動かすと広がる。
  test("arrow keys widen a pane on the right when moving left, and Home/End/Enter jump", async () => {
    const { handle, oncommit } = setup();
    await fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(oncommit).toHaveBeenLastCalledWith(288);
    await fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(oncommit).toHaveBeenLastCalledWith(256);
    await fireEvent.keyDown(handle, { key: "Home" });
    expect(oncommit).toHaveBeenLastCalledWith(208);
    await fireEvent.keyDown(handle, { key: "End" });
    expect(oncommit).toHaveBeenLastCalledWith(400);
    await fireEvent.keyDown(handle, { key: "Enter" });
    expect(oncommit).toHaveBeenLastCalledWith(272);
  });

  // 左にあるペイン（サイドバー）は、右へ動かすと広がる。上限・下限で止まる。
  test("drags a pane on the left wider to the right and stops at the limits", async () => {
    const { handle, onpreview, oncommit } = setup({ pane: "left", label: "サイドバーの幅を変更" });
    await fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 });
    await fireEvent.pointerMove(handle, { clientX: 140, pointerId: 1 });
    expect(onpreview).toHaveBeenLastCalledWith(312);
    await fireEvent.pointerMove(handle, { clientX: 400, pointerId: 1 });
    expect(onpreview).toHaveBeenLastCalledWith(400);
    expect(oncommit).not.toHaveBeenCalled();
    await fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(oncommit).toHaveBeenCalledWith(400);
  });

  test("double-click goes back to the default width", async () => {
    const { handle, oncommit } = setup({ width: 350 });
    await fireEvent.dblClick(handle);
    expect(oncommit).toHaveBeenCalledWith(272);
  });
});
