import { fireEvent, screen, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { get } from "svelte/store";
import { vi } from "vitest";

vi.mock("@features/memos/components/Memo.svelte", async () => {
  const mod = await import("../mocks/MemoStub.svelte");
  return { default: mod.default };
});

import TaskDetail from "@features/tasks/components/TaskDetail.svelte";
import { selected_id, table_selected_id } from "@stores";
import { clearSelection } from "@stores/ui";
import { notice } from "@stores/notice";
import { renderWithGraph, settle } from "../helpers/render_with_graph.js";
import { TEST_WORKSPACE, graphFromTree, makeBodiesLazy } from "../helpers/graph_backend.js";

function createProjectData() {
  return {
    data: {
      id: "project-1",
      data: { name: "Sample Project", status: "Open" },
      children: [
        {
          id: "task-1",
          data: { name: "First Task", status: "Open" },
          children: [],
        },
        {
          id: "task-2",
          data: { name: "Second Task", status: "Pending", body: "", format: "markdown" },
          children: [],
        },
      ],
    },
  };
}

let project;
let backend;
async function renderDetail(props = {}, tree = project) {
  const result = await renderWithGraph(TaskDetail, { tree, props });
  backend = result.backend;
  return result;
}

const specAttachment = {
  id: "spec",
  name: "spec.pdf",
  relativePath: "./attachments/spec.pdf",
  size: 4,
};

describe("TaskDetail", () => {
  beforeEach(() => {
    delete window.__memoStubSaveOnDestroy;
    project = createProjectData();
    clearSelection();
    table_selected_id.set(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete window.__memoStubSaveOnDestroy;
    delete window.electronAPI;
  });

  test("shows a placeholder when no task is selected", async () => {
    await renderDetail();

    expect(screen.getByText("ノードを選択してください")).toBeInTheDocument();
  });

  // 既定のタブは本文（ノードを選ぶ目的の多くは中身を読む・書くこと）。
  test("opens on the body tab, and the overview is one tab away", async () => {
    table_selected_id.set("task-1");
    await renderDetail();
    expect(screen.getByRole("tab", { name: "本文" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("memo-stub")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("tab", { name: "概要" }));
    expect(screen.getByRole("tab", { name: "概要" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "概要" })).toBeVisible();
  });

  // 本文のリンクは、ワークスペース全体のノードを候補にし、押すとそのノードへ移る。
  test("body links offer workspace-wide nodes and open the linked node", async () => {
    table_selected_id.set("task-1");
    await renderDetail();
    const link = screen.getByTestId("memo-open-link");
    const options = JSON.parse(link.dataset.linkOptions);
    expect(options.map((option) => option.label)).toEqual(
      expect.arrayContaining(["Sample Project", "Second Task"])
    );
    expect(options.find((option) => option.label === "Second Task").detail).toBe("Sample Project");

    link.dataset.target = "Second Task";
    await fireEvent.click(link);
    await settle();
    expect(get(table_selected_id)).toBe("task-2");

    // 移った先のノードの本文で、見つからない名前を押す。
    const next = screen.getByTestId("memo-open-link");
    next.dataset.target = "No such node";
    await fireEvent.click(next);
    await settle();
    expect(get(notice)?.message).toBe("「No such node」という名前のノードは見つかりません");
  });

  // 詳細ペインのどこに落としても添付になる（添付タブを開いていなくても）。
  test("dropping a file anywhere on the detail pane attaches it", async () => {
    table_selected_id.set("task-1");
    await renderDetail();
    const pane = screen.getByRole("region", { name: "ノード詳細" });
    const file = new File(["hello"], "dropped.txt", { type: "text/plain" });
    const dataTransfer = { types: ["Files"], files: [file], dropEffect: "none" };

    await fireEvent.dragOver(pane, { dataTransfer });
    expect(pane).toHaveClass("FileDragOver");
    await fireEvent.drop(pane, { dataTransfer });
    await settle();

    expect(backend.node("task-1").attachments.map((item) => item.name)).toEqual(["dropped.txt"]);
    expect(pane).not.toHaveClass("FileDragOver");
    expect(get(notice)?.message).toBe("1 件を添付しました");
    expect(get(notice)?.actionLabel).toBe("添付を見る");
  });

  // 概要の欄は、押した欄だけその場で直せる（鉛筆で全部を編集の状態にしなくてよい）。
  test("edits one overview field in place: name on click, status and dates directly", async () => {
    project.data.children[0].data["due date"] = "2026-11-24";
    table_selected_id.set("task-1");
    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: "概要" }));

    // 名前は、押すと入力欄になり、Enter で確定して読む表示に戻る。
    await fireEvent.click(screen.getByRole("button", { name: "ノード名を変更（First Task）" }));
    const input = screen.getByLabelText("ノード名");
    expect(input).toHaveFocus();
    await fireEvent.input(input, { target: { value: "Renamed" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await settle();
    expect(backend.node("task-1").name).toBe("Renamed");
    expect(screen.queryByRole("textbox", { name: "ノード名" })).toBeNull();

    // 状態は、読むときの表示がそのまま選べる部品。
    await fireEvent.click(screen.getByLabelText("ステータス"));
    await fireEvent.click(screen.getByRole("option", { name: /進行中/ }));
    await settle();
    expect(backend.node("task-1").status).toBe("In Progress");

    // 日付は、設定の書式（既定は 2026/11/24）で出て、押すとその場で選べる。
    const due = screen.getByRole("button", { name: "期限日" });
    expect(due).toHaveTextContent("2026/11/24");
    await fireEvent.click(due);
    await fireEvent.change(screen.getByLabelText("期限日"), { target: { value: "2026-12-01" } });
    await settle();
    expect(backend.node("task-1").dueDate).toBe("2026-12-01");
  });

  test("shows the recorded creation and completion times in the overview", async () => {
    Object.assign(project.data.children[0].data, {
      status: "Completed",
      created: "2026-11-29T08:05:00+09:00",
      completed: "2026-11-30T17:10:00+09:00",
    });
    table_selected_id.set("task-1");
    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: "概要" }));
    const record = screen.getByLabelText("記録");
    expect(record.textContent).toContain("作成 2026/11/29 08:05");
    expect(record.textContent).toContain("完了 2026/11/30 17:10");
  });

  test("shows the last update and marks a node in progress that has not been touched for long", async () => {
    Object.assign(project.data.children[0].data, {
      status: "In Progress",
      created: "2026-01-01",
      updated: "2026-01-05T09:00:00+09:00",
    });
    table_selected_id.set("task-1");
    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: "概要" }));
    const record = screen.getByLabelText("記録");
    expect(record.textContent).toContain("更新 2026/01/05 09:00");
    expect(record.textContent).toMatch(/\d+ 日止まっています/);
  });

  test("opens the selected task detail from the card header action", async () => {
    table_selected_id.set("task-2");
    await renderDetail();

    await fireEvent.click(screen.getByRole("button", { name: "ノード詳細の操作" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "別のウィンドウで開く" }));
    await tick();

    expect(backend.api.openTaskDetailWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: TEST_WORKSPACE,
        projectId: "project-1",
        taskId: "task-2",
        taskName: "Second Task",
        requestedAtEpochMs: expect.any(Number),
      })
    );
  });

  test("retains the active tab across node selections without changing node records", async () => {
    table_selected_id.set("task-1");
    await renderDetail();
    const before = JSON.stringify(backend.graph());
    await fireEvent.click(screen.getByRole("tab", { name: "本文" }));
    table_selected_id.set("task-2");
    await tick();
    expect(screen.getByRole("tab", { name: "本文" })).toHaveAttribute("aria-selected", "true");
    expect(JSON.stringify(backend.graph())).toBe(before);
    await fireEvent.click(screen.getByRole("tab", { name: "概要" }));
    expect(screen.getByRole("button", { name: "編集", exact: true })).toBeInTheDocument();
  });

  test("shows a contextual title and omits the separate-window action when requested", async () => {
    table_selected_id.set("task-1");
    await renderDetail({
      titleOverride: "Sample Project / First Task",
      showOpenWindowAction: false,
    });
    expect(
      screen.getByRole("heading", { name: "Sample Project / First Task" })
    ).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "ノード詳細の操作" }));
    expect(screen.queryByRole("menuitem", { name: "別のウィンドウで開く" })).toBeNull();
  });

  test("adds a file attachment to the node", async () => {
    table_selected_id.set("task-1");
    const { container } = await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: /添付/ }));
    const input = container.querySelector('[data-testid="attachment-file-input"]');
    const file = new File(["spec"], "spec.pdf", { type: "application/pdf" });

    await fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(backend.api.wsSaveGraphAsset).toHaveBeenCalledWith(
        TEST_WORKSPACE,
        "task-1",
        "spec.pdf",
        expect.any(Uint8Array),
        "attachment"
      );
      expect(backend.node("task-1").attachments).toEqual([
        expect.objectContaining({ name: "spec.pdf", relativePath: "./attachments/spec.pdf" }),
      ]);
    });
  });

  test("opens the file picker from the attachment button", async () => {
    table_selected_id.set("task-1");
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});

    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: /添付/ }));

    await fireEvent.click(screen.getByRole("button", { name: "添付を追加" }));

    expect(clickSpy).toHaveBeenCalled();
  });

  test("adds attachments by drag and drop", async () => {
    table_selected_id.set("task-1");
    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: /添付/ }));
    const file = new File(["drop"], "drop.txt", { type: "text/plain" });

    await fireEvent.drop(screen.getByTestId("task-attachments"), {
      dataTransfer: { files: [file], types: ["Files"], dropEffect: "" },
    });

    await waitFor(() => {
      expect(backend.node("task-1").attachments).toEqual([
        expect.objectContaining({ name: "drop.txt", relativePath: "./attachments/drop.txt" }),
      ]);
    });
  });

  test("opens attachment actions from the context menu", async () => {
    project.data.children[0].data.attachments = [specAttachment];
    table_selected_id.set("task-1");
    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: /添付/ }));

    await fireEvent.contextMenu(screen.getByTitle("spec.pdf"), { clientX: 24, clientY: 32 });
    await tick();
    await fireEvent.click(screen.getByRole("menuitem", { name: /^開く$/ }));

    expect(backend.api.wsOpenGraphAsset).toHaveBeenCalledWith(
      TEST_WORKSPACE,
      "task-1",
      "./attachments/spec.pdf",
      false
    );

    await fireEvent.contextMenu(screen.getByTitle("spec.pdf"), { clientX: 24, clientY: 32 });
    await tick();
    await fireEvent.click(screen.getByRole("menuitem", { name: "プログラムから開く" }));

    expect(backend.api.wsOpenGraphAsset).toHaveBeenLastCalledWith(
      TEST_WORKSPACE,
      "task-1",
      "./attachments/spec.pdf",
      true
    );
  });

  test("removes an attachment from the node without a confirmation", async () => {
    project.data.children[0].data.attachments = [specAttachment];
    table_selected_id.set("task-1");
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: /添付/ }));
    await fireEvent.click(screen.getByRole("button", { name: "添付を削除 spec.pdf" }));

    await waitFor(() => {
      expect(backend.node("task-1").attachments).toEqual([]);
    });
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  test("edits task detail fields independent of visible table columns", async () => {
    table_selected_id.set("task-1");
    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: "概要" }));
    await fireEvent.click(screen.getByRole("button", { name: "編集", exact: true }));

    await fireEvent.input(screen.getByLabelText("ノード名"), {
      target: { value: "Updated Task" },
    });
    await fireEvent.blur(screen.getByLabelText("ノード名"));
    await settle();

    await fireEvent.click(screen.getByLabelText("ステータス"));
    await fireEvent.click(screen.getByRole("option", { name: /進行中/ }));
    await settle();
    await fireEvent.change(screen.getByLabelText("開始日"), {
      target: { value: "2026-06-01" },
    });
    await settle();
    await fireEvent.change(screen.getByLabelText("期限日"), {
      target: { value: "2026-06-10" },
    });
    await settle();

    const task = backend.node("task-1");
    expect(task.name).toBe("Updated Task");
    expect(task.status).toBe("In Progress");
    expect(task.startDate).toBe("2026-06-01");
    expect(task.dueDate).toBe("2026-06-10");
    // メモ数の欄は撤去した（メモは子ノードになり、ツリーで見える）。
    expect(screen.queryByLabelText("メモ数")).not.toBeInTheDocument();
  });

  // ── 本文 ──────────────────────────────────────────────────────────
  // ノードは 1 つの本文を持ち、それが保存され、形式を変えられる。

  test("本文を編集するとノードの body に入る", async () => {
    project.data.children[0].data.format = "markdown";
    table_selected_id.set("task-1");
    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: "本文" }));

    await fireEvent.click(screen.getByTestId("memo-save"));
    await settle();

    expect(backend.node("task-1").body).toBe("edited");
  });

  test("本文の形式を変えるときは、情報が落ちうることを確認する", async () => {
    project.data.children[0].data.body = { ops: [{ insert: "hello\n" }] };
    project.data.children[0].data.format = "quill";
    table_selected_id.set("task-1");

    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: "本文" }));

    await fireEvent.click(screen.getByRole("button", { name: "ノード詳細の操作" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: /^本文を .* 形式に変換$/ }));

    expect(screen.getByText(/情報が損なわれる可能性/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "変換する" }));
    await settle();

    expect(backend.node("task-1").format).toBe("markdown");
    expect(backend.node("task-1").body).toBe("hello");
    expect(screen.getByTestId("memo-stub")).toHaveAttribute("data-format", "markdown");
  });

  test("本文が空なら、確認を出さずにそのまま形式を変える", async () => {
    project.data.children[0].data.body = "";
    project.data.children[0].data.format = "markdown";
    table_selected_id.set("task-1");

    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: "本文" }));

    await fireEvent.click(screen.getByRole("button", { name: "ノード詳細の操作" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: /^本文を .* 形式に変換$/ }));
    await settle();

    expect(screen.queryByText(/情報が損なわれる可能性/)).not.toBeInTheDocument();
    expect(backend.node("task-1").format).toBe("quill");
  });

  // 実際にあったバグの型。形式を変えた直後、前のエディタが破棄されるときに
  // 遅れて保存してくると、変換後の形式を古い中身で踏み潰してしまう。
  test("形式を変えた直後に前のエディタが保存しても、変換後の形式が残る", async () => {
    project.data.children[0].data.body = "before";
    project.data.children[0].data.format = "markdown";
    table_selected_id.set("task-1");
    window.__memoStubSaveOnDestroy = "stale markdown save";

    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: "本文" }));

    await fireEvent.click(screen.getByRole("button", { name: "ノード詳細の操作" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: /^本文を .* 形式に変換$/ }));
    await fireEvent.click(screen.getByRole("button", { name: "変換する" }));
    await settle();

    expect(backend.node("task-1").format).toBe("quill");
    expect(backend.node("task-1").body).toEqual({ ops: [{ insert: "stale markdown save\n" }] });
    expect(screen.getByTestId("memo-stub")).toHaveAttribute("data-format", "quill");
  });

  // ── 本文を読んでいないノード ─────────────────────────────────────
  // 読み込みでは本文を読まない（`bodyLoaded: false`）。開いたノードの本文だけ読む。
  // 読むまでは、エディターを出さない（空の本文を編集・保存させないため）。
  describe("a node whose body has not been read", () => {
    async function renderLazy(api) {
      project.data.children[0].data.body = "stored on disk";
      project.data.children[0].data.format = "markdown";
      const graph = graphFromTree(project);
      const diskBodies = makeBodiesLazy(graph, ["task-1"]);
      table_selected_id.set("task-1");
      const result = await renderWithGraph(TaskDetail, { graph, tree: project, api, diskBodies });
      backend = result.backend;
      return result;
    }

    test("reads the body when the node is opened, and shows the editor after that", async () => {
      await renderLazy();
      await fireEvent.click(screen.getByRole("tab", { name: "本文" }));
      expect(await screen.findByTestId("memo-stub")).toHaveTextContent("stored on disk");
      expect(backend.api.wsReadNodeBody).toHaveBeenCalledWith(TEST_WORKSPACE, "task-1");
    });

    test("does not show an editor (nothing that can be saved) until the body is read", async () => {
      let release;
      const gate = new Promise((resolve) => (release = resolve));
      await renderLazy({
        wsReadNodeBody: vi.fn(async () => {
          await gate;
          return { body: "stored on disk", format: "markdown" };
        }),
      });
      await fireEvent.click(screen.getByRole("tab", { name: "本文" }));
      await settle();
      expect(screen.getByText("本文を読み込んでいます…")).toBeInTheDocument();
      expect(screen.queryByTestId("memo-stub")).toBeNull();
      release();
      expect(await screen.findByTestId("memo-stub")).toHaveTextContent("stored on disk");
      expect(screen.queryByText("本文を読み込んでいます…")).toBeNull();
    });

    test("keeps showing the body after the node is renamed (the editor is not replaced)", async () => {
      await renderLazy();
      await fireEvent.click(screen.getByRole("tab", { name: "本文" }));
      await screen.findByTestId("memo-stub");
      const reads = backend.api.wsReadNodeBody.mock.calls.length;
      const stub = screen.getByTestId("memo-stub");
      backend.api.wsExecuteGraphCommand.mockClear();
      await fireEvent.click(screen.getByRole("tab", { name: "概要" }));
      await fireEvent.click(screen.getByRole("button", { name: "編集", exact: true }));
      const name = screen.getByRole("textbox", { name: "ノード名", exact: true });
      await fireEvent.input(name, { target: { value: "Renamed" } });
      await fireEvent.blur(name);
      await waitFor(() => expect(backend.node("task-1").name).toBe("Renamed"));
      await fireEvent.click(screen.getByRole("tab", { name: "本文" }));
      expect(screen.getByTestId("memo-stub")).toHaveTextContent("stored on disk");
      expect(backend.api.wsReadNodeBody.mock.calls.length).toBe(reads);
      expect(stub).toBeTruthy();
    });

    test("converts the format from the body that was read, not from an empty one", async () => {
      await renderLazy();
      await fireEvent.click(screen.getByRole("tab", { name: "本文" }));
      await screen.findByTestId("memo-stub");
      await fireEvent.click(screen.getByRole("button", { name: "ノード詳細の操作" }));
      await fireEvent.click(screen.getByRole("menuitem", { name: /^本文を .* 形式に変換$/ }));
      // 本文があるので、確認が出る（空の本文なら出ない）。
      expect(await screen.findByText(/情報が損なわれる可能性/)).toBeInTheDocument();
      await fireEvent.click(screen.getByRole("button", { name: "変換する" }));
      await settle();
      expect(backend.node("task-1").format).toBe("quill");
      expect(backend.node("task-1").body).toEqual({ ops: [{ insert: "stored on disk\n" }] });
    });
  });

  // 開いているプロジェクトを切り替えた直後に、前のプロジェクトで編集した名前の
  // 保存が遅れて届いても、別のノードへ書き込まない。
  test("プロジェクトを切り替えたあとに、前のプロジェクトでの名前の変更を適用しない", async () => {
    table_selected_id.set("task-1");
    await renderDetail();
    await fireEvent.click(screen.getByRole("tab", { name: "概要" }));
    await fireEvent.click(screen.getByRole("button", { name: "編集", exact: true }));
    await fireEvent.input(screen.getByLabelText("ノード名"), {
      target: { value: "Typed before switching" },
    });

    selected_id.set("task-2");
    await new Promise((resolve) => setTimeout(resolve, 600));
    await settle();

    expect(backend.node("task-1").name).toBe("First Task");
  });
});
