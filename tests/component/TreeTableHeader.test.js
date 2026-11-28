import { fireEvent, screen } from "@testing-library/svelte";
import { describe, expect, test, vi } from "vitest";
import TreeTableHeader from "../../src/features/tasks/components/TreeTableHeader.svelte";
import { renderWithApplicationStub } from "../helpers/application_stub";

const headers = [{ name: "name" }, { name: "status" }];

describe("TreeTableHeader", () => {
  // 列の設定は、見出しの右端のボタンからも開ける。
  test("the column settings button at the right end of the header asks to open the settings", async () => {
    const oncolumnsettings = vi.fn();
    renderWithApplicationStub(TreeTableHeader, {
      headers,
      allHeaders: headers,
      selectableCount: 0,
      selectedCount: 0,
      oncolumnsettings,
    });
    await fireEvent.click(screen.getByRole("button", { name: "列の設定" }));
    expect(oncolumnsettings).toHaveBeenCalledTimes(1);
  });

  test("the header checkbox selects every row, then clears the selection", async () => {
    const onselectall = vi.fn();
    const onclearselection = vi.fn();
    const props = {
      headers,
      allHeaders: headers,
      selectableCount: 2,
      onselectall,
      onclearselection,
    };

    const { unmount } = renderWithApplicationStub(TreeTableHeader, { ...props, selectedCount: 0 });
    await fireEvent.click(screen.getByRole("checkbox", { name: "すべて選択" }));
    expect(onselectall).toHaveBeenCalledTimes(1);
    unmount();

    renderWithApplicationStub(TreeTableHeader, { ...props, selectedCount: 2 });
    await fireEvent.click(screen.getByRole("checkbox", { name: "選択を解除" }));
    expect(onclearselection).toHaveBeenCalledTimes(1);
  });
});
