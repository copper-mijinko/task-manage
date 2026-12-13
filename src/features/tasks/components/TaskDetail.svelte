<script>
  import { getContext, onDestroy, tick, untrack } from "svelte";
  import { statusLabel } from "@lib/utils/status_labels";
  import { get } from "svelte/store";
  import debounce from "lodash/debounce";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import { getNode, isNodeEffectivelyArchived } from "@features/tasks/utils/tree_control";
  import {
    active_row_path,
    selected_ids,
    selected_id,
    selected_type,
    table_selected_id,
    listCollapsed,
    detailInspectorOpen,
    detailInspectorWidth,
  } from "@stores/ui";
  import EdgeResizer from "@lib/layouts/EdgeResizer.svelte";
  import { tag_index } from "@features/memos/stores/tags";
  import { theme } from "@stores/theme";
  import Memo from "@features/memos/components/Memo.svelte";
  import IconButton from "@lib/primitives/IconButton.svelte";
  import Button from "@lib/primitives/Button.svelte";
  import Dialog from "@lib/primitives/Dialog.svelte";
  import Modal from "@lib/primitives/Modal.svelte";
  import TaskMenu from "./TaskMenu.svelte";
  import { MENU_ICON } from "@features/tasks/utils/menu_icons";
  import { nodeMenu } from "@features/tasks/utils/node_menu";
  import StatusSelect from "@features/tasks/components/StatusSelect.svelte";
  import TaskAttachments from "@features/tasks/components/TaskAttachments.svelte";
  import DateInput from "@lib/primitives/DateInput.svelte";
  import TagField from "@lib/primitives/TagField.svelte";
  import ParentField from "@features/tasks/components/ParentField.svelte";
  import NodePicker from "@features/tasks/components/NodePicker.svelte";
  import MoveNodeDialog from "@features/tasks/components/MoveNodeDialog.svelte";
  import { nodePathLabels } from "@features/tasks/utils/node_search";
  import { normalizeTagList } from "@lib/utils/tags";
  import { buildLinkTargets, resolveLinkTarget } from "@features/memos/utils/memo_links";
  import { formatDateTimeValue, formatDateValue } from "@lib/utils/datetime_shortcuts";
  import Backlinks from "@features/memos/components/Backlinks.svelte";
  import NodeHistory from "@features/history/components/NodeHistory.svelte";
  import { openHistoryView } from "@features/history/stores/history";
  import { staleSince } from "@features/tasks/utils/stale";
  import { isoDate } from "@lib/utils/datetime_shortcuts";
  import { date_time_format } from "@stores/preferences";
  import { showNotice } from "@stores/notice";
  import { userErrorMessage } from "@lib/utils/error_messages";
  import { parentIdsOf } from "@lib/utils/parent_links";
  import {
    convertMemoContent,
    isEmptyMemoContent,
    isQuillDelta,
    normalizeMemoFormat,
  } from "@features/memos/utils/memo_utils";

  const application = getContext(TREEGRID_APPLICATION);
  const relationError = application.error;
  const tree_data = application.tree;
  /** id → グラフのノード（親子関係を含む）。 */
  const records = application.records;
  const defaultMemoFormat = "markdown";

  /**
   * @typedef {Object} Props
   * @property {string} [titleOverride]
   * @property {boolean} [showOpenWindowAction]
   * @property {boolean} [showListToggle] 一覧をたたむ切り替えを出す（本体の詳細ペインだけ）
   */

  /** @type {Props} */
  let { titleOverride = "", showOpenWindowAction = true, showListToggle = true } = $props();

  let relationTarget = $state("");
  let copyMode = $state("node");
  let relationAction = $state("");
  let relationBusy = $state(false);
  let relationNodeId;
  let moveDialogOpen = $state(false);
  function openRelation(action) {
    application.error.set("");
    relationTarget = "";
    copyMode = "node";
    relationAction = action;
  }
  async function submitRelation() {
    relationBusy = true;
    try {
      const result = await application.copyTo(node.id, relationTarget, copyMode);
      if (result) relationAction = "";
    } finally {
      relationBusy = false;
    }
  }

  const detailDateStyle =
    "border: 0; padding: 0 var(--sp7) 0 var(--sp2); font-size: 0.75rem; background-color: transparent;";
  // 本文の上には題名だけを置き、属性・記録・添付・つながりは右の欄に出す（タブは無い）。
  // 詳細が狭いときは欄を本文に重ねて出すので、押したときだけ出す（広いときの出し入れは覚える）。
  detailInspectorOpen.load();
  detailInspectorWidth.load();
  // 右の欄の幅は左端の区切り線で変えられる（アプリの設定に覚える）。本文には
  // いつも BODY_MIN 以上を残し、それより狭くなる詳細では欄を本文に重ねる。
  const INSPECTOR_DEFAULT = 272;
  const INSPECTOR_MIN = 208;
  const INSPECTOR_MAX = 512;
  const BODY_MIN = 432;
  let detailMainWidth = $state(0);
  let inspectorWidth = $derived(
    Math.min(Math.max($detailInspectorWidth ?? INSPECTOR_DEFAULT, INSPECTOR_MIN), INSPECTOR_MAX)
  );
  let inspectorWidthMax = $derived(
    Math.max(INSPECTOR_MIN, Math.min(INSPECTOR_MAX, detailMainWidth - BODY_MIN))
  );
  let inspectorNarrow = $derived(
    detailMainWidth > 0 && detailMainWidth < Math.min(inspectorWidth, INSPECTOR_DEFAULT) + BODY_MIN
  );
  let inspectorOverlay = $state(false);
  let inspectorShown = $derived(inspectorNarrow ? inspectorOverlay : $detailInspectorOpen);
  function toggleInspector() {
    if (inspectorNarrow) inspectorOverlay = !inspectorOverlay;
    else detailInspectorOpen.set(!$detailInspectorOpen);
  }
  /** 本文に重ねて出しているときは Esc でしまう。 */
  function closeOnEscape(element) {
    const onKeyDown = (event) => {
      if (event.key !== "Escape" || !inspectorNarrow || event.defaultPrevented) return;
      // 欄をしまうだけ（選択を外すなど、画面の Esc には渡さない）。フォーカスはボタンへ戻す。
      event.preventDefault();
      event.stopPropagation();
      inspectorOverlay = false;
      element.closest(".node-detail")?.querySelector('[aria-label="属性の欄"]')?.focus();
    };
    element.addEventListener("keydown", onKeyDown);
    return { destroy: () => element.removeEventListener("keydown", onKeyDown) };
  }
  function showInspector() {
    if (inspectorNarrow) inspectorOverlay = true;
    else detailInspectorOpen.set(true);
  }
  let editingProperties = $state(false);
  let editingBody = $state(false);
  let bodyVisited = $state(true);
  let memoEditor = $state();
  let detailMenu = $state(false);
  let detailTrigger;
  let detailMenuPosition = $state({ x: 0, y: 0, position: "left" });
  let parentEditing = $state(false);
  let parentNotice = $state("");
  let blockedParent = $state("");
  let dangerTarget = $state(null);
  function handleDetailMenuAction(item) {
    if (item.action === "danger") requestDanger();
    else if (item.action === "restore") application.archive([node.id], false);
    else if (item.action === "move") moveDialogOpen = true;
    else if (item.action === "copy") openRelation("copy");
    else if (item.action === "knowledge") application.addToKnowledge([node.id]);
    else if (item.action === "setToday") application.setToday([node.id], true);
    else if (item.action === "unsetToday") application.setToday([node.id], false);
    else if (item.action === "window") openTaskDetailInWindow();
    else if (item.action === "history") openHistoryView(node.id);
    else if (item.action === "attachmentsFolder")
      void Promise.resolve(application.openAssetFolder(node.id)).catch((error) =>
        showNotice(userErrorMessage(error))
      );
    else if (item.action === "format")
      requestBodyFormat(bodyFormat === "markdown" ? "quill" : "markdown");
  }

  const requestDanger = async () => {
    if (isArchived) {
      dangerTarget = { id: node.id, name, permanent: true };
      return;
    }
    // アーカイブは元に戻せるので確認せず、通知から取り消せるようにする。
    const id = node.id;
    if ((await memoEditor?.flush()) === false) return;
    await application.archiveWithNotice([id]);
  };
  async function confirmDanger() {
    const target = dangerTarget;
    dangerTarget = null;
    if (!target) return;
    if ((await memoEditor?.flush()) === false) return;
    if (target.permanent) await application.removeWithNotice({ remove: [target.id] });
    else await application.archiveWithNotice([target.id]);
  }
  function toggleDetailMenu(event) {
    detailTrigger = event.currentTarget;
    const box = detailTrigger.getBoundingClientRect();
    detailMenuPosition = { x: box.right, y: box.bottom, position: "left" };
    detailMenu = !detailMenu;
  }
  function closeDetailMenu() {
    detailMenu = false;
    detailTrigger?.focus();
  }
  async function toggleBodyEditing() {
    if ((await memoEditor?.flush()) === false) return;
    editingBody = !editingBody;
    await tick();
    if (editingBody) memoEditor?.startEditing();
  }
  async function visitParent(id, clearFilters = false) {
    if ((await memoEditor?.flush()) === false) return;
    flushNameChange();
    const result = await application.navigateToNode(id, { clearFilters });
    parentNotice = result?.error || "";
    blockedParent = result?.filtered ? id : "";
  }

  // 編集した時点で開いていたノードを覚えておき、遅れて届いた保存が別の
  // ノードへ書き込まれないようにする。
  const getEditContext = () => ({
    selectedType: $selected_type,
    selectedId: $selected_id,
    tableSelectedId: $table_selected_id,
  });

  const contextMatches = (context) =>
    context &&
    context.selectedType === $selected_type &&
    context.selectedId === $selected_id &&
    context.tableSelectedId === $table_selected_id;

  const changeData = (target, key, value, editContext = getEditContext()) => {
    if (target && contextMatches(editContext)) {
      return application.update(target.id, { [key]: value });
    }
  };
  const changeDataDebounce = debounce(changeData, 500);
  let previousEditContextKey = "";

  const getLiveNode = (editContext = getEditContext()) => {
    const liveTreeData = get(tree_data);
    if (!contextMatches(editContext) || !liveTreeData?.data || !editContext.tableSelectedId) {
      return undefined;
    }
    return getNode(editContext.tableSelectedId, liveTreeData.data);
  };

  onDestroy(() => {
    changeDataDebounce.cancel();
  });

  const saveTaskTags = (nextTags) => {
    changeTaskField("tags", normalizeTagList(nextTags));
  };

  /**
   * ノード本文の保存。
   *
   * ノードは本文を 1 つだけ持つ（「1 つのメモ ＝ 1 つのノード」）。複数の記録を
   * 残したいときはタブではなく子ノードを足す。
   */
  const assetSaver = (id) => (file) => application.saveAsset(id, file, "image");
  const assetResolver = (id) => (path) => application.resolveAsset(id, path);
  const assetOpener = (id) => (path) => application.openAsset(id, path);
  // Capture the identity before an editor can finish an asynchronous save.
  const bodySaveCallback = (target) => (editedContent) => {
    if (!target) return false;
    // 本文をまだ読んでいないノードには、保存しない（空の本文で上書きしないため）。
    if (target.data.bodyLoaded === false && !isFetched(target, get(application.bodiesEpoch)))
      return false;
    const currentTarget = get(records)[target.id];
    const targetFormat = normalizeMemoFormat(
      currentTarget?.format ?? target.data.format,
      defaultMemoFormat
    );
    const sourceFormat = isQuillDelta(editedContent) ? "quill" : "markdown";
    const body = convertMemoContent(editedContent, sourceFormat, targetFormat);
    return application.update(target.id, { body }).then(Boolean);
  };

  /**
   * ノードの本文。読み込みでは本文を読まない（`bodyLoaded: false`）ので、読んでいなければ
   * 読む。読めなければ `undefined`。
   */
  const currentBodyOf = async (target) => {
    if (target.data.bodyLoaded !== false) return target.data.body;
    const result = await application.loadBody(target.id);
    return result ? result.body : undefined;
  };

  let show_format_confirm = $state(false);
  let pendingBodyFormat = $state(null);

  const toggle_format_confirm = () => {
    show_format_confirm = !show_format_confirm;
    if (!show_format_confirm) pendingBodyFormat = null;
  };

  const callback_format_confirm = () => {
    const nextFormat = pendingBodyFormat;
    pendingBodyFormat = null;
    if (nextFormat) applyBodyFormat(nextFormat);
  };

  /**
   * 形式の切り替えを要求する。
   *
   * Markdown ⇄ Quill の変換では装飾や埋め込みが落ちうるので、中身があるときは
   * 必ず確認を挟む。空の本文なら落ちるものが無いので、そのまま変換する。
   */
  const requestBodyFormat = async (nextFormat) => {
    if ((await memoEditor?.flush()) === false) return;
    const liveNode = getLiveNode(getEditContext());
    if (!liveNode) return;
    if (normalizeMemoFormat(liveNode.data.format, defaultMemoFormat) === nextFormat) return;
    const current = await currentBodyOf(liveNode);
    if (current === undefined) return;
    pendingBodyFormat = nextFormat;
    if (isEmptyMemoContent(current)) {
      callback_format_confirm();
      return;
    }
    show_format_confirm = true;
  };

  /** 本文の形式を切り替える。中身も合わせて変換する。 */
  const applyBodyFormat = async (nextFormat) => {
    const current = getLiveNode();
    if (!current) return false;
    // 本文を読んでいなければ読む（読めなければ変換しない。空の本文に変換して上書きしない）。
    const body = await currentBodyOf(current);
    if (body === undefined) return false;
    void application.update(current.id, {
      body: convertMemoContent(body, current.data.format || defaultMemoFormat, nextFormat),
      format: nextFormat,
    });
    return true;
  };

  function saveParents(nextParentIds) {
    return application.parents(node.id, nextParentIds);
  }

  const changeTaskField = (key, value, debounceChange = false) => {
    if (!node) return;
    const editContext = getEditContext();
    if (debounceChange) {
      changeDataDebounce(node, key, value, editContext);
    } else {
      changeData(node, key, value, editContext);
    }
  };

  const handleNameInput = (event) => {
    changeTaskField("name", event.target.value, true);
  };

  const flushNameChange = () => {
    changeDataDebounce.flush?.();
  };

  /**
   * 概要の欄を、押した欄だけその場で編集する（"name" / "tags"）。状態と日付は、
   * 読むときの表示そのものが押すと選べる部品なので、ここでは扱わない。
   * 以前は鉛筆で全部の欄を編集の状態にしてからでないと直せず、入ると
   * 「編集終了」ボタンにフォーカスが移った。鉛筆での一括の編集も残す。
   */
  let editingField = $state(null);
  let fieldEditor = $state();
  /** 題名を直し始めたときの名前。Esc で取り消すときに戻す。 */
  let nameBeforeEdit = "";
  async function editField(field) {
    if (isArchived) return;
    if (field === "name") nameBeforeEdit = name;
    editingField = field;
    await tick();
    const target = fieldEditor?.matches?.("input")
      ? fieldEditor
      : fieldEditor?.querySelector?.("input");
    target?.focus();
    if (field === "name") target?.select?.();
  }
  /** @type {HTMLButtonElement | undefined} */
  let titleButton = $state();
  /** @type {HTMLButtonElement | undefined} */
  let tagsButton = $state();
  function finishFieldEdit() {
    flushNameChange();
    editingField = null;
  }
  /**
   * Esc で欄の編集を取り消す（一覧で名前を直すときの Esc と同じ）。題名は打つそばから
   * 保存しているので、直し始めたときの名前に戻す。以前は Esc でも打った内容が残った。
   */
  function cancelFieldEdit() {
    if (editingField === "name") {
      changeDataDebounce.cancel();
      const live = getLiveNode()?.data?.name ?? "";
      if (live !== nameBeforeEdit) changeTaskField("name", nameBeforeEdit);
    }
    editingField = null;
  }
  /** 欄の外へフォーカスが出たら、その欄の編集を終える。 */
  function finishWhenFocusLeaves(event) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
      return;
    finishFieldEdit();
  }

  function openTaskDetailInWindow() {
    if (node) application.openDetail(node.id, name);
  }
  $effect.pre(() => {
    if (relationNodeId !== $table_selected_id) {
      relationNodeId = $table_selected_id;
      editingField = null;
      relationAction = "";
      relationTarget = "";
    }
  });
  let extraSelectedCount = $derived(Math.max(0, $selected_ids.size - 1));
  let is_selected = $derived($table_selected_id ? true : false);
  let node = $derived(
    $table_selected_id && $tree_data ? getNode($table_selected_id, $tree_data.data) : undefined
  );
  let name = $derived(node ? node.data["name"] : "");
  let cardTitle = $derived(titleOverride || name);
  // 本文は、読み込みでは読まない（`bodyLoaded: false`）。開いたノードの本文だけ読みに行く。
  // 読むまでは、本文のエディターを出さない（空の本文を編集・保存させないため）。
  // ワークスペースを読み込み直したあとは、読んだ本文は古い（`epoch`）ので読み直す。
  const bodiesEpoch = application.bodiesEpoch;
  let fetchedBody = $state(null);
  const isFetched = (target, epoch) => fetchedBody?.id === target.id && fetchedBody.epoch === epoch;
  let bodyUnread = $derived(
    Boolean(node) && node.data.bodyLoaded === false && !isFetched(node, $bodiesEpoch)
  );
  let nodeBody = $derived(
    node
      ? node.data.bodyLoaded === false
        ? isFetched(node, $bodiesEpoch)
          ? fetchedBody.body
          : ""
        : (node.data["body"] ?? "")
      : ""
  );
  $effect(() => {
    const target = node;
    const epoch = $bodiesEpoch;
    if (!target || target.data.bodyLoaded !== false) return;
    const id = target.id;
    if (untrack(() => isFetched(target, epoch))) return;
    let cancelled = false;
    application.loadBody(id).then((result) => {
      if (!cancelled && result) fetchedBody = { id, body: result.body, epoch };
    });
    return () => {
      cancelled = true;
    };
  });
  let bodyFormat = $derived(normalizeMemoFormat(node?.data?.["format"], defaultMemoFormat));
  // `[[…]]` の補完候補。自分の子ノードの名前（旧メモは子ノードになる）。
  let siblingNodeNames = $derived(
    (node?.children ?? [])
      .map((child) => child?.data?.name)
      .filter((childName) => Boolean(childName) && childName !== node?.data?.name)
  );
  // `[[…]]` の候補はワークスペース全体から。同じ名前のものは所属を横に出し、
  // 選ぶと `親/名前` の形で入る（memo_links.ts）。
  let linkRootId = $derived(Object.values($records ?? {}).find((r) => !r.parents?.length)?.id);
  let memoLinkOptions = $derived(
    node
      ? buildLinkTargets($records ?? {}, node.id, linkRootId).map((target) => ({
          label: target.name,
          apply: target.apply,
          detail: target.path,
        }))
      : []
  );
  /** 本文のリンクを押したら、そのノードへ移る。以前は押しても何も起きなかった。 */
  async function openMemoLink(text) {
    const id = resolveLinkTarget($records ?? {}, text, node?.id, linkRootId);
    if (!id) {
      showNotice(`「${text}」という名前のノードは見つかりません`);
      return;
    }
    if ((await memoEditor?.flush()) === false) return;
    const result = await application.navigateToNode(id);
    if (result?.error) showNotice(result.error);
  }
  let attachments = $derived(node ? (node.data["attachments"] ?? []) : []);
  let attachmentsField = $state();
  /** 本文に落としたファイルを添付にする。足した添付を返し、本文がそこへリンクを書く。 */
  async function attachDroppedToBody(files) {
    return (await attachmentsField?.attach(files)) ?? [];
  }
  let fileDragOver = $state(false);
  /**
   * 詳細ペインのどこにファイルを落としても添付にする。以前は「添付」タブの欄の中
   * だけが受け口で、ほかの場所に落とすと何も起きなかった。
   * 本文の編集欄（画像を貼る）と添付欄（自分で受け取る）の上では、それぞれに任せる。
   */
  function detailFileDrop(element) {
    const hasFiles = (event) =>
      Boolean(event.dataTransfer) && Array.from(event.dataTransfer.types ?? []).includes("Files");
    const handledElsewhere = (event) =>
      event.target instanceof Element &&
      Boolean(event.target.closest(".cm-editor, .ql-editor, [data-testid='task-attachments']"));
    const accepts = (event) => hasFiles(event) && !handledElsewhere(event) && canDropFiles;
    const onDragOver = (event) => {
      if (!accepts(event)) {
        fileDragOver = false;
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      fileDragOver = true;
    };
    const onDragLeave = (event) => {
      if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) return;
      fileDragOver = false;
    };
    const onDrop = async (event) => {
      fileDragOver = false;
      if (!accepts(event)) return;
      event.preventDefault();
      const count = await attachmentsField?.addFiles(event.dataTransfer.files);
      if (count > 0 && !inspectorShown)
        showNotice(`${count} 件を添付しました`, {
          actionLabel: "添付を見る",
          action: showInspector,
        });
    };
    element.addEventListener("dragover", onDragOver);
    element.addEventListener("dragleave", onDragLeave);
    element.addEventListener("drop", onDrop);
    return {
      destroy() {
        element.removeEventListener("dragover", onDragOver);
        element.removeEventListener("dragleave", onDragLeave);
        element.removeEventListener("drop", onDrop);
      },
    };
  }
  let isArchived = $derived(isNodeEffectivelyArchived($table_selected_id, $tree_data?.data));
  /** 進行中・保留のまま長く触れていないか（「止まっている」）。 */
  let staleInfo = $derived(
    node
      ? staleSince(
          {
            status: node.data["status"],
            updatedAt: node.data["updated"],
            createdAt: node.data["created"],
            archived: isArchived,
          },
          isoDate(new Date())
        )
      : null
  );
  let canDropFiles = $derived(Boolean(node) && !isArchived);
  let editingName = $derived(!isArchived && (editingProperties || editingField === "name"));
  let editingTags = $derived(!isArchived && (editingProperties || editingField === "tags"));
  let isDark = $derived($theme === "dark");
  /** 動かせない・片付けられないノードの理由（メニューの無効な項目に出す）。 */
  let protectedReason = $derived(
    node && application.isProtected(node.id)
      ? application.isInbox(node.id)
        ? "Inbox は移動・アーカイブできません"
        : "ワークスペースのいちばん上は移動・アーカイブできません"
      : ""
  );
  const knowledgeStore = application.knowledgeId;
  /** 「ナレッジにも置く」を押せない理由（押せるなら空）。 */
  let knowledgeReason = $derived(
    !node
      ? ""
      : !$knowledgeStore
        ? "ナレッジの置き場所がありません"
        : node.id === $knowledgeStore
          ? "このノードがナレッジの置き場所です"
          : application.isProtected(node.id)
            ? protectedReason
            : ($records?.[node.id]?.parents ?? []).some((parent) => parent.id === $knowledgeStore)
              ? "すでにナレッジにあります"
              : ""
  );
  // まとまりと順番は node_menu.ts の決まり（行・マップの「…」と同じ）。
  let detailMenuItems = $derived(
    nodeMenu({
      clipboard: node
        ? [
            {
              title: "別の場所にコピー…",
              action: "copy",
              disabled: isArchived,
              icon: MENU_ICON.copy,
            },
          ]
        : [],
      place: node
        ? [
            {
              title: "移動…",
              action: "move",
              disabled: isArchived || application.isProtected(node.id),
              disabledReason: protectedReason || (isArchived ? "アーカイブ済みです" : ""),
              icon: MENU_ICON.moveTo,
            },
          ]
        : [],
      mark: node
        ? [
            ...(!application.isInbox(node.id)
              ? [
                  {
                    title: node.data["today"] ? "今日から外す" : "今日に入れる",
                    action: node.data["today"] ? "unsetToday" : "setToday",
                    disabled: isArchived,
                    disabledReason: isArchived ? "アーカイブ済みです" : "",
                    icon: MENU_ICON.today,
                  },
                ]
              : []),
            {
              title: "ナレッジにも置く",
              action: "knowledge",
              disabled: isArchived || Boolean(knowledgeReason),
              disabledReason: isArchived ? "アーカイブ済みです" : knowledgeReason,
              icon: MENU_ICON.knowledge,
            },
          ]
        : [],
      open: [
        ...(showOpenWindowAction
          ? [{ title: "別のウィンドウで開く", action: "window", icon: MENU_ICON.openWindow }]
          : []),
        {
          title: "添付のフォルダを開く",
          action: "attachmentsFolder",
          icon: MENU_ICON.attachmentsFolder,
        },
        // 変更の履歴はメインのウィンドウで開く（別のウィンドウの詳細には出さない）。
        ...(showOpenWindowAction
          ? [{ title: "変更の履歴", action: "history", icon: MENU_ICON.history }]
          : []),
      ],
      format: [
        {
          // 何から何へ変えるのかを名前で言う（「形式を変換」では読めなかった）。
          title: `本文を ${bodyFormat === "markdown" ? "Quill" : "Markdown"} 形式に変換`,
          action: "format",
          disabled: isArchived,
          icon: MENU_ICON.convert,
        },
      ],
      // 元に戻せない・しまう操作はいつも一番下（行・マップと同じ色分け）。
      remove: node
        ? [
            ...(isArchived
              ? [
                  {
                    title: "復元",
                    action: "restore",
                    disabled: application.isProtected(node.id),
                    icon: MENU_ICON.restore,
                  },
                ]
              : []),
            {
              title: isArchived ? "完全に削除" : "アーカイブ",
              action: "danger",
              danger: isArchived,
              caution: !isArchived,
              disabled: application.isProtected(node.id),
              disabledReason: protectedReason,
              icon: isArchived ? MENU_ICON.trash : MENU_ICON.archive,
            },
          ]
        : [],
    })
  );
  let editContextKey = $derived(
    [$selected_type ?? "", $selected_id ?? "", $table_selected_id ?? ""].join(":")
  );
  $effect.pre(() => {
    if (editContextKey !== previousEditContextKey) {
      changeDataDebounce.cancel();
      previousEditContextKey = editContextKey;
      // 項目の編集モードも、本文（Quill）の編集中かどうかも、別のノードに
      // 移っても保つ。以前はここで毎回読み取り表示に戻していて、続けて何件も
      // 直すと、そのたびに「編集」を押し直す必要があった（Markdown の本文は
      // 表示モードを設定に保存していて、もとから保たれていた）。
      parentEditing = false;
      parentNotice = "";
      blockedParent = "";
    }
  });
  let allTags = $derived([...$tag_index.keys()].sort());
  let taskTags = $derived(normalizeTagList(node?.data?.tags));
  let isProjectRoot = $derived(Boolean(node && !$records[node.id]?.parents.length));
  let currentParentIds = $derived(parentIdsOf($records[node?.id]?.parents));
  /** id → 名前。チップと候補の表示に使う。 */
  let nodeNameById = $derived(
    Object.fromEntries(Object.values($records ?? {}).map((record) => [record.id, record.name]))
  );
  /** 候補に出す補助情報（ルートからの経路）。同名ノードの見分けに要る。 */
  let nodePathById = $derived(nodePathLabels($tree_data?.data));
  /**
   * 親の候補。自分自身だけを除外し、子孫へのリンクも許可する（循環は
   * グラフが保存できる）。既に親になっているものは ParentField 側で外れる。
   */
  let parentCandidates = $derived(
    node && $tree_data?.data
      ? Object.values($records ?? {})
          .filter((record) => record.id !== node.id)
          .map((record) => ({
            id: record.id,
            name: record.name,
            path: nodePathById[record.id] ?? "",
          }))
      : []
  );
