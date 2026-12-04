import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("@features/workspace/components/WorkspaceSetup.svelte", async () => {
  const mod = await import("../mocks/PassThroughStub.svelte");
  return { default: mod.default };
});

vi.mock("@lib/primitives/Dialog.svelte", async () => {
  const mod = await import("../mocks/DialogStub.svelte");
  return { default: mod.default };
});

import MenuList from "../../src/features/navigation/components/MenuList.svelte";
import { active_tag, selected_id, selected_type, sidebarCollapsed, tag_index } from "@stores";
import { workspace_store } from "@features/workspace/stores/workspace";
import { showWorkspaceSetup } from "@stores/ui";
import { workspace_graph_store } from "@features/workspace/stores/graph";
import { TEST_WORKSPACE, graphFromTree, installGraphBackend } from "../helpers/graph_backend.js";

let backend;
async function seedProjects() {
  backend = installGraphBackend(
    graphFromTree([
      { id: "workspace-alpha", data: { name: "Workspace Alpha" }, children: [] },
      { id: "workspace-beta", data: { name: "Workspace Beta" }, children: [] },
    ])
  );
  workspace_store.set({
    workspaces: [{ path: TEST_WORKSPACE, label: "Workspace" }],
    activeWorkspacePath: TEST_WORKSPACE,
  });
  await workspace_graph_store.load(TEST_WORKSPACE);
  selected_type.set(undefined);
  selected_id.set(undefined);
  sidebarCollapsed.set(false);
  tag_index.set(new Map());
  active_tag.set(null);
}

