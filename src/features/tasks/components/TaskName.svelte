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
   * @property {boolean} [quickMove] Inbox の行。メニューを開かずに「移す…」を押せるようにする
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

  // メニュー項目の定義（7グループ。空グループは区切り線が連続しないよう自動的にスキップ）
  function withSeparators(groups) {
    const result = [];
    for (const group of groups) {
      if (!group.length) continue;
      if (result.length > 0) result.push({ type: "separator" });
      result.push(...group);
    }
    return result;
  }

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
      ? "ナレッジの置き場所がまだありません（ナレッジにするノードのメニューで「ナレッジの置き場所にする」）"
      : isKnowledgePlace
        ? "このノードがナレッジの置き場所です"
        : inKnowledge
          ? "すでにナレッジにあります"
          : isMulti
            ? "1 行ずつ行います"
            : ""
  );

  let menuItems = $derived(
    withSeparators([
      // 1. Rename — anchor-only; disabled in multi-select / archived.
      [
        {
          title: "名前を変更",
          action: "rename",
          shortcut: "F2",
          disabled: isMulti || archived,
          icon: {
            viewBox: "-4 -4 32 32",
            path: "M18.111,2.293,9.384,11.021a.977.977,0,0,0-.241.39L8.052,14.684A1,1,0,0,0,9,16a.987.987,0,0,0,.316-.052l3.273-1.091a.977.977,0,0,0,.39-.241l8.728-8.727a1,1,0,0,0,0-1.414L19.525,2.293A1,1,0,0,0,18.111,2.293Z",
          },
        },
      ],
      // 2. Add — anchor-only; disabled in multi-select / archived.
      [
        ...(!isRoot
          ? [
              {
                title: "下にノードを追加",
                action: "addBelow",
                shortcut: "Enter",
                disabled: isMulti || archived,
                icon: {
                  viewBox: "0 0 24 24",
                  path: "M12 5V19M5 12H19",
                },
              },
            ]
          : []),
        {
          title: "子ノードを追加",
          action: "addChild",
          shortcut: "Ctrl+Enter",
          disabled: isMulti || archived,
          icon: {
            viewBox: "0 0 24 24",
            path: "M5 5V14H15M11 10L15 14L11 18M19 5V9M17 7H21",
          },
        },
      ],
      // 3. Clipboard — copy is bulk-aware; paste disallowed onto archived
      // (archived は読み取り専用なので子追加が禁止扱い)。
      [
        {
          title: `${countPrefix}切り取り`,
          action: "cutTask",
          shortcut: "Ctrl+X",
          disabled: isRoot || archived,
          icon: {
            viewBox: "0 0 24 24",
            path: "M6 3a3 3 0 1 0 2.4 4.8L11 10.4 4 17.4 5.4 18.8 12.4 11.8 14.3 13.7A3 3 0 1 0 15.7 12.3L8.8 5.4A3 3 0 0 0 6 3Zm0 2a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm12 8a1 1 0 1 1 0 2 1 1 0 0 1 0-2ZM14 7l5-5 1.4 1.4-5 5Z",
          },
        },
        {
          title: `${countPrefix}コピー`,
          action: "copyTask",
          shortcut: "Ctrl+C",
          icon: {
            viewBox: "0 0 24 24",
            path: "M8 4v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7.242a2 2 0 0 0-.602-1.43L16.083 2.57A2 2 0 0 0 14.685 2H10a2 2 0 0 0-2 2ZM4 8H2v12a2 2 0 0 0 2 2h8v-2H4Z",
          },
        },

        {
          title: "子ノードとして貼り付け",
          action: "pasteTask",
          shortcut: "Ctrl+V",
          disabled: archived || $applicationClipboard.length === 0,
          icon: {
            viewBox: "0 0 24 24",
            path: "M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2",
          },
        },
      ],
      // 4. Expand/collapse — single-row only; disabled in multi.
      hasChildren
        ? [
            {
              title: expanded ? "折りたたむ" : "展開",
              action: "toggleExpand",
              disabled: isMulti,
              icon: {
                viewBox: "0 0 24 24",
                path: expanded ? "M6 9L12 15L18 9" : "M9 6L15 12L9 18",
              },
            },
          ]
        : [],
      // 5. Move — bulk-aware when the row is part of the multi-selection.
      // archived 行はツリー位置の変更も禁止。
      [
        {
          title: `${countPrefix}上に移動`,
          action: "moveUp",
          shortcut: "Alt+↑",
          disabled: !canMoveUp || archived,
          icon: {
            viewBox: "0 0 24 24",
            path: "M12 5L6 11H10V19H14V11H18L12 5Z",
          },
        },
        {
          title: `${countPrefix}下に移動`,
          action: "moveDown",
          shortcut: "Alt+↓",
          disabled: !canMoveDown || archived,
          icon: {
            viewBox: "0 0 24 24",
            path: "M12 19L18 13H14V5H10V13H6L12 19Z",
          },
        },
        // 別の親の下へ。Inbox から振り分けるときの近道（以前は詳細ペインの
        // 奥のメニューにしかなかった）。1 行ずつ行う操作。
        ...(!isRoot
          ? [
              {
                title: "移動…",
                action: "moveTo",
                disabled: isMulti || archived,
                icon: {
                  viewBox: "0 0 24 24",
                  path: "M4 6H11V8H4V6ZM4 11H9V13H4V11ZM4 16H11V18H4V16ZM15 8L20 12L15 16V13H12V11H15V8Z",
                },
              },
            ]
          : []),
        {
          title: `${countPrefix}インデント`,
          action: "indentTask",
          shortcut: "Tab",
          disabled: !canIndent || archived,
          icon: {
            viewBox: "0 0 24 24",
            path: "M4 6H14V8H4V6ZM4 11H14V13H4V11ZM4 16H14V18H4V16ZM12 9L17 14L12 19V16H8V12H12V9Z",
          },
        },
        {
          title: `${countPrefix}アウトデント`,
          action: "outdentTask",
          shortcut: "Shift+Tab",
          disabled: !canOutdent || archived,
          icon: {
            viewBox: "0 0 24 24",
            path: "M10 9L5 14L10 19V16H16V12H10V9ZM10 6H20V8H10V6ZM10 16H20V18H10V16Z",
          },
        },
      ],
      // 今日やるもの（期限を書かずに選ぶ）。日ごとの一覧の「今日」に出る。
      !isRoot && !archived && !application.isInbox(nodeId)
        ? [
            {
              title: isToday ? "今日から外す" : "今日に入れる",
              action: isToday ? "unsetToday" : "setToday",
              icon: {
                viewBox: "0 0 24 24",
                path: "M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM11 1h2v3h-2V1Zm0 19h2v3h-2v-3ZM1 11h3v2H1v-2Zm19 0h3v2h-3v-2ZM4.2 5.6l1.4-1.4 2.1 2.1-1.4 1.4-2.1-2.1Zm12.1 12.1 1.4-1.4 2.1 2.1-1.4 1.4-2.1-2.1ZM18.4 4.2l1.4 1.4-2.1 2.1-1.4-1.4 2.1-2.1ZM6.3 16.3l1.4 1.4-2.1 2.1-1.4-1.4 2.1-2.1Z",
              },
            },
          ]
        : [],
      // ナレッジ。いまの置き場所はそのままに、ナレッジの置き場所にも置く（多親）。
      !isRoot && !archived
        ? [
            {
              title: "ナレッジにも置く",
              action: "addToKnowledge",
              disabled: Boolean(addToKnowledgeReason),
              disabledReason: addToKnowledgeReason,
              icon: {
                viewBox: "0 0 24 24",
                path: "M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Zm2 2v11a1 1 0 0 0 1 1h7V7a1 1 0 0 0-1-1H7Zm13 1v14H9v-2h9V7h2Z",
              },
            },
            ...(!application.isInbox(nodeId)
              ? [
                  {
                    title: isKnowledgePlace
                      ? "ナレッジの置き場所をやめる"
                      : "ナレッジの置き場所にする",
                    action: isKnowledgePlace ? "unsetKnowledge" : "setKnowledge",
                    disabled: isMulti,
                    icon: {
                      viewBox: "0 0 24 24",
                      path: "M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Zm1 2v12.6l5-2.9 5 2.9V5H7Z",
                    },
                  },
                ]
              : []),
          ]
        : [],
      // 7. Delete / Restore — bulk-aware when the row is part of the multi-selection.
      // archived 行では「復元」「完全に削除」を出す。それ以外は通常の delete
      // （実体としては archive に振り替えられる）。
      !isRoot
        ? archived
          ? [
              {
                title: `${countPrefix}復元`,
                action: "restoreTask",
                icon: {
                  viewBox: "0 0 24 24",
                  path: "M3 12a9 9 0 1 1 3.6 7.2M3 12V6M3 12h6",
                },
              },
              {
                title: `${countPrefix}完全に削除`,
                action: "permanentDeleteTask",
                shortcut: "Delete",
                icon: {
                  viewBox: "0 0 48 48",
                  path: "M13.05 42q-1.25 0-2.125-.875T10.05 39V10.5H8v-3h9.4V6h13.2v1.5H40v3h-2.05V39q0 1.2-.9 2.1-.9.9-2.1.9Zm21.9-31.5h-21.9V39h21.9Zm-16.6 24.2h3V14.75h-3Zm8.3 0h3V14.75h-3Zm-13.6-24.2V39Z",
                },
              },
            ]
          : [
              {
                title: `${countPrefix}アーカイブ`,
                action: "deleteTask",
                shortcut: "Delete",
                icon: {
                  viewBox: "0 0 48 48",
                  path: "M13.05 42q-1.25 0-2.125-.875T10.05 39V10.5H8v-3h9.4V6h13.2v1.5H40v3h-2.05V39q0 1.2-.9 2.1-.9.9-2.1.9Zm21.9-31.5h-21.9V39h21.9Zm-16.6 24.2h3V14.75h-3Zm8.3 0h3V14.75h-3Zm-13.6-24.2V39Z",
                },
              },
              // アーカイブせずに消す（確かめてから。元に戻すで戻せる）。まとめての操作は
              // アーカイブ済みとの振り分けになるので、1 行ずつ行う。
              {
                title: "完全に削除",
                action: "permanentDeleteTask",
                disabled: isMulti,
                disabledReason: isMulti ? "1 行ずつ行います" : "",
                icon: {
                  viewBox: "0 0 24 24",
                  path: "M6 7h12l-1 13H7L6 7Zm3-3h6l1 2H8l1-2ZM10 10v7M14 10v7",
                },
              },
            ]
        : [],
    ])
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
      if (rect.bottom > viewportHeight) {
        const adjustedY = Math.max(0, menuPosition.y - (rect.bottom - viewportHeight));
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
    <!-- Inbox から本来の場所へ移す近道（メニューの「移動…」と同じ）。 -->
    <button
      type="button"
      class="quick-move-button"
      tabindex={cellTabIndex}
      title="本来の置き場所へ移す（最近の置き場所から選べます）"
      onclick={() => onaction?.({ action: "moveTo" })}>移す…</button
    >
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
    background-color: color-mix(in srgb, #f5c518 60%, transparent);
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
    min-width: max-content;
    min-height: var(--tap-min);
    padding: 0 var(--sp2);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--theme-color-Primary-main);
    font: inherit;
    font-size: var(--font-label-sm);
    white-space: nowrap;
    cursor: pointer;
  }
  .quick-move-button:hover {
    background-color: var(--hover-bg);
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