</script>

{#if is_selected && node}
  <section
    class="node-detail"
    class:FileDragOver={fileDragOver}
    aria-label="ノード詳細"
    use:detailFileDrop
  >
    <header class="detail-header">
      <h2 class="detail-title">
        {#if editingName}
          <input
            bind:this={fieldEditor}
            class="detail-title-input"
            type="text"
            value={name}
            aria-label="ノード名"
            oninput={handleNameInput}
            onblur={() => (editingProperties ? flushNameChange() : finishFieldEdit())}
            onkeydown={(event) => {
              if (editingProperties || event.isComposing) return;
              if (event.key === "Enter" || event.key === "Escape") {
                event.preventDefault();
                if (event.key === "Escape") cancelFieldEdit();
                else finishFieldEdit();
                // 入力欄が消えるとフォーカスがページの外へ落ち、続けて押した Esc で選択まで
                // 外れていた。題名のボタンへ戻す。
                void tick().then(() => titleButton?.focus());
              }
            }}
          />
        {:else if isArchived}{cardTitle}
        {:else}<button
            bind:this={titleButton}
            type="button"
            class="detail-title-button"
            aria-label={`ノード名を変更（${name || "未設定"}）`}
            onclick={() => editField("name")}>{cardTitle || "未設定"}</button
          >{/if}
      </h2>
      {#if isArchived}<span class="archived-chip" role="status">アーカイブ済み</span>{/if}
      <div class="task-detail-actions">
        <!-- 右の欄（属性・記録・添付・つながり）を出す・しまう。 -->
        <IconButton
          variant="text"
          normalColor="var(--fg-default)"
          activeColor="var(--accent-fg)"
          ariaLabel="属性の欄"
          tooltipContent="属性"
          ariaPressed={inspectorShown ? "true" : "false"}
          style="margin:0; width:1.6875rem; height:1.6875rem;"
          onclick={toggleInspector}
          ><!-- 右に欄のある窓の形（押すと右に属性の欄が出る・しまう）。丸に i はヘルプ・
               情報の印に見えた。「一覧をたたむ」のボタンは無くなったので、窓の形でも紛れない。
               欄の中の 3 本の線は、属性が縦に並ぶ欄であることを示す。 --><svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            ><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M14 4v16" /><path
              d="M16.5 8.5h2M16.5 12h2M16.5 15.5h2"
            /></svg
          ></IconButton
        >
        <!-- 一覧をたたむボタンは置かない。一覧と詳細の間の分割線をドラッグしてたためる。 -->
        <IconButton
          variant="text"
          normalColor="var(--fg-default)"
          activeColor="var(--accent-fg)"
          ariaLabel="ノード詳細の操作"
          aria-haspopup="menu"
          aria-expanded={detailMenu}
          data-task-menu-trigger
          style="margin:0; width:1.6875rem; height:1.6875rem;"
          onclick={toggleDetailMenu}
          ><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"
            ><circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle
              cx="19"
              cy="12"
              r="1.5"
            /></svg
          ></IconButton
        >
      </div>
    </header>
    <TaskMenu
      show={detailMenu}
      position={detailMenuPosition}
      menuItems={detailMenuItems}
      onaction={handleDetailMenuAction}
      onclose={closeDetailMenu}
    />
    {#if extraSelectedCount > 0}
      <div class="multi-select-indicator" role="status" aria-live="polite">
        他 {extraSelectedCount} 件選択中
      </div>
    {/if}
    <div class="detail-main" bind:clientWidth={detailMainWidth}>
      <div class="memo-pane" id="detail-panel-body" aria-label="本文">
        <div class="body-container">
          <!-- 形式の名前は例外（Quill）のときだけ出す。Markdown が普通なので、毎回
             「Markdown」と出すと情報にならない。Quill のメモが残っているときに
             見分けるための印。 -->
          {#if bodyFormat !== "markdown"}
            <div class="body-toolbar" data-page-search-skip>
              <span class="body-label">Quill 形式</span>
              <Button
                variant="text"
                normalColor="var(--fg-default)"
                activeColor="var(--accent-fg)"
                disabled={isArchived}
                onclick={toggleBodyEditing}
                content={editingBody ? "プレビュー" : "編集"}
              />
            </div>
          {/if}
          <!-- 手動の「今すぐ保存」は置かない。自動保存を謳う UI にフロッピーの
               保存ボタンが併存すると「押さないと保存されないのでは」という疑いを
               生む。下書きを失いうる操作（形式変換・削除・ページ遷移など）の前は
             このコンポーネントが memoEditor.flush() を呼んでいる。 -->
          <div class="body-editor">
            {#if bodyVisited && bodyUnread}
              <p class="body-loading" role="status">本文を読み込んでいます…</p>
            {:else if bodyVisited}
              {#key `${editContextKey}:${bodyFormat}`}
                <Memo
                  bind:this={memoEditor}
                  freezeTarget={true}
                  draftKey={`${application.workspacePath}:${node.id}`}
                  saveImage={assetSaver(node.id)}
                  resolveAsset={assetResolver(node.id)}
                  openAsset={assetOpener(node.id)}
                  attachFiles={isArchived ? undefined : attachDroppedToBody}
                  saveMemo={bodySaveCallback(node)}
                  content={nodeBody}
                  readOnly={isArchived || (bodyFormat !== "markdown" && !editingBody)}
                  memoTitles={siblingNodeNames}
                  {memoLinkOptions}
                  {openMemoLink}
                  currentMemoTitle={node?.data?.name ?? ""}
                  format={bodyFormat}
                />
              {/key}
            {/if}
          </div>
        </div>
      </div>
      {#if inspectorShown && !inspectorNarrow}
        <EdgeResizer
          width={Math.min(inspectorWidth, inspectorWidthMax)}
          min={INSPECTOR_MIN}
          max={inspectorWidthMax}
          defaultWidth={INSPECTOR_DEFAULT}
          pane="right"
          label="属性の欄の幅を変更"
          onpreview={(width) => detailInspectorWidth.preview(width)}
          oncommit={(width) => detailInspectorWidth.set(width)}
        />
      {/if}
      <!-- 属性・記録・添付・つながり。本文の上には題名だけを置き、ここで見て直す。
           詳細が広ければ本文の横に、狭ければ本文に重ねて出す。docs/design.md -->
      <aside
        class="detail-inspector"
        class:overlay={inspectorNarrow}
        style:--inspector-width={inspectorNarrow
          ? undefined
          : `${Math.min(inspectorWidth, inspectorWidthMax)}px`}
        aria-label="属性"
        hidden={!inspectorShown}
        use:closeOnEscape
      >
        <section class="inspector-section" aria-labelledby="inspector-props">
          <div class="inspector-heading">
            <h3 id="inspector-props">属性</h3>
            <IconButton
              variant="text"
              normalColor="var(--fg-default)"
              activeColor="var(--accent-fg)"
              ariaLabel={editingProperties ? "編集終了" : "編集"}
              tooltipContent={editingProperties ? "編集終了" : "編集"}
              style="margin:0; width:1.6875rem; height:1.6875rem;"
              disabled={isArchived}
              onclick={async () => {
                if ((await memoEditor?.flush()) === false) return;
                flushNameChange();
                editingProperties = !editingProperties;
              }}
              ><svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                aria-hidden="true"
                >{#if editingProperties}<path d="m5 12 4 4L19 6" />{:else}<path
                    d="m15 4 5 5-11 11H4v-5L15 4Z M13 6l5 5"
                  />{/if}</svg
              ></IconButton
            >
          </div>
          <div class="detail-fields" class:editing={editingProperties}>
            <label class="detail-field">
              <span class="detail-label">ステータス</span>
              <div
                class="detail-control"
                class:reading={isArchived}
                class:inline={!editingProperties && !isArchived}
              >
                {#if !isArchived}
                  <StatusSelect
                    emptyLabel="未設定"
                    status={node.data.status ?? ""}
                    ariaLabel="ステータス"
                    style="height: 100%; --status-font-size: var(--font-body-md); --status-text-color: var(--fg-default); --status-label-flex: 0 1 auto;"
                    onchange={(event) => changeTaskField("status", event.value)}
                  />
                {:else}<span class="detail-value"
                    >{node.data.status ? statusLabel(node.data.status) : "未設定"}</span
                  >{/if}
              </div>
            </label>

            <label class="detail-field">
              <span class="detail-label">開始日</span>
              <div
                class="detail-control"
                class:reading={isArchived}
                class:inline={!editingProperties && !isArchived}
              >
                {#if !isArchived}
                  <!-- 読むときは設定の書式で日付を出し、押すとその場で選べる。 -->
                  <DateInput
                    emptyLabel="未設定"
                    displayOnly={!editingProperties}
                    is_dark={isDark}
                    id="detail-start-date"
                    backgroundColor={"var(--theme-color-Main-light)"}
                    style={detailDateStyle}
                    value={node.data["start date"] ?? ""}
                    ariaLabel="開始日"
                    showUrgency={false}
                    onchange={(event) =>
                      changeTaskField("start date", event.target.value || undefined)}
                  />
                {:else}<span class="detail-value" class:unset={!node.data["start date"]}
                    >{formatDateValue(node.data["start date"], $date_time_format) || "未設定"}</span
                  >{/if}
              </div>
            </label>

            <label class="detail-field">
              <span class="detail-label">期限日</span>
              <div
                class="detail-control"
                class:reading={isArchived}
                class:inline={!editingProperties && !isArchived}
              >
                {#if !isArchived}
                  <!-- 読むときは設定の書式で日付を出し、押すとその場で選べる。 -->
                  <DateInput
                    emptyLabel="未設定"
                    displayOnly={!editingProperties}
                    is_dark={isDark}
                    id="detail-due-date"
                    backgroundColor={"var(--theme-color-Main-light)"}
                    style={detailDateStyle}
                    value={node.data["due date"] ?? ""}
                    ariaLabel="期限日"
                    status={node.data["status"]}
                    onchange={(event) =>
                      changeTaskField("due date", event.target.value || undefined)}
                  />
                {:else}<span class="detail-value" class:unset={!node.data["due date"]}
                    >{formatDateValue(node.data["due date"], $date_time_format) || "未設定"}</span
                  >{/if}
              </div>
            </label>

            <div class="detail-field detail-field-wide">
              <span class="detail-label" id="lbl-task-tags">タグ</span>
              {#if editingTags}
                <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
                <div
                  class="detail-tags-editor"
                  role="group"
                  aria-labelledby="lbl-task-tags"
                  bind:this={fieldEditor}
                  onfocusout={(event) => !editingProperties && finishWhenFocusLeaves(event)}
                  onkeydown={(event) => {
                    // Esc: 打ちかけのタグは TagField が捨てる。ここで欄を閉じ、タグのボタンへ戻す
                    // （狭いときに重ねた右の欄まで閉じない）。
                    if (event.key !== "Escape" || editingProperties || event.isComposing) return;
                    event.preventDefault();
                    event.stopPropagation();
                    cancelFieldEdit();
                    void tick().then(() => tagsButton?.focus());
                  }}
                >
                  <TagField
                    tags={taskTags}
                    suggestions={allTags}
                    disabled={isArchived}
                    showLabels={false}
                    ariaLabel="ノードのタグ"
                    onchange={(event) => saveTaskTags(event.tags)}
                  />
                </div>{:else}<div class="detail-control reading">
                  {#if isArchived}<span class="detail-value" class:unset={!taskTags.length}
                      >{taskTags.join(" · ") || "未設定"}</span
                    >
                  {:else}<button
                      bind:this={tagsButton}
                      type="button"
                      class="detail-value detail-value-button"
                      class:unset={!taskTags.length}
                      aria-label={`タグを編集（${taskTags.join("、") || "未設定"}）`}
                      onclick={() => editField("tags")}>{taskTags.join(" · ") || "未設定"}</button
                    >{/if}
                </div>{/if}
            </div>
          </div>
          {#if node.data["created"] || node.data["completed"] || node.data["updated"]}
            <!-- 自動で記録される日時（入力しない）。 -->
            <p class="detail-record" aria-label="記録">
              {#if node.data["created"]}<span
                  >作成 {formatDateTimeValue(node.data["created"], $date_time_format)}</span
                >{/if}
              {#if node.data["updated"]}<span
                  >更新 {formatDateTimeValue(node.data["updated"], $date_time_format)}</span
                >{/if}
              {#if node.data["completed"]}<span
                  >完了 {formatDateTimeValue(node.data["completed"], $date_time_format)}</span
                >{/if}
              {#if staleInfo}<span class="detail-stale">{staleInfo.days} 日止まっています</span
                >{/if}
            </p>
          {/if}
        </section>
        <section class="inspector-section" aria-label="添付">
          <TaskAttachments
            bind:this={attachmentsField}
            {attachments}
            readOnly={isArchived}
            taskId={$table_selected_id ?? null}
          />
        </section>
        {#if !isProjectRoot}
          <section class="inspector-section parent-context" aria-label="所属する場所">
            <h3>所属する場所</h3>
            {#each currentParentIds as parentId}
              <div class="parent-location">
                <button class="parent-link" onclick={() => visitParent(parentId)}
                  >{nodeNameById[parentId] || parentId}</button
                >
                <small class="parent-path" title={parentId}
                  >{nodePathById[parentId] || "ワークスペース内の所属先"}</small
                >
                {#if ($active_row_path || "").split("/").at(-2) === parentId}<span
                    class="parent-chip">いま見ている場所</span
                  >{/if}
                <IconButton
                  variant="text"
                  normalColor="var(--fg-default)"
                  activeColor="var(--accent-fg)"
                  style="margin:0; width:1.5rem; height:1.5rem;"
                  ariaLabel={(nodeNameById[parentId] || parentId) + "の所属操作"}
                  disabled={isArchived ||
                    currentParentIds.length < 2 ||
                    application.isProtected(node.id)}
                  onclick={() => {
                    relationTarget = parentId;
                    parentEditing = true;
                  }}
                  ><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"
                    ><circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle
                      cx="19"
                      cy="12"
                      r="1.5"
                    /></svg
                  ></IconButton
                >
                {#if parentEditing && relationTarget === parentId}
                  <Button
                    variant="text"
                    normalColor="var(--fg-default)"
                    activeColor="var(--accent-fg)"
                    content="この所属を外す"
                    disabled={isArchived || currentParentIds.length < 2}
                    onclick={() => saveParents(currentParentIds.filter((id) => id !== parentId))}
                  />
                {/if}
              </div>
            {/each}
            {#if parentNotice}<p role="status">{parentNotice}</p>{/if}
            {#if blockedParent}<Button
                variant="text"
                normalColor="var(--fg-default)"
                activeColor="var(--accent-fg)"
                content="絞り込みを解除して表示"
                onclick={() => visitParent(blockedParent, true)}
              />{/if}
            <Button
              variant="text"
              normalColor="var(--fg-default)"
              activeColor="var(--accent-fg)"
              content="所属先を追加"
              disabled={isArchived || application.isProtected(node.id)}
              onclick={() => {
                parentEditing = !parentEditing;
                relationTarget = "";
              }}
            />
            {#if parentEditing}
              <ParentField
                parentIds={currentParentIds}
                candidates={parentCandidates}
                nameById={nodeNameById}
                disabled={isArchived || application.isProtected(node.id)}
                onchange={(event) => saveParents(event.parentIds)}
              />
            {/if}
          </section>
        {/if}
        {#if inspectorShown}
          <!-- 全ノードの本文を読むので、欄を出しているときだけ（しまっている間は読まない）。 -->
          <section class="inspector-section" aria-label="リンク元">
            <Backlinks nodeId={node.id} rootId={linkRootId} />
          </section>
          <!-- このノードの最近の変更（段階 20）。メインのウィンドウだけ（履歴はそこで開く）。 -->
          {#if showOpenWindowAction}
            <section class="inspector-section" aria-label="履歴">
              <NodeHistory nodeId={node.id} />
            </section>
          {/if}
        {/if}
      </aside>
    </div>
  </section>
  <Dialog
    show={Boolean(dangerTarget)}
    toggle={() => (dangerTarget = null)}
    header={dangerTarget?.permanent ? "完全削除の確認" : "アーカイブの確認"}
    content={`「${dangerTarget?.name || ""}」を${dangerTarget?.permanent ? "完全削除" : "アーカイブ"}しますか？\n${dangerTarget?.permanent ? "ワークスペースの履歴に残っている間は「元に戻す」で復元できます。" : "後でアーカイブ表示から復元できます。"}`}
    ok={dangerTarget?.permanent ? "完全に削除" : "アーカイブする"}
    danger={Boolean(dangerTarget?.permanent)}
    caution={!dangerTarget?.permanent}
    callback={confirmDanger}
  />
  <Dialog
    show={show_format_confirm}
    toggle={toggle_format_confirm}
    header="本文形式の変換"
    content={`Markdown と Quill の変換では、装飾や埋め込みなど一部の情報が損なわれる可能性があります。\n変換後は元に戻す / やり直しで取り消しできます。\n\nこのノードの本文を ${pendingBodyFormat === "markdown" ? "Markdown" : "Quill"} に変換しますか？`}
    ok="変換する"
    callback={callback_format_confirm}
  />
{:else}
  <div class="empty-state" role="status">
    <svg class="empty-state-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 6h10M4 12h16M4 18h7"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
      />
      <circle cx="18" cy="7" r="3" stroke="currentColor" stroke-width="1.6" />
    </svg>
    <p class="empty-state-title">ノードを選択してください</p>
  </div>
{/if}

{#if relationAction === "copy" && node}
  <Modal
    label="別の場所にコピー"
    width="26rem"
    height="auto"
    toggle={() => {
      if (!relationBusy) relationAction = "";
    }}
  >
    <div class="graph-actions">
      <h2>「{name}」をコピー</h2>
      {#if $relationError}<p role="alert">{$relationError}</p>{/if}
      <NodePicker
        candidates={parentCandidates}
        value={relationTarget}
        label="コピー先の親"
        disabled={relationBusy}
        onchange={({ id }) => (relationTarget = id)}
      />
      <label
        >コピー範囲
        <select aria-label="コピー範囲" bind:value={copyMode} disabled={relationBusy}>
          <option value="node">このノードのみ</option>
          <option value="share-children">直接の子を共有</option>
          <option value="subgraph">子孫もコピー</option>
        </select>
      </label>
      <div class="ui-dialog-actions">
        <button
          type="button"
          class="ui-action"
          disabled={relationBusy}
          onclick={() => (relationAction = "")}>キャンセル</button
        >
        <button
          type="button"
          class="ui-action primary"
          disabled={relationBusy || !relationTarget}
          onclick={submitRelation}>コピー</button
        >
      </div>
    </div>
  </Modal>
{/if}

{#if moveDialogOpen && node}
  <MoveNodeDialog
    nodeId={node.id}
    path={$active_row_path}
    onclose={() => (moveDialogOpen = false)}
  />
{/if}

<style>
  /* ファイルを持って詳細ペインの上に来たら、どこに落としても添付になることを示す。 */
  .node-detail.FileDragOver {
    outline: 2px dashed var(--accent-fg);
    outline-offset: -4px;
  }
  .node-detail.FileDragOver::after {
    content: "ここに落とすと添付します";
    position: absolute;
    left: 50%;
    bottom: var(--sp4);
    transform: translateX(-50%);
    padding: var(--sp1) var(--sp3);
    border-radius: var(--shape-pill);
    background-color: var(--accent-emphasis);
    color: var(--accent-on-emphasis);
    font-size: var(--font-label-md);
    pointer-events: none;
    z-index: 5;
  }
  .node-detail {
    position: relative;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    width: 100%;
    background: var(--canvas-default);
    color: var(--fg-default);
    border-radius: var(--pane-radius);
    box-shadow: var(--pane-shadow);
  }
  /* 題名の帯は一覧の帯と同じ高さで、下に区切りの線を引く（左右の帯がそろって見える）。 */
  .detail-header {
    display: flex;
    align-items: center;
    gap: var(--sp3);
    min-height: var(--pane-title-h);
    padding: 0 var(--sp2) 0 var(--sp4);
    box-sizing: border-box;
    border-bottom: 1px solid var(--border-muted);
  }
  .detail-header h2 {
    margin: 0;
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: 1.0625rem;
    font-weight: 700;
  }
  /* 題名はそのまま押して直せる（名前の欄を別に置かない）。読むときは見出しの見た目。 */
  .detail-title-button {
    display: block;
    width: 100%;
    min-height: var(--tap-min);
    margin: 0 0 0 calc(-1 * var(--sp1));
    padding: 0 var(--sp1);
    border: none;
    border-radius: var(--shape-xs);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    overflow-wrap: anywhere;
    cursor: text;
  }
  .detail-title-button:hover {
    background-color: var(--hover-bg);
  }
  .detail-title-button:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .detail-title-input {
    box-sizing: border-box;
    width: 100%;
    min-height: var(--tap-min);
    margin: 0 0 0 calc(-1 * var(--sp1));
    padding: 0 var(--sp1);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-xs);
    background-color: var(--canvas-subtle);
    color: var(--fg-default);
    font: inherit;
  }
  .detail-title-input:focus {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 0;
  }
  /* 本文と右の欄。本文の上には題名だけ。 */
  .detail-main {
    position: relative;
    display: flex;
    flex: 1 1 auto;
    min-height: 0;
  }
  .memo-pane {
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
  /* 右の欄。囲みや影は付けず、一段沈んだ面と細い線で本文と分ける。 */
  .detail-inspector {
    display: flex;
    flex-direction: column;
    flex: 0 0 var(--inspector-width, 17rem);
    width: var(--inspector-width, 17rem);
    min-height: 0;
    box-sizing: border-box;
    overflow: auto;
    border-left: 1px solid var(--border-muted);
    background: var(--canvas-subtle);
  }
  /* 詳細が狭いときは本文に重ねる（本文の幅を削らない）。 */
  .detail-inspector.overlay {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 4;
    width: min(18rem, 92%);
    box-shadow: var(--shadow-dialog);
  }
  .inspector-section {
    padding: var(--inspector-pad-y) var(--inspector-pad-x);
  }
  .inspector-section + .inspector-section {
    border-top: 1px solid var(--border-muted);
  }
  .inspector-section h3,
  .inspector-section :global(h3) {
    margin: 0 0 var(--sp2);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-weight: 600;
  }
  .inspector-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--sp1);
  }
  .inspector-heading h3 {
    margin: 0;
  }
  [hidden] {
    display: none !important;
  }
  small {
    color: var(--fg-muted);
    font-size: var(--font-body-sm);
  }
  .parent-context {
    margin-top: 0;
  }
  /* text ボタンは枠を持たないのに Button primitive の左右 padding (16px) を
     そのまま持つので、行頭が上の所属先の名前より内側にずれて見えていた。
     この節の直下のボタンだけ左端を揃える。 */
  .parent-context > :global(button) {
    padding-left: 0;
    padding-right: var(--sp2);
  }
  /* 概要の中の節の見出し（所属する場所・リンク元）。題名より小さい 1 つの大きさに
     そろえ、値と見分けるため弱い色にする。 */
  h3 {
    margin: 0 0 var(--sp1);
    color: var(--fg-muted);
    font-size: var(--font-label-md);
    font-weight: 600;
  }
  /* 1 行 = 1 つの所属先。以前はリンク・経路・状態・メニューが素の空白だけで
     横一列に並び、どれが押せるのか・どこまでが 1 件なのかが読めなかった。
     名前を先頭に置き、経路はその下、状態はチップ、メニューは右端に固定する。 */
  .parent-location {
    display: grid;
    /* 名前 / 状態チップ / メニュー。チップに列を与えないと暗黙の 3 列目が
       生まれ、メニューが中央に、チップが右端に飛ぶ。 */
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 2px var(--sp2);
    padding: var(--sp2) 0;
    border-bottom: 1px solid color-mix(in srgb, var(--fg-muted) 18%, transparent);
  }
  .parent-location:last-of-type {
    border-bottom: 0;
  }
  /* 名前は 1 行目の左、チップはその隣、メニューは 1 行目の右端、
     経路は 2 行目に回す。 */
  /* 名前とチップを同じ列に置くと、2 つが同じ場所に重なって描かれる。 */
  .parent-location :global(.parent-link) {
    grid-column: 1;
    grid-row: 1;
  }
  .parent-location .parent-chip {
    grid-column: 2;
    grid-row: 1;
  }
  .parent-location .parent-path {
    grid-column: 1 / -1;
    grid-row: 2;
  }
  .parent-location :global(.IconButton) {
    grid-column: 3;
    grid-row: 1;
  }
  /* 状態を表す印。ラベルと同じ見た目だと名前の一部に見えるので背景を敷く。 */
  .parent-chip {
    justify-self: start;
    font-size: var(--font-label-sm);
    line-height: 1.6;
    padding: 0 var(--sp1);
    border-radius: var(--shape-xs);
    background: color-mix(in srgb, var(--accent-fg) 16%, transparent);
    color: var(--fg-default);
    white-space: nowrap;
  }
  .parent-link {
    color: var(--accent-fg);
    text-decoration: underline;
    text-underline-offset: 2px;
    text-decoration-color: color-mix(in srgb, var(--accent-fg) 45%, transparent);
    border: 0;
    background: transparent;
    /* 実測 57x16。上下に余白を足して 24px の当たり判定を確保する。 */
    display: inline-flex;
    align-items: center;
    min-height: var(--tap-min);
    padding: 0;
    cursor: pointer;
    text-align: left;
    font: inherit;
  }
  .parent-link:hover {
    text-decoration: underline;
  }
  .parent-location small {
    overflow-wrap: anywhere;
  }

  /* 「別の場所にコピー…」のダイアログ。移動のダイアログと同じ並び（見出し・選ぶ所・操作）。 */
  .graph-actions {
    display: flex;
    flex-direction: column;
    gap: var(--sp2);
    padding: var(--sp1) 0;
  }
  .graph-actions h2 {
    margin: 0;
    padding-right: var(--modal-close-space);
    font-size: var(--font-title-md);
    overflow-wrap: anywhere;
  }
  .graph-actions p {
    margin: var(--sp1) 0;
  }
  .graph-actions label {
    display: flex;
    align-items: center;
    gap: var(--sp1);
    margin: var(--sp1) 0;
  }
  .graph-actions select {
    min-width: 0;
    max-width: 100%;
    flex: 1;
    background: var(--theme-color-Main-light);
    color: var(--theme-color-Sub-light);
    border: 1px solid var(--theme-color-Sub-dark);
    border-radius: var(--shape-xs);
    padding: var(--sp1);
  }
  /* 空状態にも .node-detail と同じ面を与える。以前はここだけ背景が透明で、
     親の canvas がそのまま見えていたため、左のツリーが白い Card なのに
     右半分だけ「抜けた穴」に見えていた。 */
  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp2);
    width: 100%;
    height: 100%;
    padding: var(--sp6);
    box-sizing: border-box;
    border-radius: var(--pane-radius);
    box-shadow: var(--pane-shadow);
    background: var(--canvas-default);
    color: color-mix(in srgb, var(--theme-color-Sub-main) 70%, transparent);
    text-align: center;
  }
  .empty-state-icon {
    width: 1.6875rem;
    height: 1.6875rem;
    color: color-mix(in srgb, var(--theme-color-Primary-main) 75%, transparent);
  }
  .empty-state-title {
    margin: 0;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-title-md);
    font-weight: 600;
  }
  .multi-select-indicator {
    padding: var(--sp1) var(--sp3);
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 14%, transparent);
    color: var(--theme-color-Primary-dark);
    font-size: var(--font-label-md);
    font-weight: 600;
    border-bottom: 1px solid color-mix(in srgb, var(--theme-color-Primary-main) 30%, transparent);
  }
  .detail-stale {
    color: var(--theme-color-Warning-main);
  }

  /* 記録（作成・更新・完了・止まっている）は属性の下に小さく。 */
  .detail-record {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: var(--sp2) 0 0;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-label-sm);
  }

  .task-detail-actions {
    display: inline-flex;
    align-items: center;
    gap: var(--sp2);
    flex: 0 0 auto;
  }
  /* アーカイブ済みの印。題名の横に短く（復元の仕方はヘルプ）。 */
  .archived-chip {
    flex: 0 0 auto;
    align-self: center;
    padding: 1px var(--sp2);
    border-radius: var(--shape-pill);
    background-color: color-mix(in srgb, var(--fg-muted) 16%, transparent);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    white-space: nowrap;
  }
  /* 属性は縦に並べ、ラベルは値の上に小さく。読むときも編集のときも同じ高さにして、
     まとめて編集に入っても並びが動かないようにする。docs/design.md */
  .detail-fields {
    display: flex;
    flex-direction: column;
    gap: var(--sp2);
    min-width: 0;
    /* タグ欄は枠を TagField 自身が描くので、他項目の .detail-control と
       同じ高さになるよう寸法を渡す。 */
    --detail-control-height: var(--tree-row-height);
  }
  .detail-field {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    color: var(--theme-color-Sub-main);
  }
  /* ラベルの始まりを、値の文字（押せる欄の内側の余白のぶん右）とそろえる。 */
  .detail-field > .detail-label {
    padding-left: 0;
  }
  .detail-field-wide :global(.tag-field) {
    min-width: 0;
  }
  .detail-field-wide :global(.tag-chips) {
    border-radius: var(--shape-sm);
  }
  .detail-value {
    padding: 0 var(--sp2);
    overflow-wrap: anywhere;
  }
  /* 押すとその欄だけ編集に入る値。読むときの見た目のまま、ホバーで押せると分かる。 */
  .detail-value-button {
    width: 100%;
    min-height: var(--tap-min);
    border: none;
    border-radius: var(--shape-xs);
    background-color: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: text;
  }
  .detail-value-button:hover {
    background-color: var(--hover-bg);
  }
  .detail-value-button:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .detail-tags-editor {
    min-width: 0;
  }
  /* 押すとその場で選べる欄（状態・日付）。読むときは文字と同じ見た目にし、
     ホバーで押せることを示す。 */
  /* 右の欄の値は、地より一段明るい塗りの箱に入れる（押せば直せる場所だと分かる）。
     枠線は引かない。 */
  .detail-control.inline {
    border-color: transparent;
    background-color: var(--canvas-default);
  }
  .detail-control.inline:hover,
  .detail-control.inline:focus-within {
    background-color: var(--hover-bg);
  }
  .detail-control.inline :global(.s-chip),
  .detail-control.inline :global(.s-button),
  .detail-control.inline :global(.DateValue) {
    background-color: transparent;
    border-color: transparent;
  }
  /* 文字の始まりを、名前・タグの値（.detail-value の左の余白）とそろえる。 */
  .detail-control.inline :global(.DateValue),
  .detail-control.inline :global(.s-button) {
    padding-left: var(--sp2);
  }
  .detail-control.reading {
    border-color: transparent;
    background: var(--canvas-default);
    height: auto;
    min-height: var(--field-min-h);
  }
  .detail-label {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    min-width: 0;
    padding-left: 0;
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-weight: 500;
    letter-spacing: 0.01em;
    line-height: 1.3;
    user-select: none;
  }
  .detail-control {
    display: flex;
    align-items: center;
    flex: 1 1 auto;
    min-width: 0;
    height: var(--tree-row-height);
    box-sizing: border-box;
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 30%, transparent);
    border-radius: var(--shape-sm);
    background-color: var(--theme-color-Main-light);
    overflow: hidden;
    transition:
      border-color 0.12s ease,
      box-shadow 0.12s ease;
    --backgroundColor: var(--theme-color-Main-light);
  }
  .detail-control:focus-within {
    border-color: var(--theme-color-Primary-main);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--theme-color-Primary-main) 18%, transparent);
  }
  .detail-control :global(.StatusContainer) {
    gap: var(--sp1);
    padding: 0 var(--sp1);
    box-sizing: border-box;
  }
  .detail-control :global(.StatusContainer svg) {
    flex: 0 0 0.825rem;
    width: 0.825rem;
  }
  .detail-control :global(.select select) {
    font-size: 0.75rem;
  }
  .detail-control :global(.Date) {
    font-size: 0.75rem;
  }
  .body-container {
    display: flex;
    flex-direction: column;
    flex: 1;
    width: 100%;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    margin: 0;
    padding: var(--memotab-pad);
    overflow: hidden;
  }
  /* 見出しと形式切替の帯。タブが無くなったので、本文がどこから始まるかを
     示すのはこの 1 行だけになる。 */
  .body-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp2);
    flex: 0 0 auto;
    padding: var(--sp1);
  }
  .body-loading {
    margin: var(--sp3);
    color: var(--fg-muted, inherit);
    font-size: var(--font-body-sm);
  }
  .body-label {
    font-size: var(--font-label-sm);
    font-weight: 600;
    color: color-mix(in srgb, var(--theme-color-Sub-main) 75%, transparent);
  }

  .body-editor {
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
  .body-editor > :global(.container) {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
  }
  /* 「未設定」は値と見分けられるよう薄く出す（ステータス・日付と同じ色。決まり H）。 */
  .detail-value.unset {
    color: var(--fg-muted);
  }
</style>
