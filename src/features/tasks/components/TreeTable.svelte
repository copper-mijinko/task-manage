<script>
  import { getContext } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  const application = getContext(TREEGRID_APPLICATION);
  const closed_row_paths = application.closed;
  const tree_data = application.tree;
  const filtered_data = application.filtered;
  const hidden_settled_count = application.hiddenSettledCount;
  const shown_settled_count = application.shownSettledCount;
  const pinned_ids = application.pinnedIds;
  const filter_states = application.filter_states;

  import { onDestroy, onMount, tick, untrack } from "svelte";
  import TreeTableHeader from "@features/tasks/components/TreeTableHeader.svelte";
  import TreeTableRow from "@features/tasks/components/TreeTableRow.svelte";
  import BulkActionBar from "@features/tasks/components/BulkActionBar.svelte";
  import MoveNodeDialog from "@features/tasks/components/MoveNodeDialog.svelte";
  import BulkPlaceDialog from "@features/tasks/components/BulkPlaceDialog.svelte";
  import { tag_index } from "@features/memos/stores/tags";
  import ArchiveScopeDialog from "@features/tasks/components/ArchiveScopeDialog.svelte";
  import Modal from "@lib/primitives/Modal.svelte";
  import Dialog from "@lib/primitives/Dialog.svelte";
  import {
    table_selected_id,
    theme,
    column_settings,
    active_row_path,
    ganttScrollTop,
    ui_density,
  } from "@stores";
  import { DEFAULT_COLUMN_SETTINGS } from "@features/tasks/stores/column_settings";
  import { readColumnWidths, saveColumnWidths } from "@features/tasks/stores/column_layout";
  import { fitColumnWidths } from "@features/tasks/utils/column_fit";
  import { buildPathGuides } from "@features/tasks/utils/path_guide";
  import {
    buildRenderItems,
    nearestIndices,
    scrollTopToReveal,
    visibleRowRange,
  } from "@features/tasks/utils/virtual_rows";
  import {
    PAGE_SEARCH_PIN_LIMIT,
    pageSearchCountIsPartial,
    pageSearchQuery,
  } from "@features/search/stores/search";
  import {
    flattenVisibleTree,
    buildInheritedDueDateMap,
    buildLineNumberMap,
    buildNodePathMap,
    buildStickyStack,
    buildStickyTrail,
    getNode,
    getParent,
    getNodeByPath,
    parentPathOf,
    areAllSiblings,
    isContiguousSiblingBlock,
    isNodeEffectivelyArchived,
    getTopLevelSelection,
  } from "@features/tasks/utils/tree_control";
  import {
    clearSelection,
    selectOnly,
    toggleSelection,
    selectRange,
    selectAll,
    pruneSelection,
    bulk_selection_active,
    selected_ids,
    selection_anchor_id,
    show_archived,
    show_completed,
    reveal_selected_request,
  } from "@stores/ui";
  import { navigation_history } from "@stores/navigation_history";
  import { filter } from "@features/search/stores/search";
  import { tree_ancestors, tree_stack_limit } from "@stores/preferences";
  import { bodies_slow, bodies_status } from "@features/workspace/stores/graph";
  import {
    hasSelectedDocumentText,
    hasSelectedMemoText,
    isTextEditingTarget,
  } from "@lib/utils/hotkey_priority";

  let table_root = $state(); // Bind
  let headerComponent = $state();
  /** ツールバーの右端の「列の設定」から開かれる。 */
  export function openColumns(anchor) {
    headerComponent?.openPanel(anchor);
  }
  async function handleColumnWidth() {
    await tick();
    if (!table_root) return;
    unsetResizerEvents(resizers, handlers ?? []);
    resizers.forEach((r) => r.parentNode?.removeChild(r));
    const result = createResizers(visibleHeaders, [], true, resize_observer);
    resizers = result[0];
    resize_observer = result[3];
    handlers = setResizersEvents(resizers, result[1]);
  }

  // Resize
  let resizers = [],
    handlers,
    resize_observer;

  // 初回レイアウトの配分。Tree/Name が主役なので大きく取り、属性列は
  // 中身が読める幅にとどめる（保存済みの幅があればそちらが優先）。
  const BUILT_IN_HEADERS = [
    { name: "name", default_ratio: 16 },
    { name: "status", default_ratio: 3 },
    { name: "start date", default_ratio: 2.5 },
    { name: "due date", default_ratio: 2.5 },
    { name: "attachments", default_ratio: 1.2 },
    { name: "created", default_ratio: 2.5 },
    { name: "tags", default_ratio: 2 },
  ];

  /**
   * ノードごとの「置かれている場所」。同じノードが複数の親の下に出るのが
   * 普通なので、行だけを見ても別ノードなのか同じノードなのか分からない。
   * 行に共有の印を出すために、折り畳みや絞り込みとは関係ない**全体の木**から
   * 数える（畳んである側の出現も 1 か所として数えたい）。
   */
  function buildOccurrenceIndex(root) {
    const index = new Map();
    if (!root) return index;
    const stack = [root];
    const seenEdges = new Set();
    while (stack.length) {
      const node = stack.pop();
      for (const child of node.children ?? []) {
        const edge = `${node.id}>${child.id}`;
        if (seenEdges.has(edge)) continue;
        seenEdges.add(edge);
        const places = index.get(child.id) ?? [];
        places.push(node.data?.name ?? "");
        index.set(child.id, places);
        if (!child.cycleReference) stack.push(child);
      }
    }
    return index;
  }
  let scrollTop = $state(0);

  // Compute visible headers from tree_data.headers filtered/ordered by column_settings
  function mergeBuiltInHeaders(treeHeaders = []) {
    const byName = new Map(BUILT_IN_HEADERS.map((header) => [header.name, header]));
    for (const header of treeHeaders ?? []) {
      byName.set(header.name, header);
    }
    return Array.from(byName.values());
  }

  function computeVisibleHeaders(treeHeaders, settings) {
    const availableHeaders = mergeBuiltInHeaders(treeHeaders);
    if (!settings) return availableHeaders;

    const result = [];
    for (const setting of settings) {
      if (setting.id === "name" || setting.visible) {
        const header = availableHeaders.find((h) => h.name === setting.id);
        if (header) result.push(header);
      }
    }

    // Include any headers not covered by settings. Built-in columns that ship
    // hidden by default (tags) are excluded: a settings list saved before that
    // column existed means "the user never chose it", not "show it".
    const settingIds = new Set(settings.map((s) => s.id));
    const defaultHidden = new Set(
      DEFAULT_COLUMN_SETTINGS.filter((column) => !column.visible).map((column) => column.id)
    );
    for (const header of availableHeaders) {
      if (settingIds.has(header.name) || defaultHidden.has(header.name)) continue;
      result.push(header);
    }

    return result;
  }

  // ---- 見えている行だけを描く（仮想スクロール） ----
  //
  // 全行を DOM にすると、ノードが数千あるワークスペースでは起動のたびに
  // 全行を作ってレイアウトし、変更のたびに全行を更新することになる。
  // 行の高さは `--tree-row-height` で固定なので、スクロール位置から描く範囲を
  // 割り算で出し、残りは同じ高さの空白で置き換える。
  const OVERSCAN_ROWS = 8;
  /** レイアウトが測れないとき（jsdom、畳まれたペイン）に全部描く上限。 */
  const FALLBACK_ALL_ROWS = 200;
  const FALLBACK_WINDOW_ROWS = 60;

  let rowHeightProbe = $state();
  let rowsTopMarker = $state();
  /**
   * 1 行の高さ（px）。`--tree-row-height` は rem で書かれているので、
   * 変数の値を parseFloat しても px にはならない。実際に描いた要素で測る。
   */
  let rowHeightPx = $state(0);
  /** スクロール内容の先頭から最初の行までの距離（見出しの高さ）。 */
  let rowsOffset = $state(0);
  let viewportHeight = $state(0);

  function measureVirtualLayout() {
    if (!table_root) return;
    rowHeightPx = rowHeightProbe?.offsetHeight || 0;
    rowsOffset = rowsTopMarker?.offsetTop ?? 0;
    viewportHeight = table_root.clientHeight;
    scrollTop = table_root.scrollTop;
  }

  /**
   * ページ内検索（ヘッダーの検索ボックス）は描かれている文字を探す。
   * 画面外の行も見つけられるよう、名前かタグが一致する行を、表示位置に
   * 近いものから PAGE_SEARCH_PIN_LIMIT 行まで描いておく。次の一致へ進んで
   * 表示位置が動けば、その周りの一致が描かれる。
   */
  function collectSearchMatchIndices(currentRows, query) {
    const needle = String(query ?? "").toLowerCase();
    if (!needle) return [];
    const indices = [];
    currentRows.forEach((row, index) => {
      const data = row.node?.data ?? {};
      const name = String(data.name ?? "").toLowerCase();
      const tags = Array.isArray(data.tags) ? data.tags.join(" ").toLowerCase() : "";
      if (name.includes(needle) || tags.includes(needle)) indices.push(index);
    });
    return indices;
  }

  /** ドラッグ中の行。消すと dragend が届かないので、画面外でも描いておく。 */
  let draggingRowPath = $state();
  function handleTableDragStart(event) {
    draggingRowPath = event.target?.closest?.('[role="row"][data-row-path]')?.dataset.rowPath;
  }
  function handleTableDragEnd() {
    draggingRowPath = undefined;
  }

  onDestroy(() => pageSearchCountIsPartial.set(false));

  /**
   * フォーカスが「ツリーのもの」か。行を消す・元に戻す・ステータスを選ぶなど、
   * フォーカスしていた要素が描き直しで消えると、フォーカスはどこにも無くなり、
   * クリックし直すまで矢印キーも Delete も効かなかった。ツリーで操作していた
   * 最中にそうなったら、いま操作している行へ戻す。
   * ツリーから開いたポップアップ（ステータスの選択肢・行メニュー）とダイアログ
   * の中にいる間は、まだツリーの操作の続きとして扱う。
   */
  let treeOwnsFocus = false;
  const TREE_POPUPS = '.s-popup, #task-menu, [role="dialog"], [role="alertdialog"]';
  function trackFocusOwner(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (table_root?.contains(target)) treeOwnsFocus = true;
    else if (!target.closest(TREE_POPUPS)) treeOwnsFocus = false;
  }
  onMount(() => {
    document.addEventListener("focusin", trackFocusOwner);
    document.addEventListener("pointerdown", trackFocusOwner, true);
    return () => {
      document.removeEventListener("focusin", trackFocusOwner);
      document.removeEventListener("pointerdown", trackFocusOwner, true);
    };
  });
  function restoreLostFocus() {
    void tick().then(() => {
      const focused = document.activeElement;
      if (treeOwnsFocus && (!focused || focused === document.body))
        void focusRowByPath($active_row_path);
    });
  }

  /**
   * F6 でツリーと詳細ペインを行き来する。行では Tab をインデントに使うので、
   * 行のステータスや日付へは Tab で入れない。詳細ペインは編集モードのまま
   * 保たれるので、キーボードだけでもそちらで全項目を直せる。
   */
  function handleF6(event) {
    if (event.key !== "F6" || event.ctrlKey || event.metaKey || event.altKey) return;
    const detail = document.querySelector("section.node-detail");
    const focused = document.activeElement;
    if (detail?.contains(focused) || !table_root?.contains(focused)) {
      if (!$active_row_path) return;
      event.preventDefault();
      void focusRowByPath($active_row_path);
      return;
    }
    // 見えている部品だけを選ぶ（いま開いていないタブの中の部品は、フォーカスできない）。
    const visible = (selector) =>
      [...(detail?.querySelectorAll(selector) ?? [])].find(
        (element) => element instanceof HTMLElement && element.getClientRects().length > 0
      );
    const target =
      visible(".detail-fields input, .detail-fields button, .detail-fields [tabindex='0']") ??
      visible("[role='tab'][aria-selected='true']") ??
      visible("button, input, [tabindex='0']");
    if (!(target instanceof HTMLElement)) return;
    event.preventDefault();
    target.focus();
  }

  /**
   * 出現アニメーションは本当に増えた行だけに流す。スクロールで描き始めた
   * 行にも流すと、スクロールのたびに行がちらつく。
   */
  let previousRowPaths = null;
  let enteringRowPaths = $state(new Set());
  let enteringTimer;

  /**
   * 行が見える位置までスクロールする（見えていれば何もしない）。`center` なら真ん中へ。
   * 下に固定したフッターに隠れる分も避ける。
   */
  function revealRow(path, { center = false } = {}) {
    const index = rowIndexByPath.get(path);
    if (index === undefined || !table_root) return;
    measureVirtualLayout();
    const next = scrollTopToReveal({
      index,
      scrollTop,
      viewportHeight,
      rowHeight: rowHeightPx,
      rowsOffset,
      // 上に積んだ祖先の段だけ、見出しの下が隠れる。積んでいないときに余白を取ると、
      // 見出し直下の行をクリックしただけで 1 行ずれる。
      topInset: stickyRows * rowHeightPx,
      bottomInset: table_root.querySelector(".SettledFooter")?.offsetHeight ?? 0,
      align: center ? "center" : "nearest",
    });
    if (next === null) return;
    table_root.scrollTop = next;
    scrollTop = table_root.scrollTop;
    $ganttScrollTop = scrollTop;
  }

  // 現在行が変わったら見える位置へ。追加・貼り付け・キー操作・戻る/進むなど、
  // どこから変わっても同じ。描かれていない行は DOM から探せないので、
  // スクロールで行を描かせるのはここに寄せる。
  let lastRevealedRowPath;

  /** 選んでいる行を真ん中に出す（ツールバーの「選んだ行へ」・絞り込みを外したとき）。 */
  async function revealSelected() {
    const path = rowIndexByPath.has($active_row_path)
      ? $active_row_path
      : rowFor($table_selected_id)?.path;
    if (!path) return;
    revealRow(path, { center: true });
    await tick();
    table_root
      ?.querySelector(`[role="row"][data-row-path="${CSS.escape(path)}"]`)
      ?.focus({ preventScroll: true });
  }
  let revealRequests = untrack(() => $reveal_selected_request);
  $effect(() => {
    const count = $reveal_selected_request;
    if (count === revealRequests) return;
    revealRequests = count;
    untrack(() => void revealSelected());
  });
  // 絞り込みを外したら、選んでいた行が埋もれないように真ん中へ。
  let wasFiltering = false;
  $effect(() => {
    const active = Object.entries($filter ?? {}).some(
      ([key, value]) => key !== "search_memo" && Array.isArray(value) && value.length > 0
    );
    if (wasFiltering && !active) untrack(() => void tick().then(revealSelected));
    wasFiltering = active;
  });

  let showDeleteConfirm = $state(false);
  let deleteTargetId;
  let deleteTargetName = $state("");
  let bulkDeleteCount = 0;
  let bulkDeleteIsBulk = $state(false);
  /** 単発時のモード: "archive" | "permanent"。bulk のときは見ない。 */
  let deleteMode = $state("archive");
  /** bulk のときの振り分け結果。 */
  let bulkArchiveTargetIds = $state([]);
  let bulkPermanentTargetIds = $state([]);
  /**
   * 多親ノードをアーカイブするときの範囲選択。行は「ノードの辺」なので、
   * この行だけ片付けたいのか、ノードごと（＝全部の行）なのかを選ばせる。
   * 親がひとつしかないノードでは差が無いので出さない。
   */
  let archiveScopeTarget = $state(null);

  // Filter or tree-shape changes can hide previously selected rows. Prune the
  // multi-selection by what survives the current filter (independent of expand /
  // collapse, which we want to preserve). This also handles "node deleted from
  // another window / undo of add" because the deleted id is no longer in the
  // filtered tree.
  function collectAllFilteredIds(node) {
    if (!node) return new Set();
    const out = new Set();
    function visit(n) {
      out.add(n.id);
      for (const c of n.children ?? []) visit(c);
    }
    visit(node);
    return out;
  }
  let lastFilterKey = "";

  onMount(() => {
    measureVirtualLayout();
    const viewportObserver = new ResizeObserver(() => measureVirtualLayout());
    viewportObserver.observe(table_root);

    let domHeaders;
    [resizers, domHeaders, , resize_observer] = createResizers(visibleHeaders);
    handlers = setResizersEvents(resizers, domHeaders);

    let pendingBoundsFrame = 0;
    const scheduleResizerBoundsSync = () => {
      if (pendingBoundsFrame) return;
      pendingBoundsFrame = requestAnimationFrame(() => {
        pendingBoundsFrame = 0;
        syncResizerBounds(resizers);
      });
    };

    let mutation_observer = new MutationObserver((records) => {
      const headerRow = table_root.querySelector(".TableRow");
      const currentDomHeaders = Array.from(headerRow?.querySelectorAll(".TableHeader") ?? []);
      const currentDomHeaderCount = currentDomHeaders.length;
      const columnCountChanged = currentDomHeaderCount !== resizers.length + 1;

      let newDomHeaders;

      if (columnCountChanged && currentDomHeaderCount > 0) {
        // Column was added or removed — full reinit
        unsetResizerEvents(resizers, handlers);
        resizers.forEach((r) => r.parentNode?.removeChild(r));
        resizers = [];
        [resizers, newDomHeaders, , resize_observer] = createResizers(
          visibleHeaders,
          [],
          true,
          resize_observer
        );
        handlers = setResizersEvents(resizers, newDomHeaders);
        return;
      }

      // 行の追加・並び替え・行内の描き直しでは、変わった行にだけ幅を配る。
      // 以前はそのたびに全行の全セルへ幅を書き、レイアウトを読み直して
      // いたので、行数が多いと起動や移動のたびに全行のレイアウトが何度も
      // やり直しになっていた。
      const changedRows = new Set();
      let headerChanged = false;
      let rowsAddedOrRemoved = false;
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (
            node instanceof Element &&
            (node.matches(".TableRow") || node.querySelector(".TableRow"))
          )
            rowsAddedOrRemoved = true;
        }
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) {
            const target = record.target;
            const row = target instanceof Element ? target.closest(".TableRow") : null;
            if (row) changedRows.add(row);
            continue;
          }
          if (node.matches(".TableHeader") || node.querySelector(".TableHeader"))
            headerChanged = true;
          const row = node.closest(".TableRow");
          if (row) changedRows.add(row);
          node.querySelectorAll(".TableRow").forEach((inner) => changedRows.add(inner));
          if (node.matches(".TableRow") || node.querySelector(".TableRow"))
            rowsAddedOrRemoved = true;
        }
      }
      // 見出し行の中の文字の変化（選択数など）では幅は変わらない。
      if (headerRow) changedRows.delete(headerRow);

      if (headerChanged) {
        // 見出しが描き直されたときは、これまでどおり全行に配り直す。
        [resizers, newDomHeaders] = createResizers(
          visibleHeaders,
          resizers,
          false,
          resize_observer
        );
        unsetResizerEvents(resizers, handlers);
        handlers = setResizersEvents(resizers, newDomHeaders);
        return;
      }

      if (changedRows.size) {
        const widths = currentDomHeaders.map(
          (header) => header.style.width || `${header.getBoundingClientRect().width}px`
        );
        changedRows.forEach((row) => applyWidthsToRow(row, widths));
      }
      if (rowsAddedOrRemoved) scheduleResizerBoundsSync();
    });
    mutation_observer.observe(table_root, { subtree: true, childList: true });

    return () => {
      viewportObserver.disconnect();
      clearTimeout(enteringTimer);
      if (pendingBoundsFrame) cancelAnimationFrame(pendingBoundsFrame);
      mutation_observer.disconnect();
      resize_observer?.disconnect();
      unsetResizerEvents(resizers, handlers ?? []);
      resizers.forEach((resizer) => resizer.parentNode?.removeChild(resizer));
      resizers = [];
    };
  });

  // Cached total height of all table rows. Measuring it walks every row with
  // getBoundingClientRect (O(rows) forced reflow), so we only re-measure when
  // rows or the container actually change — not on every scroll tick.
  let cachedResizerContentHeight = 0;

  const measureResizerContentHeight = () => {
    if (!table_root) return 0;
    // 行は見えている分しか描かないので、数えずに行数から出す。
    cachedResizerContentHeight =
      rowHeightPx > 0 ? rowsOffset + rows.length * rowHeightPx : table_root.scrollHeight;
    return cachedResizerContentHeight;
  };

  // `remeasure` defaults to true so structural callers (createResizers, the
  // ResizeObserver, column/row mutations) always reflect the latest layout.
  // The scroll handler passes `false`: scrolling changes only the resizers'
  // top/height derived from scrollTop, never the content height itself.
  const syncResizerBounds = (targetResizers = resizers, { remeasure = true } = {}) => {
    if (!table_root) {
      return;
    }

    const contentHeight = remeasure ? measureResizerContentHeight() : cachedResizerContentHeight;
    const top = table_root.scrollTop;
    const height = Math.max(0, Math.min(table_root.clientHeight, contentHeight - top));

    targetResizers.forEach((resizer) => {
      resizer.style.top = `${top}px`;
      resizer.style.height = `${height}px`;
    });
  };

  /** 見出しの幅（`style.width` の文字列）を 1 行ぶんのセルに配る。 */
  const applyWidthsToRow = (row, widths) => {
    const cells = row.querySelectorAll(".TableData");
    widths.forEach((width, index) => {
      const cell = cells[index];
      if (cell && cell.style.width !== width) cell.style.width = width;
    });
  };

  const currentDataRows = () =>
    Array.from(table_root?.querySelectorAll(".TableRow") ?? [])
      .slice(1)
      .map((row) => row.querySelectorAll(".TableData"));

  const getLeadingColumnWidth = () =>
    table_root?.querySelector(".CheckboxHeaderCell")?.getBoundingClientRect().width ?? 0;

  // 幅を書き換えた直後にレイアウトを読むと、そのたびに全行のレイアウトが
  // やり直しになる。書く前に読んだ値を `leadingColumnWidth` で渡す。
  const positionResizers = (
    targetResizers,
    widths,
    leadingColumnWidth = getLeadingColumnWidth()
  ) => {
    let left = leadingColumnWidth;
    targetResizers.forEach((resizer, index) => {
      left += widths[index] ?? 0;
      resizer.style.left = `${left - 3}px`;
    });
  };

  /**
   * @returns {[any[], any[], any, ResizeObserver]} 分割線・見出しセル・行・ResizeObserver
   */
  const createResizers = (
    currentHeaders,
    existingResizers = [],
    is_default = true,
    existingResizeObserver = null
  ) => {
    // Get elms
    let tableRows = table_root.querySelectorAll(".TableRow");
    let domHeaders = Array.from(tableRows[0].querySelectorAll(".TableHeader"));
    let data_rows = [];
    tableRows.forEach((data_row, index) => {
      if (index != 0) {
        data_rows.push(data_row.querySelectorAll(".TableData"));
      }
    });

    // Set width
    if (is_default) {
      const default_ratio_sum = currentHeaders.reduce(
        (partialSum, header) => partialSum + header.default_ratio,
        0
      );
      const leadingColumnWidth = getLeadingColumnWidth();
      const default_root_width = Math.max(
        0,
        (table_root.clientWidth || tableRows[0].getBoundingClientRect().width) - leadingColumnWidth
      );
      const savedWidths = readColumnWidths();
      const minWidths = domHeaders.map(
        (header) => parseFloat(window.getComputedStyle(header).minWidth) || 0
      );
      const default_data_widths = currentHeaders.map((header, index) =>
        Math.max(
          minWidths[index] ?? 0,
          savedWidths[header.name] ??
            (default_root_width * header.default_ratio) / default_ratio_sum
        )
      );
      // 名前列は残りの幅を受け持つ（fitNameColumn と同じ fitColumnWidths）。ここで先に
      // 合わせておけば、直後の ResizeObserver が全行の名前セルを書き換えずに
      // 済む。列を足したときも、名前が読める幅を割る前にほかの列が幅を出す。
      const preferredWidths = [...default_data_widths];
      const fitted = fitColumnWidths({
        available: default_root_width,
        preferred: preferredWidths,
        mins: minWidths,
      });
      fitted.forEach((width, index) => (default_data_widths[index] = width));
      domHeaders.forEach((header, index) => {
        // 狭いときに一時的に縮めても、広がったら戻せるよう、望む幅を覚えておく。
        header.dataset.preferredWidth = String(preferredWidths[index]);
        header.style.width = `calc(${default_data_widths[index]}px)`;
        data_rows.forEach((data_row, _) => {
          data_row[index].style.width = `calc(${default_data_widths[index]}px)`;
        });
      });

      // Create resizer elements
      domHeaders.forEach((_header, index) => {
        if (index === domHeaders.length - 1) return;
        const resizer = document.createElement("div");
        resizer.classList.add("Resizer");
        table_root.insertBefore(resizer, tableRows[0]);
        existingResizers.push(resizer);
      });
      positionResizers(existingResizers, default_data_widths, leadingColumnWidth);
    } else {
      domHeaders.forEach((header, index) => {
        // Read the inline style — not getBoundingClientRect, which rounds
        // to subpixels and would shave 0.something px off the column every
        // time the tree mutated (collapse / expand / add). Over time that
        // made columns visibly shrink.
        const w = header.style.width || `${header.getBoundingClientRect().width}px`;
        data_rows.forEach((data_row, _) => {
          data_row[index].style.width = w;
        });
      });
      positionResizers(
        existingResizers,
        domHeaders.map((header) => header.getBoundingClientRect().width)
      );
    }
    syncResizerBounds(existingResizers);

    // For table_root resizing
    if (existingResizeObserver) {
      existingResizeObserver.disconnect();
    }
    /**
     * The NAME column (index 0) absorbs pane resizes. Name is the only
     * column guaranteed to exist (the others can be hidden via column
     * settings) and typically holds the longest content, so making it
     * the flexible one is both safe and matches users' expectations:
     *  - widening the pane fills the trailing gap into Name
     *  - narrowing the pane shrinks Name first, but once Name would drop
     *    below a comfortable width, the other columns give up their extra
     *    width (down to their own minimums) before Name shrinks further.
     *    Their preferred widths are kept, so widening restores them
     *    (fitColumnWidths). Only past every minimum does the body scroll.
     *  - collapse/expand cycles don't drift column widths because we
     *    always recompute Name from a stable formula instead of
     *    accumulating deltas.
     */
    function fitNameColumn() {
      if (!table_root?.isConnected || domHeaders.length === 0 || !domHeaders[0]?.isConnected) {
        return;
      }
      // 縦スクロールバーぶんを含まない内側の幅。getBoundingClientRect() だと
      // バーの幅（9px 前後）まで列に配れてしまい、最終列がバーの下に潜る。
      const tableWidth = table_root.clientWidth || table_root.getBoundingClientRect().width;
      const leadingColumnWidth = getLeadingColumnWidth();
      const widths = domHeaders.map((h) => h.getBoundingClientRect().width);
      const mins = domHeaders.map((h) => parseFloat(window.getComputedStyle(h).minWidth) || 0);
      const next = fitColumnWidths({
        available: tableWidth - leadingColumnWidth,
        preferred: domHeaders.map(
          (h, index) => parseFloat(h.dataset.preferredWidth ?? "") || widths[index]
        ),
        mins,
      });
      // 変わらないなら書かない。書くと全行のレイアウトがやり直しになる。
      const changed = next.map((width, index) => Math.abs(width - widths[index]) >= 0.5);
      if (!changed.some(Boolean)) return;

      const rows = currentDataRows();
      next.forEach((width, index) => {
        if (!changed[index]) return;
        domHeaders[index].style.width = `${width}px`;
        // 作った時点の行ではなく今の行へ。後から足された行も合わせる。
        rows.forEach((data_row) => {
          const cell = data_row[index];
          if (cell) cell.style.width = `${width}px`;
        });
      });
      positionResizers(existingResizers, next, leadingColumnWidth);
    }

    const newResizeObserver = new ResizeObserver(() => {
      syncResizerBounds(existingResizers);
      fitNameColumn();
    });
    newResizeObserver.observe(table_root);

    return [existingResizers, domHeaders, data_rows, newResizeObserver];
  };

  const setResizersEvents = (resizers, headers) => {
    const handlers = [];
    // ドラッグを始めた時点の行。作った時点の行を覚えておくと、後から
    // 足された行に幅が届かない。
    let data_rows = [];

    const applyColumnWidths = (widths) => {
      const leadingColumnWidth = getLeadingColumnWidth();
      headers.forEach((columnHeader, index) => {
        columnHeader.dataset.preferredWidth = String(widths[index]);
        columnHeader.style.width = `${widths[index]}px`;
        data_rows.forEach((data_row) => {
          data_row[index].style.width = `${widths[index]}px`;
        });
      });

      positionResizers(resizers, widths, leadingColumnWidth);
    };

    // Create resizers and their events
    for (let i = 0; i < resizers.length; i++) {
      const resizer = resizers[i];
      const minWidths = headers.map(
        (columnHeader) => parseFloat(window.getComputedStyle(columnHeader).minWidth) || 10
      );

      // Track the current position of mouse
      let x = 0;
      let initialWidths = [];

      const mouseDownHandler = function (e) {
        let cssText = document.body.style.cssText;
        document.body.style.cssText = cssText + "cursor: col-resize !important;";

        // Add HandlingResizer class
        resizer.classList.add("HandlingResizer");

        // Get the current mouse position
        x = e.clientX;

        // Calculate the current width of column
        initialWidths = headers.map((columnHeader) => columnHeader.getBoundingClientRect().width);
        data_rows = currentDataRows();

        // Attach listeners for document's events
        document.addEventListener("mousemove", mouseMoveHandler);
        document.addEventListener("mouseup", mouseUpHandler);
      };

      const mouseMoveHandler = function (e) {
        let dx = e.clientX - x;
        const nextWidths = [...initialWidths];

        if (dx < 0) {
          const leftShrinkCapacities = initialWidths
            .slice(0, i + 1)
            .map((width, index) => width - minWidths[index]);
          const maxLeftDelta = leftShrinkCapacities.reduce(
            (partialSum, width) => partialSum + width,
            0
          );
          const appliedDelta = Math.max(dx, -maxLeftDelta);

          nextWidths[i + 1] = initialWidths[i + 1] - appliedDelta;

          let remainingShrink = -appliedDelta;
          for (let j = i; j >= 0; j--) {
            const shrinkCapacity = initialWidths[j] - minWidths[j];
            const shrinkAmount = Math.min(shrinkCapacity, remainingShrink);
            nextWidths[j] = initialWidths[j] - shrinkAmount;
            remainingShrink -= shrinkAmount;
          }

          applyColumnWidths(nextWidths);
          return;
        }

        const shrinkCapacities = initialWidths
          .slice(i + 1)
          .map((width, index) => width - minWidths[i + 1 + index]);
        const maxDelta = shrinkCapacities.reduce((partialSum, width) => partialSum + width, 0);
        const appliedDelta = Math.min(dx, maxDelta);

        nextWidths[i] = initialWidths[i] + appliedDelta;

        let remainingShrink = appliedDelta;
        for (let j = i + 1; j < nextWidths.length; j++) {
          const shrinkCapacity = initialWidths[j] - minWidths[j];
          const shrinkAmount = Math.min(shrinkCapacity, remainingShrink);
          nextWidths[j] = initialWidths[j] - shrinkAmount;
          remainingShrink -= shrinkAmount;
        }

        applyColumnWidths(nextWidths);
      };

      // When user releases the mouse, remove the existing event listeners
      const mouseUpHandler = function (e) {
        document.body.style.cursor = "";
        saveColumnWidths(
          Object.fromEntries(
            headers.map((header, index) => [
              visibleHeaders[index].name,
              header.getBoundingClientRect().width,
            ])
          )
        );

        // Remove HandlingResizer class
        resizer.classList.remove("HandlingResizer");

        document.removeEventListener("mousemove", mouseMoveHandler);
        document.removeEventListener("mouseup", mouseUpHandler);
      };

      resizer.addEventListener("mousedown", mouseDownHandler);
      handlers.push(mouseDownHandler);
    }
    return handlers;
  };

  const unsetResizerEvents = (resizers, handlers) => {
    if (!handlers) {
      return;
    }
    resizers.forEach((resizer, index) => {
      resizer.removeEventListener("mousedown", handlers[index]);
    });
  };

  function handleSelectRow(event) {
    const { id, path, shiftKey, ctrlKey } = event;
    if (path) $active_row_path = path;
    if (shiftKey && $selection_anchor_id) {
      selectRange(
        id,
        rows.map((r) => r.id),
        rows,
        rowFor(id, path)?.path
      );
    } else if (ctrlKey) {
      toggleSelection(id);
    } else {
      selectOnly(id, path);
    }
    // ユーザの能動的なノード行選択は、ページ遷移と同等の navigation event として
    // 履歴に積む。subscriber 経路で同ページ内の table_selected_id 変更を in-place
    // 更新に倒しているため、ここで明示的に呼ばないとクリック履歴が残らない。
    navigation_history.pushSelection();
  }

  function handleToggleCheckbox(event) {
    const { id, path, shiftKey, ctrlKey } = event;
    if (path) $active_row_path = path;
    if (!$bulk_selection_active) {
      // 単独選択中の行のチェックも ✓ で出すので、その ✓ を押したら外す。
      if ($selected_ids.has(id)) {
        clearSelection();
        return;
      }
      selectOnly(id, path);
      $bulk_selection_active = true;
      return;
    }
    if (shiftKey && $selection_anchor_id) {
      selectRange(
        id,
        rows.map((r) => r.id),
        rows,
        rowFor(id, path)?.path
      );
    } else if (ctrlKey) {
      toggleSelection(id);
    } else {
      // Checkbox click is always additive — never collapses the selection.
      toggleSelection(id);
    }
  }

  function handleHeaderSelectAll() {
    selectAll(visibleSelectableIds);
  }

  function handleHeaderClearSelection() {
    clearSelection();
  }

  function handleBackgroundClick() {
    table_root?.focus?.();
  }

  function handleScroll(event) {
    scrollTop = event.currentTarget.scrollTop;
    $ganttScrollTop = scrollTop;
    // Scrolling only shifts the resizers vertically; the content height is
    // unchanged, so reuse the cached measurement instead of re-walking rows.
    syncResizerBounds(resizers, { remeasure: false });
  }

  /**
   * treegrid のキーボード操作（WAI-ARIA の treegrid パターン）。
   *
   * これまで行には Enter / Space しか無く、矢印キーが一切効かなかった。
   * ツリーを辿るには行内のコントロールを Tab で全部踏むしかなく、ノードが
   * 増えるほど現実的でなくなる。移動に必要な「表示中の行の並び」と親子関係は
   * ここ（rows）にしかないので、判定もここに置く。
   */
  /** 経路で行を引く。多親ノードは複数行に出るので、ノード id では足りない。 */
  async function focusRowByPath(path) {
    if (!path) return;
    // 画面外の行は描かれていないので、先にスクロールして描かせる。
    revealRow(path);
    await tick();
    const target = table_root?.querySelector(`[role="row"][data-row-path="${CSS.escape(path)}"]`);
    if (!target) return;
    target.focus({ preventScroll: true });
  }

  /** 行へ移動する。選択もクリックと同じように動かし、詳細ペインを追従させる。 */
  function moveToRow(id, path, { shiftKey = false } = {}) {
    if (!id) return;
    if (shiftKey && $selection_anchor_id) {
      selectRange(
        id,
        rows.map((r) => r.id),
        rows,
        rowFor(id, path)?.path
      );
    } else {
      selectOnly(id, path);
    }
    $active_row_path = path;
    navigation_history.pushSelection();
    // 選択の反映で行が描き直されるため、DOM が落ち着いてから focus する。
    tick().then(() => focusRowByPath(path));
  }

  function handleRowNavigate(event) {
    const { id, path, key, shiftKey } = event;
    // 多親ノードは複数行に出るため、位置は経路で決める。
    const index = rows.findIndex((row) => row.path === path);
    if (index < 0) return;
    const row = rows[index];

    switch (key) {
      case "ArrowDown":
        if (index < rows.length - 1)
          moveToRow(rows[index + 1].id, rows[index + 1].path, { shiftKey });
        return;
      case "ArrowUp":
        if (index > 0) moveToRow(rows[index - 1].id, rows[index - 1].path, { shiftKey });
        return;
      case "Home":
        if (rows.length > 0) moveToRow(rows[0].id, rows[0].path, { shiftKey });
        return;
      case "End":
        if (rows.length > 0)
          moveToRow(rows[rows.length - 1].id, rows[rows.length - 1].path, { shiftKey });
        return;
      case "ArrowRight":
        // 閉じていれば開く。開いていれば最初の子へ入る。
        if (row.hasChildren && !row.expanded) {
          closed_row_paths.delete(row.path);
        } else if (row.hasChildren && index < rows.length - 1) {
          moveToRow(rows[index + 1].id, rows[index + 1].path);
        }
        return;
      case "ArrowLeft":
        // 開いていれば閉じる。閉じている / 子が無ければ親へ戻る。
        if (row.hasChildren && row.expanded) {
          closed_row_paths.add(row.path);
        } else if (row.parentId) {
          const parentPath = row.path.slice(0, row.path.lastIndexOf("/"));
          moveToRow(row.parentId, parentPath);
        }
        return;
      default:
    }
  }

  function handleToggleRow(event) {
    // 開閉は経路ごと。同じノードでも、別の親の下の行は畳んだままにする。
    const { path } = event;
    if (!path) return;
    if ($closed_row_paths.has(path)) {
      closed_row_paths.delete(path);
    } else {
      closed_row_paths.add(path);
    }
  }

  function handleCommit(event) {
    return application.update(event.id, event.patch);
  }

  function canDropTarget(draggedId, targetId) {
    return draggedId !== targetId;
  }

  let pendingDrop = $state(null);
  let dropBusy = $state(false);
  function handleReorder(event) {
    pendingDrop = { ...event };
  }
  async function finishDrop(operation) {
    if (!pendingDrop || dropBusy) return;
    dropBusy = true;
    try {
      await application.reorder({ ...pendingDrop, operation });
      pendingDrop = null;
    } finally {
      dropBusy = false;
    }
  }

  /**
   * 操作対象の行。多親ノードは同じ id の行が複数あるので、経路が来ていれば
   * それを優先する（来なければ操作中の行、最後に最初の出現）。
   */
  function rowFor(id, path) {
    return (
      rows.find((item) => item.path === path) ??
      rows.find((item) => item.id === id && item.path === $active_row_path) ??
      rows.find((item) => item.id === id)
    );
  }

  /**
   * 行を片付けたあとに操作を続ける行。消える行（とその子孫）の次の行、無ければ
   * 前の行。先頭の行（ルート）へ飛ばず、いま見ていた場所のまま続けられる。
   */
  function neighborRowPath(path, removedIds = new Set()) {
    const index = rows.findIndex((row) => row.path === path);
    if (index < 0) return undefined;
    const gone = (row) =>
      removedIds.has(row.id) || row.path === path || row.path.startsWith(`${path}/`);
    const after = rows.slice(index + 1).find((row) => !gone(row));
    const before = rows
      .slice(0, index)
      .reverse()
      .find((row) => !gone(row));
    return (after ?? before)?.path;
  }

  /**
   * 片付ける行の隣（下、無ければ上）の行を選ぶ。選択を外すだけだと詳細が空になり、
   * 続けて次の行を見るのに選び直しが要る。片付ける前に呼ぶ（行の並びが変わる前）。
   *
   * @param {Iterable<string>} ids 片付けるノード
   * @param {string} [path] 基準の行。省略すると、いま操作している行
   */
  export function selectNeighborOf(ids, path = $active_row_path) {
    const next = neighborRowPath(path, new Set(ids));
    clearSelection();
    const row = next ? rows.find((item) => item.path === next) : undefined;
    if (row) selectOnly(row.id, row.path);
    if (next) $active_row_path = next;
  }

  function isInMultiSelection(id) {
    return selectionSize > 1 && $selected_ids.has(id);
  }

  /**
   * 行メニューとキー（Tab / Shift+Tab / Alt+↑↓）の移動。複数選択に含まれる
   * 行なら選択全体を動かす。動いた行は経路が変わって描き直されるので、
   * フォーカスが行から外れていたら移動先の行へ戻す（戻さないと続けて
   * Tab や Alt+↑ を押しても効かなかった）。
   */
  async function moveFromRow(direction, event) {
    const { id, path } = event;
    const result = await application.move(
      direction,
      isInMultiSelection(id) ? [...selectionSet] : [id],
      rowFor(id, path)?.path
    );
    await tick();
    const focused = document.activeElement;
    if (!focused || focused === document.body || !focused.isConnected)
      await focusRowByPath($active_row_path);
    return result;
  }
  const handleMoveUp = (event) => moveFromRow("up", event);
  const handleMoveDown = (event) => moveFromRow("down", event);
  const handleIndentTask = (event) => moveFromRow("indent", event);
  const handleOutdentTask = (event) => moveFromRow("outdent", event);

  /** 行メニューの「移動…」。移動先を選ぶダイアログを開く。 */
  let moveDialog = $state(null);
  function handleMoveTo(event) {
    // 複数選んだ行で押したら、選んだものをまとめて移す。
    if (isInMultiSelection(event.id)) {
      handleBulkPlace();
      return;
    }
    moveDialog = { id: event.id, path: rowFor(event.id, event.path)?.path ?? event.path };
  }
  function closeMoveDialog() {
    moveDialog = null;
    void focusRowByPath($active_row_path);
  }

  function handleAddRelative(targetId, action, targetPath) {
    return application.add(targetId, action, rowFor(targetId, targetPath)?.path);
  }

  function handleAddBelow(event) {
    handleAddRelative(event.id, "insert_after", event.path);
  }

  function handleAddChild(event) {
    handleAddRelative(event.id, "append", event.path);
  }

  function handleCutTask(event) {
    return application.cut(isInMultiSelection(event.id) ? [...selectionSet] : [event.id]);
  }

  function handleCopyTask(event) {
    return application.copy(isInMultiSelection(event.id) ? [...selectionSet] : [event.id]);
  }

  function handlePasteTask(event) {
    return application.paste(event.id);
  }

  // --- カラム表示から呼ぶ操作 --------------------------------------------------
  // カラム表示は一覧と同じ操作を、一覧と同じ確認・選ぶダイアログで行う（ツリーは
  // カラム表示のあいだも描いたまま隠しているので、ここに頼む。ダイアログは body へ
  // 移して出すので、ツリーが隠れていても見える）。対象の行は、カラム表示が選ぶときに
  // 一覧でも開いておく（`rowFor` が経路で引けるように）。

  const NODE_ACTIONS = {
    addBelow: handleAddBelow,
    addChild: handleAddChild,
    moveTo: handleMoveTo,
    deleteTask: requestDelete,
    restoreTask: requestRestore,
    permanentDeleteTask: requestPermanentDelete,
    copyTask: handleCopyTask,
    cutTask: handleCutTask,
    pasteTask: handlePasteTask,
  };
  /**
   * 行メニューと同じ操作をする（`action` は行メニューの名前）。
   * @param {string} action
   * @param {{ id: string, path?: string }} target
   * @returns {boolean} この操作を受け持ったか
   */
  export function runNodeAction(action, target) {
    const handler = NODE_ACTIONS[action];
    if (!handler) return false;
    void handler(target);
    return true;
  }
  /** ドラッグして落とした（一覧と同じく「移動／子孫もコピー」を選んでもらう）。 */
  export function requestDrop(drop) {
    handleReorder(drop);
  }
  /** Delete キー: 選んでいるものをアーカイブする（アーカイブ済みは完全削除の確認）。 */
  export function deleteSelection() {
    handleBulkDelete();
  }

  // --- Bulk operation handlers ---------------------------------------------

  function handleBulkStatus(event) {
    return application.updateMany({ status: event.value });
  }

  function handleBulkSetDate(event) {
    return application.updateMany({ [event.key]: event.value });
  }

  function handleBulkClearDate(event) {
    return application.updateMany({ [event.key]: undefined });
  }

  const handleBulkMoveUp = () => application.move("up");
  const handleBulkMoveDown = () => application.move("down");
  const handleBulkIndent = () => application.move("indent");
  const handleBulkOutdent = () => application.move("outdent");
  const handleBulkDuplicate = () => application.copy();
  const handleBulkTags = ({ add, remove }) =>
    application.tagMany([...selectionSet], { add, remove });
  /**
   * 一括の「置き場所…」。選んだ中に親子があれば親だけを動かす（子は親と一緒に動く）。
   * 行の経路は、表示している行（多親なら操作中の行）から。
   */
  let bulkPlace = $state(null);
  const handleBulkPlace = () => {
    const top = getTopLevelSelection($tree_data?.data, selectionSet);
    const ids = top.length ? top : [...selectionSet];
    bulkPlace = ids.map((id) => ({ id, path: rowFor(id)?.path }));
  };

  /**
   * 一覧へファイルを落とすと、添付つきのノードを作る。行の上なら、その行の子に。
   * 行の無いところなら、いま表示している範囲のいちばん上の子に。行の並べ替え
   * （行のドラッグ）はファイルを運ばないので、ここでは扱わない。
   */
  let fileDropRow = $state(null);
  const hasFiles = (event) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  function handleFileDragOver(event) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    fileDropRow = event.target?.closest?.("[data-row-path]")?.dataset.rowPath ?? "";
  }
  function handleFileDragLeave(event) {
    if (!hasFiles(event)) return;
    if (!table_root?.contains(event.relatedTarget)) fileDropRow = null;
  }
  async function handleFileDrop(event) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    const rowPath = event.target?.closest?.("[data-row-path]")?.dataset.rowPath;
    fileDropRow = null;
    const parentId = rowPath ? rowPath.split("/").at(-1) : $tree_data?.data?.id;
    if (!parentId) return;
    await application.createFromFiles(parentId, Array.from(event.dataTransfer?.files ?? []));
  }

  /**
   * まとめて消す。既定は自動振り分け（アーカイブしていないものはアーカイブ、アーカイブ済みは
   * 完全削除）。`permanent` なら、選んだものをすべて完全削除する（確かめる）。
   */
  function handleBulkDelete(permanent = false) {
    if (!$tree_data?.data || selectionSize === 0) return;
    const rootId = $tree_data.data.id;
    const targetIds = Array.from(selectionSet).filter(
      (id) => id !== rootId && !application.isProtected(id)
    );
    if (targetIds.length === 0) return;
    // active 分はアーカイブ、archived 分は完全削除に自動振り分け（仕様）。
    const archiveIds = [];
    const permanentIds = [];
    for (const id of targetIds) {
      const n = getNode(id, $tree_data.data);
      if (!n) continue;
      if (permanent || isNodeEffectivelyArchived(id, $tree_data.data)) permanentIds.push(id);
      else archiveIds.push(id);
    }
    // 完全削除が混ざらなければ確認せずにアーカイブする（通知から元に戻せる）。
    if (permanentIds.length === 0) {
      selectNeighborOf(archiveIds);
      void application.archiveWithNotice(archiveIds);
      return;
    }
    bulkArchiveTargetIds = archiveIds;
    bulkPermanentTargetIds = permanentIds;
    bulkDeleteCount = targetIds.length;
    bulkDeleteIsBulk = true;
    deleteTargetId = undefined;
    deleteTargetName = "";
    showDeleteConfirm = true;
  }

  function isEditingText() {
    return isTextEditingTarget(document.activeElement);
  }

  function shouldPrioritizeSelectedText(e) {
    if (!hasSelectedDocumentText()) return false;
    if (hasSelectedMemoText()) return true;
    return (e.ctrlKey || e.metaKey) && ["c", "C", "x", "X", "a", "A"].includes(e.key);
  }

  /**
   * 一覧のショートカット（Delete・Ctrl+X/C/V・Ctrl+A・Esc）を効かせてよい場所か。
   * 一覧の中か、どこにもフォーカスが無いとき（ページの本体）だけ。以前は窓全体で
   * 受けていたので、詳細の右の欄やマップ・サイドバーのボタンにフォーカスがあるときに
   * Delete を押すと、一覧で選んでいるノードがアーカイブされた。
   */
  function isInListScope(target) {
    if (!(target instanceof Node)) return true;
    if (target === document.body || target === document.documentElement) return true;
    return Boolean(table_root?.contains(target));
  }

  function handleGlobalKeydown(e) {
    if (isEditingText() || isTextEditingTarget(e.target) || shouldPrioritizeSelectedText(e)) return;
    if (!isInListScope(e.target)) return;
    // Selection-aware shortcuts (Esc / Ctrl+A / Delete) act on the multi-selection.
    if (e.key === "Escape") {
      if (selectionSize > 0) {
        e.preventDefault();
        clearSelection();
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === "a" || e.key === "A")) {
      e.preventDefault();
      selectAll(visibleSelectableIds);
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && selectionSize > 0) {
      e.preventDefault();
      handleBulkDelete();
      return;
    }
    if (!$table_selected_id) return;
    if ((e.ctrlKey || e.metaKey) && (e.key === "x" || e.key === "X")) {
      e.preventDefault();
      application.cut();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === "c" || e.key === "C")) {
      e.preventDefault();
      application.copy();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === "v" || e.key === "V")) {
      e.preventDefault();
      handlePasteTask({ id: $table_selected_id });
    }
  }

  function requestDelete(event) {
    const { id, path } = event;
    if (!isInMultiSelection(id)) {
      const occurrencePath = path ?? $active_row_path;
      const state = application.archiveStateOf(id, occurrencePath);
      if (state.shared && !state.node && !state.edge) {
        const node = $tree_data?.data ? getNode(id, $tree_data.data) : null;
        archiveScopeTarget = {
          id,
          path: occurrencePath,
          name: node?.data?.name ?? "",
          places: state.places,
        };
        return;
      }
    }
    requestRemoval(id, "archive");
  }

  function requestPermanentDelete(event) {
    requestRemoval(event.id, "permanent");
  }

  function requestRemoval(id, mode) {
    if (isInMultiSelection(id)) {
      // まとめての「削除」は自動振り分け（active→archive、archived→完全削除）。
      // メニューの「完全に削除」は、選んだものをすべて完全削除する。
      handleBulkDelete(mode === "permanent");
      return;
    }
    const node = getNode(id, $tree_data.data);
    if (!node || node.id === $tree_data.data.id || application.isProtected(id)) return;
    if (mode === "archive") {
      selectNeighborOf([id], rowFor(id)?.path);
      void application.archiveWithNotice([id]);
      return;
    }

    deleteMode = mode;
    deleteTargetId = id;
    deleteTargetName = node.data.name;
    bulkDeleteIsBulk = false;
    bulkDeleteCount = 0;
    bulkArchiveTargetIds = [];
    bulkPermanentTargetIds = [];
    showDeleteConfirm = true;
  }

  function requestRestore(event) {
    const { id, path } = event;
    if (!isInMultiSelection(id)) {
      // 辺だけのアーカイブと、ノードごとのアーカイブは画面では同じに見える。
      // 立っている方を外す（両方立っていれば両方）。
      return application.restoreOccurrence(id, path ?? $active_row_path);
    }
    return application.archive([...selectionSet], false);
  }

  function toggleDeleteConfirm() {
    showDeleteConfirm = !showDeleteConfirm;
    if (!showDeleteConfirm) {
      bulkDeleteIsBulk = false;
      bulkDeleteCount = 0;
      deleteMode = "archive";
      bulkArchiveTargetIds = [];
      bulkPermanentTargetIds = [];
    }
  }

  function confirmDelete() {
    const archives = bulkDeleteIsBulk
      ? bulkArchiveTargetIds
      : deleteMode === "archive"
        ? [deleteTargetId]
        : [];
    const removes = bulkDeleteIsBulk
      ? bulkPermanentTargetIds
      : deleteMode === "permanent"
        ? [deleteTargetId]
        : [];
    selectNeighborOf(
      [...archives, ...removes],
      bulkDeleteIsBulk ? $active_row_path : rowFor(deleteTargetId)?.path
    );
    void application.removeWithNotice({ archive: archives, remove: removes });
  }

  let rows = $derived(
    $filtered_data ? flattenVisibleTree($filtered_data, $closed_row_paths, $show_archived) : []
  );
  /**
   * いま操作している 1 行（＝辺）。選択はノード単位なので、多親ノードを選ぶと
   * その出現すべてが選択色になる。どこを操作しているのかは行でしか分からない
   * ので、経路で 1 行だけを「現在行」として別扱いする。
   *
   * Tab の停留点も同じ行。全行を tabindex="0" にすると、テーブルを通り過ぎる
   * だけで行数ぶん Tab を押すことになる。
   */
  $effect.pre(() => {
    const stillValid = rows.some(
      (row) =>
        row.path === $active_row_path && ($selected_ids.size === 0 || $selected_ids.has(row.id))
    );
    if (!stillValid) {
      $active_row_path =
        rows.find((row) => $selected_ids.has(row.id))?.path ?? rows[0]?.path ?? undefined;
    }
  });
  $effect(() => {
    // 行の並びが変わったら（消えた・戻った・描き直した）、失ったフォーカスを戻す。
    void rows;
    untrack(restoreLostFocus);
  });
  let tabStopRowPath = $derived($active_row_path);
  let activeRowId = $derived(rows.find((row) => row.path === $active_row_path)?.id ?? null);
  let occurrenceIndex = $derived(buildOccurrenceIndex($tree_data?.data));
  let inheritedDueDateMap = $derived(buildInheritedDueDateMap(rows));
  let nodePathMap = $derived(buildNodePathMap(rows));
  let lineNumberMap = $derived(buildLineNumberMap($filtered_data));
  let isDark = $derived($theme == "dark");
  let hasNoTasks = $derived(!$tree_data?.data?.children?.length);
  let visibleHeaders = $derived(computeVisibleHeaders($tree_data?.headers, $column_settings));
  let allHeaders = $derived(mergeBuiltInHeaders($tree_data?.headers));
  // Memoize the id→row map against `rows` so scrolling (which only changes
  // scrollTop) does not rebuild it for every frame.
  // 祖先を辿るキーは経路。多親ノードは同じ id の行が複数あるので id では引けない。
  let rowByPath = $derived(new Map(rows.map((row) => [row.path, row])));
  /**
   * 選んだ行への道（祖先から順に子へ降りる縦線）。いま居る行と、チェックで選んだ
   * すべての行へ引く（多親ノードは、その id のどの行へも）。
   */
  /** 道が通らない行に渡す空の段（毎回新しい配列を作らない）。 */
  const NO_PATH_LEVELS = [];
  let guidePath = $derived.by(() => {
    const targets = new Set($active_row_path ? [$active_row_path] : []);
    if ($selected_ids.size > 0) {
      for (const row of rows) if ($selected_ids.has(row.id)) targets.add(row.path);
    }
    return buildPathGuides(rows, targets);
  });
  let stickyTrail = $derived(
    $tree_ancestors === "trail"
      ? buildStickyTrail(rows, scrollTop, rowHeightPx, rowByPath)
      : buildStickyStack(rows, scrollTop, rowHeightPx, rowByPath, $tree_stack_limit || Infinity)
  );
  /** 上の階層が隠す高さ（積むなら段の数、パンくずなら 1 行）。 */
  let stickyRows = $derived(
    $tree_ancestors === "trail" ? Math.min(stickyTrail.length, 1) : stickyTrail.length
  );
  $effect.pre(() => {
    // 密度とテーマで行の高さが変わる。見出しの高さは通知の有無で変わる。
    void $theme;
    void $ui_density;
    tick().then(measureVirtualLayout);
  });
  let rowIndexByPath = $derived(new Map(rows.map((row, index) => [row.path, index])));
  let searchMatchIndices = $derived(collectSearchMatchIndices(rows, $pageSearchQuery));
  let rowRange = $derived(
    visibleRowRange({
      rowCount: rows.length,
      scrollTop,
      viewportHeight,
      rowHeight: rowHeightPx,
      rowsOffset,
      overscan: OVERSCAN_ROWS,
      fallbackAllRows: FALLBACK_ALL_ROWS,
      fallbackWindowRows: FALLBACK_WINDOW_ROWS,
    })
  );
  let pinnedSearchIndices = $derived(
    nearestIndices(
      searchMatchIndices,
      Math.floor((rowRange.start + rowRange.end) / 2),
      PAGE_SEARCH_PIN_LIMIT
    )
  );
  // 描いていない一致があれば、ヘッダーの件数に「+」を付けてもらう。
  $effect.pre(() => {
    pageSearchCountIsPartial.set(searchMatchIndices.length > pinnedSearchIndices.length);
  });
  // いま操作している行は、キーボード操作と Tab の停留点なので常に描く。
  let pinnedRowIndices = $derived(
    [
      rowIndexByPath.get($active_row_path),
      rowIndexByPath.get(draggingRowPath),
      ...pinnedSearchIndices,
    ].filter((index) => index !== undefined)
  );
  let renderItems = $derived(buildRenderItems(rows.length, rowRange, pinnedRowIndices));
  $effect.pre(() => {
    const current = new Set(rows.map((row) => row.path));
    const entering =
      previousRowPaths === null
        ? current
        : new Set([...current].filter((path) => !previousRowPaths.has(path)));
    enteringRowPaths = entering;
    previousRowPaths = current;
    clearTimeout(enteringTimer);
    if (entering.size > 0) {
      // アニメーション（0.16s）が終わってから外す。
      enteringTimer = setTimeout(() => (enteringRowPaths = new Set()), 250);
    }
  });
  $effect.pre(() => {
    if ($active_row_path !== lastRevealedRowPath) {
      lastRevealedRowPath = $active_row_path;
      const path = $active_row_path;
      if (path) tick().then(() => revealRow(path));
    }
  });
  // Visible row ids excluding the project root (root is not selectable).
  let visibleSelectableIds = $derived(
    rows.filter((r) => r.id !== $tree_data?.data?.id).map((r) => r.id)
  );
  let anchorRowExists = $derived($selection_anchor_id !== undefined);
  let selectionSet = $derived($selected_ids);
  let selectionSize = $derived(selectionSet.size);
  // 一括操作の基準の親は、いま操作している行の親（多親ノードが混ざったとき、
  // どの親の下でまとめて動かすのかを画面と一致させる）。
  let bulkParentPath = $derived(parentPathOf($active_row_path ?? ""));
  let canSiblingMove = $derived(
    selectionSize > 0 && isContiguousSiblingBlock($tree_data?.data, selectionSet, bulkParentPath)
  );
  let canTreeOp = $derived(
    selectionSize > 0 && areAllSiblings($tree_data?.data, selectionSet, bulkParentPath)
  );
  // Outdent is permitted iff the shared parent has its own parent.
  let canBulkOutdent = $derived(
    (() => {
      if (!canTreeOp || !$tree_data?.data) return false;
      const anyId = selectionSet.values().next().value;
      if (!anyId) return false;
      // 基準の親も、いま操作している行の側で見る。
      const parent =
        getNodeByPath($tree_data.data, bulkParentPath) ?? getParent(anyId, $tree_data.data);
      if (!parent) return false;
      return !!(
        getNodeByPath($tree_data.data, parentPathOf(bulkParentPath ?? "")) ??
        getParent(parent.id, $tree_data.data)
      );
    })()
  );
  let selectableCount = $derived(visibleSelectableIds.length);
  let selectedCount = $derived($bulk_selection_active ? selectionSize : 0);
  let filteredIds = $derived(collectAllFilteredIds($filtered_data));
  $effect.pre(() => {
    // Stringify the id set as a cheap change key; only re-prune when it changes.
    const key = Array.from(filteredIds).sort().join("|");
    if (key !== lastFilterKey) {
      lastFilterKey = key;
      if (selectionSize > 0) {
        pruneSelection(filteredIds);
      }
    }
  });
  let deleteDialogHeader = $derived(
    (() => {
      if (bulkDeleteIsBulk) {
        if (bulkArchiveTargetIds.length > 0 && bulkPermanentTargetIds.length > 0) {
          return "アーカイブと完全削除の確認";
        }
        return bulkPermanentTargetIds.length > 0 ? "完全削除の確認" : "アーカイブの確認";
      }
      return deleteMode === "permanent" ? "完全削除の確認" : "アーカイブの確認";
    })()
  );
  let deleteDialogOk = $derived(
    (() => {
      if (bulkDeleteIsBulk) {
        if (bulkPermanentTargetIds.length > 0 && bulkArchiveTargetIds.length > 0) return "実行する";
        return bulkPermanentTargetIds.length > 0 ? "完全に削除" : "アーカイブする";
      }
      return deleteMode === "permanent" ? "完全に削除" : "アーカイブする";
    })()
  );
  let deleteDialogDanger = $derived(
    bulkDeleteIsBulk ? bulkPermanentTargetIds.length > 0 : deleteMode === "permanent"
  );
  let deleteDialogContent = $derived(
    (() => {
      if (bulkDeleteIsBulk) {
        const lines = [];
        if (bulkArchiveTargetIds.length > 0)
          lines.push(`${bulkArchiveTargetIds.length} 件をアーカイブ`);
        if (bulkPermanentTargetIds.length > 0)
          lines.push(`${bulkPermanentTargetIds.length} 件を完全削除`);
        const body = lines.join(" / ");
        if (bulkPermanentTargetIds.length > 0) {
          return `${body} します。\nワークスペースの履歴に残っている間は「元に戻す」で復元できます。`;
        }
        return `${body} します。\n後でアーカイブ表示から復元できます。`;
      }
      if (deleteMode === "permanent") {
        return `"${deleteTargetName}" を完全に削除しますか？\nワークスペースの履歴に残っている間は「元に戻す」で復元できます。`;
      }
      return `"${deleteTargetName}" をアーカイブしますか？\n後でアーカイブ表示から復元できます。`;
    })()
  );
