<script>
  import { showQuickCapture } from "@stores/ui";
  import { workspaceNavigation } from "@features/workspace/application/workspace";
  import { onMount, tick } from "svelte";
  import IconButton from "@lib/primitives/IconButton.svelte";
  import SettingsModal from "@features/settings/components/SettingsModal.svelte";
  import HelpModal from "@features/help/components/HelpModal.svelte";
  import {
    theme,
    saveStatus,
    sidebarCollapsed,
    selected_type,
    selected_id,
    navigation_history,
    canGoBack,
    canGoForward,
  } from "@stores";
  import { workspace_store } from "@features/workspace/stores/workspace";
  import { inbox_count, INBOX_SELECTED_ID, resolveInboxNodeId } from "@features/inbox/stores/inbox";
  import { AGENDA_SELECTED_ID } from "@features/agenda/stores/agenda";
  import { closeDailyView } from "@features/daily/stores/daily";
  import { openHistoryView } from "@features/history/stores/history";
  import {
    openSearchView,
    PAGE_SEARCH_PIN_LIMIT,
    pageSearchCountIsPartial,
    pageSearchQuery,
  } from "@features/search/stores/search";
  import * as platform from "@lib/ipc/platform";
  import {
    setQuery,
    next as nextMatch,
    prev as prevMatch,
    pageSearchMatchCount,
    pageSearchCurrentIndex,
  } from "@features/search/utils/page_search_highlighter";

  /**
   * @typedef {Object} Props
   * @property {string} [title]
   */

  /** @type {Props} */
  let { title = "Task Manage" } = $props();
  let searchInputEl = $state();
  // 画面内を検索は、ふだんは出さない（「探す」と虫めがねが 2 つ並んでいた）。Ctrl+F で開き、
  // 語が空のまま欄を離れるか Esc で閉じる。
  let findOpen = $state(false);
  async function openFind() {
    findOpen = true;
    await tick();
    searchInputEl?.focus();
    searchInputEl?.select();
  }
  let queryText = $state("");
  let isMaximized = $state(false);
  let showSettings = $state(false);

  onMount(async () => {
    try {
      const state = await platform.windowGetState();
      isMaximized = !!state?.isMaximized;
    } catch {
      // ignore
    }
    platform.onWindowStateChanged((state) => {
      isMaximized = !!state?.isMaximized;
    });
  });

  function handleMinimize() {
    platform.windowMinimize();
  }
  function handleToggleMaximize() {
    platform.windowToggleMaximize();
  }
  function handleClose() {
    platform.windowClose();
  }

  // Header search is purely an in-screen highlight (no row filtering).
  // The toolbar SearchBox handles "filter tasks", so we just feed
  // pageSearchQuery here and leave the filter store alone.
  function applyQuery(value) {
    queryText = value;
    pageSearchQuery.set(value);
    setQuery(value);
  }

  function handleSearchInput(e) {
    applyQuery(e.currentTarget.value);
  }

  function handleSearchKeydown(e) {
    if (e.key === "Escape") {
      applyQuery("");
      e.currentTarget.blur();
      findOpen = false;
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) prevMatch();
      else nextMatch();
    }
  }

  // Markdown エディタ（CodeMirror）の中では Ctrl+F / F3 / Ctrl+G をエディタ自身の
  // 「本文検索」に任せる。ここでも取ると検索が 2 つ同時に開き、フォーカスも奪う。
  function isInMarkdownEditor(e) {
    return e.target instanceof Element && e.target.closest(".cm-editor") !== null;
  }

  function handleGlobalKeydown(e) {
    // 「探す」ビュー（本文も含めて探し、結果を一覧で出す）。どこからでも開く（本文の
    // 編集中も。入力と取り合わないので、領域の外でも効かせる。リンクは Ctrl+Shift+K）。
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === "k" || e.key === "K")) {
      if (!$workspaceNavigation) return;
      e.preventDefault();
      openSearchView($pageSearchQuery);
      return;
    }
    // 変更の履歴（段階 20）。「探す」と同じく、どこからでも開く。
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === "h" || e.key === "H")) {
      if (!$workspaceNavigation) return;
      e.preventDefault();
      openHistoryView();
      return;
    }
    if (isInMarkdownEditor(e)) return;
    if ((e.ctrlKey || e.metaKey) && e.key === "f") {
      e.preventDefault();
      void openFind();
    }
    if (e.key === "F3" || ((e.ctrlKey || e.metaKey) && e.key === "g")) {
      // Browser-style "find next" shortcut.
      e.preventDefault();
      if (e.shiftKey) prevMatch();
      else nextMatch();
    }
  }

  function goBack() {
    navigation_history.back();
  }
  function goForward() {
    navigation_history.forward();
  }

  function isSavePending(status) {
    return status === "queued" || status === "writing";
  }

  function saveStatusLabel(status) {
    if (status === "error") return "保存失敗";
    if (status === "queued") return "保存待ち";
    if (status === "writing") return "保存中...";
    return "保存済み";
  }

  function openWholeWorkspace() {
    if (!$workspaceNavigation) return;
    $selected_type = "WorkspaceProject";
    $selected_id = $workspaceNavigation.rootId;
  }
  /**
   * Inbox の切り替え。開くと Inbox を出し（日ごとは閉じる）、開いているときにもう一度押すと
   * 開く前に見ていた範囲へ戻る。
   */
  let beforeInbox = null;
  function openInboxView() {
    if (!$workspace_store.activeWorkspacePath) return;
    if (inboxActive) {
      const back = beforeInbox;
      beforeInbox = null;
      $selected_type = back?.type ?? "WorkspaceProject";
      $selected_id = back?.id ?? $workspaceNavigation?.rootId;
      return;
    }
    beforeInbox = { type: $selected_type, id: $selected_id };
    closeDailyView();
    $selected_type = "WorkspaceProject";
    $selected_id = INBOX_SELECTED_ID;
  }

  // Inbox ボタンの選択状態。
  //
  // 以前は `selected_type === "Inbox"` と比較していたが、openInboxView は
  // selected_type に "WorkspaceProject" を入れるため永久に false だった。
  // さらに `selected_id` のセンチネルはページ側が受け取った直後に実ノードの
  // id へ書き換えるので、センチネルとの比較だけでも 1 microtask しか当たらない。
  // ページと同じ解決規則 (resolveInboxNodeId) を使って実 id と突き合わせる。
  let resolvedInboxId = $derived(resolveInboxNodeId($workspaceNavigation));
  let inboxActive = $derived(
    $selected_id === INBOX_SELECTED_ID ||
      (resolvedInboxId !== undefined &&
        // Inbox ノードが無いワークスペースではルートが受け皿になる。そのときに
        // ルートを見ているだけで「Inbox を開いている」と表示しない。
        resolvedInboxId !== $workspaceNavigation?.rootId &&
        $selected_id === resolvedInboxId)
  );

  function openAgendaView() {
    if (!$workspace_store.activeWorkspacePath) return;
    $selected_type = "WorkspaceProject";
    $selected_id = AGENDA_SELECTED_ID;
  }

  const isElectronRuntime = typeof window !== "undefined" && Boolean(window.electronAPI);

  /* 880px を切ったら保存状態のラベルを視覚的にだけ畳み、ドットだけ残す。
     display:none にすると aria-live の読み上げまで消えるので、
     .visually-hidden-narrow で視覚的にだけ隠す。 */
  let headerWidth = $state(typeof window !== "undefined" ? window.innerWidth : 1280);
  let compactHeader = $derived(headerWidth <= 880);
