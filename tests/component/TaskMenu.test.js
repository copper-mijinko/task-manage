import { fireEvent, render, screen } from "@testing-library/svelte";
import { tick } from "svelte";

import TaskMenuHarness from "../mocks/TaskMenuHarness.svelte";
import TaskMenu from "@features/tasks/components/TaskMenu.svelte";

async function openMenu() {
  await fireEvent.click(screen.getByRole("button", { name: "ノードメニューを開く" }));
  await tick();
  expect(screen.getByRole("menu", { name: "ノードの操作" })).toBeInTheDocument();
}

describe("TaskMenu", () => {
  // 無効の項目には、押せない理由をツールチップで出す（Inbox の「移動…」など）。
  test("a disabled item shows why it is disabled", () => {
    render(TaskMenu, {
      show: true,
      position: { x: 0, y: 0, position: "right" },
      menuItems: [
        {
          title: "移動…",
          action: "move",
          disabled: true,
          disabledReason: "Inbox は移動できません",
        },
        { title: "別の場所にコピー…", action: "copy" },
      ],
    });
    expect(screen.getByRole("menuitem", { name: "移動…" })).toHaveAttribute(
      "title",
      "Inbox は移動できません"
    );
    expect(screen.getByRole("menuitem", { name: "別の場所にコピー…" })).not.toHaveAttribute(
      "title"
    );
  });

  // 完全に削除は赤（danger）、アーカイブは黄（caution）。
  test("only the irreversible item is marked as danger", () => {
    render(TaskMenu, {
      show: true,
      position: { x: 0, y: 0, position: "right" },
      menuItems: [
        { title: "名前を変更", action: "rename" },
        { title: "アーカイブ", action: "archive", caution: true },
        { title: "完全に削除", action: "delete", danger: true },
      ],
    });
    expect(screen.getByRole("menuitem", { name: "完全に削除" })).toHaveClass("danger");
    expect(screen.getByRole("menuitem", { name: "アーカイブ" })).not.toHaveClass("danger");
    // アーカイブは注意の操作（黄）。ふつうの項目には色を付けない。
    expect(screen.getByRole("menuitem", { name: "アーカイブ" })).toHaveClass("caution");
    expect(screen.getByRole("menuitem", { name: "名前を変更" })).not.toHaveClass("caution");
  });

  test("closes with Escape", async () => {
    render(TaskMenuHarness);
    await openMenu();

    await fireEvent.keyDown(window, { key: "Escape" });
    await tick();

    expect(screen.queryByRole("menu", { name: "ノードの操作" })).toBeNull();
  });

  test("window blur does not throw and closes the menu", async () => {
    render(TaskMenuHarness);
    await openMenu();

    expect(() => window.dispatchEvent(new Event("blur"))).not.toThrow();
    await tick();

    expect(screen.queryByRole("menu", { name: "ノードの操作" })).toBeNull();
  });

  test("opening a modal closes the menu", async () => {
    render(TaskMenuHarness);
    await openMenu();

    window.dispatchEvent(new CustomEvent("task-manage:modal-open"));
    await tick();

    expect(screen.queryByRole("menu", { name: "ノードの操作" })).toBeNull();
  });
});
