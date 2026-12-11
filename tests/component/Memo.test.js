import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { vi } from "vitest";
import { startCompletion } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";

const quillInstances = [];

vi.mock("quill", () => {
  class MockQuill {
    constructor(element, options) {
      this.element = element;
      this.options = options;
      this.root = document.createElement("div");
      this.root.className = "ql-editor";
      this.toolbarContainer = document.createElement("div");
      this.theme = { tooltip: { hide: vi.fn() } };
      this.handlers = {};
      this.tableModule = {
        insertTable: vi.fn(),
        insertRowAbove: vi.fn(),
        insertRowBelow: vi.fn(),
        insertColumnLeft: vi.fn(),
        insertColumnRight: vi.fn(),
        deleteRow: vi.fn(),
        deleteColumn: vi.fn(),
        deleteTable: vi.fn(),
      };
      this.on = vi.fn((event, callback) => {
        this.handlers[event] = callback;
      });
      this.off = vi.fn();
      this.enable = vi.fn();
      this.setContents = vi.fn((value) => {
        const ops = Array.isArray(value) ? value : (value?.ops ?? []);
        this.root.textContent = ops.map((op) => op.insert ?? "").join("");
      });
      this.setText = vi.fn((value) => {
        this.root.textContent = value;
      });
      this.getContents = vi.fn(() => ({ ops: [{ insert: "changed\n" }] }));
      this.getLength = vi.fn(() => 0);
      this._selection = null;
      this.getSelection = vi.fn(() => this._selection);
      this.hasFocus = vi.fn(() => false);
      this.focus = vi.fn();
      this.setSelection = vi.fn((index, length = 0) => {
        this._selection = { index, length };
      });
      this.deleteText = vi.fn((index, length) => {
        const current = this.root.textContent ?? "";
        this.root.textContent = `${current.slice(0, index)}${current.slice(index + length)}`;
      });
      this.insertText = vi.fn((index, text) => {
        const current = this.root.textContent ?? "";
        this.root.textContent = `${current.slice(0, index)}${text}${current.slice(index)}`;
      });
      this.getModule = vi.fn((name) => {
        if (name === "toolbar") return { container: this.toolbarContainer };
        if (name === "table") return this.tableModule;
        return null;
      });
      this.element?.appendChild(this.toolbarContainer);
      this.element?.appendChild(this.root);
      for (const group of options.modules?.toolbar?.container ?? []) {
        for (const control of Array.isArray(group) ? group : [group]) {
          if (typeof control === "string") {
            const button = document.createElement("button");
            button.className = `ql-${control}`;
            this.toolbarContainer.appendChild(button);
            continue;
          }
          if (!control || typeof control !== "object") continue;
          const [[format, value] = []] = Object.entries(control);
          if (!format) continue;
          if (Array.isArray(value)) {
            const select = document.createElement("select");
            select.className = `ql-${format}`;
            for (const optionValue of value) {
              const option = document.createElement("option");
              option.value = optionValue === false ? "" : String(optionValue);
              select.appendChild(option);
            }
            this.toolbarContainer.appendChild(select);
            continue;
          }
          const button = document.createElement("button");
          button.className = `ql-${format}`;
          button.setAttribute("value", String(value));
          this.toolbarContainer.appendChild(button);
        }
      }
      quillInstances.push(this);
    }
  }
  MockQuill.events = {
    SCROLL_UPDATE: "scroll-update",
    SCROLL_OPTIMIZE: "scroll-optimize",
  };
  return { default: MockQuill };
});

import Memo from "@features/memos/components/Memo.svelte";
import { pendingMemoDrafts } from "@features/memos/stores/pending_drafts";

async function waitForMemoComponent() {
  await waitFor(
    () => {
      expect(document.querySelector(".memo-host").firstElementChild).toBeInTheDocument();
    },
    { timeout: 40000 }
  );
}

async function renderMemo(props = {}) {
  const result = render(Memo, { props });
  await waitForMemoComponent();
  return result;
}

async function renderMarkdownMemo(props = {}) {
  const result = render(Memo, {
    props: {
      saveMemo: vi.fn(),
      content: "",
      ...props,
    },
  });
  await waitForMemoComponent();
  return result;
}

async function openMarkdownEditor(props = {}) {
  await renderMarkdownMemo(props);
  await chooseMarkdownMode("edit");
  await waitFor(() => {
    expect(document.querySelector(".cm-editor")).toBeInTheDocument();
  });
  return EditorView.findFromDOM(document.querySelector(".cm-editor"));
}

async function chooseMarkdownMode(mode) {
  const trigger = document.querySelector(".memo-mode-trigger");
  expect(trigger).toBeInTheDocument();
  await fireEvent.click(trigger);
  const option = document.querySelector(`.memo-mode-option[data-mode="${mode}"]`);
  expect(option).toBeInTheDocument();
  await fireEvent.click(option);
}

function markdownToolButton(label) {
  return document.querySelector(`button[aria-label="${label}"]`);
}

/** ツールバーの「表」メニューから項目を選ぶ。 */
async function chooseMarkdownTableAction(label) {
  const trigger = document.querySelector('button[aria-label="表"]');
  expect(trigger).toBeInTheDocument();
  await fireEvent.click(trigger);
  const item = [...document.querySelectorAll(".tool-menu-item")].find(
    (candidate) => candidate.textContent.trim() === label
  );
  expect(item).toBeTruthy();
  await fireEvent.click(item);
}

/** 見出しメニューから見出しレベルを選ぶ。 */
async function chooseMarkdownHeading(label) {
  const trigger = document.querySelector('button[aria-label="見出し"]');
  expect(trigger).toBeInTheDocument();
  await fireEvent.click(trigger);
  const item = [...document.querySelectorAll(".tool-menu-item")].find(
    (candidate) => candidate.textContent.trim() === label
  );
  expect(item).toBeTruthy();
  await fireEvent.click(item);
}

