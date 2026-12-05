<script>
  import { userErrorMessage } from "@lib/utils/error_messages";
  import { getContext, untrack } from "svelte";
  import { dismissAllTooltips } from "@lib/actions";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  const application = getContext(TREEGRID_APPLICATION);
  const closed_row_paths = application.closed;
  const tree_data = application.tree;

  import Pane from "@lib/layouts/Pane.svelte";
  import SplitPanes from "@lib/layouts/SplitPanes.svelte";
  import TreeTable from "@features/tasks/components/TreeTable.svelte";
  import GanttPanel from "@features/gantt/components/GanttPanel.svelte";
  import TaskDetail from "@features/tasks/components/TaskDetail.svelte";
  import IconButton from "@lib/primitives/IconButton.svelte";
  import HelpMark from "@features/help/components/HelpMark.svelte";
  import Dialog from "@lib/primitives/Dialog.svelte";
  import Modal from "@lib/primitives/Modal.svelte";
  import SearchBox from "@lib/primitives/SearchBox.svelte";
  import Loading from "@lib/primitives/Loading.svelte";
  import ActiveFilterBar from "@features/search/components/ActiveFilterBar.svelte";
  import TaskMenu from "@features/tasks/components/TaskMenu.svelte";
  import { MENU_ICON } from "@features/tasks/utils/menu_icons";
  import ArchiveScopeDialog from "@features/tasks/components/ArchiveScopeDialog.svelte";
  import {
    table_selected_id,
    active_row_path,
    ganttVisible,
    selected_id,
    selected_type,
    listCollapsed,
  } from "@stores";
  import { workspaceNavigation } from "@features/workspace/application/workspace";
  import SearchPalette from "@features/search/components/SearchPalette.svelte";
  import { search_view } from "@features/search/stores/search";
  import DailyView from "@features/daily/components/DailyView.svelte";
  import OverviewMap from "@features/overview/components/OverviewMap.svelte";
  import { list_view } from "@features/overview/stores/list_view";
  import { closeDailyView, daily_view, openDailyView } from "@features/daily/stores/daily";
  import {
    convertMemoContent,
    isEmptyMemoContent,
    normalizeMemoFormat,
  } from "@features/memos/utils/memo_utils";
  import {
    getNode,
    getParent,
    areAllSiblings,
    isContiguousSiblingBlock,
    isNodeEffectivelyArchived,
    canIndentNode,
    getNodeByPath,
    parentPathOf,
  } from "@features/tasks/utils/tree_control";
  import {
    can_undo_graph as canUndoGraph,
    can_redo_graph as canRedoGraph,
  } from "@features/workspace/stores/graph";
  import {
    selected_ids,
    clearSelection,
    reveal_selected_request,
    show_archived,
    show_completed,
  } from "@stores/ui";
  import { showNotice, dismissNotice } from "@stores/notice";

  // ページ内検索はstoresから共有

  // Dialog
  // 確認ダイアログの状態：単発の場合と bulk の場合で経路が分かれる。
  // bulk のときは「active 分はアーカイブ、archived 分は完全削除」と
  // 自動振り分けする（仕様）。archiveTargetIds と permanentTargetIds の
  // 両方を保持し、ダイアログには両方の件数を表示する。
  let show_confirm = $state(false);
  /** 単発時のモード: "archive" | "permanent"。bulk のときは見ない。 */
  let confirm_mode = $state("archive");
  /** アーカイブ範囲の確認中の対象（多親ノードのときだけ立つ）。 */
  let archive_scope_target = $state(null);
  /** bulk の振り分け結果。 */
  let archive_target_ids = $state([]);
  let permanent_target_ids = $state([]);

  const toggle_confirm = () => {
    show_confirm = !show_confirm;
    if (!show_confirm) {
      is_bulk_confirm = false;
      bulk_confirm_count = 0;
      confirm_mode = "archive";
      archive_target_ids = [];
      permanent_target_ids = [];
    }
  };
  let name_confirm = $state("");
  let is_bulk_confirm = $state(false);
  let bulk_confirm_count = 0;

  const callback_confirm = () => {
    const archives = is_bulk_confirm
      ? archive_target_ids
      : confirm_mode === "archive"
        ? [$table_selected_id]
        : [];
    const removes = is_bulk_confirm
      ? permanent_target_ids
      : confirm_mode === "permanent"
        ? [$table_selected_id]
        : [];
    selectNeighborOf([...archives, ...removes]);
    void application.removeWithNotice({ archive: archives, remove: removes });
  };

  let show_alert = $state(false);
  let alert_content = $state("プロジェクトルートはアーカイブできません。");
  const toggle_alert = () => {
    show_alert = !show_alert;
  };

  let outerCollapsedPane = $state(null);

  /**
   * 狭い幅では、詰まるのは列ではなく脇のペインのほう。760px の実測:
   *
   *   詳細欄あり  ツリー 429px / 名前列 180px / 名前の文字  86px / 横スクロール 123px
   *   詳細欄なし  ツリー 728px / 名前列 356px / 名前の文字 262px / 横スクロール   0px
   *
   * 列を自動で隠す案も考えたが、列は `列の設定` で利用者が選んで出している
   * ものなので、見たくて出した列が幅の都合で消えるほうが困る。畳むのは
   * 詳細欄とガントだけにする。
   *
   * 畳むのは幅が狭くなった一度きり。広げたら畳んだものを戻す。そして
   * 利用者が自分で開閉したら、その時点で自動管理をやめる（フラグを落とす）。
   * 明示的に出したものを幅の都合で引っ込めない、が優先。
   */
  const NARROW_LAYOUT_WIDTH = 900;
  let viewportWidth = $state(0);
  /** 幅がしきい値をまたいだ一度きりだけ動かすための掛け金。 */
  let narrowLayoutApplied = $state(false);
  let detailAutoCollapsed = $state(false);
  let ganttAutoHidden = $state(false);
  let show_memo_format_confirm = $state(false);
  let bulkMemoTargetFormat = $state(
    /** @type {import("@features/memos/utils/memo_utils").MemoFormat} */ ("markdown")
  );
  let bulkMemoPhase = $state("ready");
  let bulkMemoItems = $state([]);

  const defaultMemoFormat = "markdown";

  function getMemoFormatLabel(format) {
    return format === "markdown" ? "Markdown" : "Quill";
  }

  function toggleDetailPane() {
    // 自分で開閉した時点で、幅による自動管理からは手を引く。
    detailAutoCollapsed = false;
    outerCollapsedPane = detailPaneVisible ? "end" : null;
  }

  function toggleGanttPane() {
    ganttAutoHidden = false;
    $ganttVisible = !$ganttVisible;
  }

  /**
   * 一括変換の対象は「本文を持つノード」。メモがノードになったので、
   * ノード 1 つにつき本文 1 つを見ればよい。
   */
  /**
   * ノードの本文。読み込みでは本文を読まない（`bodyLoaded: false`）ので、読んでいなければ
   * まとめて読んだ本文（`bodies`）から引く。どちらも無ければ `undefined`。
   */
  function bodyOfNode(node, bodies) {
    return node.data.bodyLoaded === false ? bodies?.[node.id]?.body : node.data.body;
  }

  function collectProjectMemosForFormat(
    node,
    targetFormat,
    fallbackFormat,
    bodies,
    seen = new Set()
  ) {
    if (!node || seen.has(node.id)) return [];
    seen.add(node.id);

    const currentFormat = normalizeMemoFormat(node.data.format, fallbackFormat);
    // 空の本文には変換するものが無い。ここを数えると、まだ何も書いていない
    // ノードまで「変換対象」に並び、件数が意味を失う。
    const ownItems =
      currentFormat === targetFormat || isEmptyMemoContent(bodyOfNode(node, bodies))
        ? []
        : [
            {
              id: node.id,
              taskId: node.id,
              taskName: node.data?.name || "Untitled node",
              fromFormat: currentFormat,
              toFormat: targetFormat,
              status: "pending",
              error: "",
            },
          ];

    return ownItems.concat(
      (node.children ?? []).flatMap((child) =>
        collectProjectMemosForFormat(child, targetFormat, fallbackFormat, bodies, seen)
      )
    );
  }

  function countProjectMemosForFormat(node, targetFormat, fallbackFormat, seen = new Set()) {
    if (!node || seen.has(node.id)) return 0;
    seen.add(node.id);
    // 本文を読んでいないノードは、空かどうかまだ分からない。変換の対象として数える
    // （メニューの有効・無効の判定にだけ使う。正確な一覧は、本文を読んでから出す）。
    const ownCount =
      normalizeMemoFormat(node.data.format, fallbackFormat) === targetFormat ||
      (node.data.bodyLoaded !== false && isEmptyMemoContent(node.data.body))
        ? 0
        : 1;
    return (
      ownCount +
      (node.children ?? []).reduce(
        (total, child) =>
          total + countProjectMemosForFormat(child, targetFormat, fallbackFormat, seen),
        0
      )
    );
  }

  // 変換の対象を決めるために読んだ、全ノードの本文。
  let bulkBodies;

  async function requestBulkMemoFormat(targetFormat) {
    // 本文を読んでいないノードがあるので、全ノードの本文を読んでから対象を決める
    // （数が多いと待つので、何をしているかを知らせる）。
    const loadingNotice = showNotice("全ノードの本文を読み込んでいます…", { timeout: 60000 });
    try {
      bulkBodies = await application.loadAllBodies();
    } finally {
      dismissNotice(loadingNotice);
    }
    if (!bulkBodies) return;
    bulkMemoTargetFormat = targetFormat;
    bulkMemoItems = collectProjectMemosForFormat(
      $tree_data?.data,
      targetFormat,
      defaultMemoFormat,
      bulkBodies
    );
    bulkMemoPhase = "ready";
    show_memo_format_confirm = true;
  }

  function closeBulkMemoFormatConfirm() {
    show_memo_format_confirm = false;
    bulkMemoPhase = "ready";
    bulkMemoItems = [];
  }

  async function applyBulkMemoFormat() {
    bulkMemoPhase = "running";
    try {
      const commands = bulkMemoItems.map((item) => {
        const node = getNode(item.id, $tree_data.data);
        const body = bodyOfNode(node, bulkBodies);
        // 本文を読めていないノードを変換すると、空の本文で上書きしてしまう。
        if (body === undefined) throw new Error(`本文を読めませんでした: ${item.taskName}`);
        return {
          type: "update-node",
          nodeId: item.id,
          changes: {
            body: convertMemoContent(
              body,
              node.data.format || defaultMemoFormat,
              bulkMemoTargetFormat
            ),
            format: bulkMemoTargetFormat,
          },
        };
      });
      const result = await application.dispatch(commands);
      bulkMemoItems = bulkMemoItems.map((item) => ({
        ...item,
        status: result ? "ok" : "error",
      }));
    } catch (error) {
      bulkMemoItems = bulkMemoItems.map((item) => ({
        ...item,
        status: "error",
        error: userErrorMessage(error),
      }));
    } finally {
      bulkMemoPhase = "done";
    }
  }

  // Add
  export function handleAdd(e, action) {
    e.stopPropagation();
    return application.add($table_selected_id, action, $active_row_path);
  }

  // Remove — toolbar の削除ボタン。
  // - bulk: 選択中の active 分はアーカイブ、archived 分は完全削除に自動振り分け
  // - 単発: anchor が active なら archive、archived なら完全削除
  // mode は単発時のみ意味を持つ（"archive" | "permanent"）。
  export function handleRemove(e, mode = "archive") {
    e.stopPropagation();
    if (!$tree_data?.data) return;
    if (isMultiSelect) {
      const rootId = $tree_data.data.id;
      const ids = Array.from($selected_ids).filter((id) => id !== rootId);
      if (ids.length === 0) {
        alert_content = "プロジェクトルートはアーカイブできません。";
        show_alert = true;
        return;
      }
      const archiveIds = [];
      const permanentIds = [];
      for (const id of ids) {
        const n = getNode(id, $tree_data.data);
        if (!n) continue;
        if (isNodeEffectivelyArchived(id, $tree_data.data)) permanentIds.push(id);
        else archiveIds.push(id);
      }
      // 完全削除が混ざらなければ確認せずにアーカイブする（通知から元に戻せる）。
      if (permanentIds.length === 0) {
        selectNeighborOf(archiveIds);
        void application.archiveWithNotice(archiveIds);
        return;
      }
      archive_target_ids = archiveIds;
      permanent_target_ids = permanentIds;
      is_bulk_confirm = true;
      bulk_confirm_count = ids.length;
      name_confirm = "";
      show_confirm = true;
      return;
    }
    if ($table_selected_id) {
      const node = getNode($table_selected_id, $tree_data.data);
      if (node && node.id == $tree_data.data.id) {
        alert_content = "プロジェクトルートはアーカイブできません。";
        show_alert = true;
        return;
      }
      if (node) {
        // 多親ノードをアーカイブするときは、その行（辺）だけか、ノードごとかを
        // 先に聞く。ツリーの行メニューと同じ選択肢を出す。
        if (mode === "archive") {
          const state = application.archiveStateOf($table_selected_id, $active_row_path);
          if (state.shared && !state.node && !state.edge) {
            archive_scope_target = {
              id: $table_selected_id,
              path: $active_row_path,
              name: node.data.name,
              places: state.places,
            };
            return;
          }
        }
        if (mode === "archive") {
          const id = $table_selected_id;
          selectNeighborOf([id]);
          void application.archiveWithNotice([id]);
          return;
        }
        confirm_mode = mode;
        is_bulk_confirm = false;
        bulk_confirm_count = 0;
        archive_target_ids = [];
        permanent_target_ids = [];
        show_confirm = true;
        name_confirm = node.data.name;
      }
    }
  }

  // Restore — archived 行を元に戻す。確認ダイアログは挟まない（取り消し可能なため）。
  export function handleRestore(e) {
    e.stopPropagation();
    return application.archive(undefined, false);
  }

  // ツールバーとメニューの移動。複数選択なら選択全体を、いま操作している行の
  // 経路を基準に動かす（application が決める）。
  const moveSelection = (direction) => (e) => {
    e?.stopPropagation?.();
    return application.move(direction);
  };
  const handleMoveUp = moveSelection("up");
  const handleMoveDown = moveSelection("down");
  const handleIndent = moveSelection("indent");
  const handleOutdent = moveSelection("outdent");
  const handleExpandAll = () => closed_row_paths.expandAll();
  const handleCollapseAll = () => closed_row_paths.collapseAll();

  // Both row densities share one toolbar; secondary actions live in its menu.
  const isCompact = true;
  let showOverflowMenu = $state(false);
  let treeComponent = $state();
  /** 片付ける行の隣の行を選ぶ（ツリーが無ければ選択を外す）。 */
  function selectNeighborOf(ids, path) {
    if (typeof treeComponent?.selectNeighborOf === "function")
      treeComponent.selectNeighborOf(ids, path);
    else clearSelection();
  }
  let overflowMenuPosition = $state({ x: 0, y: 0, position: "left" });

  function openOverflowMenu(e) {
    e.stopPropagation();
    dismissAllTooltips();
    if (showOverflowMenu) {
      showOverflowMenu = false;
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    overflowMenuPosition = { x: rect.right, y: rect.bottom, position: "left" };
    showOverflowMenu = true;
  }

  function closeOverflowMenu() {
    showOverflowMenu = false;
  }

  function handleOverflowAction(event) {
    const id = event?.id;
    switch (id) {
      case "undo":
        void application.history("undo");
        break;
      case "redo":
        void application.history("redo");
        break;
      case "expandAll":
        handleExpandAll();
        break;
      case "collapseAll":
        handleCollapseAll();
        break;
      case "memoMarkdown":
        requestBulkMemoFormat("markdown");
        break;
      case "memoQuill":
        requestBulkMemoFormat("quill");
        break;
      case "toggleGantt":
        toggleGanttPane();
        break;
      case "toggleDetail":
        toggleDetailPane();
        break;
      case "toggleArchived":
        show_archived.set(!$show_archived);
        break;
      case "toggleCompleted":
        show_completed.set(!$show_completed);
        break;
    }
  }
  let confirmDialogHeader = $derived(
    (() => {
      if (is_bulk_confirm) {
        if (archive_target_ids.length > 0 && permanent_target_ids.length > 0) {
          return "アーカイブと完全削除の確認";
        }
        return permanent_target_ids.length > 0 ? "完全削除の確認" : "アーカイブの確認";
      }
      return confirm_mode === "permanent" ? "完全削除の確認" : "アーカイブの確認";
    })()
  );
  /** 確定ボタンのラベル。何が起きるかを動作で名指しする。 */
  let confirmDialogOk = $derived(
    (() => {
      if (is_bulk_confirm) {
        if (permanent_target_ids.length > 0 && archive_target_ids.length > 0) return "実行する";
        return permanent_target_ids.length > 0 ? "完全に削除" : "アーカイブする";
      }
      return confirm_mode === "permanent" ? "完全に削除" : "アーカイブする";
    })()
  );
  /** 取り消せない完全削除を含むかどうか。確定ボタンをエラー色にする。 */
  let confirmDialogDanger = $derived(
    is_bulk_confirm ? permanent_target_ids.length > 0 : confirm_mode === "permanent"
  );
  let confirmDialogContent = $derived(
    (() => {
      if (is_bulk_confirm) {
        const lines = [];
        if (archive_target_ids.length > 0)
          lines.push(`${archive_target_ids.length} 件をアーカイブ`);
        if (permanent_target_ids.length > 0)
          lines.push(`${permanent_target_ids.length} 件を完全削除`);
        const body = lines.join(" / ");
        if (permanent_target_ids.length > 0) {
          return `${body} します。\nワークスペースの履歴に残っている間は「元に戻す」で復元できます。`;
        }
        return `${body} します。\n後でアーカイブ表示から復元できます。`;
      }
      if (confirm_mode === "permanent") {
        return `"${name_confirm}" を完全に削除しますか？\nワークスペースの履歴に残っている間は「元に戻す」で復元できます。`;
      }
      return `"${name_confirm}" をアーカイブしますか？\n後でアーカイブ表示から復元できます。`;
    })()
  );
  // Reactive bulk-capability flags for the toolbar buttons.
  let selectionSize = $derived($selected_ids.size);
  let isMultiSelect = $derived(selectionSize > 1);
  // 一括操作の基準の親は、ツリーでいま操作している行の親。
  let bulkParentPath = $derived(parentPathOf($active_row_path ?? ""));
  /**
   * いま操作している行の親。多親ノードは同じ id の行が複数あるので、
   * ボタンの活性判定も「最初に見つかった親」ではなく見ている行の側で見る
   * （実際の移動・インデントは経路で動くので、ここがずれると見た目と
   * 動作が食い違う）。
   */
  let activeParentNode = $derived(getNodeByPath($tree_data?.data, bulkParentPath));
  // `$:` で作る。ふつうの関数にすると、これを呼ぶ側の `$:` が
  // `activeParentNode` を依存として拾わず、行を移っても活性判定が
  // 更新されないままになる。
  let parentForRow = $derived(
    (id) =>
      (activeParentNode?.children?.some((child) => child.id === id)
        ? activeParentNode
        : undefined) ?? ($tree_data?.data ? getParent(id, $tree_data.data) : undefined)
  );
  /** 祖父。アウトデント可否に使う。ここも見ている行の側から辿る。 */
  let grandParentForRow = $derived(
    (parentId) =>
      getNodeByPath($tree_data?.data, parentPathOf(bulkParentPath)) ??
      ($tree_data?.data ? getParent(parentId, $tree_data.data) : undefined)
  );
  let canMultiSiblingMove = $derived(
    isMultiSelect && isContiguousSiblingBlock($tree_data?.data, $selected_ids, bulkParentPath)
  );
  let canMultiTreeOp = $derived(
    isMultiSelect && areAllSiblings($tree_data?.data, $selected_ids, bulkParentPath)
  );
  let canMultiOutdent = $derived(
    (() => {
      if (!canMultiTreeOp || !$tree_data?.data) return false;
      const anyId = $selected_ids.values().next().value;
      if (!anyId) return false;
      const parent = parentForRow(anyId);
      if (!parent) return false;
      return !!grandParentForRow(parent.id);
    })()
  );
  // 選択中の anchor が archived かどうか（toolbar のアイコン切替に使う）
  let anchorIsArchived = $derived(
    (() => {
      if (!$tree_data?.data || !$table_selected_id) return false;
      return isNodeEffectivelyArchived($table_selected_id, $tree_data.data);
    })()
  );
  // ツールバーの削除ボタンの名前。行メニューの項目名とそろえる（決まり H）。
  let removeLabel = $derived(
    `${isMultiSelect ? `${selectionSize}件 ` : ""}${anchorIsArchived ? "完全に削除" : "アーカイブ"}`
  );
  let anchorIsRoot = $derived(
    Boolean(
      !isMultiSelect &&
      (application.isProtected($table_selected_id) ||
        ($tree_data?.data && $table_selected_id === $tree_data.data.id))
    )
  );
  /**
   * 動かせない・片付けられない行を選んでいるときの理由。ボタンが無効になるだけで
   * 理由が出ないと、なぜ押せないのか分からない（Inbox を選んだときなど）。
   */
  let protectedReason = $derived.by(() => {
    if (isMultiSelect || !$table_selected_id) return "";
    const id = $table_selected_id;
    if (application.isInbox(id)) return "Inbox は移動・アーカイブできません";
    if ($workspaceNavigation?.rootId === id)
      return "ワークスペースのいちばん上は移動・アーカイブできません";
    if ($tree_data?.data && id === $tree_data.data.id)
      return "いま開いている範囲のいちばん上は移動・アーカイブできません";
    return "";
  });
  let selectionTreeCapabilities = $derived(
    (() => {
      const unavailable = { moveUp: false, moveDown: false, indent: false, outdent: false };
      if (!$tree_data?.data || !$table_selected_id || anchorIsArchived || anchorIsRoot) {
        return unavailable;
      }

      const ids = isMultiSelect ? $selected_ids : new Set([$table_selected_id]);
      if (!areAllSiblings($tree_data.data, ids, bulkParentPath)) return unavailable;

      const anyId = ids.values().next().value;
      if (!anyId) return unavailable;
      const parent = parentForRow(anyId);
      if (!parent) return unavailable;

      const indices = parent.children
        .map((child, index) => (ids.has(child.id) ? index : -1))
        .filter((index) => index >= 0);
      if (indices.length !== ids.size) return unavailable;

      const first = Math.min(...indices);
      const last = Math.max(...indices);
      const contiguous =
        !isMultiSelect || isContiguousSiblingBlock($tree_data.data, ids, bulkParentPath);
      return {
        moveUp: contiguous && first > 0,
        moveDown: contiguous && last < parent.children.length - 1,
        // 直前の兄弟が自分の子孫なら循環するので、そこへは入れられない。
        indent: first > 0 && canIndentNode(anyId, $tree_data.data, `${bulkParentPath}/${anyId}`),
        outdent: !!grandParentForRow(parent.id),
      };
    })()
  );
  $effect.pre(() => {
    const narrow = viewportWidth > 0 && viewportWidth < NARROW_LAYOUT_WIDTH;
    if (narrow && !narrowLayoutApplied) {
      narrowLayoutApplied = true;
      if (outerCollapsedPane !== "end") {
        detailAutoCollapsed = true;
        outerCollapsedPane = "end";
      }
      if ($ganttVisible) {
        ganttAutoHidden = true;
        $ganttVisible = false;
      }
    } else if (!narrow && narrowLayoutApplied) {
      narrowLayoutApplied = false;
      // 戻すのは「こちらが引っ込めたもの」だけ。利用者が自分で開閉したものは
      // toggle 側でフラグが落ちているので触らない。
      if (detailAutoCollapsed) {
        detailAutoCollapsed = false;
        outerCollapsedPane = null;
      }
      if (ganttAutoHidden) {
        ganttAutoHidden = false;
        $ganttVisible = true;
      }
    }
  });
  let detailPaneVisible = $derived(outerCollapsedPane !== "end");
  // 詳細の「一覧をたたむ」と、分割線で一覧の側をたたむことは同じ状態（どちらから
  // 変えても、もう一方がついてくる）。
  $effect(() => {
    const want = $listCollapsed;
    untrack(() => {
      if (want && outerCollapsedPane !== "start") outerCollapsedPane = "start";
      else if (!want && outerCollapsedPane === "start") outerCollapsedPane = null;
    });
  });
  $effect(() => {
    const collapsed = outerCollapsedPane === "start";
    untrack(() => {
      if (collapsed !== $listCollapsed) listCollapsed.set(collapsed);
    });
  });
  let projectName = $derived($tree_data?.data?.data?.name || "Task Tree");
  const graphRecords = application.records;
  /**
   * 一覧の見出しのパンくず（ワークスペースのルートから、いま開いている範囲まで）。
   * 先祖を押すとその範囲へ移る。以前は見出しが名前だけで、全体へ戻るには
   * サイドメニューを開き直すか「戻る」に頼るしかなかった。
   * 多親の範囲は、最初の親をたどる。
   */
  let headingTrail = $derived.by(() => {
    const scopeId = $tree_data?.data?.id;
    const rootId = $workspaceNavigation?.rootId;
    const nodes = $graphRecords;
    if (!scopeId || !nodes?.[scopeId]) return [{ id: scopeId, name: projectName }];
    const trail = [];
    const seen = new Set();
    let id = scopeId;
    while (id && nodes[id] && !seen.has(id)) {
      seen.add(id);
      trail.unshift({ id, name: nodes[id].name || "（名前なし）" });
      if (id === rootId) break;
      id = nodes[id].parents?.[0]?.id;
    }
    return trail;
  });
  function openScope(id) {
    $selected_type = "WorkspaceProject";
    $selected_id = id;
  }
  let bulkMemoTargetLabel = $derived(getMemoFormatLabel(bulkMemoTargetFormat));
  let successfulBulkMemoItems = $derived(bulkMemoItems.filter((item) => item.status === "ok"));
  let failedBulkMemoItems = $derived(bulkMemoItems.filter((item) => item.status === "error"));
  /**
   * アーカイブ／削除ボタンを押せるか。
   *
   * 以前は `disabled={anchorIsRoot}` だけだったため、何も選択していない状態でも
   * 押せてしまい、押しても何も起きなかった（handleRemove が table_selected_id
   * 無しで素通りする）。同じツールバーの移動系ボタンは対象なしで無効化される
   * ので、無効化の基準がボタンごとにばらつき、「押せる＝実行できる」という
   * 手がかりが信用できなくなっていた。
   */
  /**
   * 元に戻す / やり直しが実際に効くか。
   *
   * graph 経路の履歴は main プロセスの `.task-manage/history/` にあり、これまで
   * レンダラーには渡っていなかったため、履歴が空でもボタンが有効なままで、
   * 押しても何も起きなかった。read / execute / history の戻り値に段数を
   * 添えるようにしたので、それを見る。
   */
  let undoAvailable = $derived($canUndoGraph);
  let redoAvailable = $derived($canRedoGraph);
  let hasRemoveTarget = $derived(isMultiSelect || Boolean($table_selected_id));
  let removeDisabled = $derived(anchorIsRoot || !hasRemoveTarget);
  // 選択中のどこかに archived が含まれているか（restore ボタン表示の判定に使う）
  let selectionHasArchived = $derived(
    (() => {
      if (!$tree_data?.data) return false;
      for (const id of $selected_ids) {
        if (isNodeEffectivelyArchived(id, $tree_data.data)) return true;
      }
      return anchorIsArchived;
    })()
  );
  let markdownConvertCount = $derived(
    countProjectMemosForFormat($tree_data?.data, "markdown", defaultMemoFormat)
  );
  let quillConvertCount = $derived(
    countProjectMemosForFormat($tree_data?.data, "quill", defaultMemoFormat)
  );
  let overflowMenuItems = $derived(
    (() => {
      const expandGroup = [
        { id: "expandAll", action: "overflowAction", title: "すべて展開" },
        { id: "collapseAll", action: "overflowAction", title: "すべて折りたたみ" },
      ];
      const memoGroup = [
        {
          id: "memoMarkdown",
          action: "overflowAction",
          title: "全メモをMarkdownへ変換",
          disabled: markdownConvertCount === 0,
        },
        {
          id: "memoQuill",
          action: "overflowAction",
          title: "全メモをQuillへ変換",
          disabled: quillConvertCount === 0,
        },
      ];
      // 列の設定はツールバーの右端のアイコンから開く（ここには入れない）。
      const viewGroup = [
        // 表示トグルは menuitemcheckbox + aria-checked で現在の状態を出す。
        // ラベルの動詞が反転するだけでは、メニューを開いた時点でどちらの状態か
        // を読み取れず、支援技術にも状態が渡らなかった。
        {
          id: "toggleGantt",
          action: "overflowAction",
          title: "ガントチャート",
          checked: $ganttVisible,
        },
        {
          id: "toggleDetail",
          action: "overflowAction",
          title: "詳細欄",
          checked: detailPaneVisible,
        },
        {
          id: "toggleArchived",
          action: "overflowAction",
          title: "アーカイブ済みを表示",
          checked: $show_archived,
        },
        {
          id: "toggleCompleted",
          action: "overflowAction",
          title: "完了・キャンセルを表示",
          checked: $show_completed,
        },
      ];
      // 移動・インデントはツールバーに常に出ているので、ここには入れない
      // （「⋯」は、ツールバーに出しきれないものだけを持つ）。
      const groups = [expandGroup, memoGroup, viewGroup];
      const out = [];
      for (const g of groups) {
        if (out.length) out.push({ type: "separator" });
        out.push(...g);
      }
      return out;
    })()
  );

  list_view.load();
  /** @type {{ value: import("@features/overview/stores/list_view").ListView, label: string, title: string }[]} */
  // 一覧のペインの見方。日ごとも一覧・マップと同じ「見方」なので、ここに並べる
  // （以前はヘッダーの「探す」「Inbox」と並ぶボタンだった）。
  /** @type {{ value: "tree" | "map" | "daily"; label: string; title: string }[]} */
  const LIST_VIEWS = [
    { value: "tree", label: "一覧", title: "一覧" },
    { value: "map", label: "マップ", title: "マップ" },
    { value: "daily", label: "日ごと", title: "日ごと（今日・これからの予定・これまでの記録）" },
  ];
  let currentListView = $derived($daily_view.open ? "daily" : $list_view);
  /** @param {"tree" | "map" | "daily"} value */
  function chooseListView(value) {
    if (value === "daily") {
      openDailyView();
      return;
    }
    closeDailyView();
    list_view.set(value);
  }
</script>

<svelte:window bind:innerWidth={viewportWidth} />

{#if $tree_data}
  <div class:Content={true}>
    <SplitPanes
      defaultRatio={[3, 2]}
      collapsePriority="both"
      collapseSize={0}
      separatorLabel="ツリーと詳細の幅を変更"
      persistenceKey="layout.project.tree-detail"
      bind:collapsedPane={outerCollapsedPane}
    >
      <Pane style={"min-width: 7.5rem;"}>
        <section class="tree-workspace" aria-label="ノード一覧">
          <header class="tree-heading">
            <nav class="HeadingTrail" aria-label="いまの範囲">
              {#each headingTrail as crumb, index (crumb.id)}
                {#if index > 0}<span class="TrailSeparator" aria-hidden="true">›</span>{/if}
                {#if index < headingTrail.length - 1}
                  <button
                    type="button"
                    class="TrailLink"
                    title={`${crumb.name} を開く`}
                    onclick={() => openScope(crumb.id)}>{crumb.name}</button
                  >
                {:else}
                  <strong class="TrailCurrent" aria-current="page">{crumb.name}</strong>
                {/if}
              {/each}
            </nav>
            {#if $list_view === "map" && !$daily_view.open}
              <HelpMark label="マップの操作" section="map" />
            {/if}
            <!-- 一覧（ツリー）・俯瞰マップ・日ごと。範囲（パンくず）はどれも同じ。 -->
            <div class="ViewSwitch" role="radiogroup" aria-label="一覧の出し方">
              {#each LIST_VIEWS as option (option.value)}
                <button
                  type="button"
                  role="radio"
                  class="ViewOption"
                  aria-checked={currentListView === option.value ? "true" : "false"}
                  title={option.title}
                  onclick={() => chooseListView(option.value)}>{option.label}</button
                >
              {/each}
            </div>
          </header>
          {#if $search_view.open}
            <SearchPalette />
          {/if}
          {#if $daily_view.open}
            <DailyView />
          {:else if $list_view === "map"}
            <OverviewMap />
          {/if}
          <!-- 探しているあいだ・日ごとの一覧のあいだもツリーは残しておく（閉じたら選択と
               スクロールのまま戻る）。 -->
          <div class="ListBody" class:ListBodyHidden={$daily_view.open || $list_view === "map"}>
            <div class="TaskListToolbar">
              <!-- Keep filter search on a separate row at narrow widths. -->
              <div class="TbRow TbButtonsRow" class:TbButtonsRowCompact={isCompact}>
                <!-- Primary actions: add / add-child / delete (+ restore when
                   the selection contains archived rows). Everything else
                   lives in the overflow ("⋯") menu so the toolbar stays
                   readable at any width. -->
                <div class="TbGroup">
                  <IconButton
                    tooltipContent={anchorIsArchived
                      ? "アーカイブ済みノードには追加できません"
                      : "ノード追加 (Enter)"}
                    ariaLabel="ノード追加"
                    disabled={anchorIsArchived}
                    variant="text"
                    activeColor={"var(--theme-color-Primary-text)"}
                    normalColor={"var(--theme-color-Sub-main)"}
                    onclick={(e) => handleAdd(e, "insert_after")}
                  >
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"
                      ><path
                        d="M12 5V19M5 12H19"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      ></path></svg
                    >
                  </IconButton>
                  <IconButton
                    tooltipContent={anchorIsArchived
                      ? "アーカイブ済みノードには追加できません"
                      : "子ノード追加 (Ctrl+Enter)"}
                    ariaLabel="子ノード追加"
                    disabled={anchorIsArchived}
                    variant="text"
                    activeColor={"var(--theme-color-Primary-text)"}
                    normalColor={"var(--theme-color-Sub-main)"}
                    onclick={(e) => handleAdd(e, "append")}
                  >
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path
                        d="M5 4V12C5 13.1 5.9 14 7 14H14"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                      />
                      <path
                        d="M11 11L14 14L11 17"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                      <path
                        d="M18 14V18M16 16H20"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                      />
                    </svg>
                  </IconButton>
                </div>
                <span class="TbSep" aria-hidden="true"></span>

                <!-- Destructive actions live in their own group: archive / delete
                   (and restore) must never sit flush against "add". -->
                <div class="TbGroup">
                  <IconButton
                    tooltipContent={!hasRemoveTarget
                      ? "アーカイブするノードを選択してください"
                      : anchorIsRoot
                        ? protectedReason || "このノードはアーカイブできません"
                        : `${removeLabel} (Delete)`}
                    ariaLabel={removeLabel}
                    variant="text"
                    disabled={removeDisabled}
                    activeColor={anchorIsArchived
                      ? "var(--theme-color-Error-text)"
                      : "var(--theme-color-Warning-text)"}
                    normalColor={anchorIsArchived
                      ? "var(--theme-color-Error-text)"
                      : "var(--theme-color-Warning-text)"}
                    onclick={(e) => handleRemove(e, anchorIsArchived ? "permanent" : "archive")}
                  >
                    <!-- 行メニューと同じ形: アーカイブは箱、完全に削除はごみ箱（決まり H）。 -->
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path
                        d={anchorIsArchived ? MENU_ICON.trash.path : MENU_ICON.archive.path}
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </IconButton>
                  {#if selectionHasArchived}
                    <IconButton
                      tooltipContent={isMultiSelect ? "選択中のアーカイブ済みノードを復元" : "復元"}
                      ariaLabel="復元"
                      variant="text"
                      activeColor={"var(--theme-color-Primary-text)"}
                      normalColor={"var(--theme-color-Primary-main)"}
                      onclick={handleRestore}
                    >
                      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <path
                          d={MENU_ICON.restore.path}
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </IconButton>
                  {/if}
                </div>
                <span class="TbSep" aria-hidden="true"></span>

                <!-- Moving tasks is a primary editing action in both density modes.
                   Compact keeps these icon buttons visible instead of requiring
                   the overflow menu for every reorder. At very narrow widths CSS
                   leaves up/down visible and lets indent/outdent remain available
                   from the overflow menu. -->
                <div class="TbGroup" class:TbCompactTreeActions={isCompact}>
                  <IconButton
                    tooltipContent={isMultiSelect
                      ? canMultiSiblingMove
                        ? `${selectionSize}件 上に移動`
                        : "同じ親の連続した兄弟のみ移動できます"
                      : protectedReason || "上に移動 (Alt+↑)"}
                    ariaLabel={isMultiSelect ? `${selectionSize}件 上に移動` : "上に移動"}
                    variant="text"
                    normalColor={"var(--theme-color-Sub-main)"}
                    activeColor={"var(--theme-color-Primary-text)"}
                    disabled={!selectionTreeCapabilities.moveUp}
                    onclick={handleMoveUp}
                  >
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path
                        d="M12 19V5M5 12L12 5L19 12"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </IconButton>
                  <IconButton
                    tooltipContent={isMultiSelect
                      ? canMultiSiblingMove
                        ? `${selectionSize}件 下に移動`
                        : "同じ親の連続した兄弟のみ移動できます"
                      : protectedReason || "下に移動 (Alt+↓)"}
                    ariaLabel={isMultiSelect ? `${selectionSize}件 下に移動` : "下に移動"}
                    variant="text"
                    normalColor={"var(--theme-color-Sub-main)"}
                    activeColor={"var(--theme-color-Primary-text)"}
                    disabled={!selectionTreeCapabilities.moveDown}
                    onclick={handleMoveDown}
                  >
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path
                        d="M12 5V19M5 12L12 19L19 12"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </IconButton>
                  <IconButton
                    tooltipContent={isMultiSelect
                      ? canMultiTreeOp && canMultiOutdent
                        ? `${selectionSize}件 アウトデント`
                        : canMultiTreeOp
                          ? "これ以上アウトデントできません"
                          : "同じ親の兄弟のみアウトデントできます"
                      : protectedReason || "アウトデント (Shift+Tab)"}
                    ariaLabel={isMultiSelect ? `${selectionSize}件 アウトデント` : "アウトデント"}
                    variant="text"
                    normalColor={"var(--theme-color-Sub-main)"}
                    activeColor={"var(--theme-color-Primary-text)"}
                    disabled={!selectionTreeCapabilities.outdent}
                    onclick={handleOutdent}
                  >
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path
                        d="M21 4H10M21 12H10M21 20H10M7 8L3 12L7 16"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </IconButton>
                  <IconButton
                    tooltipContent={isMultiSelect
                      ? canMultiTreeOp
                        ? `${selectionSize}件 インデント`
                        : "同じ親の兄弟のみインデントできます"
                      : protectedReason || "インデント (Tab)"}
                    ariaLabel={isMultiSelect ? `${selectionSize}件 インデント` : "インデント"}
                    variant="text"
                    normalColor={"var(--theme-color-Sub-main)"}
                    activeColor={"var(--theme-color-Primary-text)"}
                    disabled={!selectionTreeCapabilities.indent}
                    onclick={handleIndent}
                  >
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path
                        d="M3 4H14M3 12H14M3 20H14M17 8L21 12L17 16"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </IconButton>
                </div>
                <span class="TbSep" aria-hidden="true"></span>

                {#if !isCompact}
                  <!-- Expand / Collapse -->
                  <div class="TbGroup">
                    <IconButton
                      tooltipContent="すべて展開"
                      ariaLabel="すべて展開"
                      variant="text"
                      normalColor={"var(--theme-color-Sub-main)"}
                      activeColor={"var(--theme-color-Primary-text)"}
                      onclick={handleExpandAll}
                    >
                      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <path
                          d="M8 10L12 6L16 10M8 14L12 18L16 14"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </IconButton>
                    <IconButton
                      tooltipContent="すべて折りたたみ"
                      ariaLabel="すべて折りたたみ"
                      variant="text"
                      normalColor={"var(--theme-color-Sub-main)"}
                      activeColor={"var(--theme-color-Primary-text)"}
                      onclick={handleCollapseAll}
                    >
                      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <path
                          d="M8 6L12 10L16 6M8 18L12 14L16 18"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </IconButton>
                  </div>
                  <span class="TbSep" aria-hidden="true"></span>
                {/if}

                <!-- Edit history: Undo / Redo. Kept visible because Ctrl+Z/Y
                 also relies on these being the canonical "edit" affordance. -->
                <div class="TbGroup">
                  <IconButton
                    tooltipContent={undoAvailable
                      ? "元に戻す (Ctrl+Z)"
                      : "元に戻せる操作がありません"}
                    ariaLabel="元に戻す"
                    variant="text"
                    normalColor={"var(--theme-color-Sub-main)"}
                    activeColor={"var(--theme-color-Primary-text)"}
                    disabled={!undoAvailable}
                    onclick={() => application.history("undo")}
                  >
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path
                        d="M3 7L7 3M3 7L7 11M3 7H15C18.3 7 21 9.7 21 13C21 16.3 18.3 19 15 19H9"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </IconButton>
                  <IconButton
                    tooltipContent={redoAvailable
                      ? "やり直し (Ctrl+Y)"
                      : "やり直せる操作がありません"}
                    ariaLabel="やり直し"
                    variant="text"
                    normalColor={"var(--theme-color-Sub-main)"}
                    activeColor={"var(--theme-color-Primary-text)"}
                    disabled={!redoAvailable}
                    onclick={() => application.history("redo")}
                  >
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path
                        d="M21 7L17 3M21 7L17 11M21 7H9C5.7 7 3 9.7 3 13C3 16.3 5.7 19 9 19H15"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </IconButton>
                </div>
                <span class="TbSep" aria-hidden="true"></span>
                <div class="TbGroup">
                  <IconButton
                    tooltipContent="選んだ行へ"
                    ariaLabel="選んだ行へ"
                    variant="text"
                    normalColor={"var(--theme-color-Sub-main)"}
                    activeColor={"var(--theme-color-Primary-text)"}
                    disabled={!$table_selected_id}
                    onclick={() => reveal_selected_request.update((n) => n + 1)}
                  >
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <circle cx="12" cy="12" r="6" stroke="currentColor" stroke-width="2" />
                      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
                      <path
                        d="M12 2v4M12 18v4M2 12h4M18 12h4"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                      />
                    </svg>
                  </IconButton>
                </div>
                <span class="TbSep" aria-hidden="true"></span>

                {#if !isCompact}
                  <!-- Bulk memo format conversion -->
                  <div class="TbGroup">
                    <IconButton
                      tooltipContent="全メモをMarkdownへ変換"
                      ariaLabel="全メモをMarkdownへ変換"
                      variant="text"
                      normalColor={"var(--theme-color-Sub-main)"}
                      activeColor={"var(--theme-color-Primary-text)"}
                      disabled={markdownConvertCount === 0}
                      onclick={() => requestBulkMemoFormat("markdown")}
                    >
                      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <path
                          d="M4 17V7L8 13L12 7V17M17 7V15M14 12L17 15L20 12"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </IconButton>
                    <IconButton
                      tooltipContent="全メモをQuillへ変換"
                      ariaLabel="全メモをQuillへ変換"
                      variant="text"
                      normalColor={"var(--theme-color-Sub-main)"}
                      activeColor={"var(--theme-color-Primary-text)"}
                      disabled={quillConvertCount === 0}
                      onclick={() => requestBulkMemoFormat("quill")}
                    >
                      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <path
                          d="M12 4C7.6 4 4 7.2 4 11.5S7.6 19 12 19H16M12 8C9.8 8 8 9.6 8 11.5S9.8 15 12 15H14.5L17.5 19"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </IconButton>
                  </div>
                  <!-- メモの一括変換（データを書き換える操作）と、この先の
                     表示切替（見せ方を変えるだけの操作）の境目。ここだけ
                     区切り線が抜けていて、性質のまったく違う 2 群が地続きに
                     見えていた。 -->
                  <span class="TbSep" aria-hidden="true"></span>
                {/if}

                {#if !isCompact}
                  <!-- View toggles: Gantt / detail pane / archived rows -->
                  <div class="TbGroup">
                    <IconButton
                      tooltipContent={$ganttVisible
                        ? "ガントチャートを閉じる"
                        : "ガントチャートを表示"}
                      ariaLabel="ガントチャートの表示切替"
                      ariaPressed={$ganttVisible ? "true" : "false"}
                      variant="text"
                      normalColor={$ganttVisible
                        ? "var(--theme-color-Primary-main)"
                        : "var(--theme-color-Sub-main)"}
                      activeColor={"var(--theme-color-Primary-text)"}
                      onclick={toggleGanttPane}
                    >
                      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <rect x="3" y="4" width="4" height="3" rx="0.5" fill="currentColor" />
                        <rect x="3" y="10.5" width="7" height="3" rx="0.5" fill="currentColor" />
                        <rect x="3" y="17" width="5" height="3" rx="0.5" fill="currentColor" />
                      </svg>
                    </IconButton>
                    <IconButton
                      tooltipContent={detailPaneVisible ? "詳細欄を隠す" : "詳細欄を表示"}
                      ariaLabel={detailPaneVisible ? "詳細欄を隠す" : "詳細欄を表示"}
                      ariaPressed={detailPaneVisible ? "true" : "false"}
                      variant="text"
                      normalColor={detailPaneVisible
                        ? "var(--theme-color-Primary-main)"
                        : "var(--theme-color-Sub-main)"}
                      activeColor={"var(--theme-color-Primary-text)"}
                      onclick={toggleDetailPane}
                    >
                      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <rect
                          x="3"
                          y="4"
                          width="18"
                          height="16"
                          rx="2"
                          stroke="currentColor"
                          stroke-width="2"
                        />
                        <path d="M15 4V20" stroke="currentColor" stroke-width="2" />
                      </svg>
                    </IconButton>
                    <IconButton
                      tooltipContent={$show_archived
                        ? "アーカイブ済みノードを隠す"
                        : "アーカイブ済みノードを表示"}
                      ariaLabel="アーカイブ表示の切替"
                      ariaPressed={$show_archived ? "true" : "false"}
                      variant="text"
                      normalColor={$show_archived
                        ? "var(--theme-color-Primary-main)"
                        : "var(--theme-color-Sub-main)"}
                      activeColor={"var(--theme-color-Primary-text)"}
                      onclick={() => show_archived.set(!$show_archived)}
                    >
                      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <path
                          d="M3 7h18v3H3V7zM5 10v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9M10 14h4"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </IconButton>
                    <IconButton
                      tooltipContent={$show_completed
                        ? "完了・キャンセルしたノードを隠す"
                        : "完了・キャンセルしたノードを表示"}
                      ariaLabel="完了表示の切替"
                      ariaPressed={$show_completed ? "true" : "false"}
                      variant="text"
                      normalColor={$show_completed
                        ? "var(--theme-color-Primary-main)"
                        : "var(--theme-color-Sub-main)"}
                      activeColor={"var(--theme-color-Primary-text)"}
                      onclick={() => show_completed.set(!$show_completed)}
                    >
                      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" />
                        <path
                          d="M8 12.5l2.5 2.5L16 9.5"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </IconButton>
                  </div>
                {:else}
                  <!-- Overflow menu (compact only): expand/collapse,
                   memo format conversion, and view toggles. The wrapping
                   span carries data-task-menu-trigger so TaskMenu's
                   outside-click handler doesn't fight the toggle click. -->
                  <span class="TbGroup" data-task-menu-trigger="overflow">
                    <IconButton
                      tooltipContent="表示と操作"
                      ariaLabel="表示と操作"
                      variant="text"
                      normalColor={"var(--theme-color-Sub-main)"}
                      activeColor={"var(--theme-color-Primary-text)"}
                      onclick={openOverflowMenu}
                    >
                      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <circle cx="5" cy="12" r="1.6" fill="currentColor" />
                        <circle cx="12" cy="12" r="1.6" fill="currentColor" />
                        <circle cx="19" cy="12" r="1.6" fill="currentColor" />
                      </svg>
                    </IconButton>
                  </span>
                {/if}
                <!-- 列の設定は表の見た目の設定なので、ノードの操作から離して右端に置く。
                     以前は列見出しの右端にあり、最後の列の見出しと重なって見えた。 -->
                <span class="TbGroup TbEnd">
                  <IconButton
                    tooltipContent="列の設定"
                    ariaLabel="列の設定"
                    variant="text"
                    normalColor={"var(--theme-color-Sub-main)"}
                    activeColor={"var(--theme-color-Primary-text)"}
                    onclick={(e) =>
                      treeComponent?.openColumns({
                        rect: e.currentTarget.getBoundingClientRect(),
                        element: e.currentTarget,
                      })}
                  >
                    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <rect
                        x="3"
                        y="4"
                        width="18"
                        height="16"
                        rx="2"
                        stroke="currentColor"
                        stroke-width="2"
                      />
                      <path d="M9 4v16M15 4v16" stroke="currentColor" stroke-width="2" />
                    </svg>
                  </IconButton>
                </span>
              </div>
              <!-- Filter row: SearchBox stretches to the full toolbar width. -->
              <div class="TbRow TbSearchRow">
                <SearchBox />
              </div>
            </div>
            <ActiveFilterBar />
            <div class="TreeAndGantt">
              {#if $ganttVisible}
                <SplitPanes
                  defaultRatio={[3, 2]}
                  collapsePriority="end"
                  collapseSize={0}
                  separatorLabel="ツリーとガントチャートの幅を変更"
                  persistenceKey="layout.project.tree-gantt"
                >
                  <Pane style={"height: 100%; min-width: 4.5rem;"}>
                    <div class="TreeTable">
                      <TreeTable bind:this={treeComponent} />
                    </div>
                  </Pane>
                  <Pane style={"height: 100%; min-width: 120px;"}>
                    <GanttPanel />
                  </Pane>
                </SplitPanes>
              {:else}
                <div class="TreeTable">
                  <TreeTable bind:this={treeComponent} />
                </div>
              {/if}
            </div>
          </div>
        </section>
      </Pane>
      <Pane style={"min-width: 7.5rem;"}>
        {#if detailPaneVisible}
          <TaskDetail />
        {/if}
      </Pane>
    </SplitPanes>
  </div>
  <Dialog
    show={show_confirm}
    toggle={toggle_confirm}
    header={confirmDialogHeader}
    content={confirmDialogContent}
    ok={confirmDialogOk}
    danger={confirmDialogDanger}
    caution={true}
    callback={callback_confirm}
  />
  <ArchiveScopeDialog
    target={archive_scope_target}
    oncancel={() => (archive_scope_target = null)}
    onedge={() => {
      const target = archive_scope_target;
      archive_scope_target = null;
      selectNeighborOf([], target.path);
      void application.archiveEdgeWithNotice(target.id, target.path);
    }}
    onnode={() => {
      const target = archive_scope_target;
      archive_scope_target = null;
      selectNeighborOf([target.id], target.path);
      void application.archiveWithNotice([target.id]);
    }}
  />
  <Dialog
    show={show_alert}
    toggle={toggle_alert}
    header="操作できません"
    content={alert_content}
    ok={false}
    cancel={"閉じる"}
  />
  <TaskMenu
    menuItems={overflowMenuItems}
    position={overflowMenuPosition}
    show={showOverflowMenu}
    onclose={closeOverflowMenu}
    onaction={handleOverflowAction}
  />
  <Modal
    show={show_memo_format_confirm}
    toggle={closeBulkMemoFormatConfirm}
    width="33rem"
    height="auto"
    label="メモ形式の一括変換"
  >
    <div class="bulk-convert-container">
      <div class="bulk-convert-header">メモを{bulkMemoTargetLabel}へ変換</div>

      <div class="bulk-convert-body">
        {#if bulkMemoPhase === "ready" || bulkMemoPhase === "running"}
          <p class="bulk-section-label">変換対象（{bulkMemoItems.length}件）</p>
          <ul class="bulk-list">
            {#each bulkMemoItems as item (item.id)}
              <li class="bulk-item">
                <span class="bulk-item-title">{item.taskName}</span>
                <span class="bulk-item-format">
                  {getMemoFormatLabel(item.fromFormat)} → {getMemoFormatLabel(item.toFormat)}
                </span>
              </li>
            {/each}
          </ul>

          <p class="bulk-warn-note">
            Markdown と Quill
            の変換では、装飾や埋め込みなど一部の情報が損なわれる可能性があります。この操作は元に戻す
            / やり直しで取り消しできます。
          </p>
          {#if bulkMemoPhase === "running"}
            <p class="bulk-note">変換中...</p>
          {/if}
        {:else if bulkMemoPhase === "done"}
          {#if successfulBulkMemoItems.length > 0}
            <p class="bulk-section-label">変換済み（{successfulBulkMemoItems.length}件）</p>
            <ul class="bulk-result-list">
              {#each successfulBulkMemoItems as item (item.id)}
                <li class="bulk-result-ok">
                  {item.taskName} ({getMemoFormatLabel(item.fromFormat)}
                  → {getMemoFormatLabel(item.toFormat)})
                </li>
              {/each}
            </ul>
          {/if}

          {#if failedBulkMemoItems.length > 0}
            <p class="bulk-section-label bulk-error-label">
              失敗（{failedBulkMemoItems.length}件）
            </p>
            <ul class="bulk-result-list">
              {#each failedBulkMemoItems as item (item.id)}
                <li class="bulk-result-err">
                  {item.taskName}: {item.error}
                </li>
              {/each}
            </ul>
          {/if}

          {#if failedBulkMemoItems.length === 0}
            <p class="bulk-success-note">変換が完了しました。</p>
          {/if}
        {/if}
      </div>

      <div class="bulk-convert-footer ui-dialog-actions">
        <button type="button" class="ui-action" onclick={closeBulkMemoFormatConfirm}>
          {bulkMemoPhase === "done" ? "閉じる" : "キャンセル"}
        </button>
        {#if bulkMemoPhase === "ready"}
          <button
            type="button"
            class="ui-action primary"
            disabled={bulkMemoItems.length === 0}
            onclick={applyBulkMemoFormat}>変換</button
          >
        {/if}
      </div>
    </div>
  </Modal>
{:else}
  <Loading variant="h1" />
{/if}

<style>
  /* 一覧は浮いたカードにせず、全面に置く（区切りは分割線）。docs/design.md */
  .tree-workspace {
    display: flex;
    flex-direction: column;
    height: 100%;
    width: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: var(--canvas-default);
  }
  /* テーマカラーの濃い帯はウィンドウ上端のヘッダーだけに任せる。ここにも
     同じ色を敷くと帯が二本並んで境目が読めなくなるので、カード内の見出しは
     下地に近いグレーで面を分ける。 */
  .tree-heading {
    background: var(--canvas-default);
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    gap: var(--sp2);
    padding: var(--sp2) var(--sp3);
    border-bottom: 1px solid var(--border-muted);
    color: var(--fg-default);
  }
  .ViewSwitch {
    display: inline-flex;
    flex: none;
    margin-left: auto;
    padding: 2px;
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
  }
  .ViewOption {
    min-height: calc(var(--tap-min) - 6px);
    padding: 0 var(--sp2);
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: var(--font-label-sm);
    white-space: nowrap;
    cursor: pointer;
  }
  .ViewOption[aria-checked="true"] {
    background-color: var(--hover-bg);
    color: var(--fg-default);
    font-weight: 600;
  }
  .ViewOption:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .HeadingTrail {
    display: flex;
    align-items: center;
    gap: var(--sp1);
    min-width: 0;
    overflow: hidden;
  }
  .TrailSeparator {
    flex-shrink: 0;
    color: var(--fg-muted);
  }
  .TrailLink {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 0 var(--sp1);
    margin: 0 calc(-1 * var(--sp1));
    border: none;
    border-radius: var(--shape-xs);
    background-color: transparent;
    color: var(--fg-muted);
    font: inherit;
    cursor: pointer;
  }
  .TrailLink:hover {
    background-color: var(--hover-bg);
    color: var(--fg-default);
    text-decoration: underline;
  }
  .TrailLink:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 0;
  }
  .TrailCurrent {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 一覧と詳細は全面に並べ、分割線で区切る（浮いたカードの余白をやめた）。 */
  div.Content {
    display: flex;
    flex: 1;
    flex-direction: row;
    box-sizing: border-box;
    height: 100%;
    background-color: var(--canvas-default);
    margin: 0;
    padding: 0;
    overflow: auto;
  }
  .TbGroup {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: var(--sp2);
    margin: 0;
    box-sizing: border-box;
    flex: 0 0 auto;
  }
  .TbGroup :global(button) {
    width: 1.6875rem;
    height: 1.6875rem;
    margin: 0;
  }
  .TaskListToolbar {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--sp1);
    width: 100%;
    min-width: 0;
    padding: var(--sp1) var(--sp2);
    box-sizing: border-box;
    border-bottom: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 12%, transparent);
    flex-shrink: 0;
  }
  .TbRow {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: var(--sp2);
    width: 100%;
    min-width: 0;
    /* ツールバーの行ははみ出しを切るので、外側に描く選択の枠が欠ける。内側に描く。 */
    --focus-ring-offset: -2px;
  }
  .TbButtonsRow {
    flex-wrap: wrap;
  }
  .TbEnd {
    margin-left: auto;
  }
  /* Scroll the toolbar at narrow widths without shifting the detail pane. */
  .TbButtonsRowCompact {
    flex-wrap: nowrap;
    overflow: auto hidden;
    scrollbar-width: thin;
  }
  .TbButtonsRowCompact::-webkit-scrollbar {
    height: 4px;
  }
  .TbButtonsRowCompact::-webkit-scrollbar-thumb {
    background: color-mix(in srgb, var(--theme-color-Sub-main) 35%, transparent);
    border-radius: 2px;
  }
  .TbButtonsRowCompact::-webkit-scrollbar-track {
    background: transparent;
  }
  .TbSearchRow {
    /* SearchBox sits alone on the second row; let it use its natural
       1.5rem height (defined in SearchBox.svelte). This adds the row
       height that brings the toolbar in line with the memo tab strip
       on the TaskDetail side. */
    min-height: 1.5rem;
  }
  .TbSearchRow :global(> *) {
    flex: 1 1 auto;
    min-width: 0;
  }
  /* 幅があるときは、操作と絞り込みを 1 段にまとめる（帯を減らして一覧を広く）。
     並びは 操作 → 絞り込み → 列の設定。docs/design.md */
  @container list-body (min-width: 44rem) {
    .TaskListToolbar {
      flex-direction: row;
      align-items: center;
      gap: var(--sp2);
    }
    .TbButtonsRow {
      display: contents;
    }
    .TbSearchRow {
      order: 1;
      flex: 1 1 14rem;
      width: auto;
    }
    .TbEnd {
      order: 2;
      margin-left: 0;
    }
  }
  .TbSep {
    display: inline-block;
    width: 1px;
    height: 1.125rem;
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 30%, transparent);
    flex: 0 0 auto;
    align-self: center;
  }
  .ListBody {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    container: list-body / inline-size;
  }
  .ListBodyHidden {
    display: none;
  }
  .TreeAndGantt {
    flex: 1 1 auto;
    width: 100%;
    min-height: 0;
    overflow: hidden;
  }
  .TreeAndGantt :global(.SplitPaneRoot),
  .TreeAndGantt :global(.Pane) {
    min-height: 0;
  }
  .TreeAndGantt :global(.Pane) {
    align-items: stretch;
    justify-content: stretch;
    overflow: hidden;
  }
  .TreeTable {
    height: 100%;
    width: 100%;
    min-height: 0;
    box-sizing: border-box;
    flex: 1;
  }
  :global(::-webkit-scrollbar) {
    width: 0.5625rem;
    height: 0.5625rem;
  }
  :global(::-webkit-scrollbar-track) {
    border-radius: var(--shape-sm);
    background: color-mix(in srgb, var(--fg-subtle) 50%, transparent);
  }
  :global(::-webkit-scrollbar-thumb) {
    border-radius: var(--shape-sm);
    background: color-mix(in srgb, var(--fg-subtle) 50%, transparent);
  }
  .bulk-convert-container {
    display: flex;
    flex-direction: column;
    width: 100%;
    background-color: var(--theme-color-Main-light);
    border-radius: var(--shape-sm);
    overflow: hidden;
  }

  .bulk-convert-header {
    padding: var(--sp3) var(--modal-close-space) var(--sp3) var(--sp4);
    font-weight: bold;
    font-size: 1.05rem;
    color: var(--theme-color-Sub-main);
    background-color: var(--theme-color-Main-main);
    border-bottom: 1px solid var(--theme-color-Sub-dark);
  }

  .bulk-convert-body {
    display: flex;
    flex-direction: column;
    gap: var(--sp2);
    padding: var(--sp4);
    max-height: 60vh;
    overflow-y: auto;
  }

  .bulk-section-label {
    font-size: var(--font-body-md);
    font-weight: bold;
    color: var(--theme-color-Sub-main);
    margin: var(--sp2) 0 var(--sp1);
    opacity: 0.75;
  }

  .bulk-list,
  .bulk-result-list {
    display: flex;
    flex-direction: column;
    gap: var(--sp1);
    list-style: none;
    padding: 0;
    margin: 0;
  }

  .bulk-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp3);
    padding: var(--sp2) var(--sp3);
    border-radius: var(--shape-xs);
    background-color: var(--theme-color-Main-main);
  }

  .bulk-item-title {
    min-width: 0;
    color: var(--theme-color-Sub-main);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .bulk-item-format,
  .bulk-note,
  .bulk-warn-note {
    color: var(--theme-color-Sub-dark);
    font-size: var(--font-body-sm);
  }

  .bulk-result-ok {
    color: var(--theme-color-Success-main);
  }

  .bulk-result-err,
  .bulk-error-label {
    color: var(--theme-color-Error-main);
  }

  .bulk-success-note {
    color: var(--theme-color-Success-main);
  }

  .bulk-convert-footer {
    padding: var(--sp3) var(--sp4);
    border-top: 1px solid var(--theme-color-Sub-dark);
    background-color: var(--theme-color-Main-main);
  }
</style>
