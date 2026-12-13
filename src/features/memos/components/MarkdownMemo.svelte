<script module lang="ts">
  // marked.use() の設定はモジュール読込時に一度だけ行う (下の instance <script> 参照)。
  import { userErrorMessage } from "@lib/utils/error_messages";
  import { Marked } from "marked";
  const marked = new Marked();
  let markedConfigured = false;
</script>

<script lang="ts">
  import { tick, onDestroy, onMount, untrack } from "svelte";
  import {
    Decoration,
    Direction,
    EditorView,
    ViewPlugin,
    crosshairCursor,
    drawSelection,
    keymap,
    layer,
    lineNumbers,
    placeholder,
    type DecorationSet,
    type LayerMarker,
    type ViewUpdate,
  } from "@codemirror/view";
  import {
    boxPasteChanges,
    displayWidth as boxDisplayWidth,
  } from "@features/memos/utils/box_editing";
  import {
    ChangeSet,
    EditorSelection,
    EditorState,
    type Text,
    type Range,
    type Transaction,
  } from "@codemirror/state";
  import {
    autocompletion,
    closeBrackets,
    closeBracketsKeymap,
    completionKeymap,
    type CompletionContext,
    type CompletionResult,
  } from "@codemirror/autocomplete";
  import {
    deleteMarkupBackward,
    insertNewlineContinueMarkupCommand,
    markdown,
    markdownLanguage,
  } from "@codemirror/lang-markdown";
  import {
    bracketMatching,
    indentUnit,
    syntaxHighlighting,
    syntaxTree,
    HighlightStyle,
  } from "@codemirror/language";
  import { tags as t } from "@lezer/highlight";
  import { languages } from "@codemirror/language-data";
  import {
    history,
    defaultKeymap,
    historyKeymap,
    indentLess,
    indentMore,
    insertNewline,
  } from "@codemirror/commands";
  import { undo, redo, selectAll } from "@codemirror/commands";
  import { formatDate, formatTime } from "@lib/utils/datetime_shortcuts";
  import { date_time_format } from "@stores/preferences";
  import {
    highlightSelectionMatches,
    openSearchPanel,
    search,
    searchKeymap,
  } from "@codemirror/search";
  import { markedHighlight } from "marked-highlight";
  import hljs from "highlight.js/lib/common";
  import mermaid from "mermaid";
  import quillIcons from "quill/ui/icons.js";
  import { toMarkdown } from "@features/memos/utils/memo_utils";
  import { linkDisplayText } from "@features/memos/utils/memo_links";
  import { sanitizeMarkdownHtml } from "@features/memos/utils/markdown_security";
  import {
    attachmentMarkdown,
    decodeAssetHref,
    isNodeAssetHref,
  } from "@features/memos/utils/attachment_links";
  import * as platform from "@lib/ipc/platform";
  import { theme } from "@stores/theme";
  import { saveStatus } from "@stores/ui";
  import "@features/memos/styles/hljs-theme.css";

  // Use a component-module parser so remounts and HMR cannot accumulate
  // highlight extensions on the shared parser used by format conversion.
  if (!markedConfigured) {
    markedConfigured = true;
    marked.use(
      markedHighlight({
        langPrefix: "hljs language-",
        highlight(code, lang) {
          const language = lang && hljs.getLanguage(lang) ? lang : "plaintext";
          return hljs.highlight(code, { language, ignoreIllegals: true }).value;
        },
      }),
      {
        gfm: true,
        breaks: false,
        tokenizer: {
          code() {
            return undefined;
          },
        },
        renderer: {
          checkbox({ checked }) {
            return `<input type="checkbox"${checked ? " checked" : ""}>`;
          },
        },
      }
    );
  }

  interface Props {
    saveMemo: (content: string) => unknown;
    content?: unknown;
    readOnly?: boolean;
    memoTitles?: string[];
    /**
     * `[[…]]` の補完候補（名前・入れる文字・所属）。渡されたら memoTitles より優先する。
     * 同じ名前のノードは、所属で見分けられるよう detail に出す。
     */
    memoLinkOptions?: { label: string; apply: string; detail?: string }[];
    currentMemoTitle?: string;
    openMemoLink?: ((title: string) => void) | undefined;
    saveImage?: ((file: File) => Promise<string | null>) | undefined;
    resolveAsset?: ((relativePath: string) => Promise<string | null>) | undefined;
    /** 本文の画像を、OS の既定のプログラムで開く（ノードのフォルダーの中の画像）。 */
    openAsset?: ((relativePath: string) => Promise<unknown>) | undefined;
    /**
     * 本文に落としたファイルを添付にする。足した添付（名前と本文に書く場所）を返す。
     * 渡されたときだけ、本文に落としたファイルを添付にしてリンクを書く。
     */
    attachFiles?:
      | ((files: File[]) => Promise<{ name: string; relativePath: string }[]>)
      | undefined;
  }

  let {
    saveMemo,
    content = "",
    readOnly = false,
    memoTitles = [],
    memoLinkOptions = [],
    currentMemoTitle = "",
    openMemoLink = undefined,
    saveImage = undefined,
    resolveAsset = undefined,
    openAsset = undefined,
    attachFiles = undefined,
  }: Props = $props();

  let container: HTMLElement | undefined = $state();
  let view: EditorView | null = null;
  let saveTimer: ReturnType<typeof setTimeout>;
  let isEditing = $state(false);
  let markdownMode: MarkdownMemoMode = $state("preview");
  let hasChanges = $state(false);
  let saveState: "clean" | "dirty" | "saved" | "saving" | "error" = $state("clean");

  let saveError = $state("");
  let pendingSave: Promise<boolean> | undefined;
  let saveVersion = 0;
  let currentContent = $state(untrack(() => toMarkdown(content)));
  let renderedHtml = $state("");
  let renderSequence = 0;
  let previewEl: HTMLElement | null = $state(null);
  let livePreviewEl: HTMLElement | null = $state(null);
  let editBody: HTMLElement | null = $state(null);
  let modeDropdownEl: HTMLElement | null = $state(null);
  let markdownSplitPercent = $state(55);
  let currentHeadingLevel = $state("normal");
  let modeMenuOpen = $state(false);
  /** ツールバーのドロップダウン。開いているものだけを覚える。 */
  let openToolbarMenu: "heading" | "table" | "more" | null = $state(null);
  let toolbarEl: HTMLElement | null = $state(null);

  const SPLIT_MIN_PERCENT = 30;
  const SPLIT_MAX_PERCENT = 72;
  const SPLIT_KEY_STEP = 5;
  const MARKDOWN_LAYOUT_KEY = "layout.markdown.editor";

  const EXTERNAL_LINK_PATTERN = /^(https?:\/\/|mailto:|file:\/\/)/i;
  // Quill 標準の `code` と `code-block` は同じ SVG (`<>`) で視覚的に区別できないため、
  // インラインは Quill 提供の `<>`、ブロックはフレーム付きの独自 SVG に差し替える。
  // ストローク/フィルのクラス指定は他の Quill アイコンに合わせる。
  const codeBlockIconSvg =
    '<svg viewbox="0 0 18 18">' +
    '<rect class="ql-stroke" x="2.5" y="3.5" width="13" height="11" rx="1.5" ry="1.5" fill="none"/>' +
    '<polyline class="ql-even ql-stroke" points="7 8 5.5 9.5 7 11"/>' +
    '<polyline class="ql-even ql-stroke" points="11 8 12.5 9.5 11 11"/>' +
    "</svg>";
  const toolbarIcons = {
    bold: quillIcons.bold,
    italic: quillIcons.italic,
    inlineCode: quillIcons.code,
    link: quillIcons.link,
    bulletList: quillIcons.list.bullet,
    quote: quillIcons.blockquote,
    codeBlock: codeBlockIconSvg,
    indent: quillIcons.indent["+1"],
    outdent: quillIcons.indent["-1"],
    table: quillIcons.table,
  };
  const tableActionOptions = [
    { value: "insert", label: "表を挿入" },
    { value: "row-above", label: "行を上に追加" },
    { value: "row-below", label: "行を下に追加" },
    { value: "column-left", label: "列を左に追加" },
    { value: "column-right", label: "列を右に追加" },
    { value: "delete-row", label: "行を削除" },
    { value: "delete-column", label: "列を削除" },
    { value: "delete-table", label: "表を削除" },
  ] as const;
  type TableAction = (typeof tableActionOptions)[number]["value"];
  type ToolbarMenuEntry =
    | { kind: "group"; label: string }
    | { kind: "item"; command: string; label: string };
  const headingOptions = [
    { command: "heading:0", label: "本文", short: "本文", level: "normal" },
    { command: "heading:1", label: "見出し 1", short: "H1", level: "1" },
    { command: "heading:2", label: "見出し 2", short: "H2", level: "2" },
  ];
  // 表はツールバーの独立したメニューに出す（「…」の奥に埋めると、行や列を
  // 足すたびに 2 手かかる）。セル移動も表の操作なのでここに置く。
  const tableMenuEntries: ToolbarMenuEntry[] = [
    ...tableActionOptions.map((action) => ({
      kind: "item" as const,
      command: `table:${action.value}`,
      label: action.label,
    })),
    { kind: "item", command: "next-cell", label: "次のセルへ" },
    { kind: "item", command: "previous-cell", label: "前のセルへ" },
  ];
  // ネイティブ select 3 つ（編集操作 / 見出し / 表）でツールバーの 3/4 が
  // 埋まり、狭いペインでは 2 段に折り返していた。よく使う操作はボタンで
  // 残し、たまにしか使わないものだけこの「…」にまとめる。
  /**
   * 幅が足りないとき、ツールバーから「…」へ移す書式のまとまり（右から順に）。
   * 折り返して 2 段になると本文の高さが変わって落ち着かないので、あふれた分は
   * 「…」の「書式」に入れる。ツールバーとメニューの両方には出さない。
   */
  const overflowGroups: { command: string; label: string }[][] = [
    [
      { command: "outdent", label: "字下げ解除" },
      { command: "indent", label: "字下げ" },
    ],
    [
      { command: "quote", label: "引用" },
      { command: "code-block", label: "コードブロック" },
    ],
    [
      { command: "link", label: "リンク" },
      { command: "bullet-list", label: "箇条書き" },
    ],
  ];
  /**
   * 「…」へ移したまとまりの数。見積もりでなく実際の幅で決める（密度・倍率・
   * 字の幅で必要な幅が変わるため）。広がったときは一度全部戻してから測り直す。
   */
  let collapsedGroups = $state(0);
  let toolbarHidden = $derived(
    new Set(overflowGroups.slice(0, collapsedGroups).flatMap((g) => g.map((i) => i.command)))
  );
  function toolbarOverflows(): boolean {
    if (!toolbarEl) return false;
    const limit = toolbarEl.getBoundingClientRect().right + 0.5;
    return Array.from(toolbarEl.children).some(
      (child) => child.getBoundingClientRect().right > limit
    );
  }
  let fitting = false;
  async function fitToolbar() {
    if (fitting || !toolbarEl) return;
    fitting = true;
    try {
      collapsedGroups = 0;
      await tick();
      while (collapsedGroups < overflowGroups.length && toolbarOverflows()) {
        collapsedGroups += 1;
        await tick();
      }
    } finally {
      fitting = false;
    }
  }
  $effect(() => {
    if (!toolbarEl || typeof ResizeObserver === "undefined") return;
    let lastWidth = -1;
    const observer = new ResizeObserver(() => {
      const width = toolbarEl?.clientWidth ?? 0;
      if (width === lastWidth) return;
      lastWidth = width;
      void fitToolbar();
    });
    observer.observe(toolbarEl);
    return () => observer.disconnect();
  });
  const moreMenuEntries: ToolbarMenuEntry[] = [
    { kind: "group", label: "編集" },
    { kind: "item", command: "undo", label: "元に戻す" },
    { kind: "item", command: "redo", label: "やり直し" },
    { kind: "item", command: "search", label: "本文を検索・置換 (Ctrl+F)" },
    { kind: "item", command: "all", label: "すべて選択" },
    { kind: "group", label: "挿入" },
    { kind: "item", command: "date", label: "日付" },
    { kind: "item", command: "time", label: "時刻" },
    { kind: "item", command: "break", label: "改行" },
    { kind: "item", command: "image", label: "画像" },
  ];
  let moreMenuWithOverflow = $derived<ToolbarMenuEntry[]>([
    ...(collapsedGroups > 0
      ? [
          { kind: "group" as const, label: "書式" },
          ...overflowGroups
            .slice(0, collapsedGroups)
            .reverse()
            .flat()
            .map((item) => ({ kind: "item" as const, ...item })),
        ]
      : []),
    ...moreMenuEntries,
  ]);
  // 他の Quill アイコンと同じく ql-fill を付ける。付けないと SVG 既定の黒で
  // 描かれ、Dark テーマの暗い帯の上でほとんど見えなくなる。
  const moreIconSvg =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<circle class="ql-fill" cx="5" cy="12" r="1.7"/>' +
    '<circle class="ql-fill" cx="12" cy="12" r="1.7"/>' +
    '<circle class="ql-fill" cx="19" cy="12" r="1.7"/></svg>';
  type MarkdownMemoMode = "preview" | "edit" | "split";
  type EditableMarkdownMemoMode = Exclude<MarkdownMemoMode, "preview">;
  /** listbox の id。トリガーの aria-controls から参照する。 */
  const modeMenuId = `memo-mode-menu-${Math.random().toString(36).slice(2)}`;
  const memoModeOptions = [
    { value: "preview", label: "プレビュー" },
    { value: "edit", label: "編集" },
    { value: "split", label: "分割" },
  ] satisfies Array<{
    value: MarkdownMemoMode;
    label: string;
  }>;
  const memoModeIconSvg: Record<MarkdownMemoMode, string> = {
    preview:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
    edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4.5L19 9.5 14.5 5 4 15.5V20Z"/><path d="M13.5 6 18 10.5"/></svg>',
    split:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M12 5v14"/></svg>',
  };
  const chevronDownIconSvg =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>';

  function memoLinkCompletion(context: CompletionContext): CompletionResult | null {
    const line = context.state.doc.lineAt(context.pos);
    const textBefore = line.text.slice(0, context.pos - line.from);
    const match = /\[\[([^\]\n|]*)$/.exec(textBefore);
    if (!match) return null;

    const query = normalizeMemoTitle(match[1]);
    const normalizedCurrentTitle = normalizeMemoTitle(currentMemoTitle);
    if (memoLinkOptions.length) {
      const linkOptions = memoLinkOptions
        .filter(
          (option) =>
            !query ||
            normalizeMemoTitle(option.label).includes(query) ||
            normalizeMemoTitle(option.apply).includes(query)
        )
        .slice(0, 50)
        .map((option) => ({
          label: option.label,
          type: "text",
          apply: option.apply,
          detail: option.detail || "",
        }));
      if (linkOptions.length === 0 && !context.explicit) return null;
      return { from: context.pos - match[1].length, options: linkOptions, validFor: /^[^\]\n|]*$/ };
    }
    const options = memoTitles
      .map((title) => {
        const label = String(title || "").trim();
        return { label, normalized: normalizeMemoTitle(label) };
      })
      .filter(({ label, normalized }) => {
        if (!label || normalized === normalizedCurrentTitle) return false;
        return !query || normalized.includes(query);
      })
      .map((title) => ({
        label: title.label,
        type: "text",
        apply: title.label,
        detail: "memo",
      }));

    if (options.length === 0 && !context.explicit) return null;

    return {
      from: context.pos - match[1].length,
      options,
      validFor: /^[^\]\n|]*$/,
    };
  }

  function normalizeMemoTitle(title: string): string {
    return title.trim().toLocaleLowerCase();
  }

  function isExternalLink(target: string): boolean {
    return EXTERNAL_LINK_PATTERN.test(target.trim());
  }

  function escapeHtml(value: string): string {
    return value
      .split("&")
      .join("&amp;")
      .split("<")
      .join("&lt;")
      .split(">")
      .join("&gt;")
      .split('"')
      .join("&quot;")
      .split("'")
      .join("&#39;");
  }

  function preprocessWikiLinks(markdownText: string): string {
    // リンクの無い本文では、候補（ワークスペース全体のノード）を読まない。読むと、
    // ノードを選ぶたびに全ノードから候補を作り直すことになる（数千件で目に見えて遅い）。
    if (!markdownText.includes("[[")) return markdownText;
    const knownTitles = new Set([
      ...memoTitles.map((title) => normalizeMemoTitle(String(title || ""))),
      ...memoLinkOptions.flatMap((option) => [
        normalizeMemoTitle(option.label),
        normalizeMemoTitle(option.apply),
      ]),
    ]);

    return markdownText.replace(/\[\[([^\]]+)\]\]/g, (fullMatch, rawTarget) => {
      const [targetPart, aliasPart] = String(rawTarget).split("|");
      const target = String(targetPart || "").trim();
      // 表示の文字が無ければ行き先の文字（名前の中の / のエスケープ \/ は外して見せる）。
      const alias = String(aliasPart || "").trim() || linkDisplayText(target);

      if (!target) return fullMatch;

      if (isExternalLink(target)) {
        const label = String(aliasPart || "").trim() || target;
        return `<a href="${escapeHtml(target)}" class="wiki-link is-external">${escapeHtml(label)}</a>`;
      }

      const resolvedClass = knownTitles.has(normalizeMemoTitle(target))
        ? "is-resolved"
        : "is-unresolved";

      return `<a href="#" class="wiki-link ${resolvedClass}" data-memo-link="${escapeHtml(target)}">${escapeHtml(alias)}</a>`;
    });
  }

  function hasDroppedFiles(event: DragEvent): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes("Files");
  }
  function canAttachByDrop(event: DragEvent): boolean {
    return Boolean(attachFiles) && !readOnly && hasDroppedFiles(event);
  }

  /**
   * 本文にファイルを落としたら、添付に足して、その場所にリンク（画像は画像）を書く。
   * 編集中は落とした位置に、読んでいるとき（プレビュー）は本文の最後に足す。
   */
  async function attachDroppedFiles(
    files: File[],
    editorView: EditorView | null,
    at: number | null
  ) {
    if (!attachFiles || files.length === 0) return;
    let added: { name: string; relativePath: string }[] = [];
    try {
      added = await attachFiles(files);
    } catch (error) {
      saveError = userErrorMessage(error);
      return;
    }
    if (added.length === 0) return;
    const text = added.map((file) => attachmentMarkdown(file.name, file.relativePath)).join("\n");
    if (editorView && editorView === view) {
      const doc = editorView.state.doc;
      const pos = Math.min(at ?? editorView.state.selection.main.head, doc.length);
      const before = pos > 0 && doc.sliceString(pos - 1, pos) !== "\n" ? "\n" : "";
      const after = pos < doc.length && doc.sliceString(pos, pos + 1) !== "\n" ? "\n" : "";
      const insert = `${before}${text}${after}`;
      editorView.dispatch({
        changes: { from: pos, to: pos, insert },
        selection: { anchor: pos + insert.length },
        scrollIntoView: true,
        userEvent: "input.drop",
      });
      editorView.focus();
      return;
    }
    const base = currentContent;
    const separator = base === "" ? "" : base.endsWith("\n") ? "" : "\n";
    const nextContent = `${base}${separator}${text}\n`;
    currentContent = nextContent;
    void updateRenderedHtml(nextContent);
    flushSave(nextContent);
  }

  function handlePreviewDragOver(event: DragEvent) {
    if (!canAttachByDrop(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  }
  function handlePreviewDrop(event: DragEvent) {
    if (!canAttachByDrop(event)) return;
    event.preventDefault();
    // 詳細ペイン全体の受け口（添付だけする）に二重に渡さない。
    event.stopPropagation();
    void attachDroppedFiles(Array.from(event.dataTransfer?.files ?? []), view, null);
  }

  function flushSave(nextContent: string) {
    clearTimeout(saveTimer);
    currentContent = nextContent;
    const version = ++saveVersion;
    const save = saveMemo;
    saveState = "saving";
    pendingSave = Promise.resolve()
      .then(() => save(nextContent))
      .then((result) => {
        if (result === false) throw new Error("保存できませんでした。入力は保持されています。");
        if (version === saveVersion && currentContent === nextContent) {
          hasChanges = false;
          saveState = "saved";
          saveError = "";
        }
        return true;
      })
      .catch((error) => {
        if (version === saveVersion) {
          hasChanges = true;
          saveState = "error";
          saveError = userErrorMessage(error);
        }
        return false;
      });
    return pendingSave;
  }

  export function flush() {
    if (hasChanges) return flushSave(view?.state.doc.toString() ?? currentContent);
    return pendingSave;
  }
  export function hasPendingSave() {
    return hasChanges || saveState === "saving";
  }

  export function startEditing() {
    if (!readOnly) void startEdit("edit");
  }

  /**
   * プレビューから編集に入る（ダブルクリック・Enter）。以前は表示モードのメニューから
   * 「編集」を選ぶ 2 手が要った。リンクやボタン、チェックボックスの上では入らない
   * （それぞれの操作を優先する）。
   */
  /**
   * プレビューをダブルクリック・Enter で編集に入れるようにする。キーボードでも入れるよう
   * フォーカスを受け取れるようにする（読む場所なので、要素の役割は文書のまま）。
   */
  function editableFromPreview(node: HTMLElement, enabled: boolean) {
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && event.target === node) {
        event.preventDefault();
        editFromPreview(event);
      }
    };
    const apply = (on: boolean) => {
      if (on) node.tabIndex = 0;
      else node.removeAttribute("tabindex");
    };
    apply(enabled);
    node.addEventListener("dblclick", editFromPreview);
    node.addEventListener("keydown", onKeydown);
    return {
      update: apply,
      destroy() {
        node.removeEventListener("dblclick", editFromPreview);
        node.removeEventListener("keydown", onKeydown);
      },
    };
  }

  function editFromPreview(event: Event) {
    if (readOnly) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("a, button, input, summary, select, textarea")) return;
    void startEdit("edit");
  }

  let imageInput: HTMLInputElement | undefined = $state();
  let imageTarget: EditorView | null = null;
  async function insertChosenImage(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    const target = imageTarget;
    input.value = "";
    if (!file || !target || target !== view) return;
    try {
      const src = await persistPastedImage(file);
      if (src && target === view) {
        insertTextAtSelection(target, `${buildImageMarkdown(src, file.name)}\n`);
        target.focus();
      }
    } catch (error) {
      saveError = userErrorMessage(error);
    }
  }

  function readFileAsDataUrl(file: File): Promise<string | null> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }

  /** 貼り付けた画像を保存して、本文に書く参照を返す。保存先が無ければ data URL。 */
  async function persistPastedImage(file: File): Promise<string | null> {
    return saveImage ? saveImage(file) : readFileAsDataUrl(file);
  }

  function buildImageMarkdown(relativePath: string, label = ""): string {
    const alt = label.replace(/\.[^.]+$/, "").trim();
    return alt ? `![${alt}](${relativePath})` : `![](${relativePath})`;
  }

  function insertTextAtSelection(editorView: EditorView, text: string) {
    const range = editorView.state.selection.main;
    editorView.dispatch({
      changes: {
        from: range.from,
        to: range.to,
        insert: text,
      },
      selection: {
        anchor: range.from + text.length,
      },
      scrollIntoView: true,
    });
  }

  /**
   * 括弧の自動補完で `(|)` になっているところで Enter を押したか。
   * 標準の Enter は「(」「空行」「)」の 3 行に割るが、これはコード向けの動作で、
   * 文章では改行が複数入ったように見える。
   */
  function isBetweenBracketPair(state: EditorState): boolean {
    const { from, empty } = state.selection.main;
    if (!empty || from === 0) return false;
    const pair = state.doc.sliceString(from - 1, from + 1);
    return pair === "()" || pair === "[]" || pair === "{}";
  }

  function isInsideCode(state: EditorState, pos: number): boolean {
    for (
      let node = syntaxTree(state).resolveInner(pos, -1);
      node;
      node = node.parent as typeof node
    ) {
      if (node.name === "FencedCode" || node.name === "CodeBlock") return true;
      if (!node.parent) return false;
    }
    return false;
  }

  const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });

  /**
   * リストで Enter を押したとき、項目の間に空行がある「緩いリスト」だと、
   * lang-markdown は次の項目の前に空行まで足す（`nonTightLists: false` は空項目での
   * Enter にしか効かない）。1 回の Enter で改行が 2 つ入るので、その空行を除く。
   * 空行を足したければ、続けてもう一度 Enter を押せばよい。
   */
  function withoutLooseListBlankLine(state: EditorState, tr: Transaction): Transaction {
    if (state.selection.ranges.length > 1) return tr;
    const changes: { from: number; to: number; insert: string }[] = [];
    let removed = 0;
    tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
      let insert = inserted.toString();
      const lines = insert.split("\n");
      // 「改行 + 空行（字下げや > だけ）+ 改行 + 次の項目」の形だけを対象にする。
      if (lines.length === 3 && lines[0] === "" && /^[\s>]*$/.test(lines[1])) {
        removed += lines[1].length + 1;
        insert = `\n${lines[2]}`;
      }
      changes.push({ from, to, insert });
    });
    if (removed === 0) return tr;
    return state.update({
      changes,
      selection: { anchor: tr.newSelection.main.head - removed },
      scrollIntoView: true,
      userEvent: "input",
    });
  }

  function enterContinueMarkup(editorView: EditorView): boolean {
    const { state } = editorView;
    return continueMarkup({
      state,
      dispatch: (tr) => editorView.dispatch(withoutLooseListBlankLine(state, tr)),
    });
  }

  /** 文章中の `(|)` では普通に 1 回だけ改行する。コードブロック内は標準のまま。 */
  function enterBetweenBrackets(editorView: EditorView): boolean {
    const { state } = editorView;
    if (!isBetweenBracketPair(state) || isInsideCode(state, state.selection.main.from))
      return false;
    return insertNewline(editorView);
  }

  /**
   * 全角スペースで字下げした行の Enter。標準の Enter は字下げを桁数で数え直して
   * 半角スペースにしてしまうので、行頭の空白をそのまま次の行へ写す。
   * 全角スペースを含まない字下げ（半角・タブ・リスト）は標準のままにする。
   */
  function enterKeepFullWidthIndent(editorView: EditorView): boolean {
    const { state } = editorView;
    if (state.selection.ranges.length > 1) return false;
    const { from, to } = state.selection.main;
    const line = state.doc.lineAt(from);
    const indent = /^[ \t\u3000]*/.exec(line.text)?.[0] ?? "";
    if (!indent.includes("\u3000") || from - line.from < indent.length) return false;
    editorView.dispatch({
      changes: { from, to, insert: `\n${indent}` },
      selection: { anchor: from + 1 + indent.length },
      scrollIntoView: true,
      userEvent: "input",
    });
    return true;
  }

  function insertMarkdownHardBreak(editorView: EditorView): boolean {
    const transaction = editorView.state.changeByRange((range) => {
      const line = editorView.state.doc.lineAt(range.from);
      const beforeCursor = editorView.state.doc.sliceString(line.from, range.from);
      const trailingSpaces = beforeCursor.match(/ +$/)?.[0].length ?? 0;
      const insert = `${" ".repeat(Math.max(0, 2 - trailingSpaces))}\n`;

      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + insert.length),
      };
    });

    editorView.dispatch(transaction, {
      scrollIntoView: true,
      userEvent: "input.type",
    });
    return true;
  }

  function wrapInline(marker: string, markerEnd = marker) {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const selected = view.state.doc.sliceString(from, to);
    if (selected) {
      view.dispatch({
        changes: { from, to, insert: `${marker}${selected}${markerEnd}` },
        selection: { anchor: from + marker.length, head: to + marker.length },
      });
    } else {
      view.dispatch({
        changes: { from, insert: `${marker}${markerEnd}` },
        selection: { anchor: from + marker.length },
      });
    }
    view.focus();
  }

  function formatBold() {
    wrapInline("**");
  }
  function formatItalic() {
    wrapInline("*");
  }
  function formatInlineCode() {
    wrapInline("`");
  }

  function getHeadingLevelFromState(state: EditorState): string {
    const { from } = state.selection.main;
    const line = state.doc.lineAt(from);
    const headingMatch = line.text.match(/^(#{1,6}) /);
    const level = headingMatch?.[1]?.length ?? 0;
    return level >= 1 && level <= 2 ? String(level) : "normal";
  }

  function syncHeadingLevel(editorView: EditorView | null = view) {
    currentHeadingLevel = editorView ? getHeadingLevelFromState(editorView.state) : "normal";
  }

  function formatHeading(level: 0 | 1 | 2) {
    if (!view) return;
    const { from } = view.state.selection.main;
    const line = view.state.doc.lineAt(from);
    const newPrefix = level > 0 ? "#".repeat(level) + " " : "";
    const headingMatch = line.text.match(/^(#{1,6}) /);
    if (headingMatch && (!newPrefix || headingMatch[0] === newPrefix)) {
      view.dispatch({
        changes: { from: line.from, to: line.from + headingMatch[0].length, insert: "" },
        selection: { anchor: Math.max(line.from, from - headingMatch[0].length) },
      });
    } else if (headingMatch) {
      const oldLen = headingMatch[0].length;
      view.dispatch({
        changes: { from: line.from, to: line.from + oldLen, insert: newPrefix },
        selection: { anchor: from - oldLen + newPrefix.length },
      });
    } else {
      view.dispatch({
        changes: { from: line.from, insert: newPrefix },
        selection: { anchor: from + newPrefix.length },
      });
    }
    syncHeadingLevel();
    view.focus();
  }

  function toggleLinePrefix(prefix: string) {
    if (!view) return;
    const { from } = view.state.selection.main;
    const line = view.state.doc.lineAt(from);
    if (line.text.startsWith(prefix)) {
      view.dispatch({
        changes: { from: line.from, to: line.from + prefix.length, insert: "" },
        selection: { anchor: Math.max(line.from, from - prefix.length) },
      });
    } else {
      view.dispatch({
        changes: { from: line.from, insert: prefix },
        selection: { anchor: from + prefix.length },
      });
    }
    view.focus();
  }

  function formatBulletList() {
    toggleLinePrefix("- ");
  }

  function formatQuote() {
    toggleLinePrefix("> ");
  }

  function formatLink() {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const selected = view.state.doc.sliceString(from, to);
    if (selected) {
      const insert = `[${selected}](url)`;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + selected.length + 3, head: from + insert.length - 1 },
      });
    } else {
      view.dispatch({
        changes: { from, insert: "[](url)" },
        selection: { anchor: from + 1 },
      });
    }
    view.focus();
  }

  function formatCodeBlock() {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const doc = view.state.doc;
    const selected = doc.sliceString(from, to);
    const needsNewline = from > doc.lineAt(from).from;
    const pre = needsNewline ? "\n" : "";
    if (selected) {
      const insert = `${pre}\`\`\`\n${selected}\n\`\`\`\n`;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + pre.length + 4, head: from + pre.length + 4 + selected.length },
      });
    } else {
      view.dispatch({
        changes: { from, insert: `${pre}\`\`\`\n\n\`\`\`\n` },
        selection: { anchor: from + pre.length + 4 },
      });
    }
    view.focus();
  }

  type TableAlignment = "left" | "center" | "right" | undefined;

  type MarkdownTable = {
    startLineNumber: number;
    endLineNumber: number;
    startPos: number;
    endPos: number;
    rows: string[][];
    aligns: TableAlignment[];
    columnCount: number;
    currentSourceLineIndex: number;
    currentColumnIndex: number;
  };

  function isEscaped(value: string, index: number): boolean {
    let backslashCount = 0;
    for (let i = index - 1; i >= 0 && value[i] === "\\"; i -= 1) {
      backslashCount += 1;
    }
    return backslashCount % 2 === 1;
  }

  function splitMarkdownTableCells(row: string): string[] {
    let text = row.trim();
    if (text.startsWith("|")) {
      text = text.slice(1);
    }
    if (text.endsWith("|") && !isEscaped(text, text.length - 1)) {
      text = text.slice(0, -1);
    }

    const cells: string[] = [];
    let current = "";
    for (let i = 0; i < text.length; i += 1) {
      const char = text[i];
      if (char === "\\" && text[i + 1] === "|") {
        current += "|";
        i += 1;
        continue;
      }
      if (char === "|" && !isEscaped(text, i)) {
        cells.push(current.trim());
        current = "";
        continue;
      }
      current += char;
    }
    cells.push(current.trim());
    return cells;
  }

  function isPotentialTableLine(line: string): boolean {
    return /^\s*\|/.test(line) && splitMarkdownTableCells(line).length >= 1;
  }

  function normalizeDividerCell(cell: string): TableAlignment | null {
    const value = cell.trim();
    if (!/^:?-{3,}:?$/.test(value)) return null;
    const left = value.startsWith(":");
    const right = value.endsWith(":");
    if (left && right) return "center";
    if (left) return "left";
    if (right) return "right";
    return undefined;
  }

  function isDividerRow(line: string): boolean {
    const cells = splitMarkdownTableCells(line);
    return cells.length >= 1 && cells.every((cell) => normalizeDividerCell(cell) !== null);
  }

  function columnIndexAtOffset(line: string, offset: number, columnCount: number): number {
    let pipeCount = 0;
    for (let i = 0; i < Math.min(offset, line.length); i += 1) {
      if (line[i] === "|" && !isEscaped(line, i)) {
        pipeCount += 1;
      }
    }

    const hasLeadingPipe = /^\s*\|/.test(line);
    const rawIndex = hasLeadingPipe ? pipeCount - 1 : pipeCount;
    return Math.max(0, Math.min(columnCount - 1, rawIndex));
  }

  function findMarkdownTableAt(doc: Text, pos: number): MarkdownTable | null {
    const currentLine = doc.lineAt(pos);
    if (!isPotentialTableLine(currentLine.text)) return null;

    let blockStart = currentLine.number;
    while (blockStart > 1 && isPotentialTableLine(doc.line(blockStart - 1).text)) {
      blockStart -= 1;
    }

    let blockEnd = currentLine.number;
    while (blockEnd < doc.lines && isPotentialTableLine(doc.line(blockEnd + 1).text)) {
      blockEnd += 1;
    }

    const blockLines = [];
    for (let lineNumber = blockStart; lineNumber <= blockEnd; lineNumber += 1) {
      blockLines.push(doc.line(lineNumber));
    }

    const dividerIndex = blockLines.findIndex((line) => isDividerRow(line.text));
    if (dividerIndex <= 0) return null;

    const headerIndex = dividerIndex - 1;
    const tableLines = blockLines.slice(headerIndex);
    const startLine = tableLines[0];
    const endLine = tableLines[tableLines.length - 1];
    if (currentLine.number < startLine.number || currentLine.number > endLine.number) {
      return null;
    }

    const headerCells = splitMarkdownTableCells(tableLines[0].text);
    const dividerCells = splitMarkdownTableCells(tableLines[1].text);
    const bodyRows = tableLines.slice(2).map((line) => splitMarkdownTableCells(line.text));
    const rows = [headerCells, ...bodyRows];
    const columnCount = Math.max(1, dividerCells.length, ...rows.map((row) => row.length));
    const aligns = Array.from({ length: columnCount }, (_, index) => {
      const align = normalizeDividerCell(dividerCells[index] ?? "---");
      return align === null ? undefined : align;
    });

    return {
      startLineNumber: startLine.number,
      endLineNumber: endLine.number,
      startPos: startLine.from,
      endPos: endLine.to,
      rows,
      aligns,
      columnCount,
      currentSourceLineIndex: currentLine.number - startLine.number,
      currentColumnIndex: columnIndexAtOffset(
        currentLine.text,
        pos - currentLine.from,
        columnCount
      ),
    };
  }

  function escapeMarkdownTableCell(value: string): string {
    return value.replace(/\r?\n/g, "<br>").replace(/\|/g, "\\|");
  }

  function characterDisplayWidth(value: string): number {
    const code = value.codePointAt(0) ?? 0;
    if (
      (code >= 0x0300 && code <= 0x036f) ||
      (code >= 0x1ab0 && code <= 0x1aff) ||
      (code >= 0x1dc0 && code <= 0x1dff) ||
      (code >= 0x20d0 && code <= 0x20ff) ||
      (code >= 0xfe20 && code <= 0xfe2f)
    ) {
      return 0;
    }
    if (
      code >= 0x1100 &&
      (code <= 0x115f ||
        code === 0x2329 ||
        code === 0x232a ||
        (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe10 && code <= 0xfe19) ||
        (code >= 0xfe30 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6) ||
        (code >= 0x1f300 && code <= 0x1f64f) ||
        (code >= 0x1f900 && code <= 0x1f9ff) ||
        (code >= 0x20000 && code <= 0x3fffd))
    ) {
      return 2;
    }
    return 1;
  }

  function displayWidth(value: string): number {
    return Array.from(value).reduce((width, char) => width + characterDisplayWidth(char), 0);
  }

  function padDisplayEnd(value: string, width: number): string {
    return value + " ".repeat(Math.max(0, width - displayWidth(value)));
  }

  function padDisplayStart(value: string, width: number): string {
    return " ".repeat(Math.max(0, width - displayWidth(value))) + value;
  }

  function padDisplayCenter(value: string, width: number): string {
    const space = Math.max(0, width - displayWidth(value));
    const left = Math.floor(space / 2);
    return " ".repeat(left) + value + " ".repeat(space - left);
  }

  function padMarkdownTableCell(value: string, width: number, align: TableAlignment): string {
    switch (align) {
      case "right":
        return padDisplayStart(value, width);
      case "center":
        return padDisplayCenter(value, width);
      default:
        return padDisplayEnd(value, width);
    }
  }

  function minimumDividerWidth(align: TableAlignment): number {
    if (align === "center") return 5;
    if (align === "left" || align === "right") return 4;
    return 3;
  }

  function renderDividerCell(align: TableAlignment, width: number): string {
    const targetWidth = Math.max(width, minimumDividerWidth(align));
    switch (align) {
      case "left":
        return ":" + "-".repeat(targetWidth - 1);
      case "center":
        return ":" + "-".repeat(targetWidth - 2) + ":";
      case "right":
        return "-".repeat(targetWidth - 1) + ":";
      default:
        return "-".repeat(targetWidth);
    }
  }

  function normalizeTableRow(row: string[], columnCount: number): string[] {
    return Array.from({ length: columnCount }, (_, index) => row[index] ?? "");
  }

  function renderMarkdownTable(rows: string[][], aligns: TableAlignment[]): string {
    const columnCount = Math.max(1, aligns.length, ...rows.map((row) => row.length));
    const normalizedRows = rows.map((row) => normalizeTableRow(row, columnCount));
    const normalizedAligns = Array.from({ length: columnCount }, (_, index) => aligns[index]);
    const columnWidths = Array.from({ length: columnCount }, (_, columnIndex) =>
      Math.max(
        minimumDividerWidth(normalizedAligns[columnIndex]),
        ...normalizedRows.map((row) => displayWidth(escapeMarkdownTableCell(row[columnIndex])))
      )
    );
    const header = normalizedRows[0] ?? Array.from({ length: columnCount }, () => "");
    const body = normalizedRows.slice(1);
    const renderDataRow = (row: string[]) =>
      `| ${row
        .map((cell, index) =>
          padMarkdownTableCell(
            escapeMarkdownTableCell(cell),
            columnWidths[index],
            normalizedAligns[index]
          )
        )
        .join(" | ")} |`;

    return [
      renderDataRow(header),
      `| ${normalizedAligns
        .map((align, index) => renderDividerCell(align, columnWidths[index]))
        .join(" | ")} |`,
      ...body.map(renderDataRow),
    ].join("\n");
  }

  function sourceLineIndexToRowIndex(sourceLineIndex: number): number {
    return sourceLineIndex <= 1 ? 0 : sourceLineIndex - 1;
  }

  function rowIndexToSourceLineIndex(rowIndex: number): number {
    return rowIndex === 0 ? 0 : rowIndex + 1;
  }

  function renderedCellAnchor(markdownTable: string, sourceLineIndex: number, columnIndex: number) {
    const lines = markdownTable.split("\n");
    const targetLineIndex = Math.max(0, Math.min(sourceLineIndex, lines.length - 1));
    const targetLine = lines[targetLineIndex] ?? "";
    let offset = 0;
    for (let i = 0; i < targetLineIndex; i += 1) {
      offset += lines[i].length + 1;
    }

    let column = -1;
    for (let i = 0; i < targetLine.length; i += 1) {
      if (targetLine[i] === "|" && !isEscaped(targetLine, i)) {
        column += 1;
        if (column === columnIndex) {
          return offset + Math.min(targetLine.length, i + 2);
        }
      }
    }
    return offset + targetLine.length;
  }

  function replaceMarkdownTable(
    table: MarkdownTable,
    rows: string[][],
    aligns: TableAlignment[],
    sourceLineIndex: number,
    columnIndex: number,
    editorView: EditorView | null = view
  ): boolean {
    if (!editorView) return false;
    const nextTable = renderMarkdownTable(rows, aligns);
    const anchor = table.startPos + renderedCellAnchor(nextTable, sourceLineIndex, columnIndex);
    editorView.dispatch({
      changes: { from: table.startPos, to: table.endPos, insert: nextTable },
      selection: { anchor },
      scrollIntoView: true,
    });
    editorView.focus();
    return true;
  }

  function formatTableAndMoveCell(editorView: EditorView, direction: 1 | -1): boolean {
    const table = findMarkdownTableAt(editorView.state.doc, editorView.state.selection.main.from);
    if (!table) return false;

    const rows = table.rows.map((row) => normalizeTableRow(row, table.columnCount));
    let rowIndex = sourceLineIndexToRowIndex(table.currentSourceLineIndex);
    let columnIndex = table.currentColumnIndex + direction;

    if (direction > 0 && columnIndex >= table.columnCount) {
      columnIndex = 0;
      rowIndex += 1;
    } else if (direction < 0 && columnIndex < 0) {
      rowIndex -= 1;
      columnIndex = table.columnCount - 1;
    }

    if (rowIndex >= rows.length) {
      rows.push(Array.from({ length: table.columnCount }, () => ""));
    }

    if (rowIndex < 0) {
      rowIndex = 0;
      columnIndex = 0;
    }

    return replaceMarkdownTable(
      table,
      rows,
      table.aligns,
      rowIndexToSourceLineIndex(rowIndex),
      columnIndex,
      editorView
    );
  }

  function formatInsertTable() {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const docText = view.state.doc.toString();
    const selected = docText.slice(from, to).replace(/\s+/g, " ").trim();
    const rows = [
      [selected || "Column 1", "Column 2"],
      ["", ""],
    ];
    const tableMarkdown = renderMarkdownTable(rows, [undefined, undefined]);
    const prefix = from > 0 && !docText.slice(0, from).endsWith("\n") ? "\n\n" : "";
    const suffix = to < docText.length && !docText.slice(to).startsWith("\n") ? "\n\n" : "";
    const insert = `${prefix}${tableMarkdown}${suffix}`;

    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + prefix.length + renderedCellAnchor(tableMarkdown, 0, 0) },
      scrollIntoView: true,
    });
    view.focus();
  }

  function formatInsertTableRow(position: "above" | "below") {
    if (!view) return;
    const table = findMarkdownTableAt(view.state.doc, view.state.selection.main.from);
    if (!table) return;

    const rows = table.rows.map((row) => normalizeTableRow(row, table.columnCount));
    const emptyRow = Array.from({ length: table.columnCount }, () => "");
    const currentRowIndex = sourceLineIndexToRowIndex(table.currentSourceLineIndex);
    let insertIndex =
      position === "above" ? currentRowIndex : Math.min(rows.length, currentRowIndex + 1);
    if (currentRowIndex === 0) {
      insertIndex = 1;
    }

    rows.splice(insertIndex, 0, emptyRow);
    replaceMarkdownTable(
      table,
      rows,
      table.aligns,
      rowIndexToSourceLineIndex(insertIndex),
      table.currentColumnIndex
    );
  }

  function formatInsertTableColumn(side: "left" | "right") {
    if (!view) return;
    const table = findMarkdownTableAt(view.state.doc, view.state.selection.main.from);
    if (!table) return;

    const insertIndex = side === "left" ? table.currentColumnIndex : table.currentColumnIndex + 1;
    const rows = table.rows.map((row) => {
      const nextRow = normalizeTableRow(row, table.columnCount);
      nextRow.splice(insertIndex, 0, "");
      return nextRow;
    });
    const aligns = [...table.aligns];
    aligns.splice(insertIndex, 0, undefined);
    const sourceLineIndex = table.currentSourceLineIndex === 1 ? 0 : table.currentSourceLineIndex;

    replaceMarkdownTable(table, rows, aligns, sourceLineIndex, insertIndex);
  }

  function formatDeleteTableRow() {
    if (!view) return;
    const table = findMarkdownTableAt(view.state.doc, view.state.selection.main.from);
    if (!table) return;

    const rows = table.rows.map((row) => normalizeTableRow(row, table.columnCount));
    const rowIndex = sourceLineIndexToRowIndex(table.currentSourceLineIndex);
    if (rows.length <= 1) {
      formatDeleteTable();
      return;
    }

    rows.splice(rowIndex, 1);
    const nextRowIndex = Math.max(0, Math.min(rowIndex, rows.length - 1));
    replaceMarkdownTable(
      table,
      rows,
      table.aligns,
      rowIndexToSourceLineIndex(nextRowIndex),
      table.currentColumnIndex
    );
  }

  function formatDeleteTableColumn() {
    if (!view) return;
    const table = findMarkdownTableAt(view.state.doc, view.state.selection.main.from);
    if (!table) return;

    if (table.columnCount <= 1) {
      formatDeleteTable();
      return;
    }

    const rows = table.rows.map((row) => {
      const nextRow = normalizeTableRow(row, table.columnCount);
      nextRow.splice(table.currentColumnIndex, 1);
      return nextRow;
    });
    const aligns = [...table.aligns];
    aligns.splice(table.currentColumnIndex, 1);
    const nextColumnIndex = Math.max(0, Math.min(table.currentColumnIndex, table.columnCount - 2));
    const sourceLineIndex = table.currentSourceLineIndex === 1 ? 0 : table.currentSourceLineIndex;

    replaceMarkdownTable(table, rows, aligns, sourceLineIndex, nextColumnIndex);
  }

  function formatDeleteTable() {
    if (!view) return;
    const table = findMarkdownTableAt(view.state.doc, view.state.selection.main.from);
    if (!table) return;

    const doc = view.state.doc;
    let from = table.startPos;
    let to = table.endPos;
    if (table.endLineNumber < doc.lines) {
      to = doc.line(table.endLineNumber + 1).from;
    } else if (table.startLineNumber > 1) {
      from = doc.line(table.startLineNumber - 1).to;
    }

    view.dispatch({
      changes: { from, to, insert: "" },
      selection: { anchor: from },
      scrollIntoView: true,
    });
    view.focus();
  }

  function runTableAction(action: TableAction) {
    switch (action) {
      case "insert":
        formatInsertTable();
        return;
      case "row-above":
        formatInsertTableRow("above");
        return;
      case "row-below":
        formatInsertTableRow("below");
        return;
      case "column-left":
        formatInsertTableColumn("left");
        return;
      case "column-right":
        formatInsertTableColumn("right");
        return;
      case "delete-row":
        formatDeleteTableRow();
        return;
      case "delete-column":
        formatDeleteTableColumn();
        return;
      case "delete-table":
        formatDeleteTable();
        return;
      default:
    }
  }

  /** ツールバーのメニュー項目をひとつのコマンド名で捌く。 */
  function runToolbarCommand(command: string) {
    openToolbarMenu = null;
    if (!view) return;
    if (command.startsWith("heading:")) {
      const level = Number(command.slice("heading:".length));
      formatHeading(level === 1 || level === 2 ? level : 0);
      return;
    }
    if (command.startsWith("table:")) {
      runTableAction(command.slice("table:".length) as TableAction);
      return;
    }
    switch (command) {
      case "undo":
        undo(view);
        break;
      case "redo":
        redo(view);
        break;
      case "search":
        openSearchPanel(view);
        return;
      case "all":
        selectAll(view);
        break;
      case "link":
        formatLink();
        return;
      case "bullet-list":
        formatBulletList();
        return;
      case "quote":
        formatQuote();
        return;
      case "code-block":
        formatCodeBlock();
        return;
      case "indent":
        indentMore(view);
        break;
      case "outdent":
        indentLess(view);
        break;
      case "date":
        insertTextAtSelection(view, formatDate(new Date(), $date_time_format));
        break;
      case "time":
        insertTextAtSelection(view, formatTime(new Date(), $date_time_format));
        break;
      case "break":
        insertMarkdownHardBreak(view);
        break;
      case "next-cell":
        formatTableAndMoveCell(view, 1);
        break;
      case "previous-cell":
        formatTableAndMoveCell(view, -1);
        break;
      case "image":
        imageTarget = view;
        imageInput?.click();
        return;
      default:
        return;
    }
    view.focus();
  }

  // 開いたメニューは Esc で閉じる。ツールバーのボタンは押してもフォーカスを奪わない
  // （本文の選択を保つ）ので、Esc はフォーカスのある所（一覧の行など）へ行き、
  // 一覧の Esc（選択を外す）で詳細ごと消えていた。開いている間だけ先に受ける。
  $effect(() => {
    if (!openToolbarMenu) return;
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      openToolbarMenu = null;
      view?.focus();
    };
    window.addEventListener("keydown", onKeydown, true);
    return () => window.removeEventListener("keydown", onKeydown, true);
  });

  function toggleToolbarMenu(menu: "heading" | "table" | "more") {
    openToolbarMenu = openToolbarMenu === menu ? null : menu;
  }

  function handleToolbarMenuKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      openToolbarMenu = null;
      view?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const options = Array.from(
      (event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(".tool-menu-item")
    );
    if (options.length === 0) return;
    const currentIndex = Math.max(0, options.indexOf(document.activeElement as HTMLButtonElement));
    const nextIndex =
      event.key === "ArrowDown"
        ? (currentIndex + 1) % options.length
        : (currentIndex - 1 + options.length) % options.length;
    options[nextIndex]?.focus();
  }

  async function resolveImageSources(html: string): Promise<string> {
    if (!resolveAsset) return html;

    const template = document.createElement("template");
    template.innerHTML = html;
    const images = Array.from(template.content.querySelectorAll("img[src]"));

    await Promise.all(
      images.map(async (image) => {
        const src = image.getAttribute("src");
        if (!src || isExternalLink(src) || src.startsWith("data:")) {
          return;
        }

        const resolved = await resolveAsset(src);
        // 押したときに元のファイルを開けるよう、本文に書いた場所を残す。
        image.setAttribute("data-asset-path", src);
        if (resolved) {
          image.setAttribute("src", resolved);
        } else {
          image.setAttribute("data-missing-image", "true");
        }
      })
    );

    // 本文の相対リンク（添付など、ノードのフォルダーのファイル）は、押したらそのファイルを開く。
    template.content.querySelectorAll("a[href]").forEach((anchor) => {
      const href = anchor.getAttribute("href") ?? "";
      if (anchor.hasAttribute("data-memo-link") || !isNodeAssetHref(href)) return;
      anchor.setAttribute("data-asset-path", decodeAssetHref(href));
      anchor.classList.add("asset-link");
    });

    return template.innerHTML;
  }

  // コードブロックの行番号。番号はコードの外（左の列）に置き、選べないようにするので、
  // ドラッグで選んでもコピーに番号が入らない。番号を押す・ドラッグすると、その行
  // （の範囲）をまるごと選ぶ（Ctrl+C で行ごとコピーできる。編集の行番号と同じ）。
  function codeLineCount(code: HTMLElement) {
    const text = code.textContent ?? "";
    const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
    return trimmed.split("\n").length;
  }

  function addCodeLineNumbers(pre: HTMLElement, code: HTMLElement) {
    if (pre.querySelector(".code-gutter")) return;
    const lines = codeLineCount(code);
    if (lines < 2) return;
    const gutter = document.createElement("span");
    gutter.className = "code-gutter";
    gutter.setAttribute("aria-hidden", "true");
    for (let line = 1; line <= lines; line += 1) {
      const number = document.createElement("span");
      number.textContent = String(line);
      number.dataset.line = String(line);
      gutter.appendChild(number);
    }
    pre.classList.add("has-line-numbers");
    pre.insertBefore(gutter, code);
    gutter.addEventListener("mousedown", (event) => startCodeLineSelection(event, gutter, code));
    // ダブルクリックで編集に入らない（行を選ぶ操作なので）。
    gutter.addEventListener("dblclick", (event) => event.stopPropagation());
    gutter.addEventListener("click", (event) => event.stopPropagation());
  }

  // code の中の「line 行目の先頭」の位置（テキストノードと文字の位置）。
  function codeLineBoundary(code: HTMLElement, line: number): { node: Node; offset: number } {
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let seen = 1;
    // （Text は CodeMirror の文書の型と名前がかぶるので、DOM のノードは Node で扱う）
    let last: Node | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      last = node;
      if (seen >= line) return { node, offset: 0 };
      const text = node.nodeValue ?? "";
      for (let index = 0; index < text.length; index += 1) {
        if (text[index] !== "\n") continue;
        seen += 1;
        if (seen === line) return { node, offset: index + 1 };
      }
    }
    return last ? { node: last, offset: (last.nodeValue ?? "").length } : { node: code, offset: 0 };
  }

  function selectCodeLines(code: HTMLElement, from: number, to: number) {
    const first = Math.min(from, to);
    const last = Math.max(from, to);
    const start = codeLineBoundary(code, first);
    const end = codeLineBoundary(code, last + 1);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function lineNumberAt(gutter: HTMLElement, clientY: number) {
    const numbers = Array.from(gutter.children) as HTMLElement[];
    let line = 1;
    for (const number of numbers) {
      if (number.getBoundingClientRect().top <= clientY) line = Number(number.dataset.line);
    }
    return line;
  }

  function startCodeLineSelection(event: MouseEvent, gutter: HTMLElement, code: HTMLElement) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const anchor = lineNumberAt(gutter, event.clientY);
    selectCodeLines(code, anchor, anchor);
    const move = (moveEvent: MouseEvent) => {
      selectCodeLines(code, anchor, lineNumberAt(gutter, moveEvent.clientY));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  // marked は GFM のチェックリストに class を付けない。印を付けないと、プレビューで
  // チェックを押しても本文に書き戻されず（見た目だけ変わり、開き直すと戻る）、
  // 「•」とチェックボックスが二重に並んでいた。
  function markTaskLists(root: HTMLElement) {
    root.querySelectorAll("li").forEach((item) => {
      const first = item.firstElementChild;
      const startsWithCheckbox =
        first instanceof HTMLInputElement &&
        first.type === "checkbox" &&
        !(item.firstChild instanceof globalThis.Text && item.firstChild.nodeValue?.trim());
      if (!startsWithCheckbox) return;
      item.classList.add("task-list-item");
      item.parentElement?.classList.add("contains-task-list");
    });
  }

  function injectCopyButtons(root: HTMLElement | null) {
    if (!root) return;
    markTaskLists(root);
    root.querySelectorAll("pre").forEach((pre) => {
      const code = pre.querySelector("code");
      if (!code) return;

      // marked-highlight が付与する "language-<lang>" クラスから言語ラベルを抽出し、
      // pre[data-lang] として保持。CSS の擬似要素で右上にバッジ表示する。
      const langClass = Array.from(code.classList).find((c) => c.startsWith("language-"));
      const lang = langClass ? langClass.slice("language-".length) : "";

      // mermaid は別途 SVG レンダリングするので、言語バッジも Copy ボタンも不要。
      // (この pre は renderMermaidBlocks で別要素に置換される)
      if (lang === "mermaid") return;

      if (lang && lang !== "plaintext") {
        pre.setAttribute("data-lang", lang);
      }

      addCodeLineNumbers(pre, code);

      if (pre.querySelector(".copy-btn")) return;
      const btn = document.createElement("button");
      btn.className = "copy-btn";
      btn.textContent = "コピー";
      btn.setAttribute("aria-label", "コードをコピー");
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        // code を block にしたので innerText は最後に改行が付く。1 つだけ落とす。
        const text = (code.innerText ?? code.textContent ?? "").replace(/\n$/, "");
        void navigator.clipboard.writeText(text).then(() => {
          btn.textContent = "コピー済み";
          btn.classList.add("copied");
          setTimeout(() => {
            btn.textContent = "コピー";
            btn.classList.remove("copied");
          }, 1800);
        });
      });
      pre.appendChild(btn);
    });
  }

  // mermaid の初期化はテーマに依存する。最初の renderMermaidBlocks 呼び出し
  // および theme 変更時に setupMermaidTheme で再初期化する。
  let mermaidThemeApplied: "dark" | "default" | null = null;

  function setupMermaidTheme(themeName: "dark" | "light" | undefined) {
    const next: "dark" | "default" = themeName === "dark" ? "dark" : "default";
    if (next === mermaidThemeApplied) return false;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: next,
      fontFamily: "inherit",
      htmlLabels: false,
    });
    mermaidThemeApplied = next;
    return true;
  }

  async function renderMermaidBlocks(root: HTMLElement | null) {
    if (!root) return;
    const codeBlocks = Array.from(
      root.querySelectorAll<HTMLElement>("pre > code.language-mermaid")
    );
    if (codeBlocks.length === 0) return;

    setupMermaidTheme($theme);

    for (const code of codeBlocks) {
      const pre = code.parentElement;
      if (!pre) continue;
      const source = (code.textContent ?? "").trim();
      const container = document.createElement("div");
      container.className = "mermaid-block";
      pre.replaceWith(container);
      const id = `mermaid-${crypto.randomUUID()}`;
      try {
        const { svg, bindFunctions } = await mermaid.render(id, source, container);
        container.innerHTML = svg;
        bindFunctions?.(container);
        // Electron can report stale bounds while Mermaid measures detached
        // SVG nodes. Fit the attached diagram after layout has completed.
        requestAnimationFrame(() => {
          const diagram = container.querySelector("svg");
          if (!container.isConnected || !diagram) return;
          const bounds = diagram.getBBox();
          if (bounds.width <= 0 || bounds.height <= 0) return;
          diagram.setAttribute(
            "viewBox",
            `${bounds.x - 8} ${bounds.y - 8} ${bounds.width + 16} ${bounds.height + 16}`
          );
          diagram.style.maxWidth = `${bounds.width + 16}px`;
        });
      } catch (error) {
        container.classList.add("mermaid-error");
        const msg = error instanceof Error ? error.message : String(error);
        container.textContent = `Mermaid: ${msg}`;
      }
    }
  }

  async function updateRenderedHtml(markdownText: string) {
    const sequence = ++renderSequence;
    const baseHtml = sanitizeMarkdownHtml(
      marked.parse(preprocessWikiLinks(markdownText), {
        gfm: true,
        breaks: false,
      }) as string
    );
    renderedHtml = baseHtml;
    await tick();
    injectCopyButtons(previewEl);
    injectCopyButtons(livePreviewEl);
    await renderMermaidBlocks(previewEl);
    await renderMermaidBlocks(livePreviewEl);

    const nextHtml = await resolveImageSources(baseHtml);
    if (sequence === renderSequence) {
      renderedHtml = nextHtml;
      await tick();
      injectCopyButtons(previewEl);
      injectCopyButtons(livePreviewEl);
      await renderMermaidBlocks(previewEl);
      await renderMermaidBlocks(livePreviewEl);
    }
  }

  function clampSplitPercent(value: number): number {
    return Math.min(SPLIT_MAX_PERCENT, Math.max(SPLIT_MIN_PERCENT, value));
  }

  function applyMarkdownSplitPercent(value: number) {
    markdownSplitPercent = clampSplitPercent(value);
    view?.requestMeasure();
  }

  function resizeMarkdownSplitFromClientX(clientX: number) {
    if (!editBody) return;
    const rect = editBody.getBoundingClientRect();
    if (rect.width <= 0) return;
    applyMarkdownSplitPercent(((clientX - rect.left) / rect.width) * 100);
  }

  function handleSplitPointerMove(event: PointerEvent) {
    resizeMarkdownSplitFromClientX(event.clientX);
  }

  function stopSplitResize() {
    window.removeEventListener("pointermove", handleSplitPointerMove);
    window.removeEventListener("pointerup", stopSplitResize);
    document.body.style.removeProperty("cursor");
    document.body.style.removeProperty("user-select");
    persistMarkdownPreferences();
  }

  function startSplitResize(event: PointerEvent) {
    if (!editBody) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    resizeMarkdownSplitFromClientX(event.clientX);
    window.addEventListener("pointermove", handleSplitPointerMove);
    window.addEventListener("pointerup", stopSplitResize);
  }

  function handleSplitKeydown(event: KeyboardEvent) {
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        applyMarkdownSplitPercent(markdownSplitPercent - SPLIT_KEY_STEP);
        persistMarkdownPreferences();
        break;
      case "ArrowRight":
        event.preventDefault();
        applyMarkdownSplitPercent(markdownSplitPercent + SPLIT_KEY_STEP);
        persistMarkdownPreferences();
        break;
      case "Home":
        event.preventDefault();
        applyMarkdownSplitPercent(SPLIT_MIN_PERCENT);
        persistMarkdownPreferences();
        break;
      case "End":
        event.preventDefault();
        applyMarkdownSplitPercent(SPLIT_MAX_PERCENT);
        persistMarkdownPreferences();
        break;
    }
  }

  // 原稿は等幅で見せる。矩形選択・矩形貼り付けで列がそろうよう、半角と全角がちょうど
  // 1:2 になる日本語の等幅フォントを先に並べ、英字だけの等幅フォントは後ろに回す。
  const markdownSourceFontFamily =
    '"BIZ UDゴシック", "BIZ UDGothic", "Noto Sans Mono CJK JP", "Source Han Code JP", "ＭＳ ゴシック", "MS Gothic", "Osaka-Mono", IPAGothic, "IPAゴシック", "Cascadia Mono", "Cascadia Code", Consolas, "Courier New", monospace';

  type VisibleSpaceKind = "half" | "full";

  class VisibleSpaceMarker implements LayerMarker {
    readonly kind: VisibleSpaceKind;
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;

    constructor(kind: VisibleSpaceKind, left: number, top: number, width: number, height: number) {
      this.kind = kind;
      this.left = left;
      this.top = top;
      this.width = width;
      this.height = height;
    }

    eq(other: LayerMarker): boolean {
      return (
        other instanceof VisibleSpaceMarker &&
        other.kind === this.kind &&
        other.left === this.left &&
        other.top === this.top &&
        other.width === this.width &&
        other.height === this.height
      );
    }

    draw(): HTMLElement {
      const element = document.createElement("div");
      element.className = `cm-visible-space-marker cm-visible-${this.kind}-space-marker`;
      this.adjust(element);
      return element;
    }

    update(element: HTMLElement, previous: LayerMarker): boolean {
      if (!(previous instanceof VisibleSpaceMarker) || previous.kind !== this.kind) {
        return false;
      }
      this.adjust(element);
      return true;
    }

    private adjust(element: HTMLElement) {
      element.style.left = `${this.left}px`;
      element.style.top = `${this.top}px`;
      element.style.width = `${this.width}px`;
      element.style.height = `${this.height}px`;
    }
  }

  function getLayerBase(view: EditorView) {
    const rect = view.scrollDOM.getBoundingClientRect();
    const left =
      view.textDirection === Direction.LTR
        ? rect.left
        : rect.right - view.scrollDOM.clientWidth * view.scaleX;
    return {
      left: left - view.scrollDOM.scrollLeft * view.scaleX,
      top: rect.top - view.scrollDOM.scrollTop * view.scaleY,
    };
  }

  function createVisibleSpaceMarker(
    view: EditorView,
    base: { left: number; top: number },
    pos: number,
    kind: VisibleSpaceKind
  ) {
    const rect = view.coordsForChar(pos);
    if (!rect) return null;

    const charLeft = rect.left - base.left;
    const charTop = rect.top - base.top;
    const charWidth = rect.right - rect.left;
    const charHeight = rect.bottom - rect.top;

    if (kind === "half") {
      const size = Math.max(2, Math.min(charWidth, charHeight) * 0.14);
      return new VisibleSpaceMarker(
        kind,
        charLeft + (charWidth - size) / 2,
        charTop + (charHeight - size) * 0.56,
        size,
        size
      );
    }

    const size = Math.max(8, Math.min(charWidth, charHeight) * 0.62);
    return new VisibleSpaceMarker(
      kind,
      charLeft + (charWidth - size) / 2,
      charTop + (charHeight - size) / 2,
      size,
      size
    );
  }

  const visibleSpaces = layer({
    above: true,
    class: "cm-visibleSpaceLayer",
    markers(view) {
      const markers: LayerMarker[] = [];
      const base = getLayerBase(view);
      for (const range of view.visibleRanges) {
        const text = view.state.doc.sliceString(range.from, range.to);
        for (let offset = 0; offset < text.length; offset += 1) {
          const character = text[offset];
          if (character !== " " && character !== "\u3000") continue;
          // 語と語の間の 1 つだけの半角スペースは出さない。和文と欧文の混じる文では
          // 点だらけになって読みにくい。行末の空白と、続けて並ぶ空白（字下げなど）、
          // 見分けにくい全角スペースだけを出す。
          if (character === " ") {
            const before = text[offset - 1];
            const after = text[offset + 1];
            const lone = before !== " " && after !== " ";
            const trailing = after === undefined || after === "\n";
            if (lone && !trailing) continue;
          }

          const marker = createVisibleSpaceMarker(
            view,
            base,
            range.from + offset,
            character === " " ? "half" : "full"
          );
          if (marker) markers.push(marker);
        }
      }
      return markers;
    },
    update(update: ViewUpdate) {
      return update.docChanged || update.viewportChanged || update.geometryChanged;
    },
  });

  // 画面には検索が 2 つある。ヘッダーは「画面」、こちらは「本文」
  // （長い本文の画面外の行まで探せて、置換もできる）。パネル自身にそう書く。
  const searchPhrases = EditorState.phrases.of({
    Find: "検索",
    Replace: "置換後の文字",
    next: "次へ",
    previous: "前へ",
    all: "一致をすべて選択",
    "match case": "大文字小文字を区別",
    regexp: "正規表現",
    "by word": "単語単位",
    replace: "置換",
    "replace all": "すべて置換",
    close: "閉じる",
    "current match": "現在の一致",
    "on line": "行",
    "replaced $ matches": "$ 件を置換しました",
    "replaced match on line $": "$ 行目の一致を置換しました",
    "Go to line": "行へ移動",
    go: "移動",
  });

  const editorTheme = EditorView.theme({
    "&": {
      height: "100%",
      backgroundColor: "var(--canvas-default)",
      color: "var(--theme-color-Sub-light)",
    },
    ".cm-scroller": {
      overflow: "auto",
      fontFamily: markdownSourceFontFamily,
      fontSize: "var(--font-body-md)",
      // 1.5 だと日本語の行が詰まって読みにくい。原稿を書く画面なので
      // 本文寄りの行送りにする。
      lineHeight: "1.8",
      fontKerning: "none",
      fontVariantLigatures: "none",
      fontFeatureSettings: '"liga" 0, "calt" 0',
    },
    ".cm-content": {
      padding: "var(--sp3) var(--sp4)",
      caretColor: "var(--theme-color-Sub-light)",
      minHeight: "100%",
      // 一覧をたたんで本文を広くしても、1 行が長くなりすぎないように（読みやすい行の長さ）。
      maxWidth: "var(--memo-measure)",
    },
    ".cm-placeholder": {
      color: "color-mix(in srgb, var(--theme-color-Sub-main) 55%, transparent)",
    },
    // 塗りつぶしの Primary-dark は Light テーマで文字が沈むので、
    // 文字色をそのまま読める薄い網掛けにする。
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
      backgroundColor:
        "color-mix(in srgb, var(--theme-color-Primary-main) 32%, transparent) !important",
    },
    ".cm-selectionMatch": {
      backgroundColor: "var(--theme-color-Primary-main)",
      opacity: "0.35",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "var(--theme-color-Sub-light)",
      borderLeftWidth: "2px",
    },
    ".cm-visibleSpaceLayer": {
      pointerEvents: "none",
    },
    ".cm-visible-space-marker": {
      boxSizing: "border-box",
    },
    ".cm-visible-half-space-marker": {
      borderRadius: "50%",
      backgroundColor: "color-mix(in srgb, var(--theme-color-Sub-main) 46%, transparent)",
    },
    ".cm-visible-full-space-marker": {
      border: "1px solid color-mix(in srgb, var(--theme-color-Primary-main) 42%, transparent)",
    },
    // 行番号。折り返した行は論理行の先頭にだけ番号が付く。
    ".cm-gutters": {
      backgroundColor: "transparent",
      color: "color-mix(in srgb, var(--theme-color-Sub-main) 70%, transparent)",
      border: "none",
      fontFamily: markdownSourceFontFamily,
    },
    ".cm-lineNumbers .cm-gutterElement": { padding: "0 var(--sp2) 0 var(--sp3)" },
    ".cm-activeLineGutter": {
      backgroundColor: "transparent",
      color: "var(--theme-color-Primary-text)",
    },
    ".cm-activeLine": {
      backgroundColor: "color-mix(in srgb, var(--theme-color-Primary-main) 7%, transparent)",
    },
    // 本文検索パネル。既定は白地の英語 UI でダークテーマでは浮くので、
    // エディタの配色に合わせ、「本文検索」と分かる見出しを付ける。
    ".cm-panels": {
      backgroundColor: "var(--theme-color-Main-main)",
      color: "var(--theme-color-Sub-light)",
      borderColor: "var(--theme-color-Primary-main)",
    },
    ".cm-panels.cm-panels-top": {
      borderBottom: "2px solid var(--theme-color-Primary-main)",
    },
    ".cm-search": {
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: "var(--sp1) var(--sp2)",
      padding: "var(--sp2) 2rem var(--sp2) var(--sp3)",
      fontSize: "var(--font-body-sm, 0.8125rem)",
    },
    ".cm-search::before": {
      content: '"本文を検索"',
      flexBasis: "100%",
      fontWeight: "700",
      color: "var(--theme-color-Primary-text)",
    },
    ".cm-search br": { display: "none" },
    ".cm-search label": { display: "inline-flex", alignItems: "center", gap: "0.25rem" },
    ".cm-search .cm-textfield": {
      backgroundColor: "var(--theme-color-Main-light)",
      color: "var(--theme-color-Sub-light)",
      border: "1px solid var(--theme-color-Shadow-main)",
      borderRadius: "4px",
      padding: "0.125rem 0.375rem",
    },
    ".cm-search .cm-button": {
      backgroundImage: "none",
      backgroundColor: "var(--canvas-subtle)",
      color: "var(--fg-default)",
      border: "1px solid var(--border-muted)",
      borderRadius: "4px",
      padding: "0.125rem 0.5rem",
      cursor: "pointer",
    },
    ".cm-search button[name=close]": {
      color: "var(--theme-color-Sub-light)",
      top: "0.5rem",
      right: "0.5rem",
    },
    // 編集中のコードブロック。プレビューと同じ地と枠で、どこからどこまでがコードかを示す。
    ".cm-code-block-line": {
      backgroundColor: "var(--code-bg)",
      boxShadow: "inset 1px 0 0 var(--code-border), inset -1px 0 0 var(--code-border)",
    },
    ".cm-code-block-first": {
      borderTopLeftRadius: "6px",
      borderTopRightRadius: "6px",
      boxShadow:
        "inset 1px 0 0 var(--code-border), inset -1px 0 0 var(--code-border), inset 0 1px 0 var(--code-border)",
    },
    ".cm-code-block-last": {
      borderBottomLeftRadius: "6px",
      borderBottomRightRadius: "6px",
      boxShadow:
        "inset 1px 0 0 var(--code-border), inset -1px 0 0 var(--code-border), inset 0 -1px 0 var(--code-border)",
    },
    ".cm-code-block-first.cm-code-block-last": {
      borderRadius: "6px",
      boxShadow: "inset 0 0 0 1px var(--code-border)",
    },
    ".cm-searchMatch": {
      backgroundColor: "color-mix(in srgb, var(--theme-color-Warning-light) 45%, transparent)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "color-mix(in srgb, var(--theme-color-Warning-dark) 75%, transparent)",
    },
  });

  // テーマ非依存の Markdown 用シンタックスハイライト。defaultHighlightStyle は
  // 白背景前提の固定色 (#708, #a11, #940 など) を使うため、Dark テーマの
  // 暗い背景 (Main-light = #394249) で見えなくなる。base color は editorTheme
  // の color (Sub-light) を継承させ、トークンにはテーマ追従の色・装飾のみを
  // 乗せて両テーマで可読性を確保する。見出しは em 指定で本文サイズに追従。
  const markdownHighlightStyle = HighlightStyle.define([
    {
      tag: t.heading1,
      fontWeight: "700",
      fontSize: "1.45em",
      color: "var(--theme-color-Sub-light)",
    },
    { tag: t.heading2, fontWeight: "700", fontSize: "1.25em" },
    { tag: t.heading3, fontWeight: "700", fontSize: "1.1em" },
    { tag: [t.heading4, t.heading5, t.heading6], fontWeight: "700" },
    // 構文ハイライトの色は「文字として載せる」用途なので *-main / *-light では
    // なく *-text トークンを使う。エディタ背景 (Main-light) に対し、ライト
    // テーマで strong/emphasis が 1.72:1、monospace が 3.43:1、list/link が
    // 4.37:1 と、いずれも AA (4.5:1) を割っていた。とくに強調した文字が
    // いちばん読めないという逆転が起きていた。
    { tag: t.strong, fontWeight: "700", color: "var(--theme-color-Accent-text)" },
    { tag: t.emphasis, fontStyle: "italic", color: "var(--theme-color-Accent-text)" },
    { tag: [t.link, t.url], color: "var(--theme-color-Primary-text)", textDecoration: "underline" },
    { tag: t.monospace, color: "var(--theme-color-Accent-text)" },
    { tag: t.quote, color: "var(--theme-color-Sub-main)", fontStyle: "italic" },
    { tag: t.list, color: "var(--theme-color-Primary-text)" },
    { tag: t.meta, opacity: "0.55" },
    // コードブロックの中身。プレビュー（hljs-theme.css）と同じ --code-* の色を使う。
    {
      tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.modifier],
      color: "var(--code-keyword)",
    },
    { tag: [t.string, t.special(t.string), t.regexp], color: "var(--code-string)" },
    { tag: [t.number, t.bool, t.null, t.atom], color: "var(--code-number)" },
    {
      tag: [t.comment, t.lineComment, t.blockComment],
      color: "var(--code-comment)",
      fontStyle: "italic",
    },
    { tag: [t.typeName, t.className, t.namespace], color: "var(--code-type)" },
    { tag: [t.propertyName, t.attributeName], color: "var(--code-attr)" },
    { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--code-keyword)" },
  ]);

  // 行番号を押すとその行を、行番号の上をドラッグするとその範囲の行をまるごと選ぶ
  // （行末の改行まで。Ctrl+C で行ごとコピーできる）。Shift を押しながらだと、いまの
  // 選択の始まりからその行までを選ぶ。
  function selectLinesFromGutter(editorView: EditorView, line: { from: number }, event: Event) {
    const mouse = event as MouseEvent;
    if (mouse.button !== 0) return false;
    mouse.preventDefault();
    const doc = editorView.state.doc;
    const lineAt = (y: number) => {
      const block = editorView.lineBlockAtHeight(y - editorView.documentTop);
      return doc.lineAt(Math.max(0, Math.min(block.from, doc.length))).number;
    };
    const anchorLine = mouse.shiftKey
      ? doc.lineAt(editorView.state.selection.main.anchor).number
      : doc.lineAt(line.from).number;
    const select = (toLine: number) => {
      const first = doc.line(Math.min(anchorLine, toLine));
      const last = doc.line(Math.max(anchorLine, toLine));
      const end = last.number < doc.lines ? last.to + 1 : last.to;
      const forward = toLine >= anchorLine;
      editorView.dispatch({
        selection: forward
          ? EditorSelection.single(first.from, end)
          : EditorSelection.single(end, first.from),
        userEvent: "select.pointer",
      });
    };
    select(doc.lineAt(line.from).number);
    editorView.focus();
    const move = (moveEvent: MouseEvent) => select(lineAt(moveEvent.clientY));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return true;
  }

  // ── 矩形（箱）の選択と貼り付け ─────────────────────────────────────────
  // 矩形選択は、押した点と今の点を対角とする「見た目の四角」に入る文字を各行で選ぶ
  // （CodeMirror の rectangularSelection は文字数で列を数えるので、全角が混じると
  // 四角がずれた）。行が短ければ、その行は行末まで。
  function visualRectangleSelection(editorView: EditorView, event: MouseEvent) {
    if (event.button !== 0 || !(event.altKey || event.ctrlKey)) return null;
    const startX = event.clientX;
    const startY = event.clientY;
    const lineAtY = (y: number) => {
      const pos = editorView.posAtCoords({ x: startX, y }, false);
      return editorView.state.doc.lineAt(pos).number;
    };
    return {
      update() {
        return false;
      },
      get(current: MouseEvent) {
        const doc = editorView.state.doc;
        const left = Math.min(startX, current.clientX);
        const right = Math.max(startX, current.clientX);
        const first = lineAtY(Math.min(startY, current.clientY));
        const last = lineAtY(Math.max(startY, current.clientY));
        const ranges = [];
        for (let number = first; number <= last; number += 1) {
          const line = doc.line(number);
          const box = editorView.coordsAtPos(line.from);
          if (!box) continue;
          const y = (box.top + box.bottom) / 2;
          const clamp = (pos: number) => Math.max(line.from, Math.min(line.to, pos));
          const from = clamp(editorView.posAtCoords({ x: left, y }, false));
          const to = clamp(editorView.posAtCoords({ x: right, y }, false));
          ranges.push(
            current.clientX >= startX
              ? EditorSelection.range(from, to)
              : EditorSelection.range(to, from)
          );
        }
        if (!ranges.length) return editorView.state.selection;
        return EditorSelection.create(ranges, ranges.length - 1);
      },
    };
  }

  // 矩形でコピー・切り取りした文字を覚える。貼り付ける文字がこれと同じなら、
  // 秀丸と同じく「矩形のまま」貼る（カーソルの桁から 1 行ずつ下へ差し込む）。
  let boxClipboard: string | null = null;

  function rememberBoxCopy(editorView: EditorView) {
    const ranges = editorView.state.selection.ranges;
    boxClipboard =
      ranges.length > 1 && ranges.some((range) => !range.empty)
        ? ranges.map((range) => editorView.state.sliceDoc(range.from, range.to)).join("\n")
        : null;
  }

  function pasteBox(editorView: EditorView, text: string) {
    const state = editorView.state;
    const doc = state.doc;
    const tabSize = state.tabSize;
    // 貼る場所は、いまの選択（矩形なら四角）の左上。選んでいた文字は消してから貼る。
    const ranges = state.selection.ranges;
    const startLine = Math.min(...ranges.map((range) => doc.lineAt(range.from).number));
    const column = Math.min(
      ...ranges.map((range) => {
        const line = doc.lineAt(range.from);
        return boxDisplayWidth(line.text.slice(0, range.from - line.from), tabSize);
      })
    );
    const removal = ranges
      .filter((range) => !range.empty)
      .map((range) => ({ from: range.from, to: range.to }));
    // 消す変更と差し込む変更を 1 つにまとめる（元に戻すも 1 回で済む）。左上の位置は
    // 範囲の始まりなので、消しても行と桁は変わらない。
    const removeSet = state.changes(removal);
    const afterRemoval = removeSet.apply(doc);
    const inserts = boxPasteChanges(afterRemoval, startLine, column, text.split("\n"), tabSize);
    const insertSet = ChangeSet.of(inserts, afterRemoval.length);
    const last = inserts[inserts.length - 1];
    editorView.dispatch({
      changes: removeSet.compose(insertSet),
      selection: EditorSelection.cursor(last ? insertSet.mapPos(last.from, 1) : 0),
      userEvent: "input.paste",
      scrollIntoView: true,
    });
  }

  // 編集中のコードブロック（``` で囲んだ部分）に、プレビューと同じ地を敷く。
  const codeBlockLineDecoration = Decoration.line({ class: "cm-code-block-line" });
  const codeBlockFirstDecoration = Decoration.line({
    class: "cm-code-block-line cm-code-block-first",
  });
  const codeBlockLastDecoration = Decoration.line({
    class: "cm-code-block-line cm-code-block-last",
  });
  function codeBlockDecorations(editorView: EditorView): DecorationSet {
    const decorations: Range<Decoration>[] = [];
    const doc = editorView.state.doc;
    for (const { from, to } of editorView.visibleRanges) {
      syntaxTree(editorView.state).iterate({
        from,
        to,
        enter(node) {
          if (node.name !== "FencedCode") return;
          const first = doc.lineAt(node.from).number;
          const last = doc.lineAt(node.to).number;
          for (let number = first; number <= last; number += 1) {
            const line = doc.line(number);
            if (line.to < from || line.from > to) continue;
            const decoration =
              number === first
                ? codeBlockFirstDecoration
                : number === last
                  ? codeBlockLastDecoration
                  : codeBlockLineDecoration;
            decorations.push(decoration.range(line.from));
          }
          return false;
        },
      });
    }
    return Decoration.set(decorations, true);
  }
  const codeBlockLines = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(editorView: EditorView) {
        this.decorations = codeBlockDecorations(editorView);
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = codeBlockDecorations(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations }
  );

  function buildExtensions() {
    return [
      editorTheme,
      searchPhrases,
      lineNumbers({ domEventHandlers: { mousedown: selectLinesFromGutter } }),
      // 矩形選択: Ctrl か Alt を押しながらドラッグ（秀丸などと同じ）。見た目の位置で選ぶ
      // （全角は 2 桁）。複数の範囲を描くので drawSelection と allowMultipleSelections も
      // 要る。Alt を押している間は十字の形にする。コードブロックは地を敷く。
      EditorState.allowMultipleSelections.of(true),
      drawSelection(),
      EditorView.mouseSelectionStyle.of(visualRectangleSelection),
      // Ctrl は矩形選択に使うので、「Ctrl+クリックで選択を足す」（既定）はやめる。
      // 足す動きのままだと、矩形が前の選択に足されてしまう（秀丸と違う）。
      EditorView.clickAddsSelectionRange.of(() => false),
      crosshairCursor({ key: "Alt" }),
      codeBlockLines,
      search({ top: true }),
      placeholder("Markdown で入力…"),
      visibleSpaces,
      markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: false }),
      indentUnit.of("  "),
      closeBrackets(),
      bracketMatching(),
      autocompletion({
        override: [memoLinkCompletion],
        activateOnTyping: true,
      }),
      syntaxHighlighting(markdownHighlightStyle),
      highlightSelectionMatches(),
      keymap.of([
        {
          key: "Mod-b",
          run: () => {
            formatBold();
            return true;
          },
        },
        {
          key: "Mod-i",
          run: () => {
            formatItalic();
            return true;
          },
        },
        {
          // Ctrl+K はアプリ全体の「探す」。リンクは Ctrl+Shift+K（と、ツールバーのボタン）。
          key: "Mod-Shift-k",
          run: () => {
            formatLink();
            return true;
          },
        },
        {
          key: "Tab",
          run: (editorView) => formatTableAndMoveCell(editorView, 1) || indentMore(editorView),
        },
        {
          key: "Shift-Tab",
          run: (editorView) => formatTableAndMoveCell(editorView, -1) || indentLess(editorView),
        },
        {
          key: "Shift-Enter",
          run: insertMarkdownHardBreak,
        },
        {
          key: "Enter",
          run: enterContinueMarkup,
        },
        { key: "Enter", run: enterBetweenBrackets },
        { key: "Enter", run: enterKeepFullWidthIndent },
        {
          key: "Backspace",
          run: deleteMarkupBackward,
        },
        ...closeBracketsKeymap,
        ...completionKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        {
          key: "Mod-s",
          run: (editorView) => {
            flushSave(editorView.state.doc.toString());
            return true;
          },
        },
        {
          key: "Mod-Enter",
          run: () => {
            stopEdit();
            return true;
          },
        },
        {
          key: "Escape",
          run: () => {
            stopEdit();
            return true;
          },
        },
      ]),
      keymap.of(historyKeymap),
      EditorView.lineWrapping,
      history(),
      EditorView.domEventHandlers({
        // ファイルを落としたら添付にして、落とした位置にリンクを書く（CodeMirror の既定は
        // ファイルの中身を文字として入れようとする）。
        drop(event, editorView) {
          if (!canAttachByDrop(event)) return false;
          event.preventDefault();
          const at = editorView.posAtCoords({ x: event.clientX, y: event.clientY });
          void attachDroppedFiles(Array.from(event.dataTransfer?.files ?? []), editorView, at);
          return true;
        },
        copy(_event, editorView) {
          rememberBoxCopy(editorView);
          return false;
        },
        cut(_event, editorView) {
          rememberBoxCopy(editorView);
          return false;
        },
        paste(event, editorView) {
          // 矩形でコピーしたものと同じ文字なら、四角いまま貼る（秀丸と同じ）。
          if (boxClipboard !== null) {
            const pasted = (event.clipboardData?.getData("text/plain") ?? "").replace(
              /\r\n?/g,
              "\n"
            );
            if (pasted === boxClipboard) {
              event.preventDefault();
              pasteBox(editorView, pasted);
              return true;
            }
          }
          const imageItem = Array.from(event.clipboardData?.items ?? []).find((item) =>
            item.type.startsWith("image/")
          );

          if (!imageItem) {
            return false;
          }

          const file = imageItem.getAsFile();
          if (!file) {
            return false;
          }

          event.preventDefault();
          void (async () => {
            const imageSrc = await persistPastedImage(file);
            if (!imageSrc || view !== editorView) {
              return;
            }

            const prefix = editorView.state.doc.length === 0 ? "" : "\n";
            insertTextAtSelection(
              editorView,
              `${prefix}${buildImageMarkdown(imageSrc, file.name || "Pasted image")}\n`
            );
          })();

          return true;
        },
      }),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          syncHeadingLevel(update.view);
        }
        if (update.docChanged) {
          hasChanges = true;
          saveState = "dirty";
          const nextContent = update.view.state.doc.toString();
          currentContent = nextContent;
          // プレビューが見えているのは分割のときだけ。編集のみのときは作らない。
          if (markdownMode === "split") void updateRenderedHtml(nextContent);
          clearTimeout(saveTimer);
          saveTimer = setTimeout(() => {
            flushSave(nextContent);
          }, 500);
        }
      }),
    ];
  }

  /**
   * `focus` は「利用者がこの編集モードを選んだ」ときだけ true にする。
   * 保存済みの表示モードを復元するだけの起動では false を渡すこと。行を
   * 選び直すたびにこのコンポーネントは作り直されるので、復元でフォーカスを
   * 取ると、ツリーで ↓ を押した瞬間にキャレットがメモ本文へ移ってしまい、
   * 続けて押した矢印も打った文字もメモに入る。
   */
  async function startEdit(nextMode: EditableMarkdownMemoMode, focus = true) {
    if (readOnly) return;
    modeMenuOpen = false;
    markdownMode = nextMode;
    await tick();
    if (!container) return;
    if (!view) {
      view = new EditorView({
        state: EditorState.create({ doc: currentContent, extensions: buildExtensions() }),
        parent: container,
      });
      syncHeadingLevel(view);
    }
    view.requestMeasure();
    // 編集 → 分割では、編集中に溜まった変更を右ペインへ反映する。
    if (nextMode === "split") void updateRenderedHtml(currentContent);
    if (focus) view.focus();
  }

  function stopEdit() {
    modeMenuOpen = false;
    stopSplitResize();
    if (view) {
      clearTimeout(saveTimer);
      currentContent = view.state.doc.toString();
      if (hasChanges) {
        flushSave(currentContent);
      }
      view.destroy();
      view = null;
    }
    markdownMode = "preview";
    persistMarkdownPreferences();
  }

  function selectMarkdownMode(nextMode: MarkdownMemoMode) {
    modeMenuOpen = false;
    if (nextMode === markdownMode) {
      return;
    }
    if (nextMode === "preview") {
      stopEdit();
    } else {
      void startEdit(nextMode);
      platform.setMetaData(MARKDOWN_LAYOUT_KEY, {
        mode: nextMode,
        splitPercent: markdownSplitPercent,
      });
    }
  }

  function persistMarkdownPreferences() {
    if (readOnly) return;
    platform.setMetaData(MARKDOWN_LAYOUT_KEY, {
      mode: markdownMode,
      splitPercent: markdownSplitPercent,
    });
  }

  onMount(() => {
    if (readOnly) return;
    void platform.getMetaData(MARKDOWN_LAYOUT_KEY).then((value) => {
      const saved = value && typeof value === "object" ? value : {};
      const savedMode = (saved as { mode?: unknown }).mode;
      const savedPercent = (saved as { splitPercent?: unknown }).splitPercent;
      if (typeof savedPercent === "number" && Number.isFinite(savedPercent)) {
        applyMarkdownSplitPercent(savedPercent);
      }
      // 中身のある本文は、まず読む（プレビュー）。空の本文（作ったばかりのノードなど）は、
      // すぐ書けるよう編集で開く。編集の形（編集 / 分割）は最後に選んだものを使う。
      // 以前は最後に選んだモードをすべてのノードで引き継ぎ、プレビューのときは新しい
      // ノードでも押してから書き始めていた。
      if (!currentContent.trim()) {
        // フォーカスは取らない。ツリーで名前を入れている最中などを奪わないため。
        void startEdit(savedMode === "split" ? "split" : "edit", false);
      }
    });
  });

  function toggleModeMenu() {
    modeMenuOpen = !modeMenuOpen;
  }

  function closeModeMenu() {
    modeMenuOpen = false;
  }

  function handleModeTriggerKeydown(event: KeyboardEvent) {
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
      event.preventDefault();
      modeMenuOpen = true;
      void tick().then(() => {
        const activeOption = modeDropdownEl?.querySelector<HTMLButtonElement>(
          ".memo-mode-option.active"
        );
        activeOption?.focus();
      });
    } else if (event.key === "Escape" && modeMenuOpen) {
      // 一覧の Esc（選択を外す）まで届かないようにする。
      event.preventDefault();
      closeModeMenu();
    }
  }

  function handleModeMenuKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeModeMenu();
      modeDropdownEl?.querySelector<HTMLButtonElement>(".memo-mode-trigger")?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    event.preventDefault();
    const options = Array.from(
      modeDropdownEl?.querySelectorAll<HTMLButtonElement>(".memo-mode-option") ?? []
    );
    if (options.length === 0) return;
    const currentIndex = Math.max(0, options.indexOf(document.activeElement as HTMLButtonElement));
    const nextIndex =
      event.key === "ArrowDown"
        ? (currentIndex + 1) % options.length
        : (currentIndex - 1 + options.length) % options.length;
    options[nextIndex]?.focus();
  }

  function handleWindowClick(event: MouseEvent) {
    if (!(event.target instanceof Node)) return;
    if (modeMenuOpen && modeDropdownEl && !modeDropdownEl.contains(event.target)) {
      closeModeMenu();
    }
    if (openToolbarMenu && toolbarEl && !toolbarEl.contains(event.target)) {
      openToolbarMenu = null;
    }
  }

  onDestroy(() => {
    persistMarkdownPreferences();
    stopSplitResize();
    if (view) {
      clearTimeout(saveTimer);
      if (hasChanges) flushSave(view.state.doc.toString());
      view.destroy();
    }
  });

  // ソースの「N 番目の GFM task list item」のチェック状態を反転する。
  // インデックスはプレビュー DOM 上の `.task-list-item input` 出現順と
  // 一致させており、marked が task list を順序通りに出力することに依存している。
  const TASK_LIST_LINE_REGEX = /^(\s*[-*+]\s+\[)([ xX])(\])/;

  function toggleTaskInSource(source: string, index: number): string | null {
    const lines = source.split("\n");
    let count = 0;
    for (let i = 0; i < lines.length; i++) {
      const match = TASK_LIST_LINE_REGEX.exec(lines[i]);
      if (!match) continue;
      if (count === index) {
        const next = match[2].toLowerCase() === "x" ? " " : "x";
        lines[i] = lines[i].replace(TASK_LIST_LINE_REGEX, `$1${next}$3`);
        return lines.join("\n");
      }
      count++;
    }
    return null;
  }

  function handleChecklistClick(target: Element): boolean {
    if (readOnly) return false;
    if (!(target instanceof HTMLInputElement)) return false;
    if (target.type !== "checkbox") return false;
    if (!target.closest(".task-list-item")) return false;

    const root = target.closest(".preview");
    if (!root) return false;
    const all = Array.from(
      root.querySelectorAll<HTMLInputElement>(".task-list-item > input[type='checkbox']")
    );
    const index = all.indexOf(target);
    if (index < 0) return false;

    const nextContent = toggleTaskInSource(currentContent, index);
    if (nextContent === null || nextContent === currentContent) return false;

    currentContent = nextContent;

    if (view) {
      // エディタが開いている (edit mode): カーソル位置を保ったままドキュメントを置換。
      // 同一行内 1 文字の差分しか無いので selection は安全に再利用できる。
      const oldSelection = view.state.selection;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: nextContent },
        selection: oldSelection,
      });
      // updateListener が 500ms 後に save を予約しているのを上書きして即時保存。
      clearTimeout(saveTimer);
    } else {
      void updateRenderedHtml(nextContent);
    }
    flushSave(nextContent);
    return true;
  }

  async function handlePreviewClick(e: MouseEvent | KeyboardEvent) {
    const target = e.target as Element | null;
    if (target && handleChecklistClick(target)) {
      return;
    }
    const link = target?.closest("a") as HTMLAnchorElement | null;
    if (link?.dataset.memoLink) {
      e.preventDefault();
      openMemoLink?.(link.dataset.memoLink);
      return;
    }
    if (link?.dataset.assetPath && openAsset) {
      e.preventDefault();
      try {
        await openAsset(link.dataset.assetPath);
      } catch (error) {
        saveError = userErrorMessage(error);
      }
      return;
    }
    if (link?.href) {
      e.preventDefault();
      platform.openExternalLink(link.href);
      return;
    }
    // プレビューの画像を押したら、OS の既定のプログラムで開く。ノードのフォルダーの画像は
    // そのファイルを、本文に埋め込まれた画像（data URL）は一時ファイルに書き出して開く。
    // 外部の URL は既定のブラウザ。どれも開けなかったときだけアプリの窓で出す。リンクの中の画像（上で処理）と、
    // 見つからない画像（白い窓が開くだけ）は開かない。
    const img = target?.closest("img") as HTMLImageElement | null;
    if (img?.src && img.dataset.missingImage !== "true") {
      e.preventDefault();
      if (img.dataset.assetPath && openAsset) {
        try {
          await openAsset(img.dataset.assetPath);
          return;
        } catch {
          // 開けなければ、下の従来の開き方にまかせる。
        }
      }
      const result = await platform.openImageExternal(img.src);
      if (!result.success && result.fallback) {
        platform.openImageWindow(img.src);
      }
      return;
    }

    // 本文が空のときは、プレビュー面そのものを「書き始める」入口にする。
    //
    // これまで空メモで見えるのは「内容なし」という文字だけで、クリックしても
    // ダブルクリックしても何も起きなかった。編集に入る唯一の経路が、右上の
    // 24px の表示モードドロップダウンを開いて「編集」を選ぶことだった。
    // 画面でいちばん大きな面が不活性なまま、いちばん小さいコントロールが
    // 唯一の入口になっていたことになる。
    //
    // 中身があるときは従来どおり何もしない。プレビュー内のテキスト選択や
    // リンク・画像の操作を編集モードへの切り替えで奪わないため、モードの
    // 切り替えはドロップダウンに任せる。
    if (!readOnly && !hasRenderedContent) {
      void startEdit("edit");
    }
  }

  function handlePreviewKeydown(e: KeyboardEvent) {
    if (e.key === "Enter" || e.key === " ") {
      void handlePreviewClick(e);
    }
  }

  /**
   * 保存表示はアプリで 1 つにする。
   *
   * これまではヘッダーの保存インジケータ（ワークスペースの書き込みしか見て
   * いない）、メモ自身の保存表示、フロッピー図像の「今すぐ保存」ボタンの
   * 3 つが同時に画面にあり、しかもヘッダーはメモ編集ではまったく動かなかった。
   * 「保存されたか」を知りたい利用者にとって、どれを見ればよいか決められない。
   *
   * メモの保存状態をヘッダーと同じストアへ流し、メモ側の表示は落とす。
   */
  $effect.pre(() => {
    saveStatus.set(
      saveState === "dirty"
        ? "queued"
        : saveState === "saving"
          ? "writing"
          : saveState === "error"
            ? "error"
            : "saved"
    );
  });
  $effect.pre(() => {
    isEditing = markdownMode !== "preview";
  });
  let normalizedContent = $derived(toMarkdown(content));
  $effect.pre(() => {
    if (!isEditing && !hasChanges && normalizedContent !== currentContent) {
      currentContent = normalizedContent;
    }
  });
  let hasRenderedContent = $derived(Boolean(currentContent.trim()));
  /** 空のプレビュー面がキーボードからも「書き始める」入口になるようにする。 */
  let emptyPreviewIsEntry = $derived(!readOnly && !hasRenderedContent);
  let currentHeadingOption = $derived(
    headingOptions.find((option) => option.level === currentHeadingLevel) ?? headingOptions[0]
  );
  let currentHeadingLabel = $derived(currentHeadingOption.label);
  let currentHeadingShortLabel = $derived(currentHeadingOption.short);
  let currentModeLabel = $derived(
    memoModeOptions.find((mode) => mode.value === markdownMode)?.label ?? "プレビュー"
  );
  $effect.pre(() => {
    if (readOnly && isEditing) {
      stopEdit();
    }
  });
  $effect.pre(() => {
    if (!isEditing) {
      void updateRenderedHtml(currentContent || "");
    }
  });
  // テーマが切り替わったら mermaid を再初期化し、既存ブロックを再レンダリング。
  // setupMermaidTheme は変更が無ければ no-op なので、初回マウントと
  // 切替時のみ updateRenderedHtml が走る。
  $effect.pre(() => {
    if ($theme && setupMermaidTheme($theme) && currentContent.trim()) {
      void updateRenderedHtml(currentContent);
    }
  });
