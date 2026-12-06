import { fireEvent, screen, waitFor } from "@testing-library/svelte";
import { vi } from "vitest";

import TaskAttachments from "@features/tasks/components/TaskAttachments.svelte";
import { applicationStub, renderWithApplicationStub } from "../helpers/application_stub.js";

const render = (component, { props }, application = applicationStub()) =>
  renderWithApplicationStub(component, props, application);

function makeAttachment(index) {
  return {
    id: `./attachments/file-${index}.txt`,
    name: `file-${index}.txt`,
    relativePath: `./attachments/file-${index}.txt`,
    size: 1024,
  };
}

describe("TaskAttachments", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete window.electronAPI;
  });

  test("shows an empty state when there are no attachments", () => {
    render(TaskAttachments, {
      props: {
        attachments: [],
        taskId: "task-1",
      },
    });

    // 0 件のときも、見出しの「添付を追加」だけ（受け口の説明文は出さない）。
    expect(screen.queryByRole("list", { name: "添付ファイル" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "添付を追加" })).toBeInTheDocument();
  });

  test("renders every attachment in the grid list and keeps the count in sync", () => {
    const attachments = [makeAttachment(1), makeAttachment(2), makeAttachment(3)];
    render(TaskAttachments, {
      props: {
        attachments,
        taskId: "task-1",
      },
    });

    expect(screen.getByText("3")).toBeInTheDocument();
    for (const attachment of attachments) {
      expect(screen.getByTitle(attachment.name)).toBeInTheDocument();
    }
    // Delete buttons stay in the DOM (revealed via hover/focus in CSS) and remain accessible.
    expect(screen.getByRole("button", { name: "添付を削除 file-1.txt" })).toBeInTheDocument();
  });

  test("shows the first five attachments and folds the rest behind 「ほか N 件を表示」", async () => {
    const attachments = Array.from({ length: 9 }, (_, i) => makeAttachment(i + 1));
    render(TaskAttachments, {
      props: {
        attachments,
        taskId: "task-1",
      },
    });

    expect(screen.getByText("9")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    await fireEvent.click(screen.getByRole("button", { name: "ほか 4 件を表示" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(9);
    await fireEvent.click(screen.getByRole("button", { name: "少なく表示" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
  });

  test("does not fold a short list (one extra item is shown rather than hidden)", () => {
    const attachments = Array.from({ length: 6 }, (_, i) => makeAttachment(i + 1));
    render(TaskAttachments, {
      props: {
        attachments,
        taskId: "task-1",
      },
    });

    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.queryByRole("button", { name: /件を表示/ })).not.toBeInTheDocument();
  });

  test("keeps the extension visible apart from the name that may be cut", () => {
    render(TaskAttachments, {
      props: {
        attachments: [{ ...makeAttachment(1), name: "とても長い名前の見積書.xlsx" }],
        taskId: "task-1",
      },
    });

    expect(screen.getByText(".xlsx")).toBeInTheDocument();
    expect(screen.getByText("とても長い名前の見積書")).toBeInTheDocument();
  });

  test("opens an attachment when clicked and removes it without a confirmation", async () => {
    const attachment = makeAttachment(1);
    const application = applicationStub({
      openAsset: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue({}),
      notifyUndoable: vi.fn(),
    });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

    render(
      TaskAttachments,
      { props: { attachments: [attachment], taskId: "task-1" } },
      application
    );

    await fireEvent.click(screen.getByTitle("file-1.txt"));
    expect(application.openAsset).toHaveBeenCalledWith("task-1", "./attachments/file-1.txt", false);

    await fireEvent.click(screen.getByRole("button", { name: "添付を削除 file-1.txt" }));

    // 一覧から外すだけで、ファイルは「元に戻す」のために残す。
    expect(application.update).toHaveBeenCalledWith("task-1", { attachments: [] });
    // 元に戻せるので確認は出さず、「元に戻す」付きの通知で知らせる。
    expect(confirmSpy).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(application.notifyUndoable).toHaveBeenCalledWith(
        {},
        "「file-1.txt」を添付から外しました"
      )
    );
    confirmSpy.mockRestore();
  });

  // 添付のフォルダーを開ける（欄の見出しから）。各ファイルはメニューの「フォルダで表示」で、
  // そのファイルを選んだ状態で開く。
  test("opens the attachment folder, and reveals a file in it from its menu", async () => {
    const attachment = makeAttachment(1);
    const application = applicationStub({
      openAssetFolder: vi.fn().mockResolvedValue({ success: true }),
    });
    render(
      TaskAttachments,
      { props: { attachments: [attachment], taskId: "task-1" } },
      application
    );

    await fireEvent.click(screen.getByRole("button", { name: "添付のフォルダを開く" }));
    expect(application.openAssetFolder).toHaveBeenCalledWith("task-1", undefined);

    await fireEvent.click(screen.getByRole("button", { name: "file-1.txtの操作" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "フォルダで表示" }));
    expect(application.openAssetFolder).toHaveBeenLastCalledWith(
      "task-1",
      "./attachments/file-1.txt"
    );
  });

  test("disables interactions when attachments cannot be used", () => {
    render(TaskAttachments, {
      props: {
        attachments: [makeAttachment(1)],
        taskId: null,
      },
    });

    expect(screen.getByRole("button", { name: "添付を追加" })).toBeDisabled();
    expect(screen.getByTitle("file-1.txt")).toBeDisabled();
    expect(screen.getByRole("button", { name: "添付を削除 file-1.txt" })).toBeDisabled();
  });
});