</script>

<svelte:window onkeydown={handleGlobalKeydown} bind:innerWidth={headerWidth} />

<div class="Container" class:webRuntime={!isElectronRuntime} data-page-search-skip>
  <IconButton
    onclick={() => {
      $sidebarCollapsed = !$sidebarCollapsed;
    }}
    ariaLabel={$sidebarCollapsed ? "サイドバーを表示" : "サイドバーを隠す"}
    ariaPressed={$sidebarCollapsed ? "false" : "true"}
    tooltipContent={$sidebarCollapsed ? "サイドバーを表示" : "サイドバーを折りたたむ"}
    use_ripple={false}
    activeColor={"var(--on-theme-surface-hover)"}
    normalColor={"transparent"}
    style={"box-shadow: none; height:1.875rem; width: 1.875rem; margin: 0;"}
  >
    {#if $sidebarCollapsed}
      <!-- Hamburger when the sidebar is hidden — clicking opens it. -->
      <svg class="Menu" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"
        ><path
          d="M4 6H20M4 12H20M4 18H20"
          stroke="var(--fg-default)"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        ></path></svg
      >
    {:else}
      <!-- 閉じる側にも「＜」を使っていたが、8px 右隣の「戻る」が
           まったく同じ path (M15 6L9 12L15 18) で、同じ字形が並んでいた。
           サイドバーの開閉は方向ではなく面の操作なので、パネルの絵にする。
           隠している間のハンバーガーとも意味がつながる。 -->
      <svg class="Menu" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <rect
          x="3.5"
          y="5"
          width="17"
          height="14"
          rx="2"
          stroke="var(--fg-default)"
          stroke-width="2"
          fill="none"
        ></rect>
        <path d="M9.5 5V19" stroke="var(--fg-default)" stroke-width="2"></path>
      </svg>
    {/if}
  </IconButton>

  <!-- Browser-style back / forward through visited pages
       (selected_type + selected_id history). -->
  <div class="NavHistoryGroup" data-page-search-skip>
    <button
      type="button"
      class="NavHistoryBtn"
      aria-label="戻る"
      title="戻る (Alt+←)"
      data-testid="nav-history-back"
      onclick={goBack}
      disabled={!$canGoBack}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M15 6L9 12L15 18"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          fill="none"
        />
      </svg>
    </button>
    <button
      type="button"
      class="NavHistoryBtn"
      aria-label="進む"
      title="進む (Alt+→)"
      data-testid="nav-history-forward"
      onclick={goForward}
      disabled={!$canGoForward}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M9 6L15 12L9 18"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          fill="none"
        />
      </svg>
    </button>
  </div>

  <h1 class="Title">
    {#if $workspaceNavigation}
      <!-- アプリ名を押すとワークスペース全体へ戻る（どこからでも 1 手で全体へ）。 -->
      <button type="button" class="TitleButton" title="全体を表示" onclick={openWholeWorkspace}
        >{title}</button
      >
    {:else}
      {title}
    {/if}
  </h1>

  <!-- Page-search: highlight matches on screen only; does NOT filter rows. -->
  <!-- 画面内検索は Ctrl+F で開くときだけ出す。常に出すと「探す」と虫眼鏡が 2 つ並び、
       どちらを使うか迷わせた。語が残っている間は出したままにする。 -->
  <label
    class="SearchField"
    class:Expanded={queryText}
    class:Closed={!findOpen && !queryText}
    onfocusout={(event) => {
      if (
        !queryText &&
        !event.currentTarget.contains(/** @type {Node | null} */ (event.relatedTarget))
      )
        findOpen = false;
    }}
    aria-label="画面内を検索"
    title="画面内を検索（Ctrl+F）"
    data-page-search-skip
  >
    <svg class="SearchIcon" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="M21 21L16.5 16.5" />
    </svg>
    <input
      bind:this={searchInputEl}
      type="search"
      class="SearchInput"
      placeholder="画面内を検索"
      value={queryText}
      oninput={handleSearchInput}
      onkeydown={handleSearchKeydown}
      aria-label="画面内を検索"
    />
    {#if queryText}
      <span class="SearchCount" aria-live="polite">
        {$pageSearchMatchCount === 0
          ? "0件"
          : $pageSearchCountIsPartial
            ? `${PAGE_SEARCH_PIN_LIMIT}+ 件`
            : `${$pageSearchCurrentIndex + 1} / ${$pageSearchMatchCount}`}
      </span>
      <button
        type="button"
        class="SearchNavBtn"
        aria-label="前の一致へ"
        title="前の一致へ (Shift+Enter)"
        onclick={prevMatch}
        disabled={$pageSearchMatchCount === 0}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M6 15L12 9L18 15"
            stroke="currentColor"
            stroke-width="2"
            fill="none"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <button
        type="button"
        class="SearchNavBtn"
        aria-label="次の一致へ"
        title="次の一致へ (Enter)"
        onclick={nextMatch}
        disabled={$pageSearchMatchCount === 0}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M6 9L12 15L18 9"
            stroke="currentColor"
            stroke-width="2"
            fill="none"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <button
        type="button"
        class="SearchNavBtn"
        aria-label="検索をクリア"
        title="クリア (Esc)"
        onclick={() => applyQuery("")}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M6 6L18 18M18 6L6 18"
            stroke="currentColor"
            stroke-width="2"
            fill="none"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
    {/if}
  </label>
  {#if $workspaceNavigation}
    <!-- 探す（モーダルを開く操作）・日ごと（一覧のペインの見方の切り替え）・Inbox（場所の
         切り替え）。役割が違うので 1 つの選択肢の群にはせず、別々のボタンにする。日ごとと
         Inbox は、もう一度押すと元に戻る（押している間は面の色で示す）。 -->
    <div class="HeaderTools">
      <button
        type="button"
        class="HeaderTool"
        aria-label="探す"
        aria-keyshortcuts="Control+K"
        title="探す (Ctrl+K)"
        onclick={() => openSearchView($pageSearchQuery)}
      >
        <svg class="HeaderToolIcon" viewBox="0 0 24 24" aria-hidden="true"
          ><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg
        >
        <span class="HeaderToolLabel">探す</span>
      </button>
      {@render inboxButton()}
      <button
        type="button"
        class="HeaderTool"
        aria-label="変更の履歴"
        aria-keyshortcuts="Control+H"
        title="変更の履歴 (Ctrl+H)"
        onclick={() => openHistoryView()}
      >
        <svg class="HeaderToolIcon" viewBox="0 0 24 24" aria-hidden="true"
          ><path d="M12 3a9 9 0 1 1-9 9" /><path d="M3 4v5h5" /><path d="M12 7v5l3 2" /></svg
        >
        <span class="HeaderToolLabel">履歴</span>
      </button>
    </div>
  {/if}

  {#if !$workspaceNavigation}
    <!-- 「予定」は開くと gantt 表示 + root スコープへ飛ばすだけの一回限りの
         操作で、「予定ビューを開いている」という持続状態がアプリのどこにも
         存在しない。表現できない状態を aria-pressed="false" で常時主張すると
         支援技術に嘘をつくことになるので、トグルではなく通常のコマンド
         ボタンとして扱う。 -->
    <button
      type="button"
      class="HeaderTool"
      class:Disabled={!$workspace_store.activeWorkspacePath}
      disabled={!$workspace_store.activeWorkspacePath}
      data-testid="open-agenda"
      onclick={openAgendaView}
      aria-label="予定を開く"
      title={$workspace_store.activeWorkspacePath
        ? "予定を開く"
        : "ワークスペースを設定すると予定が使えます"}
    >
      <svg class="HeaderToolIcon" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M4 5.5h16v15H4zM8 3v4M16 3v4M4 10h16"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          fill="none"
        />
        <path
          d="M8 14h3"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          fill="none"
        />
      </svg>
    </button>
  {/if}

  {#snippet inboxButton()}
    <button
      type="button"
      class="HeaderTool InboxBtn"
      class:Active={inboxActive}
      class:Disabled={!$workspace_store.activeWorkspacePath}
      disabled={!$workspace_store.activeWorkspacePath}
      data-testid="open-inbox"
      onclick={openInboxView}
      aria-label="Inboxを開く"
      aria-pressed={inboxActive}
      title={!$workspace_store.activeWorkspacePath
        ? "ワークスペースを設定するとInboxが使えます"
        : inboxActive
          ? "Inbox を閉じて、前に見ていた所へ戻る"
          : "Inboxを開く"}
    >
      <svg class="HeaderToolIcon" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M3 12L5.5 5.5C5.7 4.9 6.3 4.5 7 4.5H17C17.7 4.5 18.3 4.9 18.5 5.5L21 12V18C21 18.6 20.6 19 20 19H4C3.4 19 3 18.6 3 18V12Z"
        />
        <path d="M3 12H8L9.5 14H14.5L16 12H21" />
      </svg>
      <span class="HeaderToolLabel">Inbox</span>
      {#if $workspace_store.activeWorkspacePath && $inbox_count > 0}
        <span class="InboxBtnBadge">{$inbox_count}</span>
      {/if}
    </button>
  {/snippet}
  {#if !$workspaceNavigation}
    {@render inboxButton()}
  {/if}

  <!-- いつでも思いついたことを Inbox に入れる、ヘッダーの主な操作。塗りで目立たせる。 -->
  <button
    type="button"
    class="QuickAddButton"
    aria-label="クイック追加"
    title="Inbox へ追加 (Ctrl+N)"
    aria-keyshortcuts="Control+N"
    disabled={!$workspace_store.activeWorkspacePath}
    onclick={() => ($showQuickCapture = true)}
  >
    <svg class="HeaderToolIcon" viewBox="0 0 24 24" aria-hidden="true"
      ><path d="M12 5v14M5 12h14" /></svg
    >
    <span class="HeaderToolLabel">追加</span>
  </button>
  <div class="HeaderRight">
    <div
      class="SaveIndicator"
      class:saved={$saveStatus === "saved" || $saveStatus === "idle"}
      class:pending={isSavePending($saveStatus)}
      class:error={$saveStatus === "error"}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="save-status-indicator"
      data-status={$saveStatus}
      title={saveStatusLabel($saveStatus)}
    >
      <!-- 保存済みはふだんの状態なので、点だけにして文字は読み上げにだけ残す。保存待ち・
           保存中・失敗のときは文字も出す（失敗は必ず目に入るように）。 -->
      <span class="SaveDot" aria-hidden="true"></span>
      <span
        class="SaveLabel"
        class:visually-hidden-narrow={compactHeader ||
          $saveStatus === "saved" ||
          $saveStatus === "idle"}>{saveStatusLabel($saveStatus)}</span
      >
    </div>

    <!-- テーマの切り替え。つまみが滑るトグルの形で、両端に月（ダーク）と太陽（ライト）。
         英字の「Dark / Light」は出さない。つまみの側がいまのテーマ。 -->
    <button
      type="button"
      class="ThemeSwitch"
      class:Light={$theme == "light"}
      role="switch"
      aria-checked={$theme == "light" ? "true" : "false"}
      aria-label="ライトテーマ"
      title={$theme == "light" ? "ライトテーマ（押すとダーク）" : "ダークテーマ（押すとライト）"}
      onclick={() => {
        $theme = $theme == "dark" ? "light" : "dark";
      }}
    >
      <span class="ThemeKnob" aria-hidden="true"></span>
      <svg class="ThemeIcon Moon" viewBox="0 0 24 24" aria-hidden="true"
        ><path class="Round" d="M14.5 4.2A8 8 0 1 0 19.8 15.5 6.2 6.2 0 0 1 14.5 4.2Z" /></svg
      >
      <svg class="ThemeIcon Sun" viewBox="0 0 24 24" aria-hidden="true"
        ><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="3.2" r="1.4" /><circle
          cx="12"
          cy="20.8"
          r="1.4"
        /><circle cx="3.2" cy="12" r="1.4" /><circle cx="20.8" cy="12" r="1.4" /><circle
          cx="5.8"
          cy="5.8"
          r="1.3"
        /><circle cx="18.2" cy="18.2" r="1.3" /><circle cx="5.8" cy="18.2" r="1.3" /><circle
          cx="18.2"
          cy="5.8"
          r="1.3"
        /></svg
      >
    </button>

    <button
      type="button"
      class="SettingsBtn"
      onclick={() => (showSettings = true)}
      aria-label="設定を開く"
      title="設定"
    >
      <!-- 歯車。8 枚の歯がそろった形（右の歯が欠けていた）。 -->
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="2" fill="none" />
        <path
          d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06A2 2 0 1 1 4.29 16.96l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          fill="none"
        />
      </svg>
    </button>

    <div class="WindowControls">
      <button
        type="button"
        class="WinCtrlBtn"
        aria-label="最小化"
        title="最小化"
        onclick={handleMinimize}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 6 L10 6" stroke="currentColor" stroke-width="1.5" fill="none" />
        </svg>
      </button>
      <button
        type="button"
        class="WinCtrlBtn"
        aria-label={isMaximized ? "元のサイズに戻す" : "最大化"}
        title={isMaximized ? "元のサイズに戻す" : "最大化"}
        onclick={handleToggleMaximize}
      >
        {#if isMaximized}
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <rect
              x="3"
              y="1.5"
              width="6.5"
              height="6.5"
              stroke="currentColor"
              stroke-width="1.5"
              fill="none"
            />
            <rect
              x="1.5"
              y="3"
              width="6.5"
              height="6.5"
              stroke="currentColor"
              stroke-width="1.5"
              fill="var(--canvas-subtle)"
            />
          </svg>
        {:else}
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <rect
              x="2"
              y="2"
              width="8"
              height="8"
              stroke="currentColor"
              stroke-width="1.5"
              fill="none"
            />
          </svg>
        {/if}
      </button>
      <button
        type="button"
        class="WinCtrlBtn Close"
        aria-label="ウィンドウを閉じる"
        title="ウィンドウを閉じる"
        onclick={handleClose}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path
            d="M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5"
            stroke="currentColor"
            stroke-width="1.5"
            fill="none"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </div>
  </div>
</div>

<SettingsModal show={showSettings} toggle={() => (showSettings = !showSettings)} />
<HelpModal />

<style>
  h1.Title {
    margin: 0 var(--sp2);
    font-size: var(--font-title-md);
    font-weight: 500;
  }
  .Container {
    display: flex;
    flex-direction: row;
    justify-content: left;
    align-items: center;
    gap: var(--sp2);
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    padding-left: var(--sp1);
    /* 帯はペインと同じ中立の面にする（以前は濃紺で、色相の違う帯だけが浮いていた）。
       帯の中の部品は「帯の上の色」（--on-theme-*）で描いているので、ここでそれを
       テーマの文字・面の色に読み替える。強調の青は主の操作（追加）とバッジだけに使う。 */
    background-color: var(--canvas-default);
    border-bottom: 1px solid var(--border-muted);
    --on-theme-text: var(--fg-default);
    --on-theme-text-muted: var(--fg-muted);
    --on-theme-surface: color-mix(in srgb, var(--fg-default) 6%, transparent);
    --on-theme-surface-hover: var(--hover-bg);
    --on-theme-surface-active: color-mix(in srgb, var(--fg-default) 16%, transparent);
    --on-theme-success: var(--success-fg);
    --on-theme-warning: var(--attention-fg);
    --on-theme-error: var(--danger-fg);
    --on-theme-error-light: var(--danger-fg);
    color: var(--fg-default);
    position: sticky;
    top: 0;
    z-index: 999;
    -webkit-app-region: drag;
  }
  .Container :global(.ui-action) {
    background-color: transparent;
    color: var(--on-theme-text);
    border-color: var(--border-muted);
  }
  /* 上の透明の指定が、共通のホバー(.ui-action:hover)を打ち消していたので、
     帯の上用の面の色で、ホバーを指定し直す。押下は共通の層(--pressed-layer)で
     暗くするので、background の一括指定は使わない(層を消してしまう)。 */
  .Container :global(.ui-action:hover:not(:disabled)) {
    background-color: var(--on-theme-surface-hover);
  }
  .Container.webRuntime {
    -webkit-app-region: no-drag;
  }
  /* インタラクティブ要素はドラッグ対象から除外 */
  .Container :global(button),
  .Container :global(a),
  .Container :global(input),
  .Container :global(label),
  .Container :global(select),
  .Container :global(textarea) {
    -webkit-app-region: no-drag;
  }
  .Menu {
    flex-shrink: 0;
    flex-grow: 0;
    margin: var(--sp2);
    height: 100%;
  }
  .TitleButton {
    padding: 0 var(--sp1);
    margin: 0 calc(-1 * var(--sp1));
    border: none;
    border-radius: var(--shape-xs);
    background-color: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .TitleButton:hover {
    background-color: var(--on-theme-surface-hover);
  }
  .Title {
    flex-shrink: 0;
    flex-grow: 0;
    margin: var(--sp2);
  }

  /* Browser-style back/forward navigation through the visited-page history. */
  .NavHistoryGroup {
    display: inline-flex;
    align-items: center;
    gap: var(--sp1);
    flex-shrink: 0;
  }
  .NavHistoryBtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--tap-min);
    height: var(--tap-min);
    padding: 0;
    margin: 0;
    border: 1px solid transparent;
    border-radius: var(--shape-sm);
    background-color: var(--on-theme-surface);
    color: var(--fg-default);
    cursor: pointer;
    transition:
      background-color 0.12s ease,
      border-color 0.12s ease,
      opacity 0.12s ease;
  }
  .NavHistoryBtn:hover:not(:disabled) {
    background-color: var(--on-theme-surface-hover);
    border-color: var(--fg-muted);
  }
  .NavHistoryBtn:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: var(--focus-ring-offset);
  }
  .NavHistoryBtn:disabled {
    opacity: 0.38;
    cursor: not-allowed;
  }
  .NavHistoryBtn svg {
    width: 0.825rem;
    height: 0.825rem;
    fill: none;
  }
  svg {
    fill: currentcolor;
  }

  /* Search field — actual input */
  .SearchField {
    display: flex;
    align-items: center;
    gap: var(--sp1);
    flex: 0 1 11rem;
    max-width: 11rem;
    min-width: 3.75rem;
    padding: 2px var(--sp2);
    border: 1px solid transparent;
    border-radius: var(--shape-sm);
    background-color: var(--on-theme-surface);
    color: var(--fg-muted);
    transition:
      background-color 0.12s ease,
      border-color 0.12s ease;
    cursor: text;
  }
  .SearchField.Closed {
    display: none;
  }
  .SearchField:hover {
    background-color: var(--on-theme-surface-hover);
  }
  .SearchField:focus-within {
    background-color: var(--on-theme-surface-hover);
    border-color: var(--accent-fg);
  }
  .SearchField:focus-within,
  .SearchField.Expanded {
    flex-basis: 18.75rem;
    max-width: 18.75rem;
  }
  .SearchIcon {
    width: 0.75rem;
    height: 0.75rem;
    fill: none;
    stroke: currentcolor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
    flex-shrink: 0;
    opacity: 0.85;
  }
  .SearchInput {
    flex: 1 1 auto;
    min-width: 0;
    /* 入力欄も SC 2.5.8 の対象。実測 15px だった。 */
    min-height: var(--tap-min);
    border: none;
    outline: none;
    background: transparent;
    color: var(--fg-default);
    font-size: var(--font-body-sm);
    font-family: inherit;
    padding: 0;
  }
  .SearchInput::placeholder {
    color: var(--fg-muted);
  }
  .SearchInput::-webkit-search-cancel-button {
    appearance: none;
  }
  .SearchCount {
    flex-shrink: 0;
    font-size: var(--font-label-sm);
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    padding: 0 var(--sp1);
  }
  .SearchNavBtn {
    flex-shrink: 0;
    width: var(--tap-min);
    height: var(--tap-min);
    padding: 2px;
    margin: 0;
    border-radius: var(--shape-xs);
    border: none;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .SearchNavBtn:hover {
    background-color: var(--hover-bg);
  }
  .SearchNavBtn:disabled {
    opacity: 0.38;
    cursor: not-allowed;
  }
  .SearchNavBtn svg {
    width: 0.75rem;
    height: 0.75rem;
    fill: none;
  }

  /* 探す・Inbox。1 つの選択肢の群に見えないよう、それぞれ独立したボタンにして間を
     あける。ふだんは帯になじむ薄い面、ホバーで一段明るく、押している（Inbox を開いている）
     ものは明るい面で示す（下線は付けない）。日ごとは見方なので一覧の「一覧の出し方」にある。 */
  .HeaderTools {
    display: inline-flex;
    align-items: center;
    gap: var(--sp1);
    flex-shrink: 0;
    margin-left: var(--sp2);
  }
  .HeaderTools .HeaderTool {
    background-color: var(--on-theme-surface);
  }
  .HeaderTool,
  .QuickAddButton {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: var(--tap-min);
    min-width: var(--tap-min);
    padding: 0 var(--sp2);
    box-sizing: border-box;
    flex-shrink: 0;
    border: 0;
    border-radius: var(--shape-xs);
    background-color: transparent;
    color: var(--on-theme-text);
    font: inherit;
    font-size: var(--font-label-md);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 0.12s ease;
  }
  .HeaderTool:hover:not(:disabled) {
    background-color: var(--on-theme-surface-hover);
  }
  .HeaderTools .HeaderTool:hover:not(:disabled) {
    background-color: var(--on-theme-surface-hover);
  }
  .HeaderTool[aria-pressed="true"],
  .HeaderTool.Active,
  .HeaderTools .HeaderTool[aria-pressed="true"] {
    background-color: var(--on-theme-surface-active);
    font-weight: 700;
  }
  .HeaderTool.Disabled,
  .QuickAddButton:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .HeaderTool:focus-visible,
  .QuickAddButton:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
  .HeaderToolIcon {
    width: 0.95rem;
    height: 0.95rem;
    flex: none;
    fill: none;
    stroke: currentcolor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  /* クイック追加は帯の上の主な操作。強調の色で塗り、ほかのボタンと分ける。 */
  .QuickAddButton {
    margin-left: var(--sp2);
    padding: 0 var(--sp3) 0 var(--sp2);
    background-color: var(--accent-emphasis);
    color: var(--accent-on-emphasis);
    font-weight: 700;
  }
  .QuickAddButton:hover:not(:disabled) {
    background-color: color-mix(in srgb, var(--accent-emphasis) 86%, var(--fg-default));
  }
  .QuickAddButton .HeaderToolIcon {
    stroke-width: 2.2;
  }
  /* 狭い窓では名前を隠してアイコンだけにする（名前は読み上げとツールチップに残る）。 */
  @media (max-width: 980px) {
    .HeaderToolLabel {
      display: none;
    }
    .HeaderTool,
    .QuickAddButton {
      padding: 0 var(--sp1);
    }
  }
  /* 未処理件数のバッジ。濃紺ヘッダーの上に載る明るいチップなので、文字は
     白ではなく暗色にする。白文字だと 2.65:1 しかなく AA (4.5:1) を満たせず、
     かといって背景を濃くするとヘッダーの濃紺に埋もれる（3:1 を割る）。
     暗色文字なら 7:1 で、チップ自体もヘッダーに対して 4:1 で浮く。
     文字サイズも 0.4875rem（7.8px）ではトークン最小の 11px を下回っていて
     読めなかったので --font-label-sm に揃える。 */
  .InboxBtnBadge {
    min-width: 0.9375rem;
    height: 0.9375rem;
    padding: 0 0.225rem;
    border-radius: var(--shape-pill);
    background-color: var(--accent-emphasis);
    color: var(--accent-on-emphasis);
    font-size: var(--font-label-sm);
    font-weight: 700;
    line-height: 0.9375rem;
    text-align: center;
  }

  /* Right group */
  .HeaderRight {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    margin-left: auto;
  }
  .SaveIndicator {
    display: flex;
    align-items: center;
    gap: var(--sp1);
    padding: 0 var(--sp2);
    border-radius: var(--shape-xs);
    font-size: var(--font-label-md);
    color: var(--fg-muted);
    white-space: nowrap;
  }
  .SaveDot {
    width: var(--sp2);
    height: var(--sp2);
    border-radius: 50%;
    background-color: var(--on-theme-success);
    transition: background-color 0.2s ease;
  }
  .SaveIndicator.pending .SaveDot {
    background-color: var(--on-theme-warning);
  }
  .SaveIndicator.error .SaveDot {
    background-color: var(--on-theme-error);
  }
  .SaveIndicator.error {
    color: var(--on-theme-error-light);
  }
  .SettingsBtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--tap-min);
    height: var(--tap-min);
    flex-shrink: 0;
    padding: 0;
    margin: 0;
    border: 1px solid transparent;
    border-radius: var(--shape-sm);
    background-color: var(--on-theme-surface);
    color: var(--fg-default);
    cursor: pointer;
    transition:
      background-color 0.12s ease,
      border-color 0.12s ease;
  }
  .SettingsBtn:hover {
    background-color: var(--on-theme-surface-hover);
    border-color: var(--fg-muted);
  }
  .SettingsBtn svg {
    width: 0.95rem;
    height: 0.95rem;
    fill: none;
    /* 歯の先の線が viewBox の端に触れるので、切れないようにする。 */
    overflow: visible;
  }
  /* テーマのトグル。黒・白の硬い対比を避け、つまみは帯になじむ色、アイコンは丸い形と
     やわらかい色（月は淡い黄、太陽は暖かい黄）にする。動きもゆっくり。 */
  .ThemeSwitch {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    width: 3.25rem;
    height: 1.625rem;
    margin: 0 var(--sp1);
    padding: 0 0.375rem;
    box-sizing: border-box;
    border: none;
    border-radius: 999px;
    background-color: var(--on-theme-surface-active);
    color: var(--on-theme-text-muted);
    cursor: pointer;
    -webkit-app-region: no-drag;
    transition: background-color 0.3s ease;
  }
  .ThemeSwitch:hover {
    background-color: var(--on-theme-surface-hover);
  }
  .ThemeSwitch:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 2px;
  }
  .ThemeKnob {
    position: absolute;
    top: 0.1875rem;
    left: 0.1875rem;
    width: 1.25rem;
    height: 1.25rem;
    border-radius: 50%;
    background-color: color-mix(
      in srgb,
      var(--theme-color-Black-main) 55%,
      var(--theme-color-Theme-main)
    );
    box-shadow: 0 1px 3px color-mix(in srgb, var(--theme-color-Black-main) 35%, transparent);
    transition:
      left 0.3s cubic-bezier(0.34, 1.3, 0.64, 1),
      background-color 0.3s ease;
  }
  .ThemeSwitch.Light .ThemeKnob {
    left: calc(100% - 1.4375rem);
    background-color: color-mix(
      in srgb,
      var(--theme-color-White-main) 92%,
      var(--theme-color-Warning-main)
    );
  }
  .ThemeIcon {
    position: relative;
    width: 0.875rem;
    height: 0.875rem;
    fill: currentcolor;
    stroke: none;
    opacity: 0.7;
    transition:
      color 0.3s ease,
      opacity 0.3s ease;
  }
  /* 月の先を丸める（塗りと同じ色の太い線を角丸で重ねる）。 */
  .ThemeIcon .Round {
    stroke: currentcolor;
    stroke-width: 2.5;
    stroke-linejoin: round;
  }
  /* つまみの上のアイコン（いまのテーマ）だけ色を付けてはっきり出す。 */
  .ThemeSwitch:not(.Light) .Moon,
  .ThemeSwitch.Light .Sun {
    opacity: 1;
    color: var(--theme-color-Warning-main);
  }

  /* Window controls (frameless window) */
  .WindowControls {
    display: flex;
    align-items: stretch;
    height: 100%;
    margin-left: var(--sp2);
    flex-shrink: 0;
    -webkit-app-region: no-drag;
  }
  .WinCtrlBtn {
    width: 1.875rem;
    height: 100%;
    min-height: 1.6875rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    margin: 0;
    border: none;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    transition: background-color 0.12s ease;
  }
  .WinCtrlBtn:hover {
    background-color: var(--hover-bg);
  }
  .WinCtrlBtn:active {
    background-color: var(--hover-bg);
  }
  .WinCtrlBtn.Close:hover {
    background-color: var(--on-theme-error);
    color: var(--fg-default);
  }
  .WinCtrlBtn.Close:active {
    background-color: var(--theme-color-Error-dark);
  }
  .WinCtrlBtn svg {
    width: 0.8625rem;
    height: 0.8625rem;
    fill: none;
  }
  /* ウィンドウは frame:false なので、最小化/最大化/閉じるはここにある自前の
     ボタンだけが提供する。minWidth は 700 なのでユーザーは普通に 700px まで
     縮められるが、以前はヘッダーが縮まず、820px を切ると設定ボタンと
     ウィンドウ操作ボタンがビューポート外へ押し出されて「閉じられない」状態に
     なっていた。情報量の少ないものから順に畳んで幅を作る。 */
  @media (max-width: 1000px) {
    /* 常に "Task Manage" と出るだけで現在地を示さないので、最初に落とす。 */
    .Title {
      display: none;
    }
    .SearchField {
      max-width: 10.5rem;
    }
  }
  @media (max-width: 880px) {
    /* ドットだけ残す。ラベルは .visually-hidden-narrow で読み上げには残る。 */
    .SaveIndicator {
      padding: 0;
    }
    .SearchField {
      max-width: 7.5rem;
    }
  }
  @media (max-width: 800px) {
    .Container {
      gap: var(--sp1);
    }
  }
</style>