</script>

<svelte:window
  onkeydown={(event) => {
    handleF6(event);
    if (!event.defaultPrevented) handleGlobalKeydown(event);
  }}
/>

<div
  bind:this={table_root}
  class:TableRoot={true}
  role="treegrid"
  aria-label="ノードツリー"
  aria-multiselectable="true"
  aria-rowcount={rows.length + 1}
  tabindex="-1"
  onscroll={handleScroll}
  ondragstart={handleTableDragStart}
  ondragend={handleTableDragEnd}
  ondragover={handleFileDragOver}
  ondragleave={handleFileDragLeave}
  ondrop={handleFileDrop}
  class:FileDropActive={fileDropRow !== null}
  onclick={(event) => {
    if (event.target !== event.currentTarget) return;
    handleBackgroundClick();
  }}
  onkeydown={(e) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Escape") handleBackgroundClick();
  }}
>
  <TreeTableHeader
    bind:this={headerComponent}
    oncolumnwidth={handleColumnWidth}
    headers={visibleHeaders}
    {allHeaders}
    {selectedCount}
    {selectableCount}
    onselectall={handleHeaderSelectAll}
    onclearselection={handleHeaderClearSelection}
  />
  {#if stickyTrail.length > 0}
    <!-- いま見ている行の祖先を、行と同じ形のまま見出しの下に 1 段ずつ積む（深い所へ
         スクロールするたびに増える）。写しは操作できない（inert）。押すとその行へ移る。 -->
    <div class="StickyTrail">
      {#if $tree_ancestors === "trail"}
        <!-- パンくず。押すとその行へ移る。 -->
        <div class="StickyBreadcrumb" role="group" aria-label="上の階層">
          {#each stickyTrail as trailRow, index (trailRow.path)}
            {#if index > 0}<span class="StickyBreadcrumbSeparator" aria-hidden="true">/</span>{/if}
            <button
              type="button"
              class="StickyBreadcrumbItem"
              class:Current={index === stickyTrail.length - 1}
              onclick={() => moveToRow(trailRow.id, trailRow.path)}
              >{trailRow.node.data.name || "（名前なし）"}</button
            >
          {/each}
        </div>
      {:else}
        <div class="StickyTrailContent" role="group" aria-label="上の階層">
          {#each stickyTrail as trailRow (trailRow.path)}
            <div
              class="StickyRow"
              role="button"
              tabindex="0"
              aria-label={trailRow.node.data.name || "（名前なし）"}
              onclick={() => moveToRow(trailRow.id, trailRow.path)}
              onkeydown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                moveToRow(trailRow.id, trailRow.path);
              }}
            >
              <div class="StickyRowCopy" inert>
                <TreeTableRow
                  row={trailRow}
                  stickyCopy
                  headers={visibleHeaders}
                  selected={$selected_ids.has(trailRow.id)}
                  {isDark}
                  inheritedDueDate={inheritedDueDateMap.get(trailRow.path) ?? ""}
                  nodePath={nodePathMap.get(trailRow.path) ?? ""}
                  sharedPlaces={occurrenceIndex.get(trailRow.id) ?? []}
                  lineNumber={lineNumberMap.get(trailRow.path) ?? 0}
                />
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
  <div class="RowHeightProbe" aria-hidden="true" bind:this={rowHeightProbe}></div>
  <div class="RowsTop" aria-hidden="true" bind:this={rowsTopMarker}></div>
  {#if rows.length > 0}
    <!-- key は経路。多親ノードは親ごとに複数行に出るので id では重複する。
         描かない行は、同じ高さの空白（RowGap）で置き換える。 -->
    {#each renderItems as item (item.kind === "row" ? rows[item.index].path : `gap:${item.start}`)}
      {#if item.kind === "gap"}
        <div
          class="RowGap"
          aria-hidden="true"
          style:height={`calc(var(--tree-row-height, 36px) * ${item.count})`}
        ></div>
      {:else}
        {@const row = rows[item.index]}
        <TreeTableRow
          {row}
          animateEnter={enteringRowPaths.has(row.path)}
          ariaRowIndex={item.index + 2}
          isPrimaryOccurrence={row.isPrimaryOccurrence}
          headers={visibleHeaders}
          selected={$selected_ids.has(row.id)}
          bulkSelectionActive={$bulk_selection_active}
          isAnchor={$selection_anchor_id === row.id}
          anyMultiSelected={selectionSize > 1}
          {isDark}
          canDrop={canDropTarget}
          canMoveUp={row.canMoveUp}
          canMoveDown={row.canMoveDown}
          canIndent={row.canIndent}
          canOutdent={row.canOutdent}
          bulkCanMove={canSiblingMove}
          bulkCanTreeOp={canTreeOp}
          bulkCanOutdent={canBulkOutdent}
          inheritedDueDate={inheritedDueDateMap.get(row.path) ?? ""}
          nodePath={nodePathMap.get(row.path) ?? ""}
          sharedPlaces={occurrenceIndex.get(row.id) ?? []}
          outsideFilter={$pinned_ids.has(row.id)}
          filterState={$filter_states ? ($filter_states.get(row.id) ?? "none") : undefined}
          pathLevels={guidePath.through.get(row.path) ?? NO_PATH_LEVELS}
          pathEnd={guidePath.ends.has(row.path)}
          lineNumber={lineNumberMap.get(row.path) ?? 0}
          isTabStop={row.path === tabStopRowPath}
          isEchoRow={row.id === activeRowId && row.path !== $active_row_path}
          onselect={handleSelectRow}
          onnavigate={handleRowNavigate}
          ontogglecheckbox={handleToggleCheckbox}
          ontoggle={handleToggleRow}
          oncommit={handleCommit}
          onreorder={handleReorder}
          onmoveup={handleMoveUp}
          onmovedown={handleMoveDown}
          onmoveto={handleMoveTo}
          onindenttask={handleIndentTask}
          onoutdenttask={handleOutdentTask}
          onaddbelow={handleAddBelow}
          onaddchild={handleAddChild}
          ondeletetask={requestDelete}
          onrestoretask={requestRestore}
          onpermanentdeletetask={requestPermanentDelete}
          oncopytask={handleCopyTask}
          oncuttask={handleCutTask}
          onpastetask={handlePasteTask}
        />
      {/if}
    {/each}
  {:else}
    <div class="EmptyState">
      {#if hasNoTasks}
        <svg class="EmptyIcon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2M12 12v4M10 14h4"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <p class="EmptyTitle">ノードがありません</p>
        <p class="EmptyHint">ヘッダーの + ボタンか、右クリックメニューからノードを追加できます</p>
      {:else if $filter.search_memo?.length && $bodies_status === "loading" && !$bodies_slow}
        <!-- 読み込みが速ければ、何も出さずに結果を待つ（「読み込み中」が一瞬出て消えるのを避ける）。 -->
      {:else if $filter.search_memo?.length && $bodies_status === "loading"}
        <!-- 本文の検索は、全ノードの本文を読み終えるまで確定しない。読む間は「一致なし」と
             言わない（まだ探し終えていないだけ）。 -->
        <p class="EmptyTitle" role="status" data-testid="tree-body-loading">
          本文を読み込み中です…
        </p>
        <p class="EmptyHint">読み込みが終わると、本文も含めた検索結果が表示されます</p>
      {:else}
        <svg class="EmptyIcon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <circle
            cx="11"
            cy="11"
            r="8"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <path
            d="M21 21l-4.35-4.35"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <p class="EmptyTitle">一致するノードがありません</p>
        <p class="EmptyHint">フィルターの条件を変更してください</p>
      {/if}
    </div>
  {/if}
  {#if $hidden_settled_count > 0}
    <!-- 隠していることを一覧の側で言う。表示の切り替えはツールバーにもあるが、
         隠れていると気づかなければ探しに行けない。一覧の下に固定して、スクロールしても
         見えるようにする。表示しているときも「表示中」と出して、隠す側へ戻れるようにする。 -->
    <div class="SettledFooter" role="status" data-testid="hidden-settled">
      <span>完了・キャンセル {$hidden_settled_count} 件を非表示</span>
      <button type="button" class="SettledFooterAction" onclick={() => show_completed.set(true)}
        >表示する</button
      >
    </div>
  {:else if $show_completed && $shown_settled_count > 0}
    <div class="SettledFooter" role="status" data-testid="shown-settled">
      <span>完了・キャンセル {$shown_settled_count} 件を表示中</span>
      <button type="button" class="SettledFooterAction" onclick={() => show_completed.set(false)}
        >隠す</button
      >
    </div>
  {/if}
</div>

<Dialog
  show={showDeleteConfirm}
  toggle={toggleDeleteConfirm}
  header={deleteDialogHeader}
  content={deleteDialogContent}
  ok={deleteDialogOk}
  danger={deleteDialogDanger}
  caution={true}
  callback={confirmDelete}
/>

<Modal
  show={Boolean(pendingDrop)}
  toggle={() => {
    if (!dropBusy) pendingDrop = null;
  }}
  width="21rem"
  height="auto"
  label="ドロップ操作を選択"
>
  <div class="DropChoice">
    <h2>ドロップ操作</h2>
    <p>選択した {pendingDrop?.draggedIds.length ?? 0} 件をどう配置しますか？</p>
    <div class="ui-dialog-actions">
      <button
        type="button"
        class="ui-action"
        disabled={dropBusy}
        onclick={() => (pendingDrop = null)}>キャンセル</button
      >
      <button type="button" class="ui-action" disabled={dropBusy} onclick={() => finishDrop("copy")}
        >子孫もコピー</button
      >
      <button
        type="button"
        class="ui-action primary"
        disabled={dropBusy}
        onclick={() => finishDrop("move")}>移動</button
      >
    </div>
  </div>
</Modal>
{#if bulkPlace}
  <BulkPlaceDialog items={bulkPlace} onclose={() => (bulkPlace = null)} />
{/if}
{#if moveDialog}
  <MoveNodeDialog nodeId={moveDialog.id} path={moveDialog.path} onclose={closeMoveDialog} />
{/if}

<ArchiveScopeDialog
  target={archiveScopeTarget}
  oncancel={() => (archiveScopeTarget = null)}
  onedge={() => {
    const target = archiveScopeTarget;
    archiveScopeTarget = null;
    // 片付くのはこの行だけ。同じノードの別の行は残るので、隣を探すときに除かない。
    selectNeighborOf([], target.path);
    void application.archiveEdgeWithNotice(target.id, target.path);
  }}
  onnode={() => {
    const target = archiveScopeTarget;
    archiveScopeTarget = null;
    selectNeighborOf([target.id], target.path);
    void application.archiveWithNotice([target.id]);
  }}
/>
<BulkActionBar
  count={selectionSize}
  onbulkstatus={handleBulkStatus}
  onbulksetdate={handleBulkSetDate}
  onbulkcleardate={handleBulkClearDate}
  onbulkcopy={handleBulkDuplicate}
  onbulktags={handleBulkTags}
  onbulkplace={handleBulkPlace}
  tags={[...$tag_index.keys()].sort()}
  onclearselection={() => clearSelection()}
/>

<style>
  /* ファイルを運んでいるあいだ、一覧に落とせることを枠で示す。 */
  .FileDropActive {
    outline: 2px dashed var(--theme-color-Primary-main);
    outline-offset: -2px;
  }
  .DropChoice {
    padding: var(--sp4);
    color: var(--fg-default);
    background: var(--canvas-default);
  }
  .DropChoice h2 {
    margin: 0;
    padding-right: var(--modal-close-space);
    font-size: var(--font-title-md);
  }
  .TableRoot {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    /* 列の最小幅は各セルが持っていて、はみ出した分はこの要素が横スクロール
       する。ここに「列数 × 3rem」の下限を置くと、ガント表示などでペインが
       狭いときにペイン（overflow:hidden）からはみ出して右端が切れる。 */
    min-width: 0;
    overflow-y: auto;
    position: relative;
    /* Establish a stacking context so the absolutely-positioned column
       resizers (z-index: 10000) and the sticky header/trail are scoped to
       this subtree. Without it those high z-indexes compete globally and the
       resizer lines render ABOVE a Modal's body-level mask (z-index: 9999),
       making the column dividers show through an open modal. A low z-index
       keeps the whole tree below modals/overlays while preserving the
       internal ordering of header > resizer > rows. */
    z-index: 0;
  }
  .RowHeightProbe {
    position: absolute;
    top: 0;
    left: 0;
    width: 0;
    height: var(--tree-row-height, 36px);
    visibility: hidden;
    pointer-events: none;
  }
  .RowsTop,
  .RowGap {
    /* 縦並びの flex なので、既定では中身の無い空白が縮められてしまう。 */
    flex-shrink: 0;
  }
  .StickyTrail {
    /* 見出しの下に積む祖先の段。各段の名前は、その行の名前と同じ位置から始める。 */
    position: sticky;
    top: 2.25rem;
    z-index: 9998;
    height: 0;
    overflow: visible;
    pointer-events: none;
  }
  .StickyTrailContent {
    pointer-events: auto;
    border-bottom: 1px solid var(--theme-color-Main-dark);
    box-shadow: var(--shadow-popover);
  }
  .StickyBreadcrumb {
    display: flex;
    align-items: center;
    gap: var(--sp1);
    box-sizing: border-box;
    height: var(--tree-row-height, 36px);
    padding: 0 var(--sp3);
    pointer-events: auto;
    background-color: var(--theme-color-Main-main);
    border-bottom: 1px solid var(--theme-color-Main-dark);
    color: var(--theme-color-Sub-main);
    font-size: var(--font-body-sm);
  }
  .StickyBreadcrumbItem {
    min-width: 0;
    padding: 0 var(--sp1);
    overflow: hidden;
    border: 0;
    border-radius: var(--shape-sm);
    background: transparent;
    color: inherit;
    font: inherit;
    text-overflow: ellipsis;
    white-space: nowrap;
    opacity: 0.78;
    cursor: pointer;
  }
  .StickyBreadcrumbItem:hover {
    background-color: var(--hover-bg);
    opacity: 1;
  }
  .StickyBreadcrumbItem.Current {
    opacity: 1;
    font-weight: 700;
    color: var(--theme-color-Primary-dark);
  }
  .StickyBreadcrumbSeparator {
    flex-shrink: 0;
    opacity: 0.55;
  }
  .StickyRow {
    background-color: var(--theme-color-Main-main);
    cursor: pointer;
  }
  .StickyRow:hover {
    background-color: var(--hover-bg);
  }
  .StickyRow:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .StickyRowCopy {
    pointer-events: none;
  }
  .TableRoot :global(.Resizer) {
    position: absolute;
    top: 0;
    width: 5px;
    cursor: col-resize;
    user-select: none;
    z-index: 10000;
  }
  .TableRoot :global(.HandlingResizer::before),
  .TableRoot :global(.Resizer:hover::before) {
    content: "";
    position: absolute;
    top: 0;
    left: 2px;
    width: 2px;
    height: 100%;
    background-color: var(--theme-color-Primary-main);
    opacity: 0.9;
  }
  .EmptyState {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp2);
    padding: 3rem var(--sp7);
    color: var(--theme-color-Sub-dark);
    user-select: none;
  }
  .EmptyIcon {
    width: 2.25rem;
    height: 2.25rem;
    opacity: 0.35;
    stroke: var(--theme-color-Sub-dark);
  }
  .EmptyTitle {
    margin: 0;
    font-size: 0.75rem;
    font-weight: 600;
    opacity: 0.6;
  }
  .SettledFooter {
    position: sticky;
    bottom: 0;
    /* 行（選んだ行・メニューを開いた行は前に出る）より上に重ねる。 */
    z-index: 9997;
    display: flex;
    align-items: center;
    gap: var(--sp2);
    padding: var(--sp1) var(--sp3);
    border-top: 1px solid var(--border-muted);
    background-color: var(--canvas-default);
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .SettledFooterAction {
    border: none;
    background: transparent;
    padding: 2px var(--sp1);
    border-radius: var(--shape-xs);
    color: var(--theme-color-Primary-text);
    font-size: inherit;
    cursor: pointer;
  }
  .SettledFooterAction:hover {
    background-color: var(--hover-bg);
  }
  .SettledFooterAction:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: var(--focus-ring-offset);
  }
  .EmptyHint {
    margin: 0;
    font-size: var(--font-label-md);
    opacity: 0.45;
    text-align: center;
  }
</style>