describe("MenuList project list", () => {
  afterEach(() => {
    workspace_store.set({ workspaces: [], activeWorkspacePath: null });
    selected_type.set(undefined);
    selected_id.set(undefined);
    tag_index.set(new Map());
    active_tag.set(null);
    sidebarCollapsed.set(true);
    vi.restoreAllMocks();
    delete window.electronAPI;
  });

  // ワークスペースは開いているものだけを出す。名前から一覧を開き、開いているものを
  // 選び直すと全体を、ほかのものを選ぶとそのワークスペースを出す。
  test("the workspace name opens a list to pick a workspace", async () => {
    await seedProjects();
    workspace_store.set({
      workspaces: [
        { path: TEST_WORKSPACE, label: "Workspace" },
        { path: "/other", label: "Other" },
      ],
      activeWorkspacePath: TEST_WORKSPACE,
    });
    render(MenuList);
    expect(screen.queryByRole("button", { name: "ワークスペース全体" })).toBeNull();

    const picker = screen.getByRole("button", { name: "ワークスペース: Workspace" });
    expect(picker).toHaveAttribute("aria-expanded", "false");
    await fireEvent.click(picker);
    const menu = screen.getByRole("menu", { name: "ワークスペース" });
    const current = within(menu).getByRole("menuitemradio", { name: "Workspace" });
    expect(current).toHaveAttribute("aria-checked", "true");
    expect(document.activeElement).toBe(current);

    // 開いているものを選び直すと全体を出す。
    await fireEvent.click(current);
    await waitFor(() => expect(get(selected_id)).toBe("workspace-root"));
    expect(get(selected_type)).toBe("WorkspaceProject");
    expect(get(sidebarCollapsed)).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();

    // ほかのものを選ぶと切り替え、前の選択は残さない。
    sidebarCollapsed.set(false);
    await fireEvent.click(picker);
    await fireEvent.click(screen.getByRole("menuitemradio", { name: "Other" }));
    await waitFor(() => expect(get(workspace_store).activeWorkspacePath).toBe("/other"));
    expect(get(selected_type)).toBe("WorkspaceProject");
    expect(get(selected_id)).toBeUndefined();
  });

  test("the workspace list moves with the arrow keys and closes with Esc", async () => {
    await seedProjects();
    workspace_store.set({
      workspaces: [
        { path: TEST_WORKSPACE, label: "Workspace" },
        { path: "/other", label: "Other" },
      ],
      activeWorkspacePath: TEST_WORKSPACE,
    });
    render(MenuList);
    const picker = screen.getByRole("button", { name: "ワークスペース: Workspace" });
    await fireEvent.keyDown(picker, { key: "ArrowDown" });
    const menu = await screen.findByRole("menu", { name: "ワークスペース" });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(menu).getAllByRole("menuitemradio")[0])
    );
    await fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(within(menu).getAllByRole("menuitemradio")[1]);
    await fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(picker);
  });

  test("the workspace list also opens the workspace settings", async () => {
    await seedProjects();
    showWorkspaceSetup.set(false);
    render(MenuList);
    await fireEvent.click(screen.getByRole("button", { name: "ワークスペース: Workspace" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "追加・管理…" }));
    expect(get(showWorkspaceSetup)).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
    showWorkspaceSetup.set(false);
  });

  test("without a workspace, the place of the name adds one", async () => {
    await seedProjects();
    workspace_store.set({ workspaces: [], activeWorkspacePath: null });
    showWorkspaceSetup.set(false);
    render(MenuList);
    await fireEvent.click(screen.getByRole("button", { name: "ワークスペースを追加…" }));
    expect(get(showWorkspaceSetup)).toBe(true);
    showWorkspaceSetup.set(false);
  });

  test("a click outside closes the workspace list", async () => {
    await seedProjects();
    render(MenuList);
    await fireEvent.click(screen.getByRole("button", { name: "ワークスペース: Workspace" }));
    expect(screen.getByRole("menu", { name: "ワークスペース" })).toBeInTheDocument();
    await fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  // Inbox はプロジェクトの一覧に混ぜず、アイコンと未整理の件数付きの専用の行に出す。
  test("Inbox has its own row with its count, outside the project list", async () => {
    backend = installGraphBackend(
      graphFromTree(
        [
          { id: "workspace-alpha", data: { name: "Workspace Alpha" }, children: [] },
          {
            id: "inbox",
            data: { name: "Inbox" },
            children: [{ id: "idea", data: { name: "Idea" }, children: [] }],
          },
        ],
        { inboxId: "inbox" }
      )
    );
    workspace_store.set({
      workspaces: [{ path: TEST_WORKSPACE, label: "Workspace" }],
      activeWorkspacePath: TEST_WORKSPACE,
    });
    await workspace_graph_store.load(TEST_WORKSPACE);
    render(MenuList);

    const list = document.getElementById("workspace-project-list");
    expect(within(list).queryByText("Inbox")).toBeNull();
    expect(within(list).getByText("Workspace Alpha")).toBeInTheDocument();
    await fireEvent.click(await screen.findByRole("button", { name: "Inbox 1 件" }));
    expect(get(selected_id)).toBe("inbox");
  });

  // ナレッジの置き場所も Inbox と同じく、プロジェクトの一覧に混ぜず専用の行に出す。
  test("the knowledge place has its own row, outside the project list", async () => {
    backend = installGraphBackend(
      graphFromTree(
        [
          { id: "workspace-alpha", data: { name: "Workspace Alpha" }, children: [] },
          { id: "notes", data: { name: "Notes" }, children: [] },
        ],
        { knowledgeId: "notes" }
      )
    );
    workspace_store.set({
      workspaces: [{ path: TEST_WORKSPACE, label: "Workspace" }],
      activeWorkspacePath: TEST_WORKSPACE,
    });
    await workspace_graph_store.load(TEST_WORKSPACE);
    render(MenuList);

    const list = document.getElementById("workspace-project-list");
    expect(within(list).queryByText("Notes")).toBeNull();
    const group = screen.getByRole("group", { name: "ワークスペースの中" });
    await fireEvent.click(within(group).getByRole("button", { name: "Notes" }));
    expect(get(selected_id)).toBe("notes");
    expect(screen.getByRole("button", { name: /^ワークスペース: / })).toBeInTheDocument();
  });

  test("collapses and expands the workspace project list", async () => {
    await seedProjects();
    render(MenuList);

    expect(screen.getByText("Workspace Alpha")).toBeInTheDocument();

    const workspaceToggle = screen.getByRole("button", {
      name: "プロジェクトを折りたたむ",
    });
    expect(workspaceToggle).toHaveAttribute("aria-expanded", "true");

    await fireEvent.click(workspaceToggle);
    expect(screen.queryByText("Workspace Alpha")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "プロジェクトを展開" })).toHaveAttribute(
      "aria-expanded",
      "false"
    );

    await fireEvent.click(screen.getByRole("button", { name: "プロジェクトを展開" }));
    expect(screen.getByText("Workspace Alpha")).toBeInTheDocument();
  });

  test("opens the active workspace from the sidebar", async () => {
    await seedProjects();
    backend.api.wsOpenWorkspace = vi.fn().mockResolvedValue({ success: true });
    render(MenuList);

    await fireEvent.click(screen.getByRole("button", { name: "フォルダーを開く" }));

    expect(backend.api.wsOpenWorkspace).toHaveBeenCalledWith(TEST_WORKSPACE);
  });

  test("keeps project selection and deletion as separate accessible actions", async () => {
    await seedProjects();
    render(MenuList);

    const workspaceProject = screen.getByRole("button", { name: "Workspace Alpha" });

    expect(within(workspaceProject).queryByRole("button")).toBeNull();
    expect(screen.getByRole("button", { name: "Workspace Alphaの操作" })).toBeInTheDocument();
  });

  test("closes the drawer after selecting a project", async () => {
    await seedProjects();
    render(MenuList);

    await fireEvent.click(screen.getByRole("button", { name: "Workspace Beta" }));

    expect(get(selected_type)).toBe("WorkspaceProject");
    expect(get(selected_id)).toBe("workspace-beta");
    expect(get(sidebarCollapsed)).toBe(true);
  });

  test("opens a newly created project immediately", async () => {
    await seedProjects();
    render(MenuList);

    await fireEvent.click(screen.getByRole("button", { name: "プロジェクトを追加" }));

    await waitFor(() => expect(backend.childrenOf("workspace-root")).toHaveLength(3));
    const created = backend.childrenOf("workspace-root")[2];
    expect(backend.node(created).name).toBe("新しいプロジェクト");
    await waitFor(() => expect(get(selected_id)).toBe(created));
    expect(get(sidebarCollapsed)).toBe(true);
  });

  test("keeps the drawer open and reports a project creation failure", async () => {
    await seedProjects();
    backend.api.wsExecuteGraphCommand.mockRejectedValueOnce(new Error("保存に失敗しました"));
    render(MenuList);

    await fireEvent.click(screen.getByRole("button", { name: "プロジェクトを追加" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("保存に失敗しました");
    expect(get(selected_id)).toBeUndefined();
    expect(get(sidebarCollapsed)).toBe(false);
  });
});