</script>

<svelte:window onclick={handleWindowClick} />

<div class="wrapper">
  <input
    type="file"
    accept="image/*"
    aria-label="本文に挿入する画像"
    bind:this={imageInput}
    onchange={insertChosenImage}
    hidden
  />
  {#if saveError}<div role="alert">
      {saveError}<button class="ui-action" onclick={flush}>再試行</button>
    </div>{/if}
  {#if isEditing}
    <div class="edit-mode">
      <div class="edit-bar">
        <div class="toolbar" bind:this={toolbarEl}>
          <div class="tool-menu">
            <button
              type="button"
              class="tool-trigger"
              aria-label="見出し"
              title={`見出し（現在: ${currentHeadingLabel}）`}
              aria-haspopup="menu"
              aria-expanded={openToolbarMenu === "heading"}
              onmousedown={(event) => event.preventDefault()}
              onclick={(event) => {
                event.stopPropagation();
                toggleToolbarMenu("heading");
              }}
            >
              <span class="tool-trigger-label">{currentHeadingShortLabel}</span>
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG. -->
              <span class="tool-chevron" aria-hidden="true">{@html chevronDownIconSvg}</span>
            </button>
            {#if openToolbarMenu === "heading"}
              <div
                class="tool-menu-list"
                role="menu"
                aria-label="見出し"
                tabindex="-1"
                onkeydown={handleToolbarMenuKeydown}
              >
                {#each headingOptions as option}
                  <button
                    type="button"
                    class="tool-menu-item"
                    class:active={option.level === currentHeadingLevel}
                    role="menuitem"
                    onmousedown={(event) => event.preventDefault()}
                    onclick={(event) => {
                      event.stopPropagation();
                      runToolbarCommand(option.command);
                    }}
                  >
                    {option.label}
                  </button>
                {/each}
              </div>
            {/if}
          </div>
          <span class="tool-sep"></span>
          <button
            type="button"
            class="tool-btn tool-bold"
            aria-label="太字"
            title="太字 (Ctrl+B)"
            onmousedown={(event) => event.preventDefault()}
            onclick={formatBold}
          >
            <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG from the bundled Quill icon set. -->
            <span class="tool-icon" aria-hidden="true">{@html toolbarIcons.bold}</span>
          </button>
          <button
            type="button"
            class="tool-btn tool-italic"
            aria-label="斜体"
            title="斜体 (Ctrl+I)"
            onmousedown={(event) => event.preventDefault()}
            onclick={formatItalic}
          >
            <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG from the bundled Quill icon set. -->
            <span class="tool-icon" aria-hidden="true">{@html toolbarIcons.italic}</span>
          </button>
          <button
            type="button"
            class="tool-btn tool-code-inline"
            aria-label="インラインコード"
            title="インラインコード"
            onmousedown={(event) => event.preventDefault()}
            onclick={formatInlineCode}
          >
            <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG from the bundled Quill icon set. -->
            <span class="tool-icon" aria-hidden="true">{@html toolbarIcons.inlineCode}</span>
          </button>
          {#if !toolbarHidden.has("quote")}<span class="tool-sep"></span>{/if}
          {#if !toolbarHidden.has("link")}
            <button
              type="button"
              class="tool-btn"
              aria-label="リンク"
              title="リンク (Ctrl+Shift+K)"
              onmousedown={(event) => event.preventDefault()}
              onclick={formatLink}
            >
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG from the bundled Quill icon set. -->
              <span class="tool-icon" aria-hidden="true">{@html toolbarIcons.link}</span>
            </button>
          {/if}
          {#if !toolbarHidden.has("bullet-list")}
            <button
              type="button"
              class="tool-btn"
              aria-label="箇条書き"
              title="箇条書き"
              onmousedown={(event) => event.preventDefault()}
              onclick={formatBulletList}
            >
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG from the bundled Quill icon set. -->
              <span class="tool-icon" aria-hidden="true">{@html toolbarIcons.bulletList}</span>
            </button>
          {/if}
          {#if !toolbarHidden.has("quote")}
            <button
              type="button"
              class="tool-btn"
              aria-label="引用"
              title="引用"
              onmousedown={(event) => event.preventDefault()}
              onclick={formatQuote}
            >
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG from the bundled Quill icon set. -->
              <span class="tool-icon" aria-hidden="true">{@html toolbarIcons.quote}</span>
            </button>
          {/if}
          {#if !toolbarHidden.has("code-block")}
            <button
              type="button"
              class="tool-btn tool-code-block"
              aria-label="コードブロック"
              title="コードブロック"
              onmousedown={(event) => event.preventDefault()}
              onclick={formatCodeBlock}
            >
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG from the bundled Quill icon set. -->
              <span class="tool-icon" aria-hidden="true">{@html toolbarIcons.codeBlock}</span>
            </button>
          {/if}
          <span class="tool-sep"></span>
          {#if !toolbarHidden.has("outdent")}
            <button
              type="button"
              class="tool-btn"
              aria-label="字下げ解除"
              title="字下げ解除"
              onmousedown={(event) => event.preventDefault()}
              onclick={() => runToolbarCommand("outdent")}
            >
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG from the bundled Quill icon set. -->
              <span class="tool-icon" aria-hidden="true">{@html toolbarIcons.outdent}</span>
            </button>
          {/if}
          {#if !toolbarHidden.has("indent")}
            <button
              type="button"
              class="tool-btn"
              aria-label="字下げ"
              title="字下げ"
              onmousedown={(event) => event.preventDefault()}
              onclick={() => runToolbarCommand("indent")}
            >
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG from the bundled Quill icon set. -->
              <span class="tool-icon" aria-hidden="true">{@html toolbarIcons.indent}</span>
            </button>
          {/if}
          <div class="tool-menu">
            <button
              type="button"
              class="tool-btn"
              aria-label="表"
              title="表"
              aria-haspopup="menu"
              aria-expanded={openToolbarMenu === "table"}
              onmousedown={(event) => event.preventDefault()}
              onclick={(event) => {
                event.stopPropagation();
                toggleToolbarMenu("table");
              }}
            >
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG from the bundled Quill icon set. -->
              <span class="tool-icon" aria-hidden="true">{@html toolbarIcons.table}</span>
            </button>
            {#if openToolbarMenu === "table"}
              <div
                class="tool-menu-list tool-menu-list-wide"
                role="menu"
                aria-label="表"
                tabindex="-1"
                onkeydown={handleToolbarMenuKeydown}
              >
                {#each tableMenuEntries as entry}
                  {#if entry.kind === "item"}
                    <button
                      type="button"
                      class="tool-menu-item"
                      role="menuitem"
                      onmousedown={(event) => event.preventDefault()}
                      onclick={(event) => {
                        event.stopPropagation();
                        runToolbarCommand(entry.command);
                      }}
                    >
                      {entry.label}
                    </button>
                  {/if}
                {/each}
              </div>
            {/if}
          </div>
          <span class="tool-sep"></span>
          <div class="tool-menu">
            <button
              type="button"
              class="tool-btn"
              aria-label="その他の編集操作"
              title="その他の編集操作"
              aria-haspopup="menu"
              aria-expanded={openToolbarMenu === "more"}
              onmousedown={(event) => event.preventDefault()}
              onclick={(event) => {
                event.stopPropagation();
                toggleToolbarMenu("more");
              }}
            >
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- Static SVG. -->
              <span class="tool-icon" aria-hidden="true">{@html moreIconSvg}</span>
            </button>
            {#if openToolbarMenu === "more"}
              <div
                class="tool-menu-list tool-menu-list-wide"
                role="menu"
                aria-label="その他の編集操作"
                tabindex="-1"
                onkeydown={handleToolbarMenuKeydown}
              >
                {#each moreMenuWithOverflow as entry}
                  {#if entry.kind === "group"}
                    <span class="tool-menu-group">{entry.label}</span>
                  {:else}
                    <button
                      type="button"
                      class="tool-menu-item"
                      role="menuitem"
                      onmousedown={(event) => event.preventDefault()}
                      onclick={(event) => {
                        event.stopPropagation();
                        runToolbarCommand(entry.command);
                      }}
                    >
                      {entry.label}
                    </button>
                  {/if}
                {/each}
              </div>
            {/if}
          </div>
        </div>
        <div class="edit-bar-end">
          <!-- 保存状態はヘッダーのインジケータが唯一の表示。ここには出さない。 -->
          <!-- eslint-disable svelte/no-at-html-tags -->
          <div class="memo-mode-dropdown" bind:this={modeDropdownEl}>
            <button
              type="button"
              class="memo-mode-trigger"
              aria-label={`メモ表示モード：${currentModeLabel}`}
              aria-haspopup="listbox"
              aria-expanded={modeMenuOpen}
              aria-controls={modeMenuId}
              title={currentModeLabel}
              onclick={(event) => {
                event.stopPropagation();
                toggleModeMenu();
              }}
              onkeydown={handleModeTriggerKeydown}
            >
              <!-- eslint-disable-next-line svelte/no-at-html-tags -->
              <span class="memo-mode-icon" aria-hidden="true"
                >{@html memoModeIconSvg[markdownMode]}</span
              >
              <span class="memo-mode-hover-label" aria-hidden="true">{currentModeLabel}</span>
              <!-- eslint-disable-next-line svelte/no-at-html-tags -->
              <span class="memo-mode-chevron" aria-hidden="true">{@html chevronDownIconSvg}</span>
            </button>
            {#if modeMenuOpen}
              <div
                id={modeMenuId}
                class="memo-mode-menu"
                role="listbox"
                aria-label="メモ表示モード"
                tabindex="-1"
                onkeydown={handleModeMenuKeydown}
              >
                {#each memoModeOptions as mode}
                  <button
                    type="button"
                    class="memo-mode-option"
                    class:active={mode.value === markdownMode}
                    data-mode={mode.value}
                    role="option"
                    aria-selected={mode.value === markdownMode}
                    onclick={(event) => {
                      event.stopPropagation();
                      selectMarkdownMode(mode.value);
                    }}
                  >
                    <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                    <span class="memo-mode-icon" aria-hidden="true"
                      >{@html memoModeIconSvg[mode.value]}</span
                    >
                    <span class="memo-mode-option-label">{mode.label}</span>
                  </button>
                {/each}
              </div>
            {/if}
          </div>
          <!-- eslint-enable svelte/no-at-html-tags -->
        </div>
      </div>
      <div
        class="edit-body"
        class:split-mode={markdownMode === "split"}
        bind:this={editBody}
        style={`--editor-pane-width: ${markdownSplitPercent}%`}
      >
        <div class="editor-pane">
          <div class="editor" bind:this={container}></div>
        </div>
        {#if markdownMode === "split"}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <div
            class="markdown-split-resizer"
            role="separator"
            aria-label="エディターとプレビューの幅を変更"
            aria-orientation="vertical"
            aria-valuemin={SPLIT_MIN_PERCENT}
            aria-valuemax={SPLIT_MAX_PERCENT}
            aria-valuenow={Math.round(markdownSplitPercent)}
            tabindex="0"
            onpointerdown={startSplitResize}
            onkeydown={handleSplitKeydown}
          ></div>
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="live-preview"
            aria-label="Markdownプレビュー"
            ondragover={handlePreviewDragOver}
            ondrop={handlePreviewDrop}
            onclick={handlePreviewClick}
            onkeydown={handlePreviewKeydown}
          >
            {#if hasRenderedContent}
              <!-- eslint-disable-next-line svelte/no-at-html-tags -->
              <div class="preview" bind:this={livePreviewEl}>{@html renderedHtml}</div>
            {:else}
              <div class="placeholder">プレビュー</div>
            {/if}
          </div>
        {/if}
      </div>
    </div>
  {:else}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="preview-mode"
      class:emptyContent={!hasRenderedContent}
      ondragover={handlePreviewDragOver}
      ondrop={handlePreviewDrop}
      onclick={handlePreviewClick}
      onkeydown={handlePreviewKeydown}
    >
      {#if !readOnly}
        <div class="preview-bar">
          <!-- eslint-disable svelte/no-at-html-tags -->
          <div class="memo-mode-dropdown" bind:this={modeDropdownEl}>
            <button
              type="button"
              class="memo-mode-trigger"
              aria-label={`メモ表示モード：${currentModeLabel}`}
              aria-haspopup="listbox"
              aria-expanded={modeMenuOpen}
              aria-controls={modeMenuId}
              title={currentModeLabel}
              onclick={(event) => {
                event.stopPropagation();
                toggleModeMenu();
              }}
              onkeydown={handleModeTriggerKeydown}
            >
              <!-- eslint-disable-next-line svelte/no-at-html-tags -->
              <span class="memo-mode-icon" aria-hidden="true"
                >{@html memoModeIconSvg[markdownMode]}</span
              >
              <span class="memo-mode-hover-label" aria-hidden="true">{currentModeLabel}</span>
              <!-- eslint-disable-next-line svelte/no-at-html-tags -->
              <span class="memo-mode-chevron" aria-hidden="true">{@html chevronDownIconSvg}</span>
            </button>
            {#if modeMenuOpen}
              <div
                id={modeMenuId}
                class="memo-mode-menu"
                role="listbox"
                aria-label="メモ表示モード"
                tabindex="-1"
                onkeydown={handleModeMenuKeydown}
              >
                {#each memoModeOptions as mode}
                  <button
                    type="button"
                    class="memo-mode-option"
                    class:active={mode.value === markdownMode}
                    data-mode={mode.value}
                    role="option"
                    aria-selected={mode.value === markdownMode}
                    onclick={(event) => {
                      event.stopPropagation();
                      selectMarkdownMode(mode.value);
                    }}
                  >
                    <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                    <span class="memo-mode-icon" aria-hidden="true"
                      >{@html memoModeIconSvg[mode.value]}</span
                    >
                    <span class="memo-mode-option-label">{mode.label}</span>
                  </button>
                {/each}
              </div>
            {/if}
          </div>
          <!-- eslint-enable svelte/no-at-html-tags -->
        </div>
      {/if}
      {#if hasRenderedContent}
        <!-- 本文を読む場所だが、ダブルクリックと Enter で編集に入れる（editableFromPreview）。 -->
        <div
          class="preview"
          bind:this={previewEl}
          role="document"
          aria-label={readOnly ? undefined : "本文（ダブルクリックか Enter で編集）"}
          use:editableFromPreview={!readOnly}
        >
          <!-- eslint-disable-next-line svelte/no-at-html-tags -->
          {@html renderedHtml}
        </div>
      {:else if !readOnly}
        <!-- 空のときはここが「書き始める」ボタンそのもの。クリックでも
             Enter / Space でも編集モードに入る。 -->
        <div
          class="placeholder placeholder-entry"
          role="button"
          tabindex="0"
          onclick={handlePreviewClick}
          onkeydown={handlePreviewKeydown}
        >
          本文はまだありません。クリックまたは Enter で書き始めます。
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .wrapper {
    --memo-editor-font:
      "BIZ UDゴシック", "BIZ UDGothic", "Noto Sans Mono CJK JP", "Source Han Code JP",
      "ＭＳ ゴシック", "MS Gothic", "Osaka-Mono", ipagothic, "IPAゴシック", "Cascadia Mono",
      "Cascadia Code", consolas, "Courier New", monospace;
    --memo-quill-button-color: var(--theme-color-Sub-light);
    --memo-quill-button-active-color: var(--theme-color-Primary-text);
    --memo-quill-button-height: 24px;
    --memo-quill-button-width: 24px;

    display: flex;
    flex-direction: column;
    flex: 1;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    /* 詳細のタブのページと同じ面（選んだタブとつながる）。 */
    background-color: var(--canvas-default);
    border: var(--memo-wrapper-border);
    box-sizing: border-box;
  }

  /* 何も書いていないうちは行番号を出さない（案内の文だけにする）。案内の文は空の
     ときだけ CodeMirror が置くので、それを目印にする。 */
  .wrapper :global(.cm-editor:has(.cm-placeholder) .cm-gutters) {
    display: none;
  }

  .wrapper :global(.cm-tooltip-autocomplete) {
    background-color: var(--theme-color-Main-main);
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 28%, transparent);
    color: var(--theme-color-Sub-main);
  }

  .wrapper :global(.cm-tooltip-autocomplete ul li[aria-selected]) {
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 18%, transparent);
    color: var(--theme-color-Sub-light);
  }

  .edit-mode {
    display: flex;
    flex-direction: column;
    flex: 1;
    height: 100%;
    min-height: 0;
    overflow: hidden;
  }

  .edit-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: var(--sp1) var(--sp2);
    background-color: var(--theme-color-Main-light);
    border-bottom: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 16%, transparent);
    flex-shrink: 0;
    gap: var(--sp2);
    min-width: 0;
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: 1 1 auto;
    min-width: 0;
    /* ドロップダウンがはみ出せるよう overflow は殺さない。入りきらない
       ときは折り返さず、右の書式から順に「…」へ移す（overflowGroups）。 */
    flex-wrap: nowrap;
    overflow: visible;
    scrollbar-width: none;
  }

  .toolbar::-webkit-scrollbar {
    display: none;
  }

  .tool-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: var(--memo-quill-button-height);
    width: var(--memo-quill-button-width);
    padding: 2px 3px;
    margin: 0;
    font-size: 14px;
    background: none;
    border: none;
    border-radius: var(--shape-xs);
    color: var(--memo-quill-button-color);
    cursor: pointer;
    line-height: 1;
    text-align: center;
    transition:
      color 0.1s ease,
      background-color 0.1s ease;
  }

  .tool-btn:hover,
  .tool-btn:focus-visible,
  .tool-btn[aria-expanded="true"] {
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 14%, transparent);
    color: var(--theme-color-Primary-main);
  }

  .tool-btn:active {
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 22%, transparent);
  }

  .tool-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    pointer-events: none;
  }

  .tool-icon :global(svg) {
    display: block;
    width: 18px;
    height: 18px;
  }

  .tool-icon :global(.ql-stroke) {
    fill: none;
    stroke: currentcolor;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 2;
  }

  .tool-icon :global(.ql-stroke-miter) {
    fill: none;
    stroke: currentcolor;
    stroke-miterlimit: 10;
    stroke-width: 2;
  }

  .tool-icon :global(.ql-fill),
  .tool-icon :global(.ql-stroke.ql-fill) {
    fill: currentcolor;
  }

  .tool-icon :global(.ql-even) {
    fill-rule: evenodd;
  }

  .tool-icon :global(.ql-thin),
  .tool-icon :global(.ql-stroke.ql-thin) {
    stroke-width: 1;
  }

  .tool-icon :global(.ql-transparent) {
    opacity: 0.4;
  }

  .tool-bold {
    font-weight: bold;
  }

  .tool-italic {
    font-style: italic;
  }

  .tool-code-inline,
  .tool-code-block {
    min-width: var(--memo-quill-button-width);
  }

  .tool-menu {
    position: relative;
    display: inline-flex;
    flex: 0 0 auto;
  }

  /* 見出し切り替え。ネイティブ select の見た目（枠・OS 依存の矢印）を
     やめ、他のツールボタンと同じ平らなボタンに揃える。 */
  .tool-trigger {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: var(--memo-quill-button-height);
    max-width: 5.25rem;
    padding: 0 var(--sp1);
    border: 0;
    border-radius: var(--shape-xs);
    background: none;
    color: var(--memo-quill-button-color);
    font-size: var(--font-label-md);
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    transition:
      color 0.1s ease,
      background-color 0.1s ease;
  }

  .tool-trigger:hover,
  .tool-trigger:focus-visible,
  .tool-trigger[aria-expanded="true"] {
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 14%, transparent);
    color: var(--theme-color-Primary-main);
    outline: none;
  }

  .tool-trigger-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tool-chevron {
    display: inline-flex;
    flex: 0 0 auto;
    width: 0.6375rem;
    height: 0.6375rem;
  }

  .tool-chevron :global(svg) {
    width: 100%;
    height: 100%;
    fill: none;
    stroke: currentcolor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .tool-menu-list {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 25;
    display: flex;
    flex-direction: column;
    min-width: 6rem;
    max-height: 13.5rem;
    padding: 4px;
    overflow-y: auto;
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 28%, transparent);
    border-radius: var(--shape-xs);
    background-color: var(--theme-color-Main-light);
    box-shadow: var(--shadow-md);
  }

  /* 「…」は右端に近いので、右揃えで出したほうがはみ出しにくい。 */
  .tool-menu-list-wide {
    left: auto;
    right: 0;
    min-width: 8.25rem;
  }

  .tool-menu-group {
    padding: var(--sp1) var(--sp2) 2px;
    color: color-mix(in srgb, var(--theme-color-Sub-main) 70%, transparent);
    font-size: var(--font-label-sm);
    font-weight: 700;
    letter-spacing: 0.04em;
    user-select: none;
  }

  .tool-menu-item {
    display: flex;
    align-items: center;
    width: 100%;
    min-height: 1.2375rem;
    padding: 0 var(--sp2);
    border: 0;
    border-radius: var(--shape-xs);
    color: var(--theme-color-Sub-main);
    background-color: transparent;
    font-size: var(--font-label-md);
    line-height: 1;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
  }

  .tool-menu-item:hover,
  .tool-menu-item:focus,
  .tool-menu-item.active {
    color: var(--theme-color-Primary-main);
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 14%, transparent);
    outline: none;
  }

  .tool-sep {
    width: 1px;
    height: 0.675rem;
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 20%, transparent);
    margin: 0 var(--sp1);
    flex-shrink: 0;
  }

  .edit-bar-end {
    display: flex;
    align-items: center;
    gap: var(--sp1);
    flex-shrink: 0;
    margin-left: auto;
  }

  .memo-mode-dropdown {
    position: relative;
    flex: 0 0 auto;
  }

  .memo-mode-trigger {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    width: 2.2875rem;
    height: var(--memo-quill-button-height);
    padding: 0 7px;
    margin: 0;
    /* ほかのアイコンボタンと同じく、ふだんは枠も塗りも無し（本文の上に箱が浮いて見えた）。
       ホバー・フォーカス・開いているときだけ枠の色で示す。 */
    border: 1px solid transparent;
    border-radius: var(--shape-xs);
    color: var(--theme-color-Sub-main);
    background-color: transparent;
    cursor: pointer;
  }

  .memo-mode-trigger:hover,
  .memo-mode-trigger:focus,
  .memo-mode-trigger[aria-expanded="true"] {
    border-color: var(--theme-color-Primary-main);
    color: var(--theme-color-Primary-main);
    outline: none;
  }

  .memo-mode-trigger:focus-visible {
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--theme-color-Primary-main) 30%, transparent);
  }

  .memo-mode-icon,
  .memo-mode-chevron {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    pointer-events: none;
  }

  .memo-mode-icon :global(svg) {
    width: 15px;
    height: 15px;
  }

  .memo-mode-chevron :global(svg) {
    width: 12px;
    height: 12px;
    transition: transform 120ms ease;
  }

  .memo-mode-icon :global(svg),
  .memo-mode-chevron :global(svg) {
    display: block;
    fill: none;
    stroke: currentcolor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .memo-mode-trigger[aria-expanded="true"] .memo-mode-chevron :global(svg) {
    transform: rotate(180deg);
  }

  .memo-mode-hover-label {
    position: absolute;
    top: 50%;
    right: calc(100% + var(--sp1));
    z-index: 24;
    padding: 4px 9px;
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 30%, transparent);
    border-radius: var(--shape-xs);
    color: var(--theme-color-Sub-light);
    background-color: var(--theme-color-Main-light);
    box-shadow: var(--shadow-sm);
    font-size: var(--font-label-sm);
    font-weight: 700;
    line-height: 1;
    white-space: nowrap;
    opacity: 0;
    transform: translateY(-50%) translateX(3px);
    transition:
      opacity 120ms ease,
      transform 120ms ease;
    pointer-events: none;
  }

  .memo-mode-trigger:hover .memo-mode-hover-label,
  .memo-mode-trigger:focus-visible .memo-mode-hover-label {
    opacity: 1;
    transform: translateY(-50%);
  }

  .memo-mode-menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 25;
    display: flex;
    flex-direction: column;
    min-width: 6rem;
    padding: 4px;
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 28%, transparent);
    border-radius: var(--shape-xs);
    background-color: var(--theme-color-Main-light);
    box-shadow: var(--shadow-md);
  }

  .memo-mode-option {
    display: flex;
    align-items: center;
    gap: var(--sp1);
    width: 100%;
    min-height: 1.2375rem;
    padding: 0 var(--sp3);
    border: 0;
    border-radius: var(--shape-xs);
    color: var(--theme-color-Sub-main);
    background-color: transparent;
    font-size: var(--font-label-md);
    font-weight: 700;
    line-height: 1;
    text-align: left;
    cursor: pointer;
  }

  .memo-mode-option:hover,
  .memo-mode-option:focus,
  .memo-mode-option.active {
    color: var(--theme-color-Primary-main);
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 14%, transparent);
    outline: none;
  }

  .memo-mode-option-label {
    white-space: nowrap;
  }

  .edit-body {
    --editor-pane-width: 55%;
    display: flex;
    min-height: 0;
    flex: 1;
    overflow: hidden;
  }

  .editor-pane {
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .edit-body.split-mode .editor-pane {
    flex: 0 0 var(--editor-pane-width);
  }

  .editor {
    display: flex;
    flex: 1;
    overflow: hidden;
    min-width: 0;
    min-height: 0;
  }

  .editor :global(.cm-editor) {
    flex: 1 1 auto;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
  }

  .editor :global(.cm-scroller) {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
  }

  /* Match SplitPanes' resizer look: thin neutral bar that turns Primary on
     hover/focus, with subtle grip dots. Keeps the visual language consistent. */
  .markdown-split-resizer {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    /* つかめる幅を 5px から 11px へ。ツリー／詳細の分割ハンドルと同じ扱い。
       見た目の線は ::before 側が持つので、幅を広げても線は太くならない。
       SC 2.5.8 の 24px には届かないが、両隣のペーンのクリックを食うため
       ここは意図的に 11px で止めている。 */
    flex: 0 0 11px;
    min-width: 11px;
    padding: 0;
    cursor: col-resize;
    background-color: transparent;
    border: none;
    touch-action: none;
  }

  .markdown-split-resizer::before {
    content: "";
    position: absolute;
    top: 0;
    left: 1px;
    width: 3px;
    height: 100%;
    background-color: color-mix(in srgb, var(--theme-color-Sub-dark) 48%, transparent);
    border-radius: 1.5px;
    opacity: 0.85;
    transition:
      background-color 0.15s ease,
      width 0.15s ease,
      opacity 0.15s ease;
  }

  .markdown-split-resizer::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 1px;
    width: 3px;
    height: 1.125rem;
    transform: translateY(-50%);
    background-image: radial-gradient(circle, var(--theme-color-Main-main) 1px, transparent 1.2px);
    background-size: 3px 4px;
    background-repeat: repeat-y;
    opacity: 0.9;
    pointer-events: none;
  }

  .markdown-split-resizer:hover::before,
  .markdown-split-resizer:focus-visible::before {
    width: 5px;
    left: 0;
    background-color: var(--theme-color-Primary-main);
    opacity: 1;
  }

  .markdown-split-resizer:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }

  .live-preview {
    flex: 1 1 0;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    background-color: var(--theme-color-Main-light);
  }

  /* 読み取り表示は「切り替えの行（固定）」と「本文（ここだけスクロール）」の 2 段。 */
  .preview-mode {
    display: flex;
    flex-direction: column;
    flex: 1;
    height: 100%;
    min-height: 0;
    overflow: hidden;
  }

  /* 空の本文は「押せる面」。以前は不活性な「内容なし」という文字だけだった。 */
  .placeholder-entry {
    cursor: text;
    border-radius: var(--shape-sm);
    padding: var(--sp3);
    border: 1px dashed color-mix(in srgb, var(--theme-color-Sub-dark) 45%, transparent);
    transition: border-color 0.12s ease;
  }
  .placeholder-entry:hover {
    border-color: var(--theme-color-Primary-text);
  }
  .placeholder-entry:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 2px;
  }

  /* 表示の切り替えは本文の上の 1 行に右寄せで置き、本文はその下から全幅で始める。
     以前は右上に浮かせて本文の右を空けていたが、それだと本文の高さ全体で幅を失う。
     1 行は上の余白に食い込ませるので、増えるのは数 px だけ。スクロールするのは下の
     本文だけなので、切り替えはいつも同じ場所にあり、本文と重ならない。 */
  .preview-bar {
    position: relative;
    z-index: 1;
    display: flex;
    flex: 0 0 auto;
    justify-content: flex-end;
    padding: var(--sp1) var(--sp2) 0 0;
  }

  .preview:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .preview {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    /* 読む画面は、等幅（編集欄の書体）ではなく画面の書体で、行間を広めに取る。
       等幅・詰めた行間のままだと、本文を読むのに疲れた。編集欄は等幅のまま。 */
    padding: var(--doc-pad-y) var(--doc-pad-x);
    color: var(--theme-color-Sub-light);
    font-family: var(--font-ui);
    font-size: var(--font-body-md);
    line-height: var(--doc-line-height);
  }

  /* 文章は広い幅でも 1 行が長くなりすぎないように（.cm-content と同じ上限）。
     コードブロックは行を折り返さないので、表示領域いっぱいまで使う（文章の上限に
     合わせると、広い画面でも横スクロールになっていた）。 */
  .preview > :global(*) {
    max-width: var(--memo-measure);
  }
  .preview > :global(pre) {
    max-width: none;
  }
  /* 切り替えの行が上の余白の代わりになるので、本文の上の余白は詰める。 */
  .preview-bar + .preview {
    padding-top: var(--sp1);
  }

  @media (max-width: 900px) {
    .edit-body.split-mode .editor-pane {
      flex-basis: 100%;
    }

    .markdown-split-resizer,
    .live-preview {
      display: none;
    }
  }

  @media (max-width: 760px) {
    .edit-bar {
      flex-wrap: wrap;
      row-gap: var(--sp1);
    }

    .edit-bar-end {
      order: 1;
    }

    .toolbar {
      order: 2;
      flex-basis: 100%;
    }
  }

  .placeholder {
    flex: 1 1 auto;
    min-height: 0;
    box-sizing: border-box;
    padding: var(--sp2);
    color: var(--theme-color-Sub-main);
    font-size: var(--font-body-md);
    font-style: italic;
  }

  .live-preview .placeholder {
    min-height: 100%;
  }

  .preview :global(h1),
  .preview :global(h2),
  .preview :global(h3),
  .preview :global(h4) {
    margin: 1em 0 0.3em;
    font-weight: 700;
    line-height: 1.4;
    color: var(--theme-color-Sub-light);
  }

  .preview :global(:first-child) {
    margin-top: 0;
  }

  /* 見出しは大きさと太さで分ける（下線は引かない。線が増えて本文がうるさく見えた）。 */
  .preview :global(h1) {
    font-size: 1.5rem;
  }

  .preview :global(h2) {
    font-size: 1.25rem;
  }

  .preview :global(h3) {
    font-size: 1.0625rem;
  }

  .preview :global(h4) {
    font-size: 0.9375rem;
  }

  .preview :global(p) {
    margin: 0.5em 0;
  }

  .preview :global(img) {
    display: block;
    box-sizing: border-box;
    /* Fixed cap (24rem) keeps the rendered size identical between
       Preview-only and Split modes for any image wider than the cap,
       so the layout doesn't visually jump when the user toggles the
       view. Smaller images still display at their natural size in
       both modes. Click opens the image in a dedicated window for
       a full-resolution look. */
    width: auto;
    max-width: min(100%, 24rem);
    height: auto;
    margin: var(--sp3) 0;
    border-radius: var(--shape-md);
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 25%, transparent);
    background: color-mix(in srgb, var(--theme-color-Main-dark) 80%, transparent);
    box-shadow: var(--elevation-2);
    cursor: zoom-in;
  }

  .preview :global(img[data-missing-image="true"]) {
    min-height: 4.5rem;
    object-fit: contain;
    opacity: 0.65;
  }

  /* リンクは文字として読める *-text の色（Primary-main はライトの地で 3.5:1 だった）。 */
  .preview :global(a) {
    color: var(--theme-color-Primary-text);
    text-decoration: underline;
    cursor: pointer;
  }

  /* ノードへのリンクは、文字の行に収まる控えめな囲み（inline-flex と太字・上下の余白で
     行より高くなり、その行だけ上下が広がっていた）。 */
  .preview :global(a.wiki-link) {
    display: inline;
    padding: 0 0.4em;
    margin: 0 0.1em;
    border-radius: var(--shape-pill);
    text-decoration: none;
    font-weight: 500;
    box-decoration-break: clone;
    /* 塗りは薄く（12% だとライトで文字が 4.4:1 に沈んだ）。 */
    background: color-mix(in srgb, var(--theme-color-Primary-main) 7%, transparent);
    border: 1px solid color-mix(in srgb, var(--theme-color-Primary-main) 45%, transparent);
  }

  .preview :global(a.wiki-link.is-unresolved) {
    opacity: 0.8;
    border-style: dashed;
  }

  .preview :global(a.wiki-link.is-external)::after {
    content: "ext";
    font-size: 0.8em;
  }

  /* インラインコードは前後の文字と離し（左右の余白と外側の間）、行の高さを変えない。
     本文と同じ基準線に置き、持ち上げない（持ち上げると浮いて見えた）。枠と濃い地は
     文中で箱が詰まって見えたので、文字色を薄く敷いた地だけにする。折り返したときも
     両端に余白と角丸が付くように clone。 */
  .preview :global(code) {
    font-family: var(--memo-editor-font);
    font-size: 0.9em;
    /* 等幅の書体の行の高さが行を押し広げないように（地の高さは変わらない）。 */
    line-height: 1;
    background-color: color-mix(in srgb, var(--theme-color-Sub-light) 10%, transparent);
    padding: 0.1em 0.35em;
    margin: 0 0.2em;
    border-radius: var(--shape-xs);
    box-decoration-break: clone;
  }

  /* コードブロックは「行番号の列」と「コード」の 2 列。行番号の列は横にスクロールしても
     左に残る（sticky）。行番号は選べない（コピーに入らない）。 */
  .preview :global(pre) {
    background-color: var(--code-bg);
    padding: var(--sp3) var(--sp4);
    border-radius: var(--shape-sm);
    overflow-x: auto;
    margin: 0.75em 0;
    border: 1px solid var(--code-border);
    position: relative;
  }

  .preview :global(pre.has-line-numbers) {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    padding-left: 0;
  }

  .preview :global(pre .code-gutter) {
    position: sticky;
    left: 0;
    z-index: 1;
    display: flex;
    flex-direction: column;
    padding: 0 var(--sp3) 0 var(--sp3);
    margin-right: var(--sp3);
    background-color: var(--code-bg);
    border-right: 1px solid var(--code-border);
    color: var(--code-comment);
    font-family: var(--memo-editor-font);
    font-size: var(--font-body-sm);
    font-variant-numeric: tabular-nums;
    text-align: right;
    user-select: none;
    cursor: pointer;
  }

  .preview :global(pre .code-gutter > span:hover) {
    color: var(--theme-color-Primary-text);
  }

  .preview :global(pre[data-lang]) {
    padding-top: calc(var(--sp3) + var(--sp4));
  }

  .preview :global(pre[data-lang])::before {
    content: attr(data-lang);
    position: absolute;
    top: var(--sp1);
    left: var(--sp2);
    padding: 0 var(--sp2);
    font-size: var(--font-label-sm);
    font-family: inherit;
    color: var(--theme-color-Sub-main);
    background-color: color-mix(in srgb, var(--theme-color-Main-light) 60%, transparent);
    border-radius: var(--shape-xs);
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-dark) 30%, transparent);
    text-transform: lowercase;
    line-height: 1.5;
    pointer-events: none;
  }

  .preview :global(pre code) {
    display: block;
    background: none;
    padding: 0;
    margin: 0;
    border: none;
    font-size: var(--font-body-sm);
    /* インラインコード用に詰めた行の高さを戻す（行番号の列と行をそろえる）。 */
    line-height: inherit;
  }

  .preview :global(pre .copy-btn) {
    position: absolute;
    top: var(--sp1);
    right: var(--sp1);
    padding: 2px var(--sp2);
    font-size: var(--font-label-sm);
    font-family: inherit;
    background-color: color-mix(in srgb, var(--theme-color-Sub-dark) 15%, transparent);
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-dark) 40%, transparent);
    border-radius: var(--shape-xs);
    color: var(--theme-color-Sub-main);
    cursor: pointer;
    /* ふだんは控えめに、でも読める濃さ（0.45 ではライトで 2.2:1 だった）。 */
    opacity: 0.8;
    transition:
      opacity 0.15s ease,
      background-color 0.1s ease;
    line-height: 1.4;
    user-select: none;
  }

  .preview :global(pre:hover .copy-btn),
  .preview :global(pre .copy-btn:focus-visible) {
    opacity: 1;
  }

  .preview :global(pre .copy-btn:hover) {
    background-color: color-mix(in srgb, var(--theme-color-Sub-dark) 30%, transparent);
    color: var(--theme-color-Sub-light);
    border-color: var(--theme-color-Sub-main);
  }

  .preview :global(pre .copy-btn.copied) {
    color: var(--theme-color-Success-main);
    border-color: var(--theme-color-Success-dark);
    opacity: 1;
  }

  .preview :global(.mermaid-block) {
    display: flex;
    justify-content: center;
    margin: 0.75em 0;
    padding: var(--sp3);
    background-color: var(--theme-color-Main-dark);
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-dark) 25%, transparent);
    border-radius: var(--shape-sm);
    overflow-x: auto;
  }

  .preview :global(.mermaid-block svg) {
    max-width: 100%;
    height: auto;
  }

  .preview :global(.mermaid-block.mermaid-error) {
    justify-content: flex-start;
    padding: var(--sp3) var(--sp4);
    color: var(--theme-color-Error-main);
    background-color: color-mix(in srgb, var(--theme-color-Error-main) 8%, transparent);
    border-color: color-mix(in srgb, var(--theme-color-Error-main) 35%, transparent);
    font-family: var(--memo-editor-font);
    font-size: var(--font-body-sm);
    white-space: pre-wrap;
  }

  .preview :global(blockquote) {
    border-left: 3px solid color-mix(in srgb, var(--theme-color-Sub-dark) 30%, transparent);
    margin: 0.5em 0;
    padding: 0.25em 0.75em;
    color: var(--theme-color-Sub-main);
  }

  .preview :global(ul),
  .preview :global(ol) {
    margin: 0.5em 0;
    padding-left: 1.5em;
  }

  .preview :global(ul.contains-task-list) {
    list-style: none;
    padding-left: 0;
  }

  .preview :global(li) {
    margin: 0.2em 0;
  }

  .preview :global(.task-list-item) {
    list-style: none;
    display: flex;
    gap: var(--sp2);
    align-items: baseline;
  }

  /* プレビューのチェックボックスは本文の `- [ ]` を書き換える実操作なので
     飾りではない。実測 13x13 で SC 2.5.8 の 24px を割っていた。 */
  /* 文字の大きさにそろえる（タップ用の大きさだと本文より目立った）。押せる範囲は
     項目の行の高さがあるので足りる。 */
  .preview :global(.task-list-item input[type="checkbox"]) {
    flex: 0 0 auto;
    width: 1.05em;
    height: 1.05em;
    margin: 0;
    transform: translateY(0.15em);
    accent-color: var(--theme-color-Primary-main);
    cursor: pointer;
  }

  .preview :global(hr) {
    border: none;
    border-top: 1px solid color-mix(in srgb, var(--theme-color-Sub-dark) 35%, transparent);
    margin: 1em 0;
  }

  .preview :global(table) {
    border-collapse: collapse;
    width: 100%;
    margin: 0.5em 0;
    font-size: var(--font-body-md);
  }

  /* 表の線は本文より弱く（ライトで黒い格子が本文より目立っていた）。 */
  .preview :global(th),
  .preview :global(td) {
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-dark) 28%, transparent);
    padding: 0.3em 0.6em;
  }

  /* 表は行をすべて本文の地と違う色にして、表の範囲と行を読みやすくする。行は 6%、
     1 行おきに 10%、見出しはそれよりはっきり濃い 20% と下の太い線で分ける。どれも
     文字色を薄く敷き、コードブロックの地の色は使わない。 */
  .preview :global(td) {
    background-color: color-mix(in srgb, var(--theme-color-Sub-light) 6%, transparent);
  }

  .preview :global(tbody tr:nth-child(even) td) {
    background-color: color-mix(in srgb, var(--theme-color-Sub-light) 10%, transparent);
  }

  .preview :global(th) {
    background-color: color-mix(in srgb, var(--theme-color-Sub-light) 20%, transparent);
    border-bottom: 2px solid color-mix(in srgb, var(--theme-color-Sub-light) 45%, transparent);
    font-weight: 700;
    text-align: left;
  }
</style>
