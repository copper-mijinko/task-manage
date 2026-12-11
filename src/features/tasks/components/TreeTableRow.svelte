<script module>
  // Multi-id drag payload. For a single-row drag this contains exactly one id;
  // for a multi-select drag it contains the top-level selected ancestors in DFS
  // order. Shared module state so dragOver/drop can see what's being dragged.
  let dragged_ids = [];
  // 掴んだ行の経路。多親ノードは同じ id の行が複数あるので、「どの辺を掴んだか」
  // は id では決まらない（単一行のドラッグでのみ意味を持つ）。
  let dragged_path;
</script>

<script>
  import { getContext } from "svelte";
  import { showNotice } from "@stores/notice";
  import { userErrorMessage } from "@lib/utils/error_messages";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  const application = getContext(TREEGRID_APPLICATION);
  import { date_time_format, tree_row_numbers } from "@stores/preferences";
  import { formatDateValue } from "@lib/utils/datetime_shortcuts";
  const tree_data = application.tree;

  import { selected_ids } from "@stores/ui";
  import { getNode, getTopLevelSelection } from "@features/tasks/utils/tree_control";
  import { ripple } from "@lib/actions";
  import TaskName from "@features/tasks/components/TaskName.svelte";
  import StatusSelect from "@features/tasks/components/StatusSelect.svelte";
  import { staleSince } from "@features/tasks/utils/stale";
  import { isoDate } from "@lib/utils/datetime_shortcuts";
  import DateInput from "@lib/primitives/DateInput.svelte";
  import { dueDateUrgency } from "@lib/utils/date_urgency";
  import { active_tag } from "@features/memos/stores/tags";
  import { normalizeTagList } from "@lib/utils/tags";

  /**
   * @typedef {Object} Props
   * @property {any} row
   * @property {any} [headers]
   * @property {boolean} [selected]
   * @property {boolean} [bulkSelectionActive]
   * @property {boolean} [isAnchor]
   * @property {boolean} [anyMultiSelected]
   * @property {boolean} [isTabStop] - roving tabindex。行は 1 つだけ Tab の停留点にする。全行が停留点だと、
テーブルを通り過ぎるだけで行数ぶん Tab を押すことになる。
   * @property {boolean} [isPrimaryOccurrence] - このノードの最初の出現か。多親ノードは親ごとに複数行に出るので、DOM の
`id` 属性は最初の行にだけ付ける（重複 id を作らないため）。他の行は
`data-node-id` で引ける。
   * @property {any} [sharedPlaces] - このノードが置かれている場所（親の名前）。2 つ以上なら共有ノード。
   * @property {boolean} [outsideFilter] - 絞り込み中に追加したので、条件に合わなくても表示している行。
   * @property {"match" | "path" | "none"} [filterState] - 「薄くする」で絞っているときの当たり方。
合う行への道（path）は少し、合わない行（none）はもっと薄くする。絞っていなければ undefined。
   * @property {number[]} [pathLevels] - 選んだ行への道が通しで通る段（その段の縦線を上から下まで濃くする）。
   * @property {boolean} [pathEnd] - 道がこの行で次の段へ降りる（縦線を中央で止め、横枝まで濃くする）。
   * @property {boolean} [isEchoRow] - いま操作している行と同じノードを指す、別の親の下の行。選択はノード単位
なので多親ノードを選ぶと出現がすべて選択色になるが、「同じものがここにも
ある」ことと「いま触っている行」は別物なので、こちらは弱く表示する。
いま触っている行は tabindex の停留点（`isTabStop`）と一致する。
   * @property {boolean} [isDark]
   * @property {any} [canDrop]
   * @property {boolean} [canMoveUp]
   * @property {boolean} [canMoveDown]
   * @property {boolean} [canIndent]
   * @property {boolean} [canOutdent]
   * @property {string} [inheritedDueDate]
   * @property {string} [nodePath]
   * @property {number} [lineNumber]
   * @property {boolean} [stickyCopy] 上に積んだ祖先の段として出す写し（経路・id を持たない）
   * @property {boolean} [animateEnter] - ツリーは見えている行だけを描くので、スクロールで現れた行は「新しい行」
ではない。そのときに出現アニメーションを流すと、スクロールのたびに
行がちらつく。本当に増えた行だけ true にする。
   * @property {any} [ariaRowIndex] - 描かれていない行も数えた、表の中での行番号（見出しが 1）。
   * @property {boolean} [bulkCanMove] - Capabilities for bulk operations (used when this row is part of multi-selection).
   * @property {boolean} [bulkCanTreeOp]
   * @property {boolean} [bulkCanOutdent]
   * @property {(detail?: any) => void} [onselect]
   * @property {(detail?: any) => void} [ontogglecheckbox]
   * @property {(detail?: any) => void} [ontoggle]
   * @property {(detail?: any) => void} [onnavigate]
   * @property {(detail?: any) => void} [oncommit]
   * @property {(detail?: any) => void} [onreorder]
   * @property {(detail?: any) => void} [onaddbelow]
   * @property {(detail?: any) => void} [onaddchild]
   * @property {(detail?: any) => void} [onmoveup]
   * @property {(detail?: any) => void} [onmovedown]
   * @property {(detail?: any) => void} [onmoveto]
   * @property {(detail?: any) => void} [onindenttask]
   * @property {(detail?: any) => void} [onoutdenttask]
   * @property {(detail?: any) => void} [ondeletetask]
   * @property {(detail?: any) => void} [onrestoretask]
   * @property {(detail?: any) => void} [onpermanentdeletetask]
   * @property {(detail?: any) => void} [oncopytask]
   * @property {(detail?: any) => void} [oncuttask]
   * @property {(detail?: any) => void} [onpastetask]
   */

  /** @type {Props} */
  let {
    row,
    headers = [],
    selected = false,
    bulkSelectionActive = false,
    isAnchor = false,
    anyMultiSelected = false,
    isTabStop = false,
    isPrimaryOccurrence = true,
    sharedPlaces = [],
    outsideFilter = false,
    filterState = undefined,
    pathLevels = [],
    pathEnd = false,
    isEchoRow = false,
    isDark = false,
    canDrop = () => false,
    canMoveUp = false,
    canMoveDown = false,
    canIndent = false,
    canOutdent = false,
    inheritedDueDate = "",
    nodePath = "",
    lineNumber = 0,
    stickyCopy = false,
    animateEnter = true,
    ariaRowIndex = undefined,
    bulkCanMove = false,
    bulkCanTreeOp = false,
    bulkCanOutdent = false,
    onselect,
    ontogglecheckbox,
    ontoggle,
    onnavigate,
    oncommit,
    onreorder,
    onaddbelow,
    onaddchild,
    onmoveup,
    onmovedown,
    onmoveto,
    onindenttask,
    onoutdenttask,
    ondeletetask,
    onrestoretask,
    onpermanentdeletetask,
    oncopytask,
    oncuttask,
    onpastetask,
  } = $props();

  let taskName = $state();

  let dragOverType = $state();
  let isDragging = $state(false);
  let isMenuOpen = $state(false);
  // ナレッジの置き場所が変わったら、行の印も変える。
  const knowledgeStore = application.knowledgeId;

  const COUNT_LABELS = { attachments: "添付" };

  /** 添付の件数。未設定は 0 件として扱う。 */
  function countCellValue(headerName) {
    const value = data[headerName];
    return Array.isArray(value) ? value.length : Number(value) || 0;
  }

  function displayCellValue(headerName) {
    const value = data[headerName];
    if (headerName === "attachments" && value == null) {
      return 0;
    }
    return Array.isArray(value) ? value.length : (value ?? "");
  }

  function select(e) {
    e.stopPropagation();
    onselect?.({
      id,
      path,
      shiftKey: !!e.shiftKey,
      ctrlKey: !!(e.ctrlKey || e.metaKey),
    });
  }

  function toggleCheckbox(e) {
    e.stopPropagation();
    ontogglecheckbox?.({
      id,
      path,
      shiftKey: !!e.shiftKey,
      ctrlKey: !!(e.ctrlKey || e.metaKey),
    });
  }

  function toggle(e) {
    e.stopPropagation();
    ontoggle?.({ id, path });
  }

  /**
   * treegrid の矢印キー移動。行の並びや親子関係は TreeTable 側しか持って
   * いないので、ここでは「どのキーが来たか」だけを伝えて移動は任せる。
   */
  const NAVIGATION_KEYS = new Set([
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
  ]);

  /**
   * 行そのものにフォーカスがあるときの編集キー。アウトライナーと同じ割り当てで、
   * メニューを開かずにノードを足し・動かし・名前を変えられるようにする
   * （以前はどれも「…」メニューかツールバーからしかできなかった）。
   * 行の中のボタンや入力欄にフォーカスがあるときは、それぞれの操作に任せる。
   * 実行したら true。
   */
  function handleEditKey(e) {
    if (e.target !== e.currentTarget || e.isComposing) return false;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const isRootRow = depth === 0 || application.isProtected(id);
    if (e.key === "F2" && plain && !e.shiftKey) {
      if (!isArchived && !inMulti) taskName?.startRename();
      return true;
    }
    if (e.key === "Enter" && !e.altKey && !e.shiftKey) {
      if (isArchived || inMulti) return true;
      // Ctrl+Enter は子に追加。ルート行には兄弟が作れないので Enter も子に追加。
      if (e.ctrlKey || e.metaKey || isRootRow) onaddchild?.({ id, path });
      else onaddbelow?.({ id, path });
      return true;
    }
    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // できないとき（先頭の行のインデントなど）は通常の Tab に任せ、グリッドの
      // 外へ出られるようにする。
      if (e.shiftKey ? !effectiveCanOutdent : !effectiveCanIndent) return false;
      if (e.shiftKey) onoutdenttask?.({ id, path });
      else onindenttask?.({ id, path });
      return true;
    }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.key === "ArrowUp" && effectiveCanMoveUp) onmoveup?.({ id, path });
      if (e.key === "ArrowDown" && effectiveCanMoveDown) onmovedown?.({ id, path });
      return true;
    }
    return false;
  }

  function isTextEntry(target) {
    return (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.matches("input, textarea, select"))
    );
  }

  function handleKeydown(e) {
    if (handleEditKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // 名前などを入力している欄からの Space・矢印キーは、その欄の文字の操作に使う
    // （行の選択・移動に取らない）。
    if (e.target !== e.currentTarget && isTextEntry(e.target)) return;
    // 行の中のボタン（…・ステータス・日付）の Space は、そのボタンを押す（Enter と同じ）。
    // 以前は行の選択に取られ、Space ではボタンが開かなかった。
    if (
      e.key === " " &&
      e.target !== e.currentTarget &&
      e.target instanceof Element &&
      e.target.closest("button, a[href], select, [role='button']")
    )
      return;
    if (e.key === " ") {
      e.preventDefault();
      select(e);
      return;
    }
    // 修飾キー付きは既存のショートカット（Ctrl+↑ の移動など）に譲る。
    if (!NAVIGATION_KEYS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    onnavigate?.({ id, path, key: e.key, shiftKey: e.shiftKey });
  }

  function commitData(key, value) {
    // archived 行は読み取り専用（仕様）。subscribe 経路で誤って入った
    // commit を捨て、データ層を変えない。archived 配下の子も対象に含める。
    if (isArchived) return;
    oncommit?.({
      id,
      patch: {
        [key]: value,
      },
    });
  }

  function dragStart(e) {
    if (isArchived || application.isProtected(id) || depth === 0) {
      e.preventDefault();
      return;
    }
    isDragging = true;

    // Multi-row drag: only when this row is part of an existing multi-selection.
    // Otherwise it's a single-row drag (and the selection is left alone).
    const treeRoot = $tree_data?.data;
    if (treeRoot && $selected_ids.has(id) && $selected_ids.size > 1) {
      dragged_ids = getTopLevelSelection(treeRoot, $selected_ids);
      dragged_path = path;
    } else {
      dragged_ids = [id];
      dragged_path = path;
    }

    const name_tag = document.createElement("div");
    name_tag.classList.add("NameTag");
    name_tag.innerText = dragged_ids.length > 1 ? `${dragged_ids.length}件のノード` : data.name;
    document.body.appendChild(name_tag);

    const rem = parseFloat(window.getComputedStyle(document.documentElement).fontSize);
    e.dataTransfer.setDragImage(name_tag, -rem, -rem);
  }

  function dragEnd() {
    dragOverType = undefined;
    isDragging = false;
    document.querySelector(".NameTag")?.remove();
  }

  function dragOver(e) {
    e.preventDefault();

    if (dragged_ids.length === 0 || !dragged_ids.every((did) => canDrop(did, id))) {
      dragOverType = undefined;
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const h = rect.height;
    // Split the row into three zones:
    //  - top  third  → insert as elder sibling (before)
    //  - mid  third  → append as child
    //  - bot  third  → insert as younger sibling (after)
    if (y <= h / 3) {
      dragOverType = "DragOverTop";
    } else if (y >= (h * 2) / 3) {
      dragOverType = "DragOverBelow";
    } else {
      dragOverType = "DragOverBottom";
    }
    if (isArchived || (depth === 0 && dragOverType !== "DragOverBottom")) dragOverType = undefined;
  }

  function dragLeave() {
    dragOverType = undefined;
  }

  function dragDrop() {
    if (dragged_ids.length === 0 || !dragOverType) {
      return;
    }

    let mode;
    if (dragOverType === "DragOverTop") mode = "insert";
    else if (dragOverType === "DragOverBelow") mode = "insert_after";
    else mode = "append";

    onreorder?.({
      draggedIds: [...dragged_ids],
      draggedPath: dragged_path,
      targetId: id,
      targetPath: path,
      mode,
    });

    dragOverType = undefined;
    dragged_ids = [];
    dragged_path = undefined;
  }

  function openContextMenu(e) {
    e.preventDefault();
    e.stopPropagation();
    // If this row is part of an existing multi-selection, keep the selection
    // intact and let the menu act on the whole set. Otherwise reduce to this row.
    if (!$selected_ids.has(id)) {
      onselect?.({ id, path, shiftKey: false, ctrlKey: false });
    }
    taskName?.openMenuAt({
      x: e.clientX,
      y: e.clientY,
    });
  }
  /**
   * 行の中のコントロール（展開トグル・名前入力・行メニュー・ステータス・
   * 日付）が Tab の停留点になるかどうか。
   *
   * 行自体には roving tabindex が入っていたのに、行の中の操作要素は素の
   * まま（tabindex=0 相当）だったので、6 行のツリーで文書全体のタブ
   * ストップが 90 個あった。行数に比例するので、実データ規模ではツリーを
   * 通り過ぎるだけで数百回 Tab を押すことになる。
   *
   * いま操作している行のコントロールだけを停留点にする。矢印キーでの行移動
   * は既に実装されているので（handleKeydown → TreeTable）、
   *   Tab でツリーに入る → その行の操作要素を Tab で辿れる → Tab で抜ける
   *   矢印キーで行を移ると、その行の操作要素が辿れるようになる
   * となり、編集経路を一切変えずにタブストップが行数に依存しなくなる。
   */
  let cellTabIndex = $derived(isTabStop ? 0 : -1);
  let id = $derived(row.id);
  let path = $derived(row.path);
  let node = $derived(row.node);
  let depth = $derived(row.depth);
  let data = $derived(node.data);
  let hasChildren = $derived(row.hasChildren);
  let expanded = $derived(row.expanded);
  // A row is treated as archived if it is archived itself OR sits under an
  // archived ancestor (computed by flattenVisibleTree). Children of an archived
  // task don't carry their own `archived` flag, so relying on node.archived
  // alone would wrongly let them be edited in the show-archived view.
  let isArchived = $derived(row.effectivelyArchived ?? !!node.archived);
  /** 進行中・保留のまま長く触れていないか。今日の日付は行ごとに一度だけ求める。 */
  const today = isoDate(new Date());
  let stale = $derived(
    staleSince(
      {
        status: data.status,
        updatedAt: data.updated,
        createdAt: data.created,
        archived: isArchived,
      },
      today
    )
  );
  // When this row is part of an active multi-selection, the right-click menu
  // routes actions to the bulk handlers. Use bulk capability flags so the menu
  // accurately reflects what the bulk handler can actually do.
  let inMulti = $derived(selected && anyMultiSelected);
  let effectiveCanMoveUp = $derived(inMulti ? bulkCanMove : canMoveUp);
  let effectiveCanMoveDown = $derived(inMulti ? bulkCanMove : canMoveDown);
  let effectiveCanIndent = $derived(inMulti ? bulkCanTreeOp : canIndent);
  let effectiveCanOutdent = $derived(inMulti ? bulkCanTreeOp && bulkCanOutdent : canOutdent);
  let selectionCountForMenu = $derived(inMulti ? $selected_ids.size : 1);
  let rowDueUrgency = $derived(
    dueDateUrgency(data["due date"] || inheritedDueDate, data["status"])
  );
  // ツリーのガイド線。祖先の段ごとの「まだ兄弟が続くか」と、自分が末っ子か。
  let guideLines = $derived(row.guideLines ?? []);
  let isLastSibling = $derived(row.isLastSibling ?? false);
  let rowTags = $derived(normalizeTagList(data.tags));
  // 列幅は限られるので、1 件だけ出し、残りは「+N」で示す（全件はセルの title と
  // 詳細ペインで確認できる）。以前は 2 件までは並べていたが、既定の列幅では
  // フォントによって 2 件目に押されて短いタグ名まで「…」になっていた。
  let visibleRowTags = $derived(rowTags.slice(0, 1));
  let hiddenRowTagCount = $derived(rowTags.length - visibleRowTags.length);

  // ノード名の三点リーダメニューで選ばれた操作を、行の操作として親へ渡す。
  // 経路も渡す。多親ノードでは「この行（辺）だけ」を片付ける選択があるので、
  // どの親の下の行なのかが要る。
  // マウスのホイール（中ボタン）を押すと、その行のノードを別のウィンドウで開く
  // （ブラウザでリンクを新しいタブで開くのと同じ）。選択は変えない。
  function preventMiddleScroll(event) {
    // 中ボタンの自動スクロールに入らないようにする。
    if (event.button === 1) event.preventDefault();
  }
  function openInWindowOnMiddleClick(event) {
    if (event.button !== 1 || stickyCopy) return;
    event.preventDefault();
    event.stopPropagation();
    application.openDetail(id, data.name, path);
  }

  function handleNameMenuAction({ action }) {
    const handlers = {
      addBelow: () => onaddbelow?.({ id, path }),
      addChild: () => onaddchild?.({ id, path }),
      toggleExpand: () => ontoggle?.({ id, path }),
      moveUp: () => onmoveup?.({ id, path }),
      moveDown: () => onmovedown?.({ id, path }),
      moveTo: () => onmoveto?.({ id, path }),
      indentTask: () => onindenttask?.({ id, path }),
      outdentTask: () => onoutdenttask?.({ id, path }),
      deleteTask: () => ondeletetask?.({ id, path }),
      restoreTask: () => onrestoretask?.({ id, path }),
      permanentDeleteTask: () => onpermanentdeletetask?.({ id }),
      copyTask: () => oncopytask?.({ id }),
      cutTask: () => oncuttask?.({ id }),
      pasteTask: () => onpastetask?.({ id, path }),
      addToKnowledge: () => application.addToKnowledge([id]),
      setToday: () => application.setToday([id], true),
      unsetToday: () => application.setToday([id], false),
      setKnowledge: () => application.setKnowledge(id),
      unsetKnowledge: () => application.setKnowledge(null),
      openWindow: () => application.openDetail(id, data.name, path),
      openAttachmentsFolder: () =>
        void Promise.resolve(application.openAssetFolder(id)).catch((error) =>
          showNotice(userErrorMessage(error))
        ),
    };
    handlers[action]?.();
  }
</script>

<div
  id={isPrimaryOccurrence && !stickyCopy ? id : undefined}
  data-node-id={stickyCopy ? undefined : id}
  data-row-path={stickyCopy ? undefined : path}
  role="row"
  class:TableRow={true}
  class:Selected={selected}
  class:EchoRow={isEchoRow}
  class:Anchor={isAnchor && anyMultiSelected}
  class:Dragging={isDragging}
  class:MenuOpen={isMenuOpen}
  class:DragOverTop={dragOverType === "DragOverTop"}
  class:DragOverBottom={dragOverType === "DragOverBottom"}
  class:DragOverBelow={dragOverType === "DragOverBelow"}
  class:OverdueRow={rowDueUrgency === "overdue"}
  class:DueSoonRow={rowDueUrgency === "today" || rowDueUrgency === "due-soon"}
  class:ArchivedRow={isArchived}
  class:RootRow={depth === 0}
  class:FilterPath={filterState === "path"}
  class:FilterNone={filterState === "none"}
  class:ParentRow={hasChildren}
  class:NoEnter={!animateEnter}
  style:--row-depth={depth}
  use:ripple
  tabindex={isTabStop ? 0 : -1}
  draggable="true"
  aria-level={depth + 1}
  aria-rowindex={ariaRowIndex}
  aria-selected={selected}
  aria-expanded={hasChildren ? expanded : undefined}
  onclick={select}
  onmousedown={preventMiddleScroll}
  onauxclick={openInWindowOnMiddleClick}
  onkeydown={handleKeydown}
  ondragstart={dragStart}
  ondragend={dragEnd}
  ondragover={dragOver}
  ondragleave={dragLeave}
  ondrop={dragDrop}
  oncontextmenu={openContextMenu}
>
  <div
    class="CheckboxCell"
    class:Visible={selected || anyMultiSelected}
    class:HasCheckbox={depth > 0}
    role="gridcell"
    tabindex="-1"
    draggable="false"
    onclick={(event) => event.stopPropagation()}
    onkeydown={(event) => event.stopPropagation()}
    ondragstart={(event) => {
      event.stopPropagation();
      event.preventDefault();
    }}
  >
    <!-- 行番号は既定で出さない（全行に数字が並んでうるさかった）。設定の「行番号」で出せる。
         この欄はホバー・選択でチェックボックスになる。 -->
    {#if $tree_row_numbers && lineNumber > 0}
      <span class="RowNumber" aria-hidden="true" data-page-search-skip>{lineNumber}</span>
    {/if}
    {#if depth > 0}
      <!-- 当たり判定はセル全体、グリフは本文に見合う大きさ（.CheckboxHit）。 -->
      <label class="CheckboxHit">
        <input
          type="checkbox"
          class="RowCheckbox"
          checked={selected}
          aria-label="選択"
          title="選択"
          tabindex={cellTabIndex}
          onclick={toggleCheckbox}
          onkeydown={(event) => event.stopPropagation()}
        />
      </label>
    {/if}
  </div>
  {#each headers as header, i}
    <div class:TableData={true} data-column={header.name} role="gridcell" style:z-index={i + 100}>
      {#if header.name == "name"}
        {#each Array(depth) as _, level}
          <div
            class:TreeLine={true}
            class:ParentLine={level === depth - 1}
            class:GuideEnd={level === depth - 1 && isLastSibling}
            class:GuideHidden={level < depth - 1 && !guideLines[level]}
            style="flex-shrink: 0"
          >
            {#if pathLevels.includes(level)}
              <span class="PathGuide"></span>
            {/if}
            {#if pathEnd && level === depth - 1}
              <span class="PathGuide PathEnd"></span>
            {/if}
          </div>
        {/each}
        {#if hasChildren}
          <button
            class:Expanded={expanded}
            class:ExpandButton={true}
            tabindex={cellTabIndex}
            style="flex-shrink: 0"
            aria-label={expanded ? "ノードを折りたたむ" : "ノードを展開"}
            onclick={toggle}
          >
            <svg viewBox="-12 0 32 32" xmlns="http://www.w3.org/2000/svg"
              ><path
                d="M0.88 23.28c-0.2 0-0.44-0.080-0.6-0.24-0.32-0.32-0.32-0.84 0-1.2l5.76-5.84-5.8-5.84c-0.32-0.32-0.32-0.84 0-1.2 0.32-0.32 0.84-0.32 1.2 0l6.44 6.44c0.16 0.16 0.24 0.36 0.24 0.6s-0.080 0.44-0.24 0.6l-6.4 6.44c-0.2 0.16-0.4 0.24-0.6 0.24z"
              ></path>
            </svg>
          </button>
        {:else}
          <!-- 子を持たない行は開閉ボタンぶんの幅だけ空ける。全行に書類
               アイコンを並べると、字下げより先にアイコンの列が目に入って
               階層が読みにくくなる。 -->
          <div class:Space={true} aria-hidden="true"></div>
        {/if}
        <!-- 同じノードが複数の場所に出ていることを示す印。コピーで増えた別ノード
             とは、この印の有無で見分ける。印の有無で名前の位置がずれると比べに
             くいので、印が無い行でも同じ幅の枠を空けておく。 -->
        <!-- 同じノードが複数の場所に出ているかを示す印。コピーで増えた別ノード
             とは、この印で見分ける。ツリーは左上から右下へ伸びるので、複数の
             ときは「1 つのノードが右へ分かれて現れる」形。1 か所だけのときも
             同じ幅・同じ絵柄の点を置き、行ごとに名前の開始位置がずれないように
             する（ずれると 1 段ぶんの字下げと紛らわしい）。 -->
        {#if sharedPlaces.length > 1}
          <span
            class="SharedMark"
            role="img"
            aria-label={`同じノードが${sharedPlaces.length}か所にあります: ${sharedPlaces.join(" / ")}`}
            title={`同じノードが${sharedPlaces.length}か所にあります: ${sharedPlaces.join(" / ")}`}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M7.5 12h3.5l5-5.5M11 12l5 5.5"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
              <circle cx="5" cy="12" r="2.8" fill="currentColor" />
              <circle cx="18" cy="6" r="2.4" fill="currentColor" />
              <circle cx="18" cy="18" r="2.4" fill="currentColor" />
            </svg>
            <span class="SharedMarkCount">{sharedPlaces.length}</span>
          </span>
        {:else if application.isInbox(id)}
          <!-- Inbox は入れたものの置き場で、ほかのノードと役割が違う。印でも分ける。 -->
          <span class="SharedMarkSingle InboxMark" role="img" aria-label="Inbox" title="Inbox">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M3 12L5.5 5.5C5.7 4.9 6.3 4.5 7 4.5H17C17.7 4.5 18.3 4.9 18.5 5.5L21 12V18C21 18.6 20.6 19 20 19H4C3.4 19 3 18.6 3 18V12Z"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linejoin="round"
              />
              <path
                d="M3 12H8L9.5 14H14.5L16 12H21"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </span>
        {:else if $knowledgeStore && $knowledgeStore === id}
          <!-- ナレッジの置き場所。「ナレッジにも置く」の行き先。 -->
          <span
            class="SharedMarkSingle InboxMark"
            role="img"
            aria-label="ナレッジの置き場所"
            title="ナレッジの置き場所"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Z"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linejoin="round"
              />
              <path
                d="M8 9h6M8 13h6"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
              />
            </svg>
          </span>
        {:else}
          <!-- ふつうのノード（1 か所だけ）は印を出さない。名前の開始位置を揃える枠だけ
               残す（全部の行に同じ絵が並ぶと、意味のある印が埋もれる）。 -->
          <span class="SharedMarkSingle" aria-hidden="true"></span>
        {/if}
        {#if node.cycleReference}<span
            class="cycle-reference"
            role="img"
            aria-label="循環参照"
            title="循環参照">↩</span
          >{/if}
        {#if outsideFilter}
          <!-- 絞り込み中に追加した行。条件に合わなくても、解除するまで見せておく。
               名前の前に小さく置く（後ろに置くと行の「…」がずれる）。 -->
          <span
            class="OutsideFilter"
            role="img"
            data-testid={"outside-filter-" + id}
            aria-label="絞り込み外"
            title="絞り込み外"
            ><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"
              ><path
                d="M4 5h16l-6 7v6l-4 2v-8L4 5z"
                stroke="currentColor"
                stroke-width="2"
                stroke-linejoin="round"
              /></svg
            ></span
          >
        {/if}
        <TaskName
          bind:this={taskName}
          text={data[header.name]}
          {hasChildren}
          {expanded}
          isRoot={depth === 0 || application.isProtected(id)}
          canMoveUp={effectiveCanMoveUp}
          canMoveDown={effectiveCanMoveDown}
          canIndent={effectiveCanIndent}
          canOutdent={effectiveCanOutdent}
          selectionCount={selectionCountForMenu}
          {nodePath}
          nodeId={id}
          {cellTabIndex}
          archived={isArchived}
          quickMove={Boolean(application.isInbox?.((path ?? "").split("/").at(-2)))}
          oncommit={(e) => {
            commitData("name", e.value);
          }}
          onaction={handleNameMenuAction}
          onmenuvisibilitychange={({ open }) => {
            isMenuOpen = open;
          }}
        />
      {:else if header.name == "status"}
        <StatusSelect
          status={data[header.name]}
          tabIndex={cellTabIndex}
          ariaLabel={`${data.name}のステータス`}
          disabled={isArchived}
          onchange={(e) => {
            commitData("status", e.value);
          }}
        />
        {#if stale}
          <!-- 進行中・保留のまま長く触れていない（「止まっている」）。 -->
          <span
            class="StaleMark"
            role="img"
            aria-label={`${stale.days} 日止まっています`}
            title={`${stale.days} 日止まっています（最終 ${stale.since}）`}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2" />
              <path
                d="M12 7.5V12l3 2"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
              />
            </svg>
          </span>
        {/if}
      {:else if header.name == "start date"}
        <DateInput
          displayOnly={true}
          short={true}
          tabIndex={cellTabIndex}
          is_dark={isDark}
          backgroundColor={"var(--backgroundColor)"}
          value={data[header.name]}
          ariaLabel={`${data.name}の開始日`}
          showUrgency={false}
          disabled={isArchived}
          onchange={(e) => {
            commitData("start date", e.target.value);
          }}
        />
      {:else if header.name == "due date"}
        <DateInput
          displayOnly={true}
          short={true}
          tabIndex={cellTabIndex}
          is_dark={isDark}
          backgroundColor={"var(--backgroundColor)"}
          value={data[header.name]}
          ariaLabel={`${data.name}の期限日`}
          status={data["status"]}
          inheritedDate={inheritedDueDate}
          disabled={isArchived}
          onchange={(e) => {
            commitData("due date", e.target.value);
          }}
        />
      {:else if header.name == "created"}
        <!-- 作成日は記録なので、ここでは直さない（設定の書式で出す）。 -->
        <span class="CreatedDate" aria-label={`${data.name}の作成日`}
          >{formatDateValue(data.created, $date_time_format) || "—"}</span
        >
      {:else if header.name == "tags"}
        {#if rowTags.length > 0}
          <span class="TagCellChips" title={rowTags.join(", ")}>
            {#each visibleRowTags as tag (tag)}
              <button
                type="button"
                class="TagChip"
                class:Active={$active_tag === tag}
                title={`タグ ${tag} で絞り込む`}
                aria-pressed={$active_tag === tag}
                aria-label={`タグ ${tag} で絞り込む`}
                onclick={(event) => {
                  event.stopPropagation();
                  $active_tag = $active_tag === tag ? null : tag;
                }}
              >
                {tag}
              </button>
            {/each}
            {#if hiddenRowTagCount > 0}
              <span class="TagOverflow" aria-label={`他 ${hiddenRowTagCount} 件のタグ`}
                >+{hiddenRowTagCount}</span
              >
            {/if}
          </span>
        {/if}
      {:else if header.name === "attachments"}
        <!-- 件数は 0 のほうが普通なので、0 のときは目に入れない。1 件以上の
             ときだけバッジで出す。全行に "0" を並べると、実際に中身がある
             行を探すのがかえって難しくなる。 -->
        {@const count = countCellValue(header.name)}
        {#if count > 0}
          <span
            class="CountBadge"
            title={`${COUNT_LABELS[header.name]} ${count}件`}
            aria-label={`${COUNT_LABELS[header.name]} ${count}件`}
          >
            <svg class="CountBadgeIcon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M18 8.5l-7 7a3 3 0 0 1-4.2-4.2l7.5-7.5a2 2 0 0 1 2.8 2.8l-7.5 7.5a1 1 0 0 1-1.4-1.4l6.8-6.8"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            {count}
          </span>
        {:else}
          <span class="CountEmpty" aria-label={`${COUNT_LABELS[header.name]} なし`}>—</span>
        {/if}
      {:else}
        <span class:TextOverFlow={true}>{displayCellValue(header.name)}</span>
      {/if}
    </div>
  {/each}
</div>

<style>
  button {
    border: none;
    padding: 0;
    margin: 0;
    border-radius: 0;
    background-color: transparent;
  }
  button:active {
    background-color: transparent;
  }
  :global(.NameTag) {
    position: absolute;
    top: -750rem;
    display: inline;
    background-color: var(--theme-color-Primary-dark);
    border: 1px solid var(--theme-color-Primary-dark);
    color: var(--theme-color-Sub-main);
    padding: 0 var(--sp2);
  }
  .TableRow.Dragging {
    opacity: 0.6;
  }
  .TableRow.DragOverTop::before {
    /* Insert as elder sibling: blue line on top edge */
    border-top: 0.15rem solid var(--theme-color-Primary-dark);
    position: absolute;
    top: 0;
    left: 0;
    content: "";
    height: 0;
    padding: 0;
    width: 100%;
    box-sizing: border-box;
    z-index: 999999999999;
    pointer-events: none;
  }
  .TableRow.DragOverBottom::before {
    /* Append as child: outline around the entire row */
    border: 0.15rem solid var(--theme-color-Primary-dark);
    position: absolute;
    top: 0;
    left: 0;
    content: "";
    height: 100%;
    padding: 0;
    width: 100%;
    box-sizing: border-box;
    z-index: 999999999999;
    pointer-events: none;
  }
  .TableRow.DragOverBelow::before {
    /* Insert as younger sibling: blue line on bottom edge */
    border-bottom: 0.15rem solid var(--theme-color-Primary-dark);
    position: absolute;
    top: 0;
    left: 0;
    content: "";
    height: 100%;
    padding: 0;
    width: 100%;
    box-sizing: border-box;
    z-index: 999999999999;
    pointer-events: none;
  }
  /* Row enter/leave animation when a node is expanded/collapsed.
     Pure CSS (no Svelte transitions) so virtualisation stays cheap. */
  @keyframes RowEnter {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
  .TableRow {
    animation: RowEnter 0.16s ease-out;
    display: flex;
    flex-direction: row;
    box-sizing: border-box;
    position: relative;
    height: var(--tree-row-height, 36px);
    min-height: var(--tree-row-height, 36px);
    max-height: var(--tree-row-height, 36px);
    padding: 0;
    width: 100%;
    /* 行の区切りだけを引く（セルの縦罫線は引かない）。標準色のままだと罫線が
       文字より目立って表がうるさく見えたので少し弱める。消すと行の切れ目が
       読めなくなるので、線そのものは残す。 */
    border-bottom: 1px solid color-mix(in srgb, var(--border-muted) 60%, transparent);
    --backgroundColor: var(--canvas-default);
  }
  .TableRow.NoEnter {
    animation: none;
  }
  .TableRow.MenuOpen {
    z-index: 9999;
  }
  /* 期限の状態は日付セル（文字色・太さ・左の縁）で示す。行全体を塗ると
     選択やホバーと区別が付かず、色の意味も読めなくなるため塗らない。 */
  /* Archived rows: muted, with subtle diagonal striping to visually flag
     "this is in the archive view". Stronger than urgency tints so it reads
     even when the row is also overdue. */
  .TableRow.ArchivedRow {
    opacity: 0.55;
    font-style: italic;
    background-image: repeating-linear-gradient(
      135deg,
      transparent,
      transparent 6px,
      color-mix(in srgb, var(--theme-color-Sub-main) 12%, transparent) 6px,
      color-mix(in srgb, var(--theme-color-Sub-main) 12%, transparent) 7px
    );
  }
  .TableRow.ArchivedRow:hover {
    opacity: 0.85;
  }
  .TableRow:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 2px;
    z-index: 999;
  }
  .TableRow:hover {
    --backgroundColor: var(--hover-bg);
  }
  .TableRow.Selected {
    --backgroundColor: var(--accent-subtle);
  }
  .TableRow:hover .TableData {
    background-color: var(--backgroundColor);
  }
  .TableRow.Selected::after {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    width: 0.15rem;
    height: 100%;
    background-color: var(--theme-color-Primary-main);
    z-index: 999;
    pointer-events: none;
  }
  .TableRow.Anchor::after {
    background-color: var(--theme-color-Primary-dark);
    width: 0.225rem;
  }
  /*
   * 同じノードを指す別の行（別の親の下の出現）。ノード単位の選択なので色は
   * 付くが、操作中の行と同じ強さだと「どこを触っているか」が分からなくなる。
   * 塗りを薄くし、左のバーを破線にして「ここにもある」だけを伝える。
   */
  .TableRow.Selected.EchoRow {
    --backgroundColor: color-mix(
      in srgb,
      var(--theme-color-Primary-main) 6%,
      var(--canvas-default)
    );
  }
  .TableRow.Selected.EchoRow::after {
    background-color: transparent;
    background-image: repeating-linear-gradient(
      to bottom,
      var(--theme-color-Primary-main) 0 4px,
      transparent 4px 9px
    );
  }
  .CheckboxCell {
    /* 行番号 / 一括選択チェックボックスが入る先頭セル。1.3125rem = 実寸 21px
       だったので、中のチェックボックスが 24px に広げられなかった。 */
    flex: 0 0 var(--tap-min);
    width: var(--tap-min);
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    box-sizing: border-box;
    background-color: var(--backgroundColor);
  }
  /* 行の「…」は、ホバー・選択中・キーボードで入った行・メニューを開いている行だけに出す。
     全行に常に出ていると賑やかだった。見えないときも場所は取ったまま（名前の幅が
     行ごとに変わらないように）。 */
  .TableRow:not(:hover):not(.Selected):not(.MenuOpen):not(:focus-within)
    :global(.menu-button[data-task-menu-trigger]) {
    opacity: 0;
  }
  /* Inbox の行の「移動…」アイコンは、ホバーしたときだけ出す（場所は取らない。キーボードでは
     メニューの「移動…」）。 */
  .TableRow:not(:hover) :global(.quick-move-button) {
    display: none;
  }
  /* 当たり判定 (SC 2.5.8 の 24px) はこの label、グリフは .RowCheckbox が持つ。
     input 自体を 24px にすると、14px の本文や 32px の行に対して
     チェックボックスだけが不釣り合いに大きくなる。 */
  .CheckboxHit {
    display: none;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    min-width: var(--tap-min);
    min-height: var(--tap-min);
    cursor: pointer;
  }
  .RowCheckbox {
    /* グリフは本文と同寸にする。選択の目印が本文より目立つと、行の主役が
       ノード名ではなくチェックボックスになってしまう。当たり判定は
       .CheckboxHit 側が 24px を担保するので、ここを大きくする必要はない。 */
    width: var(--font-body-md);
    height: var(--font-body-md);
    margin: 0;
    cursor: pointer;
    accent-color: var(--theme-color-Primary-dark);
  }
  .RowNumber {
    font-size: var(--font-label-sm);
    line-height: 1;
    color: var(--fg-muted);
    user-select: none;
    pointer-events: none;
    font-variant-numeric: tabular-nums;
  }
  /* チェックボックスを持つ行で hover / 選択中のとき、番号を隠してチェックボックスを出す */
  .TableRow:hover .CheckboxCell.HasCheckbox .RowNumber,
  .CheckboxCell.HasCheckbox.Visible .RowNumber {
    display: none;
  }
  .TableRow:hover .CheckboxCell.HasCheckbox .CheckboxHit,
  .CheckboxCell.HasCheckbox.Visible .CheckboxHit {
    display: flex;
  }
  .TableData {
    flex-shrink: 0;
    display: flex;
    position: relative;
    box-sizing: border-box;
    height: 100%;
    --col-min: var(--col-min-default);
    min-width: var(--col-min);
    background-color: var(--backgroundColor);
    /* 左は先頭セル（24px）のすぐ隣なので詰める。ここに 8px 置くと、
       チェックボックスと名前のあいだの余白がさらに広がる。 */
    padding: var(--sp1) var(--sp2) var(--sp1) var(--sp1);
    align-items: center;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-body-md);
  }
  .TableData[data-column="name"] {
    --col-min: var(--col-min-name);
  }
  .TableData[data-column="status"] {
    --col-min: var(--col-min-status);
  }
  .TableData[data-column="start date"],
  .TableData[data-column="due date"],
  .TableData[data-column="created"] {
    --col-min: var(--col-min-date);
  }
  .TableData[data-column="attachments"] {
    --col-min: var(--col-min-count);
  }
  .TableData[data-column="tags"] {
    --col-min: var(--col-min-tags);
    /* チップ自身が丸い余白を持っているので、セル側の左右余白まで他の列と
       同じだけ取ると二重に空く。タグ列だけ詰めて、列を細くしたときに
       チップの文字が先に消えないようにする。 */
    padding-inline: var(--sp1);
  }
  /* プロジェクトのルート行。これまで子ノードとの差はインデントとアイコン
     だけで、木の頂点がどこか一目で分からなかった。名前を太くし、下辺を
     はっきりさせて「ここから下がこのプロジェクト」と読めるようにする。
     色は足さない（色は期限の緊急度に予約してある）。 */
  /* 塗りの帯は付けない（太字で足りる。帯が一覧の上に余計な面を作っていた）。 */
  .TableRow.RootRow {
    border-bottom: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 22%, transparent);
  }
  .TableRow.RootRow :global(.highlight-display),
  .TableRow.RootRow :global(input[type="text"]) {
    font-weight: 700;
  }

  /* 件数バッジ。0 は控えめなダッシュにして、中身のある行だけが目に入る
     ようにする（期限日の色付けと同じ「必要なものだけ目立たせる」方針）。 */
  /* `.TableData span`（flex:1）より強く指定しないと、名前を押し出す。 */
  .TableData .CreatedDate {
    justify-content: flex-start;
    padding: 0 var(--sp2);
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .TableData .OutsideFilter {
    flex: 0 0 auto;
    width: 0.75rem;
    height: 0.75rem;
    margin-right: 2px;
    color: var(--accent-fg);
  }
  .OutsideFilter svg {
    width: 100%;
    height: 100%;
  }
  .CountBadge {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    /* 押せない数なので札（塗り）にしない。ほかの列の値と同じ文字の扱い。 */
    padding: 0;
    color: var(--fg-muted);
    font-size: var(--font-label-md);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    line-height: 1.25;
  }
  .CountBadgeIcon {
    width: 0.85em;
    height: 0.85em;
    flex-shrink: 0;
  }
  /* 空の値の「—」は、ホバー中・選択中の行だけに出す（押せば入れられる場所の目印）。
     全行に並ぶと表がダッシュで埋まって読みにくかった。 */
  .TableRow:not(:hover):not(.Selected):not(:focus-within) :global(.Dash),
  .TableRow:not(:hover):not(.Selected):not(:focus-within) .CountEmpty {
    color: transparent;
  }
  .CountEmpty {
    color: var(--empty-dash);
    font-size: var(--font-label-md);
    user-select: none;
  }

  /* タグセルは行内で 1 行に収める。溢れた分は横スクロールではなく
     単純に切り落とし、詳細ペインで全部見てもらう。 */
  .TableData .TagCellChips {
    /* .TableData span の共通ルール（flex:1 / center）を上書きする。
       中央寄せのままだとチップが左右どちらもはみ出して両端が切れる。 */
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    justify-content: flex-start;
    gap: var(--sp1);
    min-width: 0;
    overflow: hidden;
  }
  .TableData .TagOverflow {
    flex: 0 0 auto;
    color: color-mix(in srgb, var(--theme-color-Sub-main) 70%, transparent);
    font-size: var(--font-label-sm);
    font-weight: 600;
    white-space: nowrap;
  }
  .TagChip {
    max-width: 6rem;
    min-width: 0;
    height: 0.9375rem;
    /* 詳細ペインの .tag-chip と同じ詰め方。8px だと 2〜3 文字のタグでも
       文字より余白のほうが広くなり、列の最小幅を無駄に押し上げていた。 */
    padding: 0 var(--sp1);
    border: 1px solid color-mix(in srgb, var(--theme-color-Primary-main) 55%, transparent);
    border-radius: var(--shape-pill);
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 14%, transparent);
    color: var(--theme-color-Sub-main);
    font-size: var(--font-label-sm);
    font-weight: 500;
    line-height: 0.9375rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
    flex: 0 1 auto;
  }
  .TagChip:hover {
    border-color: var(--theme-color-Primary-main);
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 26%, transparent);
  }
  .TagChip.Active {
    border-color: var(--theme-color-Primary-main);
    background-color: var(--theme-color-Primary-main);
    color: var(--theme-color-Main-main);
  }
  .TableData:last-child {
    border-right: none;
  }
  .TableData span {
    flex: 1;
    flex-shrink: 0;
    display: flex;
    justify-content: center;
    align-items: center;
  }
  .TableData .SharedMarkSingle.InboxMark {
    color: var(--accent-fg);
    opacity: 1;
  }
  /* 共有の印。`.TableData span`（flex:1 / 中央寄せ）の共通ルールより強く
     指定しないと、セルの半分を占めて名前を押し出してしまう。 */
  .TableData .SharedMark {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 1px;
    justify-content: center;
    /* 1 か所だけの行の印と外寸を揃える。ここがずれると、行ごとに名前の
       開始位置が数 px 動いて読みにくい。 */
    box-sizing: border-box;
    width: 0.975rem;
    height: 0.7875rem;
    padding: 0 1px;
    margin-right: 2px;
    border-radius: var(--shape-pill);
    background-color: color-mix(in srgb, var(--accent-fg) 14%, transparent);
    color: var(--accent-fg);
    line-height: 1;
    white-space: nowrap;
    user-select: none;
  }
  .TableData .SharedMark svg {
    flex: 0 0 0.7125rem;
    width: 0.7125rem;
    height: 0.7125rem;
  }
  /* 1 か所だけの行の枠（中は空）と、Inbox・ナレッジの印。名前の開始位置を揃える。 */
  .TableData .SharedMarkSingle {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    width: 0.975rem;
    height: 0.7875rem;
    margin-right: 2px;
    color: color-mix(in srgb, var(--fg-muted) 58%, transparent);
  }
  .TableData .SharedMarkSingle svg {
    width: 0.7125rem;
    height: 0.7125rem;
  }
  .SharedMarkCount {
    font-size: var(--font-label-sm);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .TableData .cycle-reference {
    flex: 0 0 0.9rem;
    white-space: nowrap;
    line-height: 1;
  }
  /* Indent line — stretched to fill the full row height (including cell padding
     and the row's bottom border) so adjacent rows show one continuous vertical line */
  .TreeLine {
    /* 木の線は、どの親にぶら下がっているかが追える最低限の濃さ（罫線や文字より弱く）。 */
    --tree-guide-color: color-mix(in srgb, var(--fg-muted) 22%, transparent);
    /* 選んだ行への道（一段だけ濃く。色は付けすぎない）。 */
    --tree-path-color: color-mix(in srgb, var(--theme-color-Primary-text) 55%, transparent);
    position: relative;
    display: inline-block;
    align-self: stretch;
    /* 1 段ぶんの字下げ。ここと開閉トグルの枠が一致していないと、子の開閉
       トグルが親の開閉トグルの内側にめり込む（13px 字下げに対してトグルが
       24px だったため、親 44..68 の中に子のトグル 57..81 が重なっていた）。
       1 段下がるごとにトグル 1 枠ぶん右へ、が正しい。トグルの当たり判定は
       枠からはみ出して 24px を保つので、ここを狭めても押しやすさは変わらない。 */
    width: var(--tree-indent);
    margin-top: calc(-1 * var(--sp1));
    margin-bottom: calc(-1 * var(--sp1) - 1px);
    flex-shrink: 0;
  }
  /* 縦線。末っ子では行の中央で止めたいので、border ではなく擬似要素で引く。
     階層は面の色ではなくこの線で示すので、区切り線より強い濃さにする。 */
  .TreeLine::before {
    content: "";
    position: absolute;
    /* 縦線は枠の中心 ＝ 親の開閉トグルの中心。左端に引くと、線が親トグルの
       左端から落ちてきて、どのトグルにぶら下がっているのか読めなくなる。 */
    left: 50%;
    top: 0;
    bottom: 0;
    border-left: 1px solid var(--tree-guide-color);
  }
  /* 末っ子は「└」。中央で閉じて、下に線を垂らさない。 */
  .TreeLine.GuideEnd::before {
    bottom: 50%;
  }
  /* その段の祖先がもう末っ子なら、この行に線は通らない。 */
  .TreeLine.GuideHidden::before {
    display: none;
  }
  /* 一番手前の 1 本＝自分の親。ここから自分の行へ横枝を伸ばして、
     「この行はこの縦線にぶら下がっている」と一目で分かるようにする。 */
  .TreeLine.ParentLine::after {
    content: "";
    position: absolute;
    top: 50%;
    /* 縦線（枠の中心）から、次の段のトグルが始まる枠の右端までを結ぶ。 */
    left: 50%;
    width: 50%;
    border-top: 1px solid var(--tree-guide-color);
    pointer-events: none;
  }

  /* 選んだ行への道。ふつうの線より一段だけ濃くする（色は付けすぎない）。 */
  .PathGuide {
    position: absolute;
    left: 50%;
    top: 0;
    bottom: 0;
    border-left: 1px solid var(--tree-path-color);
    pointer-events: none;
  }
  /* 道が次の段へ降りる行では、縦線を中央で止めて横枝につなぐ（「└」の形）。 */
  .PathGuide.PathEnd {
    bottom: auto;
    height: calc(50% + 1px);
    width: 50%;
    border-bottom: 1px solid var(--tree-path-color);
  }

  /* 「薄くする」で絞っているとき。合う行への道は少し、合わない行はもっと薄く。
     薄くするのは行の中身だけ。木の線（字下げの縦線・横枝・選んだ行への道）は元の濃さの
     まま残す。行ごと薄くすると、薄い行のところで縦線が途切れて見える。
     指を載せたときは読めるように戻す。 */
  .TableRow.FilterPath {
    --filter-dim: 0.6;
  }
  .TableRow.FilterNone {
    --filter-dim: 0.35;
  }
  .TableRow.FilterPath:hover,
  .TableRow.FilterNone:hover,
  .TableRow.FilterPath:focus-within,
  .TableRow.FilterNone:focus-within {
    --filter-dim: 0.85;
  }
  .TableRow:is(.FilterPath, .FilterNone) > .CheckboxCell,
  .TableRow:is(.FilterPath, .FilterNone) > .TableData:not([data-column="name"]),
  .TableRow:is(.FilterPath, .FilterNone)
    > .TableData[data-column="name"]
    > :global(:not(.TreeLine)) {
    opacity: var(--filter-dim);
  }

  .ExpandButton:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 2px;
    z-index: 999;
  }
  .ExpandButton {
    cursor: pointer;
    /* ツリーで最も反復操作されるコントロール。0.75rem は html が 75% のため
       実寸 12px にしかならず、SC 2.5.8 の 24px を大きく割っていた。
       見た目のシェブロンは小さいままで、当たり判定だけ 24px 角に広げる。
       占める枠は 1 段ぶん (--tree-indent) で、足りない分は左右へはみ出す。
       同じ行に隣り合う操作対象は無いので、はみ出しても重ならない。 */
    width: var(--tap-min);
    height: var(--tap-min);
    margin-inline: calc((var(--tree-indent) - var(--tap-min)) / 2);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border-radius: 50%;
    transform: rotate(0deg);
    /* Smooth chevron rotation while the rows themselves fade-in (see RowEnter
       keyframes below). Keep this longer than RowEnter so the chevron motion
       reads as the cause. */
    transition:
      transform 0.18s ease-out,
      background-color 0.12s ease;
  }
  .ExpandButton svg {
    /* 0.5625rem は rem 一括変換のときに、この用途で入れた 0.75rem がさらに
       0.75 倍された結果。9px はシェブロンとして小さすぎた。 */
    width: 0.75rem;
    height: 0.75rem;
    fill: var(--theme-color-Sub-light);
  }
  .ExpandButton.Expanded {
    transform: rotate(90deg);
  }
  /* 子を持たない行が開閉ボタンぶん空ける枠。ボタンと同じ幅でなければ、
     同じ深さの行でも開閉ボタンの有無だけで名前の開始位置がずれる。
     ボタンを 24px (--tap-min) に広げたとき、ここが 12px のまま取り残されて
     実測で depth=2 の行が 103px と 115px に分かれていた。 */
  .Space {
    width: var(--tree-indent);
    height: var(--tap-min);
    flex-shrink: 0;
  }
  /* 親（子を持つ行）は「少しだけ強い」程度に差を付ける。太い枠や濃い塗りは
     使わず、文字の太さとごく薄い面の差だけ。 */
  .TableRow.ParentRow :global(.highlight-display),
  .TableRow.ParentRow :global(input[type="text"]) {
    font-weight: 600;
  }
  .TextOverFlow {
    text-overflow: ellipsis;
    overflow: hidden;
    white-space: nowrap;
  }
  /* 欄の中身を幅いっぱいに伸ばす共通の指定に負けないよう、印は固定の幅にする。 */
  .TableData > .StaleMark {
    display: inline-flex;
    flex: 0 0 14px;
    width: 14px;
    height: 14px;
    margin-left: 2px;
    color: var(--theme-color-Warning-main);
  }
  .StaleMark svg {
    width: 100%;
    height: 100%;
  }
</style>
