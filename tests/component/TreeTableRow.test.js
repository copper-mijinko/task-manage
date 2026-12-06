import { fireEvent, screen } from "@testing-library/svelte";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";

import TreeTableRow from "@features/tasks/components/TreeTableRow.svelte";
import { writable } from "svelte/store";
import { tree_row_numbers } from "@stores/preferences";
import { applicationStub, renderWithApplicationStub } from "../helpers/application_stub.js";
import { expectNodeMenuOrder } from "../helpers/node_menu_order.js";

describe("TreeTableRow", () => {
  function createProps() {
    return {
      row: {
        id: "task-1",
        depth: 1,
        parentId: "project-1",
        siblingIndex: 0,
        siblingCount: 1,
        node: {
          id: "task-1",
          data: {
            name: "Task with files",
            status: "Open",
            "start date": undefined,
            "due date": undefined,
            memo: [],
            attachments: [
              {
                id: "./attachments/a.txt",
                name: "a.txt",
                relativePath: "./attachments/a.txt",
                size: 1,
              },
              {
                id: "./attachments/b.txt",
                name: "b.txt",
                relativePath: "./attachments/b.txt",
                size: 1,
              },
            ],
          },
          children: [],
        },
        hasChildren: false,
        expanded: true,
        canMoveUp: false,
        canMoveDown: false,
        canIndent: false,
        canOutdent: false,
      },
      headers: [
        { name: "name", default_ratio: 10 },
        { name: "attachments", default_ratio: 2 },
      ],
    };
  }

  test("passes the name-menu actions up as row operations with the row path", async () => {
    const onaddchild = vi.fn();
    const onaddbelow = vi.fn();
    const props = createProps();
    renderWithApplicationStub(TreeTableRow, {
      ...props,
      row: { ...props.row, path: "project-1/task-1" },
      onaddchild,
      onaddbelow,
    });

    await fireEvent.click(screen.getByRole("button", { name: "ノード操作を開く" }));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "子ノードを追加" }));
    expect(onaddchild).toHaveBeenCalledWith({ id: "task-1", path: "project-1/task-1" });

    await fireEvent.click(screen.getByRole("button", { name: "ノード操作を開く" }));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "下にノードを追加" }));
    expect(onaddbelow).toHaveBeenCalledWith({ id: "task-1", path: "project-1/task-1" });
  });

  // 行の「…」から、そのノードの添付のフォルダーを開ける（右の欄を出さなくてよい）。
  test("opens the node's attachments folder from the row menu", async () => {
    const openAssetFolder = vi.fn().mockResolvedValue({ success: true });
    const props = createProps();
    renderWithApplicationStub(
      TreeTableRow,
      { ...props, row: { ...props.row, path: "project-1/task-1" } },
      applicationStub({ openAssetFolder })
    );
    await fireEvent.click(screen.getByRole("button", { name: "ノード操作を開く" }));
    await fireEvent.click(await screen.findByRole("menuitem", { name: "添付のフォルダを開く" }));
    expect(openAssetFolder).toHaveBeenCalledWith("task-1");
  });

  // 行・詳細・マップの「…」は、まとまりと順番・区切り・アイコンをそろえる（node_menu.ts）。
  test("the row menu follows the shared node-menu order", async () => {
    const props = createProps();
    renderWithApplicationStub(TreeTableRow, {
      ...props,
      row: { ...props.row, path: "project-1/task-1" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "ノード操作を開く" }));
    const groups = expectNodeMenuOrder(await screen.findByRole("menu", { name: "ノードの操作" }));
    expect(groups.at(0)).toBe("name");
    expect(groups.at(-1)).toBe("remove");
  });

  // 名前の入力中は、Space・矢印キーを入力欄の操作に使う（行の選択・移動に取らない）。
  test("leaves Space and arrow keys to a text field inside the row", async () => {
    const onnavigate = vi.fn();
    const props = createProps();
    const { container } = renderWithApplicationStub(TreeTableRow, {
      ...props,
      row: { ...props.row, path: "project-1/task-1" },
      onnavigate,
    });
    const row = container.querySelector('[role="row"]');
    const input = row.querySelector("input:not([type=checkbox])");
    for (const key of [" ", "ArrowLeft", "ArrowUp", "Home"]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(onnavigate).not.toHaveBeenCalled();

    await fireEvent.keyDown(row, { key: "ArrowDown" });
    expect(onnavigate).toHaveBeenCalledTimes(1);
  });

  // 行の中のボタンの Space は、そのボタンを押す（行の選択に取らない。Enter と同じ）。
  test("leaves Space on a button inside the row to the button", async () => {
    const props = createProps();
    const { container } = renderWithApplicationStub(TreeTableRow, {
      ...props,
      row: { ...props.row, path: "project-1/task-1" },
    });
    const menuButton = screen.getByRole("button", { name: "ノード操作を開く" });
    const event = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    menuButton.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);

    const row = container.querySelector('[role="row"]');
    const onRow = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    row.dispatchEvent(onRow);
    expect(onRow.defaultPrevented).toBe(true);
  });

  // ナレッジの置き場所の行は、名前の前に本の印を出す（置き場所が変われば印も変わる）。
  test("marks the knowledge place row and follows changes of the place", async () => {
    const props = createProps();
    const knowledgeId = writable(undefined);
    renderWithApplicationStub(TreeTableRow, props, applicationStub({ knowledgeId }));
    expect(screen.queryByLabelText("ナレッジの置き場所")).toBeNull();
    knowledgeId.set(props.row.id);
    expect(await screen.findByLabelText("ナレッジの置き場所")).toBeInTheDocument();
  });

  test("marks a row in progress that has not been touched for long (止まっている)", () => {
    const props = createProps();
    props.headers = [
      { name: "name", default_ratio: 10 },
      { name: "status", default_ratio: 3 },
    ];
    Object.assign(props.row.node.data, {
      status: "In Progress",
      updated: "2020-01-01T09:00:00+09:00",
    });
    renderWithApplicationStub(TreeTableRow, props);
    expect(screen.getByRole("img", { name: /\d+ 日止まっています/ })).toBeInTheDocument();
  });

  test("does not mark a row touched recently or not in progress", () => {
    const props = createProps();
    props.headers = [
      { name: "name", default_ratio: 10 },
      { name: "status", default_ratio: 3 },
    ];
    Object.assign(props.row.node.data, { status: "Open", updated: "2020-01-01T09:00:00+09:00" });
    renderWithApplicationStub(TreeTableRow, props);
    expect(screen.queryByRole("img", { name: /止まっています/ })).toBeNull();
  });

  test("renders array-valued columns as a count badge", () => {
    renderWithApplicationStub(TreeTableRow, createProps());

    expect(screen.getByRole("textbox")).toHaveValue("Task with files");
    expect(screen.getByLabelText("添付 2件")).toHaveTextContent("2");
  });

  // 0 件は「0」ではなく控えめなダッシュで出す。件数は 0 のほうが普通なので、
  // 全行に "0" を並べると中身のある行がかえって見つけにくくなる。
  // 読み上げには件数なしと分かるラベルを残す。
  test("renders missing attachments as a muted placeholder, not a zero", () => {
    const props = createProps();
    delete props.row.node.data.attachments;

    renderWithApplicationStub(TreeTableRow, props);

    expect(screen.queryByText("0")).not.toBeInTheDocument();
    expect(screen.getByLabelText("添付 なし")).toBeInTheDocument();
  });

  // プロジェクトのルートと子ノードの差が、これまでインデントとアイコンだけ
  // だった。木の頂点がどこかを一目で分かるようにする。
  test("marks the project root row so it can be emphasised", () => {
    const props = createProps();
    props.row.depth = 0;

    const { container } = renderWithApplicationStub(TreeTableRow, props);

    expect(container.querySelector('[role="row"]')).toHaveClass("RootRow");
  });

  test("does not mark a child row as the root", () => {
    const { container } = renderWithApplicationStub(TreeTableRow, createProps());

    expect(container.querySelector('[role="row"]')).not.toHaveClass("RootRow");
  });

  // 行番号は既定で出さず、設定の「一覧の行番号」で出す。
  test("shows the row number only when the setting is on", () => {
    const { container, unmount } = renderWithApplicationStub(TreeTableRow, {
      ...createProps(),
      lineNumber: 7,
    });
    expect(container.querySelector(".RowNumber")).toBeNull();
    unmount();

    tree_row_numbers.set(true);
    try {
      const shown = renderWithApplicationStub(TreeTableRow, { ...createProps(), lineNumber: 7 });
      expect(shown.container.querySelector(".RowNumber")?.textContent).toBe("7");
    } finally {
      tree_row_numbers.set(false);
    }
  });

  test("checks the box for a selected row", () => {
    renderWithApplicationStub(TreeTableRow, { ...createProps(), selected: true });

    expect(screen.getByRole("checkbox", { name: "選択" })).toBeChecked();
  });

  test("checks the box after bulk selection is explicitly activated", () => {
    renderWithApplicationStub(TreeTableRow, {
      ...createProps(),
      selected: true,
      bulkSelectionActive: true,
    });

    expect(screen.getByRole("checkbox", { name: "選択" })).toBeChecked();
  });

  test("uses border-box sizing for the selection checkbox column", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "src/features/tasks/components/TreeTableRow.svelte"),
      "utf8"
    );
    const checkboxCellRule = source.match(/\.CheckboxCell\s*\{[^}]+}/)?.[0] ?? "";

    expect(checkboxCellRule).toContain("box-sizing: border-box;");
  });
});
