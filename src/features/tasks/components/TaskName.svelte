<script>
  import { getContext, tick, untrack } from "svelte";
  import { get, writable } from "svelte/store";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  const application = getContext(TREEGRID_APPLICATION);
  const applicationClipboard = application.copied;
  const knowledgeStore = application.knowledgeId;
  const recordsStore = application.records;
  import { ripple, tooltip, dismissAllTooltips } from "@lib/actions";
  import TaskMenu from "@features/tasks/components/TaskMenu.svelte";
  import { MENU_ICON } from "@features/tasks/utils/menu_icons";
  import { nodeMenu } from "@features/tasks/utils/node_menu";
  import { pageSearchQuery } from "@features/search/stores/search";
  import { active_row_path, pending_rename_id } from "@stores/ui";
  import { activePanelId } from "@stores/panel_coordinator";

  /**
   * @typedef {Object} Props
   * @property {any} text
   * @property {string} [color]
   * @property {string} [backgroundColor]
   * @property {boolean} [hasChildren]
   * @property {boolean} [expanded]
   * @property {boolean} [isRoot]
   * @property {boolean} [canMoveUp]
   * @property {boolean} [canMoveDown]
   * @property {boolean} [canIndent]
   * @property {boolean} [canOutdent]
   * @property {string} [nodePath]
   * @property {string} [nodeId] - この行が指すノードの id。作成直後の rename ハンドオフ照合に使う。
   * @property {number} [cellTabIndex] - この行のコントロールが Tab の停留点になるか。treegrid では「いま操作して
いる行」だけが停留点で、他の行の中身は矢印キーで行を移ってから辿る。
   * @property {number} [selectionCount] - When >1, the menu acts on the whole multi-selection (label gets count prefix).
   * @property {boolean} [archived] - 行が archived 状態かどうか。true のときメニューは
delete (= archive) ではなく restore / permanently delete を出す。
   * @property {(detail?: any) => void} [oncommit]
   * @property {(detail?: any) => void} [onmenuvisibilitychange]
   * @property {(detail?: any) => void} [onaction]
   * @property {boolean} [quickMove] Inbox の行。メニューを開かずに「移動…」を押せるようにする
   */

  /** @type {Props} */
  let {
    text,
    color = "var(--theme-color-Sub-main)",
    backgroundColor = "transparent",
    hasChildren = false,
    expanded = false,
    isRoot = false,
    canMoveUp = false,
    canMoveDown = false,
    canIndent = false,
    canOutdent = false,
    nodePath = "",
    nodeId = "",
    cellTabIndex = 0,
    selectionCount = 1,
    archived = false,
    oncommit,
    onmenuvisibilitychange,
    onaction,
    quickMove = false,
  } = $props();
  let countPrefix = $derived(selectionCount > 1 ? `${selectionCount}件 ` : "");
  // 編集中の下書き。編集していないあいだは下の effect で text に追随させる。
  let draftText = $state(untrack(() => text ?? ""));
  let input = $state();
  let isEditing = $state(false);
  let showMenu = $state(false);
  let menuPosition = $state({ x: 0, y: 0 });
  const menuOwnerId = Math.random().toString(36).slice(2);

  let isMulti = $derived(selectionCount > 1);
  /** 「今日に入れる」で入れてあるか（外すまで残る）。 */
  let isToday = $derived(Boolean($recordsStore?.[nodeId]?.today));
  /**
   * 「ナレッジにも置く」の可否と、押せないときの理由。ナレッジの置き場所は
   * ワークスペースに 1 つ（`kind: knowledge`）。
   */
  let knowledgeId = $derived($knowledgeStore);
  let isKnowledgePlace = $derived(Boolean(knowledgeId) && knowledgeId === nodeId);
  let inKnowledge = $derived(
    Boolean(knowledgeId) &&
      Boolean($recordsStore?.[nodeId]?.parents?.some((parent) => parent.id === knowledgeId))
  );
  let addToKnowledgeReason = $derived(
    !knowledgeId
      ? "ナレッジの置き場所がありません"
      : isKnowledgePlace
        ? "このノードがナレッジの置き場所です"
        : inKnowledge
          ? "すでにナレッジにあります"
          : isMulti
            ? "1 行ずつ行います"
            : ""
  );

  let menuItems = $derived(
    // まとまりと順番は node_menu.ts の決まり（詳細・マップの「…」と同じ）。
    nodeMenu({
      // Rename — anchor-only; disabled in multi-select / archived.
      name: [
        {
          title: "名前を変更",
          action: "rename",
          shortcut: "F2",
          disabled: isMulti || archived,
          icon: MENU_ICON.rename,
        },
      ],
      // Add — anchor-only; disabled in multi-select / archived.
      add: [
        ...(!isRoot
          ? [
              {
                title: "下にノードを追加",
                action: "addBelow",
                shortcut: "Enter",
                disabled: isMulti || archived,
                icon: MENU_ICON.addBelow,
              },
            ]
          : []),
        {
          title: "子ノードを追加",
          action: "addChild",
          shortcut: "Ctrl+Enter",
          disabled: isMulti || archived,
          icon: MENU_ICON.addChild,
        },
      ],
      // Clipboard — copy is bulk-aware; paste disallowed onto archived
      // (archived は読み取り専用なので子追加が禁止扱い)。
      clipboard: [
        {
          title: `${countPrefix}切り取り`,
          action: "cutTask",
          shortcut: "Ctrl+X",
          disabled: isRoot || archived,
          icon: MENU_ICON.cut,
        },
        {
          title: `${countPrefix}コピー`,
          action: "copyTask",
          shortcut: "Ctrl+C",
          icon: MENU_ICON.copy,
        },

        {
          title: "子ノードとして貼り付け",
          action: "pasteTask",
          shortcut: "Ctrl+V",
          disabled: archived || $applicationClipboard.length === 0,
          icon: MENU_ICON.paste,
        },
      ],
      // Expand/collapse — single-row only; disabled in multi.
      view: hasChildren
        ? [
            {
              title: expanded ? "折りたたむ" : "展開",
              action: "toggleExpand",
              disabled: isMulti,
              icon: expanded ? MENU_ICON.collapse : MENU_ICON.expand,
            },
          ]
        : [],
      // Move — bulk-aware when the row is part of the multi-selection.
      // archived 行はツリー位置の変更も禁止。
      place: [
        {
          title: `${countPrefix}上に移動`,
          action: "moveUp",
          shortcut: "Alt+↑",
          disabled: !canMoveUp || archived,
          icon: MENU_ICON.moveUp,
        },
        {
          title: `${countPrefix}下に移動`,
          action: "moveDown",
          shortcut: "Alt+↓",
          disabled: !canMoveDown || archived,
          icon: MENU_ICON.moveDown,
        },
        // 別の親の下へ。複数選んでいれば、選んだもの（親子なら親）をまとめて移す。
        ...(!isRoot
          ? [
              {
                title: `${countPrefix}移動…`,
                action: "moveTo",
                disabled: archived,
                icon: MENU_ICON.moveTo,
              },
            ]
          : []),
        {
          title: `${countPrefix}インデント`,
          action: "indentTask",
          shortcut: "Tab",
          disabled: !canIndent || archived,
          icon: MENU_ICON.indent,
        },
        {
          title: `${countPrefix}アウトデント`,
          action: "outdentTask",
          shortcut: "Shift+Tab",
          disabled: !canOutdent || archived,
          icon: MENU_ICON.outdent,
        },
      ],
      // 詳細を別のウィンドウで開く（詳細の「⋯」と同じ名前）。この行のノード 1 つ分。
      open: [
        {
          title: "別のウィンドウで開く",
          action: "openWindow",
          icon: MENU_ICON.openWindow,
        },
        // 添付のフォルダー（無ければ作る）。詳細の右の欄の添付の見出しのボタンと同じ。
        {
          title: "添付のフォルダを開く",
          action: "openAttachmentsFolder",
          icon: MENU_ICON.attachmentsFolder,
        },
        { title: "変更の履歴", action: "showHistory", icon: MENU_ICON.history },
      ],
      // 今日やるもの（期限を書かずに選ぶ）。日ごとの一覧の「今日」に出る。
      // ナレッジ。いまの置き場所はそのままに、ナレッジの置き場所にも置く（多親）。
      mark: [
        ...(!isRoot && !archived && !application.isInbox(nodeId)
          ? [
              {
                title: isToday ? "今日から外す" : "今日に入れる",
                action: isToday ? "unsetToday" : "setToday",
                icon: MENU_ICON.today,
              },
            ]
          : []),
        ...(!isRoot && !archived
          ? [
              {
                title: "ナレッジにも置く",
                action: "addToKnowledge",
                disabled: Boolean(addToKnowledgeReason),
                disabledReason: addToKnowledgeReason,
                icon: MENU_ICON.knowledge,
              },
              ...(!application.isInbox(nodeId)
                ? [
                    {
                      title: isKnowledgePlace
                        ? "ナレッジの置き場所をやめる"
                        : "ナレッジの置き場所にする",
                      action: isKnowledgePlace ? "unsetKnowledge" : "setKnowledge",
                      disabled: isMulti,
                      icon: MENU_ICON.knowledgePlace,
                    },
                  ]
                : []),
            ]
          : []),
      ],
      // Delete / Restore — bulk-aware when the row is part of the multi-selection.
      // archived 行では「復元」「完全に削除」を出す。それ以外は通常の delete
      // （実体としては archive に振り替えられる）。
      remove: !isRoot
        ? archived
          ? [
              {
                title: `${countPrefix}復元`,
                action: "restoreTask",
                icon: MENU_ICON.restore,
              },
              {
                title: `${countPrefix}完全に削除`,
                action: "permanentDeleteTask",
                shortcut: "Delete",
                icon: MENU_ICON.trash,
                danger: true,
              },
            ]
          : [
              {
                title: `${countPrefix}アーカイブ`,
                action: "deleteTask",
                shortcut: "Delete",
                icon: MENU_ICON.archive,
                caution: true,
              },
              // アーカイブせずに消す（確かめてから。元に戻すで戻せる）。複数選んでいれば、
              // 選んだものをまとめて消す。
              {
                title: `${countPrefix}完全に削除`,
                action: "permanentDeleteTask",
                icon: MENU_ICON.trash,
                danger: true,
              },
            ]
        : [],
    })
  );

  let lastSubmittedText = null;
  $effect.pre(() => {
    if (!isEditing) {
      draftText = text ?? "";
    }
  });
  $effect.pre(() => {
    if ((text ?? "") === lastSubmittedText) {
      lastSubmittedText = null;
    }
  });
  // 重複送信の防止は、ひとつの編集の中だけ。受け付けられなかった名前（別の変更が先に
  // 保存された・ファイルが外で変更されていた）は名前が変わらないので、上の照合では外れない。
  // 新しく編集を始めたら外し、同じ名前を入れ直しても送れるようにする。
  $effect.pre(() => {
    if (isEditing) lastSubmittedText = null;
  });

  // ノードパス ("root / a / b / current") をツールチップで表示。
  // nodePath が空のときは従来挙動 (truncated 時のみ value/textContent を表示) に戻す。
  let params = $derived({
    color: "var(--theme-color-Main-main)",
    backgroundColor: "var(--theme-color-Sub-main)",
    wrapped: true,
    content: nodePath || undefined,
    force: !!nodePath,
  });

  let spanTooltipParams = $derived({
    color: "var(--theme-color-Main-main)",
    backgroundColor: "var(--theme-color-Sub-main)",
    content: nodePath || undefined,
    force: !!nodePath,
  });

  function splitHighlight(str, query) {
    if (!query) return [{ t: str ?? "", h: false }];
    const lower = (str ?? "").toLowerCase();
    const lowerQ = query.toLowerCase();
    const parts = [];
    let pos = 0;
    while (pos <= lower.length) {
      const idx = lower.indexOf(lowerQ, pos);
      if (idx === -1) {
        parts.push({ t: (str ?? "").slice(pos), h: false });
        break;
      }
      if (idx > pos) parts.push({ t: (str ?? "").slice(pos, idx), h: false });
      parts.push({ t: (str ?? "").slice(idx, idx + lowerQ.length), h: true });
      pos = idx + lowerQ.length;
    }
    return parts;
  }

  let highlightParts = $derived(
    !isEditing && $pageSearchQuery ? splitHighlight(text, $pageSearchQuery) : null
  );

  const dispatchCommitIfChanged = () => {
    if (!draftText.trim()) {
      return;
    }
    const currentText = text ?? "";
    if (draftText === currentText || draftText === lastSubmittedText) {
      return;
    }

    lastSubmittedText = draftText;
    oncommit?.({ value: draftText });
  };

  const toggle = async () => {
    // archived 行は読み取り専用（仕様）。rename を no-op にして
    // 編集モードへ入らせない。double-click / メニュー rename どちらも経路は同じ。
    if (archived && !isEditing) return;
    isEditing = !isEditing;
    if (isEditing) {
      await tick();
      input.focus();
    }
  };

  /**
   * 作成直後の行なら、そのまま名前を入力できる状態にする。
   * 同じノードが複数経路に現れる場合に多重発火しないよう、拾った側が
   * すぐにストアを空に戻す。
   */
  // 一覧が隠れている（マップ・日ごとを出している）ときは拾わない。隠れた入力欄に
  // フォーカスが行って、名前を入れられないまま見失うため（マップが拾う）。
  $effect(() => {
    if (nodeId && $pending_rename_id === nodeId && !archived && !isEditing) {
      if (input && !input.getClientRects().length) return;
      pending_rename_id.set(undefined);
      isEditing = true;
      void tick().then(() => {
        input?.focus();
        input?.select();
      });
    }
  });

  const flushCommit = () => {
    if (!draftText.trim()) {
      draftText = text ?? "";
      return;
    }
    dispatchCommitIfChanged();
  };

  const resetDraft = () => {
    draftText = text ?? "";
  };

  const getMenuPosition = (x, y) => {
    const viewportWidth = window.innerWidth;
    const menuWidth = 224; // 10.5rem at 16px base font, matches actual CSS min-width

    if (x + menuWidth > viewportWidth) {
      return {
        x,
        y,
        position: "left",
      };
    }

    return {
      x,
      y,
      position: "right",
    };
  };

  const setMenuVisibility = (open) => {
    if (showMenu === open) {
      return;
    }

    showMenu = open;
    onmenuvisibilitychange?.({ open });
  };

  const closeMenu = () => {
    setMenuVisibility(false);
  };

  // Close this menu when another panel/menu becomes active
  $effect.pre(() => {
    if ($activePanelId !== null && $activePanelId !== menuOwnerId && showMenu) {
      closeMenu();
    }
  });

  /**
   * キーで名前の編集を終えたら、フォーカスをその行に戻す。戻さないと
   * フォーカスがどこにも無くなり、矢印キーも Enter（次のノードを追加）も
   * クリックし直すまで効かなかった。
   */
  function returnFocusToRow() {
    const row = input?.closest('[role="row"]');
    void tick().then(() => {
      if (row?.isConnected) row.focus({ preventScroll: true });
    });
  }

  /** 作った直後のノードを取り消し、追加を始めた行にフォーカスを戻す。 */
  async function cancelFreshNode() {
    const table = input?.closest('[role="treegrid"]');
    if (!(await application.cancelCreation(nodeId))) return;
    await tick();
    const path = get(active_row_path);
    const target = path
      ? table?.querySelector(`[role="row"][data-row-path="${CSS.escape(path)}"]`)
      : null;
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }

  /** 名前の編集を始める（行で F2 を押したとき）。 */
  export function startRename() {
    if (!isEditing) void toggle();
  }

  export async function openMenuAt(position) {
    // ホバーしたままクリックすると、トリガーのツールチップが残ってメニューの
    // 1 項目目に重なる。開く前に閉じておく。
    dismissAllTooltips();
    activePanelId.set(menuOwnerId);
    menuPosition = getMenuPosition(position.x, position.y);
    setMenuVisibility(true);

    await tick();

    const menuEl = document.getElementById("task-menu");
    if (menuEl) {
      const rect = menuEl.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const margin = 8;
      if (rect.bottom > viewportHeight - margin) {
        const adjustedY = Math.max(
          margin,
          menuPosition.y - (rect.bottom - viewportHeight + margin)
        );
        menuPosition = { ...menuPosition, y: adjustedY };
      }
    }
  }

  const openMenu = (e) => {
    e.stopPropagation();

    // Toggle: clicking the three-dot a second time should close the menu.
    if (showMenu) {
      closeMenu();
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    openMenuAt({
      x: rect.right,
      y: rect.bottom,
    });
  };

  // メニューイベントハンドラ
  function handleMenuAction(data) {
    if (data?.action === "rename") {
      toggle();
    } else if (data?.action) {
      onaction?.(data);
    }
  }
</script>

<div style="--color:{color}; --backgroundColor:{backgroundColor};">
  {#if highlightParts}
    <span class="highlight-display" use:tooltip={spanTooltipParams}>
      {#each highlightParts as part}
        {#if part.h}<mark>{part.t}</mark>{:else}{part.t}{/if}
      {/each}
    </span>
  {/if}
  <input
    type="text"
    bind:this={input}
    tabindex={cellTabIndex}
    aria-label={`${text}のノード名`}
    value={draftText}
    disabled={!isEditing}
    draggable="true"
    class:hidden-by-highlight={highlightParts}
    onblur={() => {
      if (!isEditing) {
        return;
      }
      flushCommit();
      isEditing = false;
    }}
    oninput={(e) => {
      draftText = e.currentTarget.value;
    }}
    onclick={(e) => {
      if (isEditing) {
        e.stopPropagation();
      }
    }}
    onkeydown={(e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (!isEditing) {
        return;
      }
      if (e.key === "Enter") {
        flushCommit();
        isEditing = false;
        returnFocusToRow();
      } else if (e.key === "Escape") {
        resetDraft();
        isEditing = false;
        // 作った直後の名前入力を取り消したら、ノードも作らなかったことにする。
        if (nodeId && application?.isFreshNode?.(nodeId)) void cancelFreshNode();
        else returnFocusToRow();
      }
    }}
    ondragstart={(e) => {
      if (isEditing) {
        e.preventDefault();
        e.stopPropagation();
      }
    }}
    ondrag={(e) => {
      if (isEditing) {
        e.preventDefault();
        e.stopPropagation();
      }
    }}
    ondragend={(e) => {
      if (isEditing) {
        e.preventDefault();
        e.stopPropagation();
      }
    }}
    use:tooltip={params}
  />

  {#if quickMove && !archived}
    <!-- Inbox から本来の場所へ移す近道（メニューの「移動…」と同じ名前・同じ形）。
         文字のボタンだと名前を削っていたので、「…」と同じ大きさのアイコンにする。 -->
    <button
      type="button"
      class="quick-move-button"
      tabindex={cellTabIndex}
      aria-label="移動…"
      use:tooltip={{ content: "移動…" }}
      onclick={() => onaction?.({ action: "moveTo" })}
    >
      <svg viewBox={MENU_ICON.moveTo.viewBox} aria-hidden="true"
        ><path d={MENU_ICON.moveTo.path} /></svg
      >
    </button>
  {/if}
  <button
    class="menu-button"
    tabindex={cellTabIndex}
    aria-label="ノード操作を開く"
    data-task-menu-trigger={menuOwnerId}
    use:ripple={{ duration: 350, color: color }}
    onclick={openMenu}
  >
    <svg height="100%" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <circle cx="5" cy="12" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="19" cy="12" r="2" />
    </svg>
  </button>

  <TaskMenu
    {menuItems}
    position={menuPosition}
    show={showMenu}
    taskText={draftText}
    onaction={handleMenuAction}
    onclose={closeMenu}
  />
</div>

<style>
  div {
    width: 100%;
    height: 100%;
    /* 左は直前のアイコンとの間なので 4px で足りる。8px だとアイコンと
       名前が離れすぎ、字下げの段差より大きく見えてしまう。 */
    padding: 0 var(--sp2) 0 var(--sp1);
    margin: 0;
    display: flex;
    align-items: center;
    flex: 1;
    position: relative;
  }
  .highlight-display {
    position: relative;
    border: none;
    padding: 0;
    margin: 0;
    width: 100%;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--color);
    background-color: var(--backgroundColor);
    font: inherit;
    cursor: default;
  }
  .highlight-display mark {
    background-color: color-mix(in srgb, var(--theme-color-Warning-light) 60%, transparent);
    color: inherit;
    border-radius: var(--shape-xs);
    padding: 0 1px;
  }
  input.hidden-by-highlight {
    display: none;
  }
  input {
    appearance: none;
    background-color: var(--backgroundColor);
    border: none;
    color: var(--color);
    padding: 0;
    margin: 0;
    width: 100%;
    /* 行の高さ (32px) に収まる範囲で当たり判定を 24px 以上にする
       (WCAG 2.2 SC 2.5.8)。セルの実高が 23px / 16px しかなかった。 */
    min-height: var(--tap-min);
    position: relative;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  input:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 2px;
  }
  input:disabled {
    background-color: var(--backgroundColor);
    color: var(--color);
    -webkit-text-fill-color: var(--color);
    opacity: 1;
    pointer-events: none;
  }
  button {
    width: 1.3125rem;
    height: 1.3125rem;
    flex: 0 0 auto;
    display: flex;
    justify-content: center;
    align-items: center;
    border-radius: 50%;
    border: none;
    cursor: pointer;
    background-color: transparent !important;
    margin: 0 2px;
    padding: 0;
    color: var(--theme-color-Sub-main);
    transition: background-color 0.12s ease;
  }
  button:hover {
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 12%, transparent) !important;
  }
  button:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 2px;
  }
  button svg {
    width: 0.8625rem;
    height: 0.8625rem;
    fill: currentcolor;
  }
  .menu-button {
    /* 実測 21x21。行高 32px に収まる範囲で 24px 角まで広げる。 */
    min-width: var(--tap-min);
    min-height: var(--tap-min);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .quick-move-button {
    flex: none;
    min-width: var(--tap-min);
    min-height: var(--tap-min);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--theme-color-Sub-main);
    cursor: pointer;
  }
  .quick-move-button svg {
    width: 1rem;
    height: 1rem;
    fill: none;
    stroke: currentcolor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .quick-move-button:hover {
    background-color: var(--hover-bg);
    color: var(--theme-color-Primary-text);
  }
  .quick-move-button:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .menu-button svg {
    width: 0.9375rem;
    height: 0.9375rem;
  }

  :global(#task-menu) {
    position: fixed;
    z-index: 999999999999;
  }

  :global(.task-menu) {
    background: var(--theme-color-Main-dark);
    border: 1px solid var(--theme-color-Sub-dark);
    border-radius: var(--shape-xs);
    box-shadow: var(--elevation-2);
    white-space: nowrap;
    margin: 0;
    padding: 4px 0;
    list-style: none;
    min-width: fit-content;
    display: flex;
    flex-direction: column;
  }

  :global(.menu-right) {
    left: var(--menu-pos-x);
  }

  :global(.menu-left) {
    right: calc(100% - var(--menu-pos-x));
  }

  :global(.task-menu li) {
    margin: 0;
    padding: 0;
    width: 100%;
    display: block;
  }

  :global(.task-menu-item) {
    width: 100%;
    text-align: left;
    padding: 4px 6px;
    display: flex;
    align-items: center;
    border-radius: 0;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-label-md);
    height: auto;
    aspect-ratio: auto;
    margin: 0;
    background: transparent;
    border: none;
    cursor: pointer;
  }

  :global(.task-menu-item:hover) {
    background-color: var(--theme-color-Theme-dark);
  }

  :global(.task-menu-item svg) {
    margin-right: 4px;
    width: 12px;
    height: 12px;
    flex-shrink: 0;
    fill: var(--theme-color-Sub-main);
  }

  :global(.task-menu-item span) {
    flex: 0 1 auto;
  }
</style>
