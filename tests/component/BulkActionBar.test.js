import { fireEvent, render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { vi } from "vitest";

import BulkActionBar from "@features/tasks/components/BulkActionBar.svelte";

describe("BulkActionBar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  test("stays hidden for a single selected task", () => {
    render(BulkActionBar, { props: { count: 1 } });

    expect(document.querySelector(".BulkBar")).not.toBeInTheDocument();
  });

  test("shows for multiple selected tasks", () => {
    render(BulkActionBar, { props: { count: 2 } });

    expect(document.querySelector(".BulkBar")).toBeInTheDocument();
  });

  test("adds or removes one tag on the selection, and asks where to place it", async () => {
    const onbulktags = vi.fn();
    const onbulkplace = vi.fn();
    render(BulkActionBar, { props: { count: 2, onbulktags, onbulkplace, tags: ["急ぎ"] } });

    await fireEvent.click(screen.getByRole("button", { name: "タグ" }));
    await tick();
    const input = screen.getByRole("combobox", { name: "タグ" });
    await fireEvent.input(input, { target: { value: "#急ぎ" } });
    await fireEvent.click(screen.getByRole("button", { name: "足す" }));
    expect(onbulktags).toHaveBeenLastCalledWith({ add: ["急ぎ"], remove: [] });

    await fireEvent.click(screen.getByRole("button", { name: "タグ" }));
    await tick();
    await fireEvent.input(screen.getByRole("combobox", { name: "タグ" }), {
      target: { value: "急ぎ" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "外す" }));
    expect(onbulktags).toHaveBeenLastCalledWith({ add: [], remove: ["急ぎ"] });

    await fireEvent.click(screen.getByRole("button", { name: "置き場所…" }));
    expect(onbulkplace).toHaveBeenCalledOnce();
  });
});
