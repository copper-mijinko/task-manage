<script>
  import { getContext, tick } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import {
    buildColumns,
    columnLayout,
    columnScrollLeft,
    collectMatches,
    parentPathOf,
    resolvePath,
  } from "@features/overview/utils/columns";
  import {
    column_widths,
    COLUMN_WIDTH_MIN,
    COLUMN_WIDTH_MAX,
  } from "@features/overview/stores/column_widths";
  import { filter, table_selected_id } from "@stores";
  import { evaluateFilter, hasActiveFilter } from "@features/tasks/utils/tree_control";
  import {
    active_row_path,
    pending_rename_id,
    selected_ids,
    selectOnly,
    selectRange,
    selectAll,
    toggleSelection,
    selection_anchor_id,
  } from "@stores/ui";
  import { navigation_history } from "@stores/navigation_history";
  import { inbox_count } from "@features/inbox/stores/inbox";
  import { statusLabel } from "@lib/utils/status_labels";
  import { showNotice } from "@stores/notice";
  import { userErrorMessage } from "@lib/utils/error_messages";
  import TaskMenu from "@features/tasks/components/TaskMenu.svelte";
  import { nodeMenu } from "@features/tasks/utils/node_menu";
  import { MENU_ICON } from "@features/tasks/utils/menu_icons";
  import { getTopLevelSelection } from "@features/tasks/utils/tree_control";

  /**
   * カラム表示。Mac の Finder のカラム表示と同じ動きに寄せる。
   *
   * - 1 本目の列に範囲の根の子を並べ、選んだノードが子を持てば、その中身を次の列に出す
   * - 選択は一覧・マップと同じもの（`active_row_path`・`selected_ids`）。いま操作している列の
   *   選択は強く、手前の列の「通ってきた項目」は弱く塗る。ペインから離れると全部弱くする
   * - ↑↓ で列の中、→ で中身の列へ（先頭を選ぶ）、← で親へ。Alt+↑↓・Home・End で端へ
   * - 列の何もない所を押すと、その列の親を選ぶ（列の中の選択を外す）
   * - 列の境目をドラッグして幅を変える。Alt を押しながらだと全部の列。ダブルクリックで中身に
   *   合わせる（Alt を押しながらだと全部の列）
   * - 下の帯に、選んでいるノードまでの道と、列の項目の数を出す
   * - 右クリック・メニューキーで一覧と同じノードのメニュー。Delete でアーカイブ、Ctrl+C/X/V、
   *   Ctrl+Enter で子、Ctrl+Shift+N でこの列に足す。選んでいる項目をもう一度押して少し
   *   待つと名前の変更（Finder と同じ）
   * - ドラッグで移す（項目の上 1/3 は前、真ん中は中へ、下 1/3 は後ろ。列の何もない所は
   *   その列の中へ）。運んだまま中身のある項目や畳んだ帯に留まると、その列が開く。
   *   Ctrl を押しながら落とすと、いまの場所はそのままに、そこにも置く（多親）
   *
   * 確認や選ぶダイアログ（落とし方・移動先・アーカイブの範囲・完全削除）は一覧のものを使う
   * （`tree` = 隠して描いたままの TreeTable に頼む）。
   */
  /** @type {{ tree?: any }} */
  let { tree = null } = $props();
  const application = getContext(TREEGRID_APPLICATION);
  const tree_data = application.tree;
  const copied = application.copied;
  const knowledgeStore = application.knowledgeId;
  const filtered = application.filtered;
  const filter_states = application.filter_states;
  const records = application.records;

  column_widths.load();

  let viewport = $state();
  let viewportWidth = $state(0);
  /** 名前を変えている項目の経路。 */
  let renaming = $state(null);
  let renameText = $state("");
  let renameInput = $state();

  let root = $derived($filtered ?? null);
  let resolved = $derived(resolvePath(root, $active_row_path));
  /** いま選んでいる項目の経路（木でたどれるところまで）。 */
  let current = $derived(resolved.path);
  let columns = $derived(buildColumns(root, current));
  // 選んでいた項目が消えたら（足したのを元に戻した・ほかの窓で消した・絞り込みで外れた）、
  // 残っているいちばん近い祖先に居る（根まで飛ぶと、どこにいたのか分からなくなる）。
  // 一覧はそのとき根の行へ戻すので、その直前に居た経路を覚えておいて縮める。
  let lastPath = "";
  $effect.pre(() => {
    const path = $active_row_path ?? "";
    if (!root) return;
    const before = lastPath;
    lastPath = path;
    if (!before || before === path) return;
    const landedOnRoot = !path || path === root.id;
    const was = resolvePath(root, before);
    if (landedOnRoot && was.path !== before && was.nodes.length > 1) {
      lastPath = was.path;
      active_row_path.set(was.path);
    }
  });
  /** いま操作している列（選んだ項目がある列。根を選んでいれば 1 本目）。 */
  let activeColumn = $derived(Math.max(0, resolved.nodes.length - 2));
  let currentColumn = $derived(columns[activeColumn]);
  /** 複数選んでいるか（いま操作している列の中で）。 */
  let multi = $derived($selected_ids.size > 1);

  const nameOf = (node) => node?.data?.name || "（名前なし）";
  const parentCount = (id) => $records?.[id]?.parents?.length ?? 0;
  /** 「薄くする」で絞っているときの当たり方（"match" | "path" | "none"）。絞っていなければ空。 */
  const dimState = (id) => ($filter_states ? ($filter_states.get(id) ?? "none") : "");

  /** 一覧に戻ったとき、その行まで開いておく（一覧の閉じた枝の中だと見えない）。 */
  function openInList(path) {
    const parts = path.split("/");
    for (let end = 1; end < parts.length; end += 1)
      application.closed.delete(parts.slice(0, end).join("/"));
  }

  /**
   * 項目を選ぶ。Shift は列の中で範囲、Ctrl（Mac は ⌘）は 1 つずつ足し引き。
   * 選んだ項目へフォーカスを移す（キーで続けて動けるように）。
   */
  async function choose(columnIndex, item, { shift = false, ctrl = false, focus = true } = {}) {
    if (!item) return;
    const column = columns[columnIndex];
    if (shift && $selection_anchor_id && column) {
      selectRange(
        item.node.id,
        column.items.map((entry) => entry.node.id),
        column.items.map((entry) => ({ id: entry.node.id, path: entry.path })),
        item.path
      );
    } else if (ctrl) {
      toggleSelection(item.node.id);
    } else {
      selectOnly(item.node.id, item.path);
    }
    active_row_path.set(item.path);
    openInList(item.path);
    navigation_history.pushSelection();
    if (focus) await focusPath(item.path);
  }

  /** 経路の項目（根なら 1 本目の列）を選ぶ。 */
  async function chooseByPath(path) {
    if (!root) return;
    if (path === root.id) {
      selectOnly(root.id, root.id);
      active_row_path.set(root.id);
      navigation_history.pushSelection();
      await focusPath(columns[0]?.items[0]?.path);
      return;
    }
    for (const [index, column] of columns.entries()) {
      const item = column.items.find((entry) => entry.path === path);
      if (item) return choose(index, item);
    }
  }

  // ── 絞り込みの一致の一覧 ──
  // ツリーとマップは、絞り込むと合うものが一度に見える。カラムは選んだ道の上しか
  // 見えないので、絞っているあいだは合うノードを場所つきで並べる（Finder の検索と同じ）。
  // 「列で見る」で、同じ絞り込みのまま列に戻せる。
  let filtering = $derived(hasActiveFilter($filter));
  let matches = $derived(
    filtering
      ? collectMatches(
          root,
          // 列の型は使う所だけを持つが、渡すのは一覧の投影の木そのもの（データは全部ある）。
          (node) => evaluateFilter(/** @type {any} */ (node.data), node.id, $filter, []).all
        )
      : []
  );
  let browseColumns = $state(false);
  // 絞り込みを外したら、次に絞ったときはまた一致の一覧から。
  $effect.pre(() => {
    if (!filtering) browseColumns = false;
  });
  let showResults = $derived(filtering && !browseColumns);
  let resultList = $state();
  const placeOf = (match) => match.ancestors.map(nameOf).join(" › ") || nameOf(root);

  function chooseMatch(match, { focus = true } = {}) {
    selectOnly(match.node.id, match.path);
    active_row_path.set(match.path);
    openInList(match.path);
    navigation_history.pushSelection();
    if (focus) void focusResult(match.path);
  }
  /** 一致を列で開く（その場所まで列をたどる）。 */
  async function openMatch(match) {
    chooseMatch(match, { focus: false });
    browseColumns = true;
    await focusPath(match.path);
  }
  async function focusResult(path) {
    await tick();
    resultList?.querySelector(`[data-path="${CSS.escape(path)}"]`)?.focus({ preventScroll: true });
    resultList
      ?.querySelector(`[data-path="${CSS.escape(path)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }
  function onResultKeydown(event, index, match) {
    if (event.isComposing) return;
    const last = matches.length - 1;
    const step = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: last }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      const next = matches[Math.max(0, Math.min(last, step))];
      if (next) chooseMatch(next);
    } else if (event.key === "Enter" || event.key === "ArrowRight") {
      event.preventDefault();
      void openMatch(match);
    }
  }

  async function focusPath(path) {
    if (!path) return;
    await tick();
    const element = viewport?.querySelector(`[data-path="${CSS.escape(path)}"]`);
    element?.focus({ preventScroll: true });
    // 縦だけ寄せる（横は列ごとに下で送る。scrollIntoView だと横も動いて、送りと取り合う）。
    const list = element?.closest(".List");
    if (element && list) {
      const top = element.offsetTop - list.offsetTop;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (top + element.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = top + element.offsetHeight - list.clientHeight;
    }
  }

  // ── 押して少し待つと名前の変更（Finder と同じ） ──
  // 選んでいる項目（フォーカスもそこ）をもう一度押したときだけ。ダブルクリック・キー・
  // ドラッグ・ほかを押したらやめる。
  const RENAME_DELAY_MS = 700;
  let renameArmed = null;
  let renameTimer = null;
  function cancelArmedRename() {
    clearTimeout(renameTimer);
    renameTimer = null;
    renameArmed = null;
  }
  function onItemPointerDown(event, item) {
    cancelArmedRename();
    if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey)
      return;
    if (item.path === current && !multi && document.activeElement === event.currentTarget)
      renameArmed = item.path;
  }

  function onItemClick(event, columnIndex, item) {
    if (renaming === item.path) return;
    if (renameArmed === item.path) {
      clearTimeout(renameTimer);
      renameTimer = setTimeout(() => {
        renameTimer = null;
        if (renameArmed === item.path && current === item.path) startRename(item);
        renameArmed = null;
      }, RENAME_DELAY_MS);
      return;
    }
    if (item.node.cycleReference) {
      // 循環で打ち切った項目: 実際に置いてある所へ移る（中身はそこで見る）。
      void application.navigateToNode(item.node.id).then((outcome) => {
        if (outcome?.error) showNotice(outcome.error);
      });
      return;
    }
    void choose(columnIndex, item, {
      shift: event.shiftKey,
      ctrl: event.ctrlKey || event.metaKey,
    });
  }

  /** 列の何もない所を押したら、その列の親を選ぶ（Finder と同じ）。 */
  function onColumnBackground(event, columnIndex) {
    if (event.target !== event.currentTarget) return;
    const column = columns[columnIndex];
    if (!column) return;
    void chooseByPath(column.parentPath).then(() => {
      // 親の項目（手前の列）へフォーカスを置く。根なら列そのもの。
      const target = columnIndex > 0 ? column.parentPath : null;
      if (target) void focusPath(target);
      else event.currentTarget?.focus?.();
    });
  }

  function onItemKeydown(event, columnIndex, index, item) {
    if (renaming) return;
    cancelArmedRename();
    if (handleCommandKey(event, columnIndex, item)) return;
    const column = columns[columnIndex];
    const items = column.items;
    const ctrl = event.ctrlKey || event.metaKey;
    const move = (target) => {
      event.preventDefault();
      void choose(columnIndex, target, { shift: event.shiftKey });
    };
    switch (event.key) {
      case "ArrowDown":
        if (event.altKey) return move(items.at(-1));
        return move(items[index + 1]);
      case "ArrowUp":
        if (event.altKey) return move(items[0]);
        return move(items[index - 1]);
      case "Home":
        return move(items[0]);
      case "End":
        return move(items.at(-1));
      case "ArrowRight": {
        event.preventDefault();
        if (!item.opens) return;
        const next = columns[columnIndex + 1];
        const first = next?.items[0] ?? {
          node: item.node.children[0],
          path: `${item.path}/${item.node.children[0].id}`,
        };
        void choose(columnIndex + 1, first);
        return;
      }
      case "ArrowLeft": {
        event.preventDefault();
        if (columnIndex === 0) return;
        const parentPath = parentPathOf(item.path);
        const parent = columns[columnIndex - 1]?.items.find((entry) => entry.path === parentPath);
        if (parent) void choose(columnIndex - 1, parent);
        return;
      }
      case "Enter":
      case "F2":
        if (ctrl || event.shiftKey || event.altKey) return;
        event.preventDefault();
        startRename(item);
        return;
      case "a":
      case "A":
        if (!ctrl) return;
        event.preventDefault();
        selectAll(items.map((entry) => entry.node.id));
        return;
    }
  }

  /**
   * 一覧と同じ操作のキー。受け持ったら true。
   * Delete（Ctrl+Backspace も）でアーカイブ、Ctrl+C/X/V、Ctrl+Enter で子を足す、
   * Ctrl+Shift+N でこの列に足す（Finder の「新規フォルダ」）、メニューキー・Shift+F10 でメニュー。
   */
  function handleCommandKey(event, columnIndex, item) {
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const target = { id: item.node.id, path: item.path };
    let run = null;
    if (key === "Delete" || (key === "Backspace" && ctrl)) run = () => tree?.deleteSelection();
    else if (ctrl && !event.shiftKey && key === "c") run = () => application.copy();
    else if (ctrl && !event.shiftKey && key === "x") run = () => application.cut();
    else if (ctrl && !event.shiftKey && key === "v")
      run = () => tree?.runNodeAction("pasteTask", target);
    else if (ctrl && key === "Enter") run = () => tree?.runNodeAction("addChild", target);
    else if (ctrl && event.shiftKey && key === "n")
      run = () => tree?.runNodeAction("addBelow", target);
    else if (key === "ContextMenu" || (key === "F10" && event.shiftKey)) {
      const rect = event.currentTarget.getBoundingClientRect();
      run = () => openMenu(item, { x: rect.left + 16, y: rect.bottom });
    }
    if (!run || item.node.cycleReference) return false;
    event.preventDefault();
    event.stopPropagation();
    run();
    return true;
  }

  // ── ノードのメニュー（一覧の行と同じもの。まとまりと順番は node_menu.ts の決まり） ──
  let menu = $state(null);
  function menuItemsFor(item) {
    const id = item.node.id;
    const record = $records?.[id];
    const archived = Boolean(item.node.archived || record?.archived);
    const protectedNode = Boolean(application.isProtected?.(id));
    const isMulti = $selected_ids.size > 1 && $selected_ids.has(id);
    const count = isMulti ? `${$selected_ids.size}件 ` : "";
    const isToday = Boolean(record?.today);
    const knowledgeId = $knowledgeStore ?? null;
    const inKnowledge = Boolean(record?.parents?.some((parent) => parent.id === knowledgeId));
    const knowledgeReason = !knowledgeId
      ? "ナレッジの置き場所がありません"
      : id === knowledgeId
        ? "このノードがナレッジの置き場所です"
        : inKnowledge
          ? "すでにナレッジにあります"
          : isMulti
            ? "1 行ずつ行います"
            : "";
    return nodeMenu({
      name: [
        {
          title: "名前を変更",
          action: "rename",
          shortcut: "Enter",
          disabled: isMulti || archived || protectedNode,
          icon: MENU_ICON.rename,
        },
      ],
      add: [
        {
          title: "下にノードを追加",
          action: "addBelow",
          shortcut: "Ctrl+Shift+N",
          disabled: isMulti || archived,
          icon: MENU_ICON.addBelow,
        },
        {
          title: "子ノードを追加",
          action: "addChild",
          shortcut: "Ctrl+Enter",
          disabled: isMulti || archived,
          icon: MENU_ICON.addChild,
        },
      ],
      clipboard: [
        {
          title: `${count}切り取り`,
          action: "cutTask",
          shortcut: "Ctrl+X",
          disabled: archived || protectedNode,
          icon: MENU_ICON.cut,
        },
        { title: `${count}コピー`, action: "copyTask", shortcut: "Ctrl+C", icon: MENU_ICON.copy },
        {
          title: "子ノードとして貼り付け",
          action: "pasteTask",
          shortcut: "Ctrl+V",
          disabled: archived || $copied.length === 0,
          icon: MENU_ICON.paste,
        },
      ],
      place: [
        ...(protectedNode
          ? []
          : [
              {
                title: `${count}移動…`,
                action: "moveTo",
                disabled: archived,
                icon: MENU_ICON.moveTo,
              },
            ]),
        ...(!isMulti && !protectedNode && (record?.parents?.length ?? 0) > 1
          ? [{ title: "この親から外す", action: "detach", icon: MENU_ICON.detach }]
          : []),
      ],
      mark: protectedNode
        ? []
        : [
            {
              title: isToday ? "今日から外す" : "今日に入れる",
              action: isToday ? "unsetToday" : "setToday",
              icon: MENU_ICON.today,
            },
            {
              title: "ナレッジにも置く",
              action: "addToKnowledge",
              disabled: Boolean(knowledgeReason),
              disabledReason: knowledgeReason,
              icon: MENU_ICON.knowledge,
            },
          ],
      open: [
        {
          title: "別のウィンドウで開く",
          action: "openWindow",
          shortcut: "中クリック",
          disabled: isMulti,
          icon: MENU_ICON.openWindow,
        },
        {
          title: "添付のフォルダを開く",
          action: "openAttachmentsFolder",
          disabled: isMulti,
          icon: MENU_ICON.attachmentsFolder,
        },
      ],
      remove: protectedNode
        ? []
        : archived
          ? [
              { title: `${count}復元`, action: "restoreTask", icon: MENU_ICON.restore },
              {
                title: `${count}完全に削除`,
                action: "permanentDeleteTask",
                icon: MENU_ICON.trash,
                danger: true,
              },
            ]
          : [
              {
                title: `${count}アーカイブ`,
                action: "deleteTask",
                shortcut: "Delete",
                icon: MENU_ICON.archive,
                caution: true,
              },
              {
                title: `${count}完全に削除`,
                action: "permanentDeleteTask",
                icon: MENU_ICON.trash,
                danger: true,
              },
            ],
    });
  }
  /** 根（1 本目の列の何もない所）のメニュー: 足す・貼り付けるだけ。 */
  function rootMenuItems() {
    return nodeMenu({
      add: [{ title: "ノードを追加", action: "addChild", icon: MENU_ICON.addChild }],
      clipboard: [
        {
          title: "ここに貼り付け",
          action: "pasteTask",
          shortcut: "Ctrl+V",
          disabled: $copied.length === 0,
          icon: MENU_ICON.paste,
        },
      ],
    });
  }
  function openMenu(item, point) {
    cancelArmedRename();
    menu = {
      target: item ? { id: item.node.id, path: item.path } : { id: root.id, path: root.id },
      item,
      name: item ? nameOf(item.node) : nameOf(root),
      items: item ? menuItemsFor(item) : rootMenuItems(),
      // メニューの幅（約 14rem）が右に収まらなければ左へ開く。
      position:
        point.x + 224 > window.innerWidth
          ? { x: point.x, y: point.y, position: "left" }
          : { x: point.x, y: point.y, position: "right" },
    };
  }
  function onItemContextMenu(event, columnIndex, item) {
    event.preventDefault();
    event.stopPropagation();
    if (item.node.cycleReference) return;
    // 複数選んだ中で開いたら、選択はそのままメニューを選んだもの全部に効かせる（一覧と同じ）。
    if (!$selected_ids.has(item.node.id) || $selected_ids.size <= 1)
      void choose(columnIndex, item, { focus: false });
    openMenu(item, { x: event.clientX, y: event.clientY });
  }
  /** 列の何もない所の右クリック: その列の親（根なら根）のメニュー。 */
  function onColumnContextMenu(event, columnIndex) {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    const column = columns[columnIndex];
    if (!column) return;
    const parentItem =
      columnIndex > 0
        ? columns[columnIndex - 1]?.items.find((entry) => entry.path === column.parentPath)
        : null;
    if (parentItem) void choose(columnIndex - 1, parentItem, { focus: false });
    else void chooseByPath(root.id);
    openMenu(parentItem ?? null, { x: event.clientX, y: event.clientY });
  }
  async function onMenuAction({ action }) {
    const current = menu;
    menu = null;
    if (!current) return;
    const { target, item } = current;
    if (action === "rename") {
      if (item) startRename(item);
      return;
    }
    if (tree?.runNodeAction(action, target)) return;
    const name = $records?.[target.id]?.name ?? current.name;
    if (action === "setToday") await application.setToday([target.id], true);
    else if (action === "unsetToday") await application.setToday([target.id], false);
    else if (action === "addToKnowledge") await application.addToKnowledge([target.id]);
    else if (action === "detach") await application.detach(target.id, target.path);
    else if (action === "openWindow") application.openDetail(target.id, name, target.path);
    else if (action === "openAttachmentsFolder")
      await Promise.resolve(application.openAssetFolder(target.id)).catch((error) =>
        showNotice(userErrorMessage(error))
      );
  }

  // ── ドラッグで移す ──
  const SPRING_DELAY_MS = 700;
  /** 運んでいるもの: { ids, path }。 */
  let dragging = $state(null);
  /** 落とし先の目印: { path, zone: "before" | "into" | "after" }（列の背景は path = 列の親）。 */
  let dropTarget = $state(null);
  let springTimer = null;
  let springPath = null;
  function cancelSpring() {
    clearTimeout(springTimer);
    springTimer = null;
    springPath = null;
  }
  /** 留まったら開く（同じ所に留まっているあいだは数え直さない）。 */
  function springOpen(path, open) {
    if (springPath === path) return;
    cancelSpring();
    springPath = path;
    springTimer = setTimeout(() => {
      springTimer = null;
      if (dragging) open();
    }, SPRING_DELAY_MS);
  }
  function canDrag(item) {
    return (
      !item.node.cycleReference &&
      !item.node.archived &&
      !$records?.[item.node.id]?.archived &&
      !application.isProtected?.(item.node.id)
    );
  }
  function onDragStart(event, item) {
    cancelArmedRename();
    if (!canDrag(item)) {
      event.preventDefault();
      return;
    }
    const whole = $tree_data?.data;
    const ids =
      whole && $selected_ids.has(item.node.id) && $selected_ids.size > 1
        ? getTopLevelSelection(whole, $selected_ids)
        : [item.node.id];
    dragging = { ids, path: item.path };
    // Ctrl で落とすと「そこにも置く」（link）。許す効果に入れておかないと落とせない。
    event.dataTransfer.effectAllowed = "all";
    event.dataTransfer.setData(
      "text/plain",
      ids.length > 1 ? `${ids.length}件のノード` : nameOf(item.node)
    );
  }
  function onDragEnd() {
    dragging = null;
    dropTarget = null;
    cancelSpring();
  }
  // 運んでいる途中で列が開き直す（ばねで開く）と、掴んだ項目が描き直されて消え、その
  // 項目に dragend が届かない。運び終えるとマウスの移動がまた届くので、そこで片付ける
  // （運んでいるあいだはマウスの移動は来ない）。
  function onWindowMouseMove() {
    if (dragging) onDragEnd();
  }
  /** 運んでいるもの（とその中）へは落とせない。 */
  function dropAllowed(path) {
    if (!dragging) return false;
    return !path.split("/").some((id) => dragging.ids.includes(id));
  }
  function onItemDragOver(event, columnIndex, item) {
    if (!dragging) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const y = event.clientY - rect.top;
    const ctrl = event.ctrlKey || event.metaKey;
    // Ctrl（そこにも置く）は中へだけ。中身の列を開ける項目は、真ん中を広めに取る。
    let zone = "into";
    if (!ctrl && y < rect.height / 3) zone = "before";
    else if (!ctrl && y > (rect.height * 2) / 3) zone = "after";
    const targetPath = zone === "into" ? item.path : parentPathOf(item.path);
    if (item.node.cycleReference || !targetPath || !dropAllowed(targetPath)) {
      dropTarget = null;
      cancelSpring();
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = ctrl ? "link" : "move";
    dropTarget = { path: item.path, zone };
    if (zone === "into" && item.opens && item.path !== current)
      springOpen(item.path, () => choose(columnIndex, item, { focus: false }));
    else cancelSpring();
  }
  function onColumnDragOver(event, columnIndex) {
    if (!dragging || event.target !== event.currentTarget) return;
    const column = columns[columnIndex];
    if (!column || !dropAllowed(column.parentPath)) {
      dropTarget = null;
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = event.ctrlKey || event.metaKey ? "link" : "move";
    dropTarget = { path: column.parentPath, zone: "into", background: true };
    cancelSpring();
  }
  function onStripDragOver(event, path) {
    if (!dragging || !path) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "none";
    dropTarget = null;
    springOpen(`strip:${path}`, () => chooseByPath(path));
  }
  function onDragLeave(event) {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    dropTarget = null;
  }
  async function onDrop(event) {
    const drop = dropTarget;
    const carried = dragging;
    onDragEnd();
    if (!drop || !carried) return;
    event.preventDefault();
    event.stopPropagation();
    const targetPath = drop.path;
    const targetId = targetPath.split("/").at(-1);
    if (event.ctrlKey || event.metaKey) {
      // いまの場所はそのままに、そこにも置く（多親）。中へだけ。
      await application.placeMany(
        carried.ids.map((id) => ({ id })),
        drop.zone === "into" ? targetId : parentPathOf(targetPath).split("/").at(-1),
        "link"
      );
      return;
    }
    // 一覧と同じく「移動／子孫もコピー」を選んでもらう。
    tree?.requestDrop({
      draggedIds: [...carried.ids],
      draggedPath: carried.path,
      targetId,
      targetPath,
      mode: drop.zone === "before" ? "insert" : drop.zone === "after" ? "insert_after" : "append",
    });
  }

  // ── 名前の変更（Enter・F2。足したノードはそのまま名前を入れる） ──
  function startRename(item) {
    if (!item || item.node.cycleReference || application.isProtected?.(item.node.id)) return;
    renaming = item.path;
    renameText = $records?.[item.node.id]?.name ?? item.node.data.name ?? "";
    void tick().then(() => {
      renameInput?.focus();
      renameInput?.select();
    });
  }
  async function finishRename(commit) {
    const path = renaming;
    if (!path) return;
    const id = path.split("/").at(-1);
    renaming = null;
    const value = renameText.trim();
    if (!commit || !value) {
      // 足したばかりで名前を入れずにやめたら、足したことも取り消す。
      if (application.isFreshNode?.(id)) await application.cancelCreation(id);
    } else if (value !== ($records?.[id]?.name ?? "")) {
      await application.updateMany({ name: value }, [id]);
    }
    await focusPath(path);
  }
  function onRenameKeydown(event) {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void finishRename(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      void finishRename(false);
    }
  }
  // 足したノードの名前入力を、カラム表示に出ていればここで受ける（一覧は隠れている）。
  $effect(() => {
    const id = $pending_rename_id;
    if (!id || !current.endsWith(`/${id}`)) return;
    const item = currentColumn?.items.find((entry) => entry.path === current);
    if (!item) return;
    queueMicrotask(() => {
      pending_rename_id.set(undefined);
      startRename(item);
    });
  });

  /**
   * 列の並べ方。開いて見せるのは右の 3 本（いま操作している列と、開いた中身の列を含む）。
   * それより上の親の列は、親があるとわかる細い帯に畳む（一覧のペインは詳細ペインと
   * 分け合うので、全部を開くと名前が読めない幅になる）。
   */
  let layout = $derived(
    columnLayout(
      columns.map((_, index) => column_widths.widthOf($column_widths, index)),
      activeColumn,
      viewportWidth
    )
  );
  let shownWidths = $derived(layout.widths);
  /** 右の余白の幅: 最後の列の始まりまで送れるだけ（列が全部収まっていれば要らない）。 */
  let filler = $derived.by(() => {
    const widths = shownWidths;
    const total = widths.reduce((sum, width) => sum + width, 0);
    if (total <= viewportWidth) return 0;
    return Math.max(0, viewportWidth - (widths.at(-1) ?? 0));
  });
  // 選んだ項目と、開いた列が見えるように横へ送る（Finder と同じく右端を見せる）。
  // 送る位置は列の境目にそろえる。途中で止めると、左の列が名前の切れた細い帯で残り、
  // 閉じた列のように見える。
  $effect(() => {
    void columns.length;
    void current;
    void tick().then(() => {
      if (!viewport) return;
      const left = columnScrollLeft(
        columns.map((_, index) => {
          const column = columnElement(index);
          const start = column?.offsetLeft ?? 0;
          return { start, end: start + (column?.offsetWidth ?? 0) };
        }),
        activeColumn,
        viewport.scrollLeft,
        viewport.clientWidth
      );
      if (left !== null) viewport.scrollTo({ left, behavior: "smooth" });
    });
  });

  // 下の道が並びきらないとき、切れた左端をぼかす。
  let trailElement = $state();
  let trailWidth = $state(0);
  let trailClipped = $state(false);
  $effect(() => {
    void trail;
    void trailWidth;
    void tick().then(() => {
      // 右寄せで並べるので、はみ出しは左に出る（scrollWidth には出ない）。先頭の位置で見る。
      const first = trailElement?.firstElementChild;
      if (first)
        trailClipped =
          first.getBoundingClientRect().left < trailElement.getBoundingClientRect().left - 1;
    });
  });

  /** 列の要素（「…」にまとめて描いていない列は null）。 */
  const columnElement = (index) =>
    viewport?.querySelector(`[data-column-index="${index}"]`) ?? null;
  /** 「…」の帯にまとめた列で通ってきた項目（古い順）。 */
  let mergedSteps = $derived(
    columns
      .slice(0, layout.merged)
      .map((column) => column.items.find((item) => item.path === column.trailPath))
      .filter(Boolean)
  );

  // ── 列の幅 ──
  let resizing = null;
  function startResize(event, index) {
    if (event.button !== 0) return;
    event.preventDefault();
    const all = event.altKey;
    // 縮めて見せている列は、見えている幅からつかむ（いきなり広がらないように）。
    const start = shownWidths[index] ?? column_widths.widthOf($column_widths, index);
    resizing = { index, all, x: event.clientX, start };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function moveResize(event) {
    if (!resizing) return;
    const width = resizing.start + event.clientX - resizing.x;
    if (resizing.all) column_widths.setAll(width, false);
    else column_widths.setOne(resizing.index, width, false);
  }
  function endResize() {
    if (!resizing) return;
    resizing = null;
    column_widths.save();
  }
  /** 列の中身（いちばん長い名前）に合う幅。 */
  function fittedWidth(index) {
    const column = columnElement(index);
    if (!column) return null;
    let widest = 0;
    for (const item of column.querySelectorAll(".Item")) {
      const name = item.querySelector(".Name");
      const extra = item.scrollWidth - (name?.clientWidth ?? 0);
      widest = Math.max(widest, (name?.scrollWidth ?? 0) + extra);
    }
    return Math.min(COLUMN_WIDTH_MAX, Math.max(COLUMN_WIDTH_MIN, Math.ceil(widest) + 12));
  }
  function fitColumns(event, index) {
    event.preventDefault();
    if (event.altKey) {
      /** @type {Record<number, number>} */
      const widths = {};
      columns.forEach((_, i) => {
        const width = fittedWidth(i);
        if (width) widths[i] = width;
      });
      column_widths.setMany(widths);
      return;
    }
    const width = fittedWidth(index);
    if (width) column_widths.setOne(index, width);
  }
  function onResizeKey(event, index) {
    const step = event.shiftKey ? 40 : 10;
    const width = column_widths.widthOf($column_widths, index);
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const next = width + (event.key === "ArrowRight" ? step : -step);
      if (event.altKey) column_widths.setAll(next);
      else column_widths.setOne(index, next);
    }
  }

  // ── 下の帯: 選んでいるノードまでの道と、項目の数 ──
  let trail = $derived(
    resolved.nodes.map((node, index) => ({
      node,
      path: resolved.nodes
        .slice(0, index + 1)
        .map((item) => item.id)
        .join("/"),
    }))
  );
  let countLabel = $derived.by(() => {
    const total = currentColumn?.items.length ?? 0;
    if (multi) return `${total} 項目中 ${$selected_ids.size} 項目を選択`;
    return `${total} 項目`;
  });
</script>

<svelte:window onmousemove={onWindowMouseMove} />

<section class="ColumnView" aria-label="カラム表示">
  {#if !root}
    <p class="Empty">表示できるノードがありません</p>
  {:else}
    {#if filtering}
      <div class="MatchBar" role="status">
        <span class="MatchCount">{matches.length} 件が一致</span>
        <button
          type="button"
          class="MatchSwitch"
          onclick={() => {
            browseColumns = !browseColumns;
            if (!browseColumns) void focusResult($active_row_path);
          }}>{showResults ? "列で見る" : "一致を並べて見る"}</button
        >
      </div>
    {/if}
    {#if showResults}
      <div
        class="ResultList"
        role="listbox"
        aria-label="絞り込みに合うノード"
        tabindex="-1"
        bind:this={resultList}
      >
        {#if matches.length === 0}
          <p class="ColumnEmpty">合うノードはありません</p>
        {/if}
        {#each matches as match, index (match.path)}
          {@const isCurrent = match.path === current}
          <div
            class="Item Result"
            class:Current={isCurrent}
            role="option"
            aria-selected={isCurrent}
            tabindex={isCurrent || (index === 0 && !matches.some((m) => m.path === current))
              ? 0
              : -1}
            data-path={match.path}
            data-node-id={match.node.id}
            data-status={match.node.data.status ?? ""}
            title={`${nameOf(match.node)}\n${placeOf(match)}\nダブルクリック・Enter で列で開く`}
            onclick={() => chooseMatch(match)}
            ondblclick={() => openMatch(match)}
            onkeydown={(event) => onResultKeydown(event, index, match)}
          >
            <span class="StatusDot" aria-hidden="true"></span>
            <span class="ResultText">
              <span class="Name">{nameOf(match.node)}</span>
              <span class="Place">{placeOf(match)}</span>
            </span>
            {#if parentCount(match.node.id) > 1}
              <span class="Badge" title={`親が ${parentCount(match.node.id)} つあります`}
                >親 {parentCount(match.node.id)}</span
              >
            {/if}
          </div>
        {/each}
      </div>
    {:else}
      <div class="Columns" bind:this={viewport} bind:clientWidth={viewportWidth}>
        {#each columns as column, columnIndex (column.parentPath)}
          {@const width = shownWidths[columnIndex]}
          {#if layout.merged && columnIndex < layout.merged - 1}
            <!-- 「…」の帯にまとめた列は描かない。 -->
          {:else if layout.merged && columnIndex === layout.merged - 1}
            {@const names = mergedSteps.map((step) => nameOf(step.node)).join(" › ")}
            <!-- 並びきらない古い親の帯は 1 本にまとめる。押すと、まとめた中のいちばん近い親に戻る。 -->
            <button
              type="button"
              class="Column Collapsed Merged"
              style:width={`${width}px`}
              title={`${names}（${mergedSteps.length} 階層）`}
              aria-label={`まとめて畳んだ ${mergedSteps.length} 階層: ${names}。「${nameOf(mergedSteps.at(-1)?.node)}」に戻る`}
              data-column-index={columnIndex}
              onclick={() => mergedSteps.length && chooseByPath(mergedSteps.at(-1).path)}
              ondragover={(event) => onStripDragOver(event, mergedSteps.at(-1)?.path)}
            >
              <span class="CollapsedName" aria-hidden="true">…</span>
              <span class="MergedCount" aria-hidden="true">{mergedSteps.length}</span>
            </button>
          {:else if columnIndex < layout.firstShown}
            {@const step = column.items.find((item) => item.path === column.trailPath)}
            <!-- 畳んだ親の列: 通ってきた項目の名前を縦に出す。押すとその列まで戻って開く。 -->
            <button
              type="button"
              class="Column Collapsed"
              style:width={`${width}px`}
              title={`「${nameOf(step?.node)}」に戻る`}
              aria-label={`畳んだ列: 「${nameOf(step?.node)}」に戻る`}
              data-column-index={columnIndex}
              onclick={() => step && chooseByPath(step.path)}
              ondragover={(event) => onStripDragOver(event, step?.path)}
            >
              <span class="CollapsedName">{nameOf(step?.node)}</span>
            </button>
          {:else}
            <div class="Column" style:width={`${width}px`} data-column-index={columnIndex}>
              <div
                class="List"
                role="listbox"
                tabindex="-1"
                aria-label={`${nameOf(column.parent)} の中身`}
                aria-multiselectable="true"
                class:DropInto={dropTarget?.background && dropTarget.path === column.parentPath}
                onclick={(event) => onColumnBackground(event, columnIndex)}
                oncontextmenu={(event) => onColumnContextMenu(event, columnIndex)}
                ondragover={(event) => onColumnDragOver(event, columnIndex)}
                ondragleave={onDragLeave}
                ondrop={onDrop}
                onkeydown={() => {}}
              >
                {#if column.items.length === 0}
                  <p class="ColumnEmpty">空です</p>
                {/if}
                {#each column.items as item, index (item.path)}
                  {@const isCurrent =
                    columnIndex === activeColumn &&
                    (item.path === current || (multi && $selected_ids.has(item.node.id)))}
                  {@const isTrail = !isCurrent && item.path === column.trailPath}
                  {@const dim = dimState(item.node.id)}
                  <div
                    class="Item"
                    class:Current={isCurrent}
                    class:Trail={isTrail}
                    class:Cycle={item.node.cycleReference}
                    class:Archived={item.node.archived}
                    class:DimPath={dim === "path"}
                    class:DimNone={dim === "none"}
                    role="option"
                    aria-selected={isCurrent || isTrail}
                    tabindex={item.path === current ||
                    (current === root.id && columnIndex === 0 && index === 0)
                      ? 0
                      : -1}
                    data-path={item.path}
                    data-node-id={item.node.id}
                    data-status={item.node.data.status ?? ""}
                    title={[
                      nameOf(item.node),
                      item.node.data.status ? statusLabel(item.node.data.status) : "",
                      item.node.cycleReference ? "循環: 押すと置いてある所へ移る" : "",
                    ]
                      .filter(Boolean)
                      .join("\n")}
                    class:Dragging={dragging?.ids.includes(item.node.id) &&
                      dragging.path.split("/").at(-2) === column.parent.id}
                    class:DropBefore={dropTarget?.path === item.path &&
                      dropTarget.zone === "before"}
                    class:DropInto={dropTarget?.path === item.path &&
                      dropTarget.zone === "into" &&
                      !dropTarget.background}
                    class:DropAfter={dropTarget?.path === item.path && dropTarget.zone === "after"}
                    draggable={canDrag(item) && renaming !== item.path ? "true" : "false"}
                    onpointerdown={(event) => onItemPointerDown(event, item)}
                    onclick={(event) => onItemClick(event, columnIndex, item)}
                    ondblclick={cancelArmedRename}
                    oncontextmenu={(event) => onItemContextMenu(event, columnIndex, item)}
                    ondragstart={(event) => onDragStart(event, item)}
                    ondragend={onDragEnd}
                    ondragover={(event) => onItemDragOver(event, columnIndex, item)}
                    ondragleave={onDragLeave}
                    ondrop={onDrop}
                    onkeydown={(event) => onItemKeydown(event, columnIndex, index, item)}
                    onmousedown={(event) => {
                      // 中ボタンの自動スクロールに入らないようにする。
                      if (event.button === 1) event.preventDefault();
                    }}
                    onauxclick={(event) => {
                      // ホイール（中ボタン）を押すと別のウィンドウで開く（一覧の行と同じ）。
                      if (event.button !== 1) return;
                      event.preventDefault();
                      application.openDetail(item.node.id, nameOf(item.node), item.path);
                    }}
                  >
                    <span class="StatusDot" aria-hidden="true"></span>
                    {#if renaming === item.path}
                      <input
                        class="Rename"
                        aria-label="ノード名"
                        bind:this={renameInput}
                        bind:value={renameText}
                        onkeydown={onRenameKeydown}
                        onclick={(event) => event.stopPropagation()}
                        onblur={() => finishRename(true)}
                      />
                    {:else}
                      <span class="Name">{nameOf(item.node)}</span>
                    {/if}
                    {#if item.node.cycleReference}
                      <span class="Badge">循環</span>
                    {:else if parentCount(item.node.id) > 1}
                      <span class="Badge" title={`親が ${parentCount(item.node.id)} つあります`}
                        >親 {parentCount(item.node.id)}</span
                      >
                    {/if}
                    {#if application.isInbox?.(item.node.id) && $inbox_count}
                      <span class="Badge Count">{$inbox_count}</span>
                    {/if}
                    {#if item.opens}
                      <svg class="Chevron" viewBox="0 0 16 16" aria-hidden="true"
                        ><path d="M6 3.5 10.5 8 6 12.5" /></svg
                      >
                    {/if}
                  </div>
                {/each}
              </div>
              <!-- 列の境目: ドラッグで幅、ダブルクリックで中身に合わせる（Alt で全部の列）。
               キーでも ← → で幅を変えられる。 -->
              <button
                type="button"
                class="Resizer"
                aria-label={`「${nameOf(column.parent)}」の列の幅（${width}px）`}
                title="ドラッグで幅を変える・ダブルクリックで中身に合わせる（Alt で全部の列）"
                onpointerdown={(event) => startResize(event, columnIndex)}
                onpointermove={moveResize}
                onpointerup={endResize}
                onpointercancel={endResize}
                ondblclick={(event) => fitColumns(event, columnIndex)}
                onkeydown={(event) => onResizeKey(event, columnIndex)}
              >
                <span class="Grip" aria-hidden="true"></span>
              </button>
            </div>
          {/if}
        {/each}
        <!-- 右の余白: どの列の始まりにも送れるようにする（いちばん右まで送ったところで
           止まると、左の列が途中で切れて残る）。 -->
        <div class="Filler" aria-hidden="true" style:width={`${filler}px`}></div>
      </div>
    {/if}
    <footer class="PathBar">
      <nav
        class="PathTrail"
        class:Clipped={trailClipped}
        aria-label="選んでいるノードまでの道"
        bind:this={trailElement}
        bind:clientWidth={trailWidth}
      >
        {#each trail as step, index (step.path)}
          {#if index > 0}<span class="PathSep" aria-hidden="true">›</span>{/if}
          <button
            type="button"
            class="PathStep"
            aria-current={index === trail.length - 1 ? "location" : undefined}
            onclick={() => chooseByPath(step.path)}>{nameOf(step.node)}</button
          >
        {/each}
      </nav>
      {#if !showResults}<span class="Count" role="status">{countLabel}</span>{/if}
    </footer>
  {/if}
  <TaskMenu
    menuItems={menu?.items ?? []}
    position={menu?.position}
    show={Boolean(menu)}
    taskText={menu?.name ?? ""}
    onaction={onMenuAction}
    onclose={() => (menu = null)}
  />
</section>

<style>
  .ColumnView {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
  }
  .Empty {
    margin: var(--sp4);
    color: var(--fg-muted);
  }
  .Columns {
    /* 列の位置（offsetLeft）を、この並びの左端から測る。 */
    position: relative;
    display: flex;
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto hidden;
  }
  /* 絞り込みの一致の一覧と、その切り替え。 */
  .MatchBar {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    min-height: var(--tap-min);
    padding: 0 var(--sp2);
    border-bottom: 1px solid var(--border-subtle, var(--theme-color-Main-dark));
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .MatchCount {
    flex: 1 1 auto;
  }
  .MatchSwitch {
    padding: 0 var(--sp2);
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--theme-color-Primary-main);
    font: inherit;
    cursor: pointer;
  }
  .MatchSwitch:hover {
    background-color: var(--hover-bg);
  }
  .MatchSwitch:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .ResultList {
    flex: 1 1 auto;
    min-height: 0;
    padding: var(--sp1);
    overflow: hidden auto;
    outline: none;
  }
  .Item.Result {
    padding-block: var(--sp1);
  }
  .ResultText {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    min-width: 0;
  }
  .Place {
    overflow: hidden;
    color: var(--fg-muted);
    font-size: var(--font-label-md);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .Item.Current .Place {
    color: inherit;
    opacity: 0.8;
  }
  .Filler {
    flex: none;
  }
  .Column {
    position: relative;
    box-sizing: border-box;
    display: flex;
    flex: none;
    min-height: 0;
    border-right: 1px solid var(--border-subtle, var(--theme-color-Main-dark));
  }
  /* 畳んだ親の列（帯）。中身はたどってきた項目の名前だけを縦書きで見せる。 */
  .Column.Collapsed {
    align-items: flex-start;
    justify-content: center;
    padding: var(--sp2) 0;
    border-top: none;
    border-bottom: none;
    border-left: none;
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 8%, transparent);
    color: var(--fg-muted);
    font: inherit;
    font-size: var(--font-label-md);
    cursor: pointer;
    overflow: hidden;
  }
  .Column.Collapsed:hover {
    background-color: var(--hover-bg);
    color: var(--fg-default);
  }
  .Column.Collapsed:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .Column.Merged {
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    gap: var(--sp1);
  }
  .MergedCount {
    font-size: var(--font-label-sm, 11px);
    font-variant-numeric: tabular-nums;
  }
  .CollapsedName {
    max-height: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    writing-mode: vertical-rl;
  }
  /* 運んでいるあいだの目印。前・後ろは線、中へは枠。 */
  .Item.Dragging {
    opacity: 0.5;
  }
  .Item.DropInto,
  .List.DropInto {
    outline: 2px solid var(--theme-color-Primary-main);
    outline-offset: -2px;
  }
  .Item.DropBefore {
    box-shadow: inset 0 2px 0 var(--theme-color-Primary-main);
  }
  .Item.DropAfter {
    box-shadow: inset 0 -2px 0 var(--theme-color-Primary-main);
  }
  .List {
    flex: 1 1 auto;
    min-width: 0;
    padding: var(--sp1);
    overflow: hidden auto;
    outline: none;
  }
  .ColumnEmpty {
    margin: var(--sp2);
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .Item {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    min-height: var(--tap-min);
    padding: 0 var(--sp1) 0 var(--sp2);
    border-radius: var(--shape-sm);
    color: var(--fg-default);
    font-size: var(--font-body-md);
    cursor: default;
    user-select: none;
    outline: none;
  }
  .Item:hover {
    background-color: var(--hover-bg);
  }
  .Item:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  /* 通ってきた項目（手前の列）と、ペインから離れたときの選択は弱く塗る。 */
  .Item.Trail,
  .Item.Current {
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 16%, transparent);
  }
  /* いま操作している列の選択は、ペインにフォーカスがあるときだけ強く塗る（Finder と同じ）。 */
  .ColumnView:focus-within .Item.Current {
    background-color: var(--accent-emphasis);
    color: var(--accent-on-emphasis);
  }
  .Name {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .Rename {
    flex: 1 1 auto;
    min-width: 0;
    height: 1.375rem;
    padding: 0 var(--sp1);
    border: 1px solid var(--theme-color-Primary-main);
    border-radius: var(--shape-xs);
    background: var(--theme-color-Main-light);
    color: var(--theme-color-Sub-main);
    font: inherit;
  }
  .Cycle .Name {
    font-style: italic;
    color: var(--fg-muted);
  }
  .Archived .Name {
    color: var(--fg-muted);
    text-decoration: line-through;
  }
  /* 「薄くする」で絞っているとき: 合う項目への道は少し、合わない項目はもっと薄く。 */
  .Item.DimPath > :not(.Rename) {
    opacity: 0.6;
  }
  .Item.DimNone > :not(.Rename) {
    opacity: 0.35;
  }
  .Item.DimPath:hover > *,
  .Item.DimNone:hover > *,
  .ColumnView:focus-within .Item.Current > * {
    opacity: 1;
  }
  .Badge {
    flex: none;
    color: inherit;
    opacity: 0.75;
    font-size: var(--font-label-sm);
  }
  .Badge.Count {
    min-width: 1.25rem;
    padding: 0 var(--sp1);
    border-radius: var(--shape-pill);
    background-color: color-mix(in srgb, currentcolor 16%, transparent);
    text-align: center;
  }
  .Chevron {
    flex: none;
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentcolor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.7;
  }
  .StatusDot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background-color: var(--border-default);
  }
  .Item[data-status="Open"] .StatusDot {
    background-color: var(--theme-color-Primary-main);
  }
  .Item[data-status="In Progress"] .StatusDot {
    background-color: var(--theme-color-Info-main);
  }
  .Item[data-status="Pending"] .StatusDot {
    background-color: var(--theme-color-Warning-main);
  }
  .Item[data-status="Completed"] .StatusDot,
  .Item[data-status="Canceled"] .StatusDot {
    background-color: var(--theme-color-Success-main);
  }
  /* 選んで塗った項目の上でも点が見えるように縁を付ける。 */
  .ColumnView:focus-within .Item.Current .StatusDot {
    box-shadow: 0 0 0 1px var(--accent-on-emphasis);
  }
  /* 列の境目。線そのものは列の右の罫線で、ここは掴む場所（下につまみを出す。Finder と同じ）。 */
  /* 最後の列のつまみは内側に置く（はみ出すと、収まっていても横のスクロールが出る）。
     いちばん後ろは右の余白（Filler）なので、その手前が最後の列。 */
  .Columns > .Column:nth-last-child(2) .Resizer {
    right: 0;
  }
  .Resizer {
    position: absolute;
    top: 0;
    right: -4px;
    bottom: 0;
    z-index: 1;
    width: 8px;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: col-resize;
    touch-action: none;
    outline: none;
  }
  .Resizer:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .Grip {
    position: absolute;
    bottom: var(--sp1);
    left: 1px;
    width: 6px;
    height: 14px;
    border-right: 1px solid var(--fg-muted);
    border-left: 1px solid var(--fg-muted);
    opacity: 0.5;
  }
  .Resizer:hover .Grip {
    opacity: 1;
  }
  .PathBar {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    min-height: var(--tap-min);
    padding: 0 var(--sp2);
    border-top: 1px solid var(--border-subtle, var(--theme-color-Main-dark));
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  /* 深いと並びきらないので、いまいる側（右端）を見せて、根の側を左で切る。 */
  .PathTrail {
    display: flex;
    flex: 1 1 auto;
    justify-content: flex-end;
    align-items: center;
    gap: 2px;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
  }
  .PathTrail.Clipped {
    /* マスクは不透明度だけを見るので、色は何でもよい（色の値の直書きを避けて currentcolor）。 */
    mask-image: linear-gradient(to right, transparent, currentcolor 2rem);
  }
  .PathStep {
    flex: none;
    min-width: 0;
    max-width: 12rem;
    padding: 0 var(--sp1);
    overflow: hidden;
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: inherit;
    font: inherit;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .PathStep:hover {
    background-color: var(--hover-bg);
    color: var(--fg-default);
  }
  .PathStep[aria-current="location"] {
    color: var(--fg-default);
  }
  .PathSep {
    flex: none;
  }
  .Count {
    flex: none;
    white-space: nowrap;
  }
</style>