describe("Memo mode routing", () => {
  test("recovers a failed body after unmount and retries it without losing edits", async () => {
    const key = "recovery-test:node";
    const reject = vi.fn().mockResolvedValue(false);
    const first = await renderMarkdownMemo({
      content: "original",
      draftKey: key,
      saveMemo: reject,
    });
    await chooseMarkdownMode("edit");
    const view = EditorView.findFromDOM(document.querySelector(".cm-editor"));
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "unsaved body" } });
    expect(await first.component.flush()).toBe(false);
    first.unmount();
    await waitFor(() => expect(pendingMemoDrafts.get(key)?.content).toBe("unsaved body"));
    const save = vi.fn().mockResolvedValue(true);
    const second = await renderMarkdownMemo({ content: "original", draftKey: key, saveMemo: save });
    await waitFor(() =>
      expect(document.querySelector(".preview")).toHaveTextContent("unsaved body")
    );
    expect(await second.component.flush()).toBe(true);
    expect(save).toHaveBeenCalledWith("unsaved body");
    expect(pendingMemoDrafts.has(key)).toBe(false);
  }, 60000);

  beforeEach(() => {
    quillInstances.length = 0;
    window.electronAPI = { openExternalLink: vi.fn() };
  });

  afterEach(() => {
    delete window.electronAPI;
  });

  test("uses the Markdown editor by default", async () => {
    await renderMarkdownMemo({ content: "# Workspace" });

    expect(quillInstances).toHaveLength(0);
    expect(document.querySelector(".preview-mode")).toBeInTheDocument();
    expect(document.querySelector(".preview h1")).toHaveTextContent("Workspace");
  }, 30000);

  test("uses the Markdown editor when the format is markdown", async () => {
    await renderMemo({
      saveMemo: vi.fn(),
      content: "# Markdown body",
      format: "markdown",
    });

    expect(quillInstances).toHaveLength(0);
    expect(document.querySelector(".preview h1")).toHaveTextContent("Markdown body");
  });

  test("uses a monospace-friendly font stack in the Markdown editor", async () => {
    await openMarkdownEditor({ content: "| A | B |\n| --- | --- |\n| 1 | 2 |" });
    const scroller = document.querySelector(".cm-scroller");

    expect(getComputedStyle(scroller).fontFamily).toContain("BIZ UD");
    expect(getComputedStyle(scroller).fontFamily).toContain("Consolas");
  });

  test("keeps the Markdown toolbar on one row of buttons and menus", async () => {
    const view = await openMarkdownEditor({ content: "Title" });
    const headingTrigger = document.querySelector('button[aria-label="見出し"]');

    expect(headingTrigger).toBeInTheDocument();
    // ネイティブ select は使わない（狭いペインで 2 段に折り返していた）。
    expect(document.querySelector(".toolbar select")).not.toBeInTheDocument();
    expect(
      [...document.querySelector(".toolbar").querySelectorAll("button")].map((control) =>
        control.getAttribute("aria-label")
      )
    ).toEqual([
      "見出し",
      "太字",
      "斜体",
      "インラインコード",
      "リンク",
      "箇条書き",
      "引用",
      "コードブロック",
      "字下げ解除",
      "字下げ",
      "表",
      "その他の編集操作",
    ]);
    expect(markdownToolButton("Heading 1")).not.toBeInTheDocument();
    expect(markdownToolButton("Checklist")).not.toBeInTheDocument();
    expect(markdownToolButton("表を挿入")).not.toBeInTheDocument();
    // 「保存要求済み」の文字列はツールバーに出さない（点と読み上げのみ）。
    expect(document.querySelector(".save-status")).not.toBeInTheDocument();

    await chooseMarkdownHeading("見出し 2");
    expect(view.state.doc.toString()).toBe("## Title");
    // トリガーは幅を取らない短縮表示（H2）、正式名は title に入れる。
    expect(headingTrigger.textContent).toContain("H2");
    expect(headingTrigger.getAttribute("title")).toContain("見出し 2");

    await chooseMarkdownHeading("本文");
    expect(view.state.doc.toString()).toBe("Title");
  });

  test("uses the Quill editor when the format is quill", async () => {
    await renderMemo({
      saveMemo: vi.fn(),
      content: { ops: [{ insert: "workspace quill\n" }] },
      format: "quill",
    });

    expect(quillInstances).toHaveLength(1);
    expect(document.querySelector(".cm-editor")).not.toBeInTheDocument();
    expect(quillInstances[0].options.modules.table).toBe(true);
    expect(quillInstances[0].options.modules.toolbar.container).toEqual([
      [{ header: [1, 2, false] }],
      ["bold", "italic", "code"],
      ["link", { list: "bullet" }, "blockquote", "code-block"],
    ]);
    expect(
      quillInstances[0].toolbarContainer.querySelector('select[aria-label="表"]')
    ).toBeInTheDocument();
  });

  test("limits the Quill toolbar to shared Markdown-compatible controls", async () => {
    await renderMemo({ saveMemo: vi.fn(), content: "", format: "quill" });
    const toolbar = JSON.stringify(quillInstances[0].options.modules.toolbar.container);

    for (const unsupported of [
      "font",
      "color",
      "background",
      "underline",
      "strike",
      "script",
      "indent",
      "align",
      "image",
      "ordered",
      "clean",
    ]) {
      expect(toolbar).not.toContain(unsupported);
    }

    expect(toolbar).toContain("header");
    expect(toolbar).toContain("bold");
    expect(toolbar).toContain("italic");
    expect(toolbar).toContain("code");
    expect(toolbar).toContain("blockquote");
    expect(toolbar).toContain("bullet");
    expect(toolbar).toContain("link");
    expect(quillInstances[0].toolbarContainer.querySelectorAll("button.ql-table")).toHaveLength(0);
    expect(
      quillInstances[0].toolbarContainer.querySelector('select[aria-label="表"]')
    ).toBeInTheDocument();
  });

  test("uses a Quill table dropdown with all table actions", async () => {
    await renderMemo({ saveMemo: vi.fn(), content: "", format: "quill" });
    const select = quillInstances[0].toolbarContainer.querySelector('select[aria-label="表"]');

    expect(select).toBeInTheDocument();
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "表",
      "表を挿入",
      "行を上に追加",
      "行を下に追加",
      "列を左に追加",
      "列を右に追加",
      "行を削除",
      "列を削除",
      "表を削除",
    ]);
    expect(quillInstances[0].toolbarContainer.querySelectorAll("button.ql-table")).toHaveLength(0);

    // Regression: interacting with the dropdown blurs the editor, so
    // getSelection() is null. The action must refocus + restore a selection so
    // the table module (which no-ops on a null range) still runs.
    expect(quillInstances[0].getSelection()).toBeNull();
    await fireEvent.change(select, { target: { value: "delete-column" } });

    expect(quillInstances[0].focus).toHaveBeenCalled();
    expect(quillInstances[0].setSelection).toHaveBeenCalled();
    expect(quillInstances[0].tableModule.deleteColumn).toHaveBeenCalledTimes(1);
    expect(select.value).toBe("");
  });

  test("installs a visible-space layer without replacing Quill editor text", async () => {
    await renderMemo({
      saveMemo: vi.fn(),
      content: " leading　full",
      format: "quill",
    });

    expect(document.querySelector(".quill-visible-space-layer")).toBeInTheDocument();
    expect(quillInstances[0].root.textContent).toBe(" leading　full");
  });

  test("clears stale Quill visible-space markers while composing full-width text", async () => {
    await renderMemo({
      saveMemo: vi.fn(),
      content: "a 　b",
      format: "quill",
    });
    const quill = quillInstances[0];
    const layer = document.querySelector(".quill-visible-space-layer");

    expect(layer).toBeInTheDocument();
    layer.appendChild(document.createElement("span"));
    expect(layer.childElementCount).toBe(1);

    await fireEvent.compositionStart(quill.root);
    expect(layer.childElementCount).toBe(0);
  });

  test("observes Quill editor resizes for visible-space placement", async () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    const observe = vi.fn();
    const disconnect = vi.fn();
    globalThis.ResizeObserver = vi.fn(function MockResizeObserver() {
      this.observe = observe;
      this.disconnect = disconnect;
    });

    try {
      const result = await renderMemo({
        saveMemo: vi.fn(),
        content: " leading　full",
        format: "quill",
      });
      const quill = quillInstances[0];

      expect(observe).toHaveBeenCalledWith(quill.root.parentElement);
      expect(observe).toHaveBeenCalledWith(quill.root);

      result.unmount();
      expect(disconnect).toHaveBeenCalled();
    } finally {
      if (originalResizeObserver) {
        globalThis.ResizeObserver = originalResizeObserver;
      } else {
        delete globalThis.ResizeObserver;
      }
    }
  });

  test("adds distinct Quill inline and block code toolbar buttons", async () => {
    await renderMemo({ saveMemo: vi.fn(), content: "", format: "quill" });
    const inlineCode = quillInstances[0].toolbarContainer.querySelector("button.ql-code");
    const codeBlock = quillInstances[0].toolbarContainer.querySelector("button.ql-code-block");

    expect(inlineCode).toHaveAttribute("title", "インラインコード");
    expect(codeBlock).toHaveAttribute("title", "コードブロック");
    expect(inlineCode.innerHTML).not.toBe(codeBlock.innerHTML);
  });

  test("saves Quill Delta content", async () => {
    const saveMemo = vi.fn();
    await renderMemo({ saveMemo, content: "", format: "quill" });
    const quill = quillInstances.at(-1);

    quill.handlers["text-change"]({}, {}, "user");
    await tick();

    expect(saveMemo).toHaveBeenCalledWith({ ops: [{ insert: "changed\n" }] });
  });

  test("keeps unsaved Quill input when a source refresh arrives after a failed save", async () => {
    const result = await renderMemo({
      saveMemo: vi.fn().mockResolvedValue(false),
      content: { ops: [{ insert: "original\n" }] },
      format: "quill",
    });
    const quill = quillInstances.at(-1);
    quill.handlers["text-change"]({}, {}, "user");
    await result.component.flush();
    quill.setContents.mockClear();
    await result.rerender({ content: { ops: [{ insert: "external\n" }] } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(quill.setContents).not.toHaveBeenCalled();
  });

  test("does not reapply matching Quill Delta after a user edit", async () => {
    const saveMemo = vi.fn();
    const result = await renderMemo({
      saveMemo,
      content: { ops: [{ insert: "before\n" }] },
      format: "quill",
    });
    const quill = quillInstances.at(-1);

    try {
      vi.useFakeTimers();
      class MockDelta {
        constructor(ops) {
          this.ops = ops;
        }
      }

      quill.setContents.mockClear();
      quill.setSelection.mockClear();
      quill.hasFocus = vi.fn(() => true);
      quill.getSelection = vi.fn(() => ({ index: 8, length: 0 }));
      quill.getLength = vi.fn(() => 9);
      quill.getContents = vi.fn(() => new MockDelta([{ insert: "changed\n" }]));

      quill.handlers["text-change"]({}, {}, "user");
      await tick();

      expect(saveMemo).toHaveBeenCalledWith({ ops: [{ insert: "changed\n" }] });

      await result.rerender({
        saveMemo,
        content: { ops: [{ insert: "changed\n" }] },
        format: "quill",
      });
      await tick();
      vi.advanceTimersByTime(150);
      await tick();

      expect(quill.setContents).not.toHaveBeenCalled();
      expect(quill.setSelection).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Markdown Memo - view mode", () => {
  let saveMemo;

  beforeEach(() => {
    quillInstances.length = 0;
    saveMemo = vi.fn();
    window.electronAPI = {
      openExternalLink: vi.fn(),
      openImageExternal: vi.fn().mockResolvedValue({ success: true }),
      openImageWindow: vi.fn(),
    };
  });

  afterEach(() => {
    delete window.electronAPI;
  });

  test("renders a body with content in view mode by default (no CM6 editor)", async () => {
    await renderMarkdownMemo({ saveMemo, content: "読むための本文" });
    expect(document.querySelector(".cm-editor")).not.toBeInTheDocument();
    expect(document.querySelector(".preview-mode")).toBeInTheDocument();
    const modeTrigger = document.querySelector(".memo-mode-trigger");
    expect(modeTrigger).toHaveAttribute("aria-label", "メモ表示モード：プレビュー");
    expect(modeTrigger.querySelector(".memo-mode-icon svg")).toBeInTheDocument();

    await fireEvent.click(modeTrigger);
    expect(
      [...document.querySelectorAll(".memo-mode-option-label")].map((node) => node.textContent)
    ).toEqual(["プレビュー", "編集", "分割"]);
  });

  // 空の本文（作ったばかりのノードなど）は、すぐ書けるよう編集で開く。
  // ツリーで名前を入れている最中かもしれないので、フォーカスは取らない。
  test("opens an empty body in the editor without taking focus", async () => {
    await renderMarkdownMemo({ saveMemo, content: "" });
    await waitFor(() => expect(document.querySelector(".cm-editor")).toBeInTheDocument());
    expect(document.activeElement?.closest(".cm-editor")).toBeFalsy();
  });

  test("shows placeholder when an empty body is switched to preview", async () => {
    await renderMarkdownMemo({ saveMemo, content: "" });
    await waitFor(() => expect(document.querySelector(".cm-editor")).toBeInTheDocument());
    await chooseMarkdownMode("preview");
    expect(document.querySelector(".placeholder")).toBeInTheDocument();
    expect(document.querySelector(".preview-mode")).toHaveClass("emptyContent");
  });

  // 中身のある本文は、ダブルクリックか Enter で編集に入る（メニューを開かなくてよい）。
  test("double-click or Enter on the preview enters edit mode", async () => {
    await renderMarkdownMemo({
      saveMemo,
      content: "# 見出し\n\n本文と [リンク](https://example.com)",
    });
    const preview = document.querySelector(".preview");
    // リンクの上では編集に入らない（リンクの操作を優先する）。
    await fireEvent.dblClick(preview.querySelector("a"));
    expect(document.querySelector(".cm-editor")).toBeNull();
    await fireEvent.dblClick(preview.querySelector("h1"));
    await waitFor(() => expect(document.querySelector(".cm-editor")).toBeInTheDocument());

    await chooseMarkdownMode("preview");
    await waitFor(() => expect(document.querySelector(".cm-editor")).toBeNull());
    const again = document.querySelector(".preview");
    again.focus();
    await fireEvent.keyDown(again, { key: "Enter" });
    await waitFor(() => expect(document.querySelector(".cm-editor")).toBeInTheDocument());
  });

  test("renders markdown content as HTML in view mode", async () => {
    await renderMarkdownMemo({ saveMemo, content: "# Hello\n\nWorld" });
    const preview = document.querySelector(".preview");
    expect(preview).toBeInTheDocument();
    expect(preview.querySelector("h1")).toHaveTextContent("Hello");
  });

  test("sanitizes executable Markdown HTML while keeping safe formatting", async () => {
    await renderMarkdownMemo({
      saveMemo,
      content:
        '<details open><summary>More</summary><b style="color:red" onclick="alert(1)">Safe text</b></details>' +
        '<img src="x" onerror="window.electronAPI.wsDeleteProject(\'/tmp\')">' +
        "<script>window.electronAPI.wsDeleteProject('/tmp')</script>" +
        '<iframe src="https://example.com"></iframe>',
    });

    const preview = document.querySelector(".preview");
    expect(preview.querySelector("details")).toHaveTextContent("MoreSafe text");
    expect(preview.querySelector("b")).not.toHaveAttribute("style");
    expect(preview.querySelector("b")).not.toHaveAttribute("onclick");
    expect(preview.querySelector("img")).not.toHaveAttribute("onerror");
    expect(preview.querySelector("script")).not.toBeInTheDocument();
    expect(preview.querySelector("iframe")).not.toBeInTheDocument();
  });

  test("removes dangerous link and data-image protocols from Markdown HTML", async () => {
    await renderMarkdownMemo({
      saveMemo,
      content:
        '<a href="javascript:alert(1)">Bad link</a>' +
        '<img alt="bad" src="data:image/svg+xml,<svg onload=alert(1)></svg>">' +
        '<img alt="local" src="file:///C:/private.txt">',
    });

    const preview = document.querySelector(".preview");
    expect(preview.querySelector("a")).not.toHaveAttribute("href");
    expect(preview.querySelector('img[alt="bad"]')).not.toHaveAttribute("src");
    expect(preview.querySelector('img[alt="local"]')).not.toHaveAttribute("src");
  });

  test("keeps Markdown task-list checkboxes after sanitizing", async () => {
    await renderMarkdownMemo({ saveMemo, content: "- [ ] Todo\n- [x] Done" });

    const checkboxes = document.querySelectorAll('.preview input[type="checkbox"]');
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]).not.toBeChecked();
    expect(checkboxes[1]).toBeChecked();
  });

  // marked はチェックリストに class を付けないので、付けないとチェックが本文に書き戻されなかった。
  test("marks Markdown task lists and writes a checked box back to the body", async () => {
    await renderMarkdownMemo({ saveMemo, content: "- [ ] Todo\n- [x] Done" });

    const items = document.querySelectorAll(".preview li");
    expect(items[0]).toHaveClass("task-list-item");
    expect(items[0].parentElement).toHaveClass("contains-task-list");
    await fireEvent.click(document.querySelector('.preview input[type="checkbox"]'));
    await waitFor(() => expect(saveMemo).toHaveBeenCalledWith("- [x] Todo\n- [x] Done"));
  });

  // コードブロックの行番号は code の外に置き、読み上げにもコピーにも入れない。1 行だけなら出さない。
  test("numbers code block lines outside the code, and copies the code without them", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await renderMarkdownMemo({
      saveMemo,
      content: "```js\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```\n\n```\none line\n```",
    });

    const [multi, single] = document.querySelectorAll(".preview pre");
    const gutter = multi.querySelector(".code-gutter");
    expect(multi).toHaveClass("has-line-numbers");
    expect(gutter).toHaveAttribute("aria-hidden", "true");
    expect(Array.from(gutter.children).map((number) => number.textContent)).toEqual([
      "1",
      "2",
      "3",
    ]);
    expect(multi.querySelector("code").textContent).not.toMatch(/^1/);
    expect(single.querySelector(".code-gutter")).toBeNull();

    await fireEvent.click(multi.querySelector(".copy-btn"));
    expect(writeText).toHaveBeenCalledWith(expect.not.stringMatching(/\n$/));
    expect(writeText.mock.calls[0][0]).toContain("const a = 1;");
    expect(writeText.mock.calls[0][0]).not.toMatch(/^1/);
  });

  test("renders wiki links with resolved state when memo exists", async () => {
    await renderMarkdownMemo({
      saveMemo,
      content: "[[Daily Notes]] and [[Missing Note]]",
      memoTitles: ["Daily Notes"],
    });

    const links = document.querySelectorAll(".preview .wiki-link");
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveClass("is-resolved");
    expect(links[1]).toHaveClass("is-unresolved");
  });

  test("resolves workspace image paths to previewable file URLs", async () => {
    const resolveAsset = vi
      .fn()
      .mockResolvedValue("file:///C:/workspace/project/task-1/assets/diagram.png");

    await renderMarkdownMemo({
      saveMemo,
      resolveAsset,
      content: "![Diagram](./assets/diagram.png)",
    });

    await waitFor(() => {
      const image = document.querySelector(".preview img");
      expect(image).toBeInTheDocument();
      expect(image.getAttribute("src")).toBe(
        "file:///C:/workspace/project/task-1/assets/diagram.png"
      );
    });
  });

  test("opens a rendered workspace image with the operating system default app", async () => {
    const resolveAsset = vi
      .fn()
      .mockResolvedValue("file:///C:/workspace/project/task-1/assets/diagram.png");

    await renderMarkdownMemo({
      saveMemo,
      resolveAsset,
      content: "![Diagram](./assets/diagram.png)",
    });

    let image;
    await waitFor(() => {
      image = document.querySelector(".preview img");
      expect(image.getAttribute("src")).toBe(
        "file:///C:/workspace/project/task-1/assets/diagram.png"
      );
    });
    await fireEvent.click(image);

    expect(window.electronAPI.openImageExternal).toHaveBeenCalledWith(
      "file:///C:/workspace/project/task-1/assets/diagram.png"
    );
    expect(window.electronAPI.openImageWindow).not.toHaveBeenCalled();
  });

  test("markdown preview image relies on the static CSS cap, not a JS-set per-image variable", async () => {
    // Image sizing was previously driven by a JS path that measured each
    // image's naturalWidth and pushed it into a `--memo-preview-image-max-width`
    // inline custom property. That created a visible size mismatch between
    // Preview-only and Split modes (different containers, different
    // computed widths) and was replaced with a static `max-width: min(100%, 32rem)`
    // rule in CSS. This regression test fails fast if the per-image JS hook
    // is reintroduced.
    await renderMarkdownMemo({ saveMemo, content: "![Diagram](data:image/png;base64,AAAA)" });

    const image = document.querySelector(".preview img");
    expect(image).toBeInTheDocument();

    Object.defineProperty(image, "naturalWidth", { configurable: true, value: 640 });
    await fireEvent.load(image);

    expect(image.style.getPropertyValue("--memo-preview-image-max-width")).toBe("");
  }, 30000);

  test("converts legacy Quill Delta object to readable markdown text in workspace view", async () => {
    const delta = { ops: [{ insert: "hello" }, { insert: "\nworld" }] };
    await renderMarkdownMemo({ saveMemo, content: delta });
    expect(document.querySelector(".preview")).toHaveTextContent("hello");
    expect(document.querySelector(".preview")).toHaveTextContent("world");
    expect(document.querySelector(".preview")).not.toHaveTextContent('"ops"');
  });

  test("readOnly: no placeholder shown when empty", async () => {
    await renderMarkdownMemo({ saveMemo, content: "", readOnly: true });
    expect(document.querySelector(".placeholder")).not.toBeInTheDocument();
    expect(document.querySelector(".preview-mode")).toHaveClass("emptyContent");
  });
});

