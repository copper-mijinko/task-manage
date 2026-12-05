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
  } from "@stores/ui";
  import { tag_index } from "@features/memos/stores/tags";
  import { theme } from "@stores/theme";
  import Memo from "@features/memos/components/Memo.svelte";
  import IconButton from "@lib/primitives/IconButton.svelte";
  import Button from "@lib/primitives/Button.svelte";
  import Dialog from "@lib/primitives/Dialog.svelte";
  import Modal from "@lib/primitives/Modal.svelte";
  import TaskMenu from "./TaskMenu.svelte";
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
  import { staleSince } from "@features/tasks/utils/stale";
  import { isoDate } from "@lib/utils/datetime_shortcuts";
  import { date_time_format } from "@stores/preferences";
  import { showNotice } from "@stores/notice";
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
  // 既定は本文。ノードを選ぶ目的の多くは中身を読む・書くことで、概要（状態・日付）は
  // 一覧の列でも見える。以前は既定が概要で、書くたびに「本文」タブへ切り替えていた。
  let activeTab = $state("body");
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
  async function changeTab(tab) {
    flushNameChange();
    if ((await memoEditor?.flush()) === false) return;
    // タブ内の編集状態は、タブを移ったら閉じる。
    if (tab !== activeTab) {
      editingProperties = false;
      editingBody = false;
      editingField = null;
    }
    activeTab = tab;
    if (tab === "body") bodyVisited = true;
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
  async function editField(field) {
    if (isArchived) return;
    editingField = field;
    await tick();
    const target = fieldEditor?.matches?.("input")
      ? fieldEditor
      : fieldEditor?.querySelector?.("input");
    target?.focus();
    if (field === "name") target?.select?.();
  }
  function finishFieldEdit() {
    flushNameChange();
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
      if (count > 0 && activeTab !== "attachments")
        showNotice(`${count} 件を添付しました`, {
          actionLabel: "添付を見る",
          action: () => changeTab("attachments"),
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
  let detailMenuItems = $derived([
    ...(node
      ? [
          {
            title: "移動…",
            action: "move",
            disabled: isArchived || application.isProtected(node.id),
            disabledReason: protectedReason || (isArchived ? "アーカイブ済みです" : ""),
          },
          { title: "別の場所にコピー…", action: "copy", disabled: isArchived },
          ...(!application.isInbox(node.id)
            ? [
                {
                  title: node.data["today"] ? "今日から外す" : "今日に入れる",
                  action: node.data["today"] ? "unsetToday" : "setToday",
                  disabled: isArchived,
                  disabledReason: isArchived ? "アーカイブ済みです" : "",
                },
              ]
            : []),
          {
            title: "ナレッジにも置く",
            action: "knowledge",
            disabled: isArchived || Boolean(knowledgeReason),
            disabledReason: isArchived ? "アーカイブ済みです" : knowledgeReason,
          },
          ...(isArchived
            ? [
                {
                  title: "復元",
                  action: "restore",
                  disabled: application.isProtected(node.id),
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
          },
        ]
      : []),
    ...(showOpenWindowAction ? [{ title: "別のウィンドウで開く", action: "window" }] : []),
    ...(activeTab === "body"
      ? [
          {
            // 何から何へ変えるのかを名前で言う（「形式を変換」では読めなかった）。
            title: `本文を ${bodyFormat === "markdown" ? "Quill" : "Markdown"} 形式に変換`,
            action: "format",
            disabled: isArchived,
          },
        ]
      : []),
  ]);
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
                finishFieldEdit();
              }
            }}
          />
        {:else if isArchived}{cardTitle}
        {:else}<button
            type="button"
            class="detail-title-button"
            aria-label={`ノード名を変更（${name || "未設定"}）`}
            onclick={() => editField("name")}>{cardTitle || "未設定"}</button
          >{/if}
      </h2>
      <div class="task-detail-actions">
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
        {#if showListToggle}
          <!-- 本文を広く使う: 一覧をたたむ（分割線で一覧をたたむのと同じ）。 -->
          <IconButton
            variant="text"
            normalColor="var(--fg-default)"
            activeColor="var(--accent-fg)"
            ariaLabel="一覧をたたむ"
            tooltipContent={$listCollapsed ? "一覧を出す" : "一覧をたたんで本文を広く"}
            ariaPressed={$listCollapsed ? "true" : "false"}
            style="margin:0; width:1.6875rem; height:1.6875rem;"
            onclick={() => listCollapsed.update((value) => !value)}
            ><svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
              ><rect x="3" y="4" width="18" height="16" rx="2" /><path
                d="M9 4v16"
              />{#if $listCollapsed}<path d="m13 10 2 2-2 2" />{:else}<path
                  d="m15 10-2 2 2 2"
                />{/if}</svg
            ></IconButton
          >
        {/if}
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
    <!-- 属性はタブに隠さず、いつも題名の下に見せる（状態・期限を確かめながら本文を
         読み書きする）。docs/design.md -->
    <div class="detail-props">
      {#if isArchived}
        <div class="archived-banner" role="status">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M3 7h18v3H3V7zM5 10v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9M10 14h4"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
              fill="none"
            />
          </svg>
          <span>このノードはアーカイブ済みです。編集するには復元してください。</span>
        </div>
      {/if}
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
                onchange={(event) => changeTaskField("start date", event.target.value || undefined)}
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
                onchange={(event) => changeTaskField("due date", event.target.value || undefined)}
              />
            {:else}<span class="detail-value" class:unset={!node.data["due date"]}
                >{formatDateValue(node.data["due date"], $date_time_format) || "未設定"}</span
              >{/if}
          </div>
        </label>

        <div class="detail-field detail-field-wide">
          <span class="detail-label" id="lbl-task-tags">タグ</span>
          {#if editingTags}<div
              class="detail-tags-editor"
              bind:this={fieldEditor}
              onfocusout={(event) => !editingProperties && finishWhenFocusLeaves(event)}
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
          {#if staleInfo}<span class="detail-stale">{staleInfo.days} 日止まっています</span>{/if}
        </p>
      {/if}
    </div>
    <div class="detail-tabs" role="tablist" aria-label="ノードの内容">
      {#each [{ id: "body", label: "本文" }, { id: "attachments", label: "添付 (" + attachments.length + ")" }, { id: "links", label: "つながり" }] as tab}
        <button
          role="tab"
          id={"detail-tab-" + tab.id}
          aria-controls={"detail-panel-" + tab.id}
          aria-selected={activeTab === tab.id}
          tabindex={activeTab === tab.id ? 0 : -1}
          onclick={() => changeTab(tab.id)}
          onkeydown={(event) => {
            const ids = ["body", "attachments", "links"];
            let index = ids.indexOf(activeTab);
            if (event.key === "ArrowRight") index = (index + 1) % 3;
            else if (event.key === "ArrowLeft") index = (index + 2) % 3;
            else if (event.key === "Home") index = 0;
            else if (event.key === "End") index = 2;
            else return;
            event.preventDefault();
            event.stopPropagation();
            void changeTab(ids[index]);
            document.getElementById("detail-tab-" + ids[index])?.focus();
          }}>{tab.label}</button
        >
      {/each}
    </div>
    {#if extraSelectedCount > 0}
      <div class="multi-select-indicator" role="status" aria-live="polite">
        他 {extraSelectedCount} 件選択中
      </div>
    {/if}
    <div class="task-detail-card-body">
      <div
        class="detail-pane"
        role="tabpanel"
        id="detail-panel-links"
        aria-labelledby="detail-tab-links"
        hidden={activeTab !== "links"}
      >
        <div class="detail-container">
          {#if !isProjectRoot}
            <section class="parent-context" aria-label="所属する場所">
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
          {#if activeTab === "links"}
            <!-- 全ノードの本文を読むので、つながりを開いているときだけ（起動・選択のたびに読まない）。 -->
            <Backlinks nodeId={node.id} rootId={linkRootId} />
          {/if}
        </div>
      </div>

      <div
        class="attachment-pane"
        role="tabpanel"
        id="detail-panel-attachments"
        aria-labelledby="detail-tab-attachments"
        hidden={activeTab !== "attachments"}
      >
        <TaskAttachments
          bind:this={attachmentsField}
          {attachments}
          readOnly={isArchived}
          taskId={$table_selected_id ?? null}
        />
      </div>

      <div
        class="memo-pane"
        role="tabpanel"
        id="detail-panel-body"
        aria-labelledby="detail-tab-body"
        hidden={activeTab !== "body"}
      >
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
  }
  .detail-header {
    display: flex;
    align-items: flex-start;
    gap: var(--sp3);
    padding: var(--sp2) var(--sp3);
  }
  .detail-header h2 {
    margin: 0;
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: var(--font-title-md);
    font-weight: 600;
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
  /* 属性の段。状態・開始日・期限日・タグを横に並べ、ラベルは値の上に小さく。 */
  .detail-props {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp1) var(--sp4);
    flex: 0 0 auto;
    padding: 0 var(--sp3) var(--sp2);
  }
  .detail-props > .archived-banner {
    flex: 1 0 100%;
    margin-bottom: 0;
  }
  /* ファイルのタブ。帯ははっきり沈んだ面にし、選んだタブだけページと同じ面にして下の線を
     切る（タブとページがひと続きに見える。つなぎ目の角も丸める）。選んだかどうかは、面の差・タブの縁取り・文字の
     濃さと太さで示す（角丸の縁に強調の色は入れない）。 */
  .detail-tabs {
    display: flex;
    align-items: flex-end;
    gap: var(--sp1);
    padding: var(--sp1) var(--sp3) 0;
    background: color-mix(in srgb, var(--canvas-default), var(--fg-default) 9%);
    border-top: 1px solid var(--border-muted);
    border-bottom: 1px solid var(--border-default);
  }
  .detail-tabs button {
    position: relative;
    font: inherit;
    color: var(--fg-muted);
    background: transparent;
    border: 1px solid transparent;
    border-bottom: 0;
    border-radius: var(--shape-sm) var(--shape-sm) 0 0;
    padding: var(--sp1) var(--sp3);
    margin-bottom: -1px;
    cursor: pointer;
  }
  .detail-tabs button:hover:not([aria-selected="true"]) {
    color: var(--fg-default);
    background: var(--hover-bg);
  }
  .detail-tabs button[aria-selected="true"] {
    color: var(--fg-default);
    background: var(--canvas-default);
    border-color: var(--border-default);
    /* 帯の下の線を、ページと同じ面で上書きしてつなぐ。 */
    padding-bottom: calc(var(--sp1) + 1px);
    font-weight: 700;
  }
  /* タブとページのつなぎ目も角を丸くする（外へ広がる内側の丸み）。正方形の中に、外側の角を
     中心にした円で「帯の面・縁の線・ページの面」を描く。位置は縁の内側から測るので、ちょうど -r で円の端がタブの縁の線に重なる。 */
  .detail-tabs button[aria-selected="true"]::before,
  .detail-tabs button[aria-selected="true"]::after {
    --tab-curve: var(--shape-sm);
    content: "";
    position: absolute;
    bottom: 0;
    width: var(--tab-curve);
    height: var(--tab-curve);
    pointer-events: none;
  }
  .detail-tabs button[aria-selected="true"]::before {
    left: calc(-1 * var(--tab-curve));
    background: radial-gradient(
      circle at 0 0,
      transparent calc(var(--tab-curve) - 1px),
      var(--border-default) calc(var(--tab-curve) - 1px),
      var(--border-default) var(--tab-curve),
      var(--canvas-default) calc(var(--tab-curve) + 0.5px)
    );
  }
  .detail-tabs button[aria-selected="true"]::after {
    right: calc(-1 * var(--tab-curve));
    background: radial-gradient(
      circle at 100% 0,
      transparent calc(var(--tab-curve) - 1px),
      var(--border-default) calc(var(--tab-curve) - 1px),
      var(--border-default) var(--tab-curve),
      var(--canvas-default) calc(var(--tab-curve) + 0.5px)
    );
  }
  .detail-pane,
  .attachment-pane {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  .detail-pane {
    position: relative;
  }
  .attachment-pane {
    padding: var(--sp4);
  }
  .memo-pane {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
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
  /* つながりタブの最初の見出し（所属する場所が無いルートではリンク元）は上をあけない。 */
  .detail-container > :global(:first-child) {
    margin-top: 0;
  }
  .detail-container > :global(:first-child h3) {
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
  .task-detail-card-body {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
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

  /* 記録（作成・更新・完了・止まっている）は属性の並びの右に小さく。 */
  .detail-record {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    margin: 0 0 0 auto;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-label-sm);
  }

  .task-detail-actions {
    display: inline-flex;
    align-items: center;
    gap: var(--sp2);
    flex: 0 0 auto;
  }
  /* Vertical split: the fixed fields block on top (natural height), then
     the attachments field taking whatever height remains. overflow: auto is
     only the fallback for panes too short to fit even the fixed fields. */
  .detail-container {
    display: flex;
    flex-direction: column;
    gap: var(--sp1);
    flex: 1;
    width: 100%;
    min-height: 0;
    box-sizing: border-box;
    padding: var(--sp4);
    overflow: auto;
    container-type: inline-size;
  }
  /* アーカイブ済みの告知帯。スタイルが当たっておらず、寸法指定の無い
     インライン SVG が幅いっぱい（viewBox 比で高さも）に伸びて、詳細欄の
     大半を箱の絵が占めていた。 */
  .archived-banner {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    box-sizing: border-box;
    margin-bottom: var(--sp3);
    padding: var(--sp2) var(--sp3);
    border-radius: var(--shape-sm);
    background-color: color-mix(in srgb, var(--fg-muted) 10%, transparent);
    color: var(--fg-muted);
    font-size: var(--font-body-sm);
    line-height: 1.5;
  }
  .archived-banner svg {
    flex: 0 0 0.8625rem;
    width: 0.8625rem;
    height: 0.8625rem;
  }
  /* 属性は横に並べる（ラベルは値の左に小さく）。幅が足りなければ段にする。列の幅は
     読むときも編集のときも同じにし、まとめて編集に入っても並びが動かないようにする。
     縦を使わないぶん本文が広くなる。docs/design.md */
  .detail-fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
    align-items: center;
    gap: 0 var(--sp4);
    flex: 1 1 26rem;
    /* 広いときに列が間延びしないよう、4 列ぶんで止める。 */
    max-width: 56rem;
    min-width: 0;
    /* タグ欄は枠を TagField 自身が描くので、他項目の .detail-control と
       同じ高さになるよう寸法を渡す。 */
    --detail-control-height: var(--tree-row-height);
  }
  .detail-field {
    display: flex;
    align-items: center;
    gap: var(--sp1);
    min-width: 0;
    color: var(--theme-color-Sub-main);
  }
  .detail-field > :global(:not(.detail-label)) {
    flex: 1 1 auto;
    min-width: 0;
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
  .detail-control.inline {
    border-color: transparent;
    background-color: transparent;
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
    background: transparent;
    height: auto;
    min-height: var(--tree-row-height);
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
  @container (max-width: 21rem) {
    .detail-fields {
      grid-template-columns: 1fr;
    }
  }
  @media (max-width: 760px) {
    .detail-fields {
      grid-template-columns: 1fr;
    }
  }
  /* 「未設定」は値と見分けられるよう薄く出す（ステータス・日付と同じ色。決まり H）。 */
  .detail-value.unset {
    color: var(--fg-muted);
  }
</style>
