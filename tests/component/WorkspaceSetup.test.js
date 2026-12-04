import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { get } from "svelte/store";
import WorkspaceSetup from "@features/workspace/components/WorkspaceSetup.svelte";
import { selected_id, selected_type } from "@stores/ui";
import { workspace_store } from "@features/workspace/stores/workspace";

/** ワークスペースを開いたら、その全体を選んだ状態にする（前の選択を残さない）。 */
describe("WorkspaceSetup", () => {
  const work = { path: "/ws/work", label: "仕事" };
  const home = { path: "/ws/home", label: "家" };

  beforeEach(() => {
    selected_type.set(undefined);
    selected_id.set(undefined);
  });

  function renderSetup() {
    return render(WorkspaceSetup, { props: { show: true, toggle: () => {} } });
  }

  test("switching shows the whole new workspace instead of keeping the old node selected", async () => {
    workspace_store.set({ workspaces: [work, home], activeWorkspacePath: work.path });
    selected_type.set("WorkspaceProject");
    selected_id.set("node-in-work");
    renderSetup();

    await fireEvent.click(screen.getByRole("button", { name: "切り替え" }));

    expect(get(workspace_store).activeWorkspacePath).toBe(home.path);
    expect(get(selected_type)).toBe("WorkspaceProject");
    expect(get(selected_id)).toBeUndefined();
  });

  test("each action has its own help, and Escape closes only the help bubble", async () => {
    workspace_store.set({ workspaces: [work], activeWorkspacePath: work.path });
    const toggle = vi.fn();
    render(WorkspaceSetup, { props: { show: true, toggle } });
    // 見出しとボタンの名前が同じことを言わない（説明は各ボタンの「?」に）。
    expect(screen.queryByText("旧形式から変換して書き出す")).toBeNull();
    // 「?」は説明の要る操作（旧形式の変換）にだけ置く。ほかはボタン名とツールチップで足りる。
    const helpMarks = screen.getAllByRole("button", { name: /について$/ });
    expect(helpMarks.map((b) => b.getAttribute("aria-label"))).toEqual(["旧形式の変換について"]);

    // 読み込み直しは、開いているワークスペースの行のアイコン。
    const row = screen.getByText("使用中").closest("li");
    expect(
      within(row).getByRole("button", { name: "ディスクから読み込み直す" })
    ).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "旧形式の変換について" }));
    expect(screen.getByRole("note")).toHaveTextContent("今の形式にして");
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("note")).toBeNull();
    expect(toggle).not.toHaveBeenCalled();
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  test("opening a workspace from the empty start shows its tree", async () => {
    // まだ何も開いていない（はじめの画面）。ここから開くと一覧が出る。
    workspace_store.set({ workspaces: [home], activeWorkspacePath: null });
    renderSetup();

    await fireEvent.click(screen.getByRole("button", { name: "切り替え" }));

    expect(get(workspace_store).activeWorkspacePath).toBe(home.path);
    expect(get(selected_type)).toBe("WorkspaceProject");
  });

  test("removing the open workspace shows the one that is opened next", async () => {
    workspace_store.set({ workspaces: [work, home], activeWorkspacePath: work.path });
    selected_type.set("WorkspaceProject");
    selected_id.set("node-in-work");
    renderSetup();

    const removeButtons = screen.getAllByRole("button", { name: /削除/ });
    await fireEvent.click(removeButtons[0]);

    expect(get(workspace_store).activeWorkspacePath).toBe(home.path);
    expect(get(selected_type)).toBe("WorkspaceProject");
    expect(get(selected_id)).toBeUndefined();
  });

  test("removing the last workspace returns to the start screen", async () => {
    workspace_store.set({ workspaces: [work], activeWorkspacePath: work.path });
    selected_type.set("WorkspaceProject");
    selected_id.set("node-in-work");
    renderSetup();

    await fireEvent.click(screen.getByRole("button", { name: /削除/ }));

    expect(get(workspace_store).activeWorkspacePath).toBeNull();
    expect(get(selected_type)).toBeUndefined();
  });

  test("removing a workspace that is not open keeps the current selection", async () => {
    workspace_store.set({ workspaces: [work, home], activeWorkspacePath: work.path });
    selected_type.set("WorkspaceProject");
    selected_id.set("node-in-work");
    renderSetup();

    const removeButtons = screen.getAllByRole("button", { name: /削除/ });
    await fireEvent.click(removeButtons[1]);

    expect(get(workspace_store).activeWorkspacePath).toBe(work.path);
    expect(get(selected_id)).toBe("node-in-work");
  });
});