describe("Markdown Memo - edit mode", () => {
  let saveMemo;

  beforeEach(() => {
    quillInstances.length = 0;
    saveMemo = vi.fn();
    window.electronAPI = {};
  });

  afterEach(() => {
    delete window.electronAPI;
  });

  test("choosing edit mode shows only the CM6 editor", async () => {
    await renderMarkdownMemo({ saveMemo, content: "hello" });
    await chooseMarkdownMode("edit");
    await waitFor(() => {
      expect(document.querySelector(".cm-editor")).toBeInTheDocument();
    });
    expect(document.querySelector(".markdown-split-resizer")).not.toBeInTheDocument();
    expect(document.querySelector(".live-preview")).not.toBeInTheDocument();
  });

  test("installs a visible-space layer without replacing Markdown editor text", async () => {
    await openMarkdownEditor({ saveMemo, content: " leading　full" });

    expect(document.querySelector(".cm-visibleSpaceLayer")).toBeInTheDocument();
    expect(document.querySelector(".cm-content").textContent).toBe(" leading　full");
  });

  test("keeps the caret after a full-width space in the Markdown editor", async () => {
    const view = await openMarkdownEditor({ saveMemo, content: "" });

    view.dispatch({
      changes: { from: 0, insert: "　" },
      selection: { anchor: 1 },
      userEvent: "input.type",
    });
    await tick();

    expect(view.state.doc.toString()).toBe("　");
    expect(view.state.selection.main.from).toBe(1);
  });

  test("inserts a Markdown table from the edit toolbar", async () => {
    const view = await openMarkdownEditor({ saveMemo, content: "" });

    await chooseMarkdownTableAction("表を挿入");
    await tick();

    expect(view.state.doc.toString()).toBe(
      "| Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |"
    );
  });

  test("edits Markdown table rows and columns from the edit toolbar", async () => {
    const initialTable = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const view = await openMarkdownEditor({ saveMemo, content: initialTable });

    view.dispatch({ selection: { anchor: initialTable.indexOf("2") } });
    await chooseMarkdownTableAction("列を右に追加");
    await tick();
    expect(view.state.doc.toString()).toBe(
      "| A   | B   |     |\n| --- | --- | --- |\n| 1   | 2   |     |"
    );

    await chooseMarkdownTableAction("列を削除");
    await tick();
    expect(view.state.doc.toString()).toBe("| A   | B   |\n| --- | --- |\n| 1   | 2   |");

    await chooseMarkdownTableAction("行を下に追加");
    await tick();
    expect(view.state.doc.toString()).toBe(
      "| A   | B   |\n| --- | --- |\n| 1   | 2   |\n|     |     |"
    );

    await chooseMarkdownTableAction("行を削除");
    await tick();
    expect(view.state.doc.toString()).toBe("| A   | B   |\n| --- | --- |\n| 1   | 2   |");

    await chooseMarkdownTableAction("表を削除");
    await tick();
    expect(view.state.doc.toString()).toBe("");
  });

  test("inserts Markdown table rows above and columns left from the edit toolbar", async () => {
    const initialTable = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const view = await openMarkdownEditor({ saveMemo, content: initialTable });

    view.dispatch({ selection: { anchor: initialTable.indexOf("2") } });
    await chooseMarkdownTableAction("行を上に追加");
    await tick();
    expect(view.state.doc.toString()).toBe(
      "| A   | B   |\n| --- | --- |\n|     |     |\n| 1   | 2   |"
    );

    await chooseMarkdownTableAction("列を左に追加");
    await tick();
    expect(view.state.doc.toString()).toBe(
      "| A   |     | B   |\n| --- | --- | --- |\n|     |     |     |\n| 1   |     | 2   |"
    );
  });

  test("keeps Markdown table controls working for one-column tables", async () => {
    const initialTable = "| A |\n| --- |\n| 1 |";
    const view = await openMarkdownEditor({ saveMemo, content: initialTable });

    view.dispatch({ selection: { anchor: initialTable.indexOf("1") } });
    await chooseMarkdownTableAction("行を下に追加");
    await tick();
    expect(view.state.doc.toString()).toBe("| A   |\n| --- |\n| 1   |\n|     |");

    await chooseMarkdownTableAction("列を右に追加");
    await tick();
    expect(view.state.doc.toString()).toBe(
      "| A   |     |\n| --- | --- |\n| 1   |     |\n|     |     |"
    );

    await chooseMarkdownTableAction("列を削除");
    await tick();
    expect(view.state.doc.toString()).toBe("| A   |\n| --- |\n| 1   |\n|     |");

    await chooseMarkdownTableAction("行を削除");
    await tick();
    expect(view.state.doc.toString()).toBe("| A   |\n| --- |\n| 1   |");

    await chooseMarkdownTableAction("表を削除");
    await tick();
    expect(view.state.doc.toString()).toBe("");
  });

  // Ctrl+K はアプリ全体の「探す」なので、本文の中のリンクは Ctrl+Shift+K。
  test("Ctrl+Shift+K inserts a link, and Ctrl+K is left to the app", async () => {
    const view = await openMarkdownEditor({ saveMemo, content: "資料" });
    view.dispatch({ selection: { anchor: 0, head: 2 } });
    await fireEvent.keyDown(view.contentDOM, { key: "k", keyCode: 75, ctrlKey: true });
    expect(view.state.doc.toString()).toBe("資料");
    await fireEvent.keyDown(view.contentDOM, {
      key: "K",
      keyCode: 75,
      ctrlKey: true,
      shiftKey: true,
    });
    expect(view.state.doc.toString()).toBe("[資料](url)");
  });

  test("formats Markdown tables and moves cells with Tab", async () => {
    const initialTable = "| Name | 値 |\n| --- | --- |\n| A | 12 |";
    const view = await openMarkdownEditor({ saveMemo, content: initialTable });

    view.dispatch({ selection: { anchor: initialTable.indexOf("12") } });
    await fireEvent.keyDown(view.contentDOM, { key: "Tab" });
    await tick();

    expect(view.state.doc.toString()).toBe(
      "| Name | 値  |\n| ---- | --- |\n| A    | 12  |\n|      |     |"
    );

    const newRowCellPosition = view.state.doc.toString().lastIndexOf("|      |");
    expect(view.state.selection.main.from).toBeGreaterThan(newRowCellPosition);
  });

  test("indents and outdents Markdown list items by one level with Tab", async () => {
    const initialContent = "- parent\n- child";
    const view = await openMarkdownEditor({ saveMemo, content: initialContent });
    view.dispatch({ selection: { anchor: initialContent.length } });

    await fireEvent.keyDown(view.contentDOM, { key: "Tab" });
    await tick();
    expect(view.state.doc.toString()).toBe("- parent\n  - child");

    await fireEvent.keyDown(view.contentDOM, { key: "Tab", shiftKey: true });
    await tick();
    expect(view.state.doc.toString()).toBe(initialContent);
  });

  test("continues Markdown list markup with Enter", async () => {
    const initialContent = "- first";
    const view = await openMarkdownEditor({ saveMemo, content: initialContent });
    view.dispatch({ selection: { anchor: initialContent.length } });

    await fireEvent.keyDown(view.contentDOM, { key: "Enter" });
    await tick();

    expect(view.state.doc.toString()).toBe("- first\n- ");
  });

  test.each([
    ["1. first", "1. first\n2. "],
    ["- [x] done", "- [x] done\n- [ ] "],
    ["> quote", "> quote\n> "],
  ])("continues ordered, checklist, and quote markup from %s", async (content, expected) => {
    const view = await openMarkdownEditor({ saveMemo, content });
    view.dispatch({ selection: { anchor: content.length } });

    await fireEvent.keyDown(view.contentDOM, { key: "Enter" });
    await tick();

    expect(view.state.doc.toString()).toBe(expected);
  });

  test("exits an empty list item with Enter", async () => {
    const content = "- first\n- ";
    const view = await openMarkdownEditor({ saveMemo, content });
    view.dispatch({ selection: { anchor: content.length } });

    await fireEvent.keyDown(view.contentDOM, { key: "Enter" });
    await tick();

    expect(view.state.doc.toString()).toBe("- first\n");
  });

  test("inserts a Markdown hard break with Shift+Enter", async () => {
    const initialContent = "first line";
    const view = await openMarkdownEditor({ saveMemo, content: initialContent });
    view.dispatch({ selection: { anchor: initialContent.length } });

    await fireEvent.keyDown(view.contentDOM, { key: "Enter", shiftKey: true });
    await tick();

    expect(view.state.doc.toString()).toBe("first line  \n");
    expect(view.state.selection.main.from).toBe("first line  \n".length);
  });

  test("suggests memo titles after a wiki-link opener", async () => {
    await renderMarkdownMemo({
      saveMemo,
      content: "",
      memoTitles: ["Daily Notes", "Research Log"],
    });
    await chooseMarkdownMode("edit");
    await waitFor(() => {
      expect(document.querySelector(".cm-editor")).toBeInTheDocument();
    });

    const view = EditorView.findFromDOM(document.querySelector(".cm-editor"));
    view.focus();
    view.dispatch({
      changes: { from: 0, insert: "[[" },
      selection: { anchor: 2 },
      userEvent: "input.type",
    });
    startCompletion(view);

    await waitFor(() => {
      expect(document.querySelector(".cm-tooltip-autocomplete")).toHaveTextContent("Daily Notes");
      expect(document.querySelector(".cm-tooltip-autocomplete")).toHaveTextContent("Research Log");
    });
  });

  test("does not suggest the current memo title after a wiki-link opener", async () => {
    await renderMarkdownMemo({
      saveMemo,
      content: "",
      memoTitles: ["Daily Notes", "Research Log"],
      currentMemoTitle: "Daily Notes",
    });
    await chooseMarkdownMode("edit");
    await waitFor(() => {
      expect(document.querySelector(".cm-editor")).toBeInTheDocument();
    });

    const view = EditorView.findFromDOM(document.querySelector(".cm-editor"));
    view.focus();
    view.dispatch({
      changes: { from: 0, insert: "[[" },
      selection: { anchor: 2 },
      userEvent: "input.type",
    });
    startCompletion(view);

    await waitFor(() => {
      const tooltip = document.querySelector(".cm-tooltip-autocomplete");
      expect(tooltip).toHaveTextContent("Research Log");
      expect(tooltip).not.toHaveTextContent("Daily Notes");
    });
  });

  test("edit mode shows the same mode dropdown", async () => {
    await renderMarkdownMemo({ saveMemo, content: "hello" });
    await chooseMarkdownMode("edit");
    await waitFor(() => {
      expect(document.querySelector(".memo-mode-trigger")).toHaveAttribute(
        "aria-label",
        "メモ表示モード：編集"
      );
    });
  });

  test("choosing split mode shows editor and live preview", async () => {
    await renderMarkdownMemo({ saveMemo, content: "# hello" });
    await chooseMarkdownMode("split");
    await waitFor(() => {
      expect(document.querySelector(".cm-editor")).toBeInTheDocument();
      expect(document.querySelector(".markdown-split-resizer")).toBeInTheDocument();
      expect(document.querySelector(".live-preview .preview h1")).toHaveTextContent("hello");
    });
  });

  test("lets the markdown editor and preview split be resized with the keyboard", async () => {
    await renderMarkdownMemo({ saveMemo, content: "hello" });
    await chooseMarkdownMode("split");
    await waitFor(() => {
      expect(document.querySelector(".markdown-split-resizer")).toBeInTheDocument();
    });

    const editBody = document.querySelector(".edit-body");
    const resizer = document.querySelector(".markdown-split-resizer");

    expect(editBody.getAttribute("style")).toContain("--editor-pane-width: 55%");

    await fireEvent.keyDown(resizer, { key: "ArrowLeft" });
    expect(editBody.getAttribute("style")).toContain("--editor-pane-width: 50%");

    await fireEvent.keyDown(resizer, { key: "End" });
    expect(editBody.getAttribute("style")).toContain("--editor-pane-width: 72%");
  });

  test("choosing preview mode returns to view mode", async () => {
    await renderMarkdownMemo({ saveMemo, content: "hello" });
    await chooseMarkdownMode("edit");
    await waitFor(() =>
      expect(document.querySelector(".memo-mode-trigger")).toHaveAttribute(
        "aria-label",
        "メモ表示モード：編集"
      )
    );

    await chooseMarkdownMode("preview");
    await tick();

    expect(document.querySelector(".cm-editor")).not.toBeInTheDocument();
    expect(document.querySelector(".preview-mode")).toBeInTheDocument();
  });

  test("readOnly: clicking does not enter edit mode", async () => {
    await renderMarkdownMemo({ saveMemo, content: "hello", readOnly: true });
    await fireEvent.click(document.querySelector(".preview-mode"));
    await tick();
    expect(document.querySelector(".cm-editor")).not.toBeInTheDocument();
  });

  test("saveMemo is not called in readOnly mode", async () => {
    vi.useFakeTimers();
    await renderMarkdownMemo({ saveMemo, content: "text", readOnly: true });
    vi.runAllTimers();
    expect(saveMemo).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  test("switching back to preview mode without changes does not call saveMemo", async () => {
    await renderMarkdownMemo({ saveMemo, content: "hello" });
    await chooseMarkdownMode("edit");
    await waitFor(() =>
      expect(document.querySelector(".memo-mode-trigger")).toHaveAttribute(
        "aria-label",
        "メモ表示モード：編集"
      )
    );

    await chooseMarkdownMode("preview");
    await tick();

    expect(saveMemo).not.toHaveBeenCalled();
  });

  test("pasting an image saves it through saveImage and inserts markdown", async () => {
    const saveImage = vi.fn().mockResolvedValue("./assets/pasted-image.png");
    const originalGetClientRects = Range.prototype.getClientRects;
    Range.prototype.getClientRects = () => [];

    await renderMarkdownMemo({
      saveMemo,
      saveImage,
      content: "",
    });

    await chooseMarkdownMode("edit");
    await waitFor(() => {
      expect(document.querySelector(".cm-editor")).toBeInTheDocument();
    });

    const file = new File(["image-bytes"], "pasted-image.png", { type: "image/png" });
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: {
        items: [
          {
            type: "image/png",
            getAsFile: () => file,
          },
        ],
      },
    });

    document.querySelector(".cm-content").dispatchEvent(pasteEvent);

    await waitFor(() => {
      expect(saveImage).toHaveBeenCalledWith(file);
    });

    await waitFor(() => {
      expect(document.querySelector(".cm-content").textContent).toContain(
        "![pasted-image](./assets/pasted-image.png)"
      );
    });

    Range.prototype.getClientRects = originalGetClientRects;
  });
});

