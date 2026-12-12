import { fireEvent } from "@testing-library/svelte";
import ColumnView from "@features/overview/components/ColumnView.svelte";
import { table_selected_id } from "@stores";
import { active_row_path, clearSelection } from "@stores/ui";
import { filter } from "@features/search/stores/search";
import { renderWithGraph, settle } from "../helpers/render_with_graph.js";

/** カラム表示のドラッグ。 */
function project() {
  return {
    data: {
      id: "root",
      data: { name: "Workspace", status: "Open" },
      children: [
        { id: "work", data: { name: "Work", status: "Open" }, children: [] },
        { id: "home", data: { name: "Home", status: "Open" }, children: [] },
      ],
    },
  };
}

const item = (path) => document.querySelector(`[role="option"][data-path="${path}"]`);
const dataTransfer = () => ({
  effectAllowed: "none",
  dropEffect: "none",
  setData: () => {},
  types: ["text/plain"],
});

describe("ColumnView drag", () => {
  beforeEach(() => {
    clearSelection();
    table_selected_id.set(undefined);
    active_row_path.set(undefined);
    filter.set({});
  });

  /** ふつうに落とすと、一覧の「移動／子孫もコピー」の確認（`tree.requestDrop`）に渡る。 */
  async function dragWorkOntoHome(moveButtons) {
    const requestDrop = vi.fn();
    await renderWithGraph(ColumnView, { tree: project(), props: { tree: { requestDrop } } });
    await settle();
    const transfer = dataTransfer();
    await fireEvent.dragStart(item("root/work"), { dataTransfer: transfer });
    if (moveButtons !== undefined) await fireEvent.mouseMove(window, { buttons: moveButtons });
    await fireEvent.dragOver(item("root/home"), { dataTransfer: transfer });
    await fireEvent.drop(item("root/home"), { dataTransfer: transfer });
    await settle();
    return requestDrop;
  }

  test("dropping an item onto another asks the list how to drop it", async () => {
    const requestDrop = await dragWorkOntoHome(undefined);
    expect(requestDrop).toHaveBeenCalledWith(
      expect.objectContaining({ draggedIds: ["work"], targetId: "home", mode: "append" })
    );
  });

  test("a mouse move with the button still held does not end a drag (Chromium sends these after re-rendering)", async () => {
    // 描き直しのあとに届く合成の移動（ボタンは押したまま）。これで運ぶのをやめると、落としても何も起きない。
    const requestDrop = await dragWorkOntoHome(1);
    expect(requestDrop).toHaveBeenCalledTimes(1);
  });

  test("a mouse move after the button is released ends a drag whose item vanished", async () => {
    const requestDrop = await dragWorkOntoHome(0);
    expect(requestDrop).not.toHaveBeenCalled();
  });
});