describe("Markdown Memo - link handling in preview", () => {
  let saveMemo;

  beforeEach(() => {
    quillInstances.length = 0;
    saveMemo = vi.fn();
    window.electronAPI = { openExternalLink: vi.fn() };
  });

  afterEach(() => {
    delete window.electronAPI;
  });

  test("clicking a markdown link opens it externally and does not enter edit mode", async () => {
    await renderMarkdownMemo({ saveMemo, content: "[Visit](https://example.com)" });
    const link = document.querySelector(".preview a");
    expect(link).toBeInTheDocument();

    await fireEvent.click(link);
    await tick();

    expect(window.electronAPI.openExternalLink).toHaveBeenCalledWith(
      expect.stringContaining("example.com")
    );
    expect(document.querySelector(".cm-editor")).not.toBeInTheDocument();
  });

  test("clicking a wiki link opens the target memo and does not enter edit mode", async () => {
    const openMemoLink = vi.fn();
    await renderMarkdownMemo({
      saveMemo,
      content: "[[Research Notes]]",
      memoTitles: ["Research Notes"],
      openMemoLink,
    });

    const link = document.querySelector(".preview a[data-memo-link]");
    expect(link).toBeInTheDocument();

    await fireEvent.click(link);
    await tick();

    expect(openMemoLink).toHaveBeenCalledWith("Research Notes");
    expect(window.electronAPI.openExternalLink).not.toHaveBeenCalled();
    expect(document.querySelector(".cm-editor")).not.toBeInTheDocument();
  });

  test("clicking an external wiki link opens it externally", async () => {
    await renderMarkdownMemo({ saveMemo, content: "[[https://example.com|Example]]" });
    const link = document.querySelector(".preview a");
    expect(link).toBeInTheDocument();

    await fireEvent.click(link);
    await tick();

    expect(window.electronAPI.openExternalLink).toHaveBeenCalledWith("https://example.com/");
  });

  test("clicking non-link preview area stays in preview mode", async () => {
    await renderMarkdownMemo({ saveMemo, content: "plain text" });
    await fireEvent.click(document.querySelector(".preview-mode"));
    await tick();
    expect(document.querySelector(".cm-editor")).not.toBeInTheDocument();
  });
});
