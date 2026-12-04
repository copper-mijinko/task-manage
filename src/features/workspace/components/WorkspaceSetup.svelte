<script lang="ts">
  import { userErrorMessage } from "@lib/utils/error_messages";
  import Modal from "@lib/primitives/Modal.svelte";
  import IconButton from "@lib/primitives/IconButton.svelte";
  import { workspace_store } from "@features/workspace/stores/workspace";
  import { workspace_graph_store } from "@features/workspace/stores/graph";
  import * as platform from "@lib/ipc/platform";
  import HelpMark from "@features/help/components/HelpMark.svelte";
  import { openWorkspace, showOpenedWorkspace } from "../application/open_workspace";

  interface Props {
    show?: boolean;
    toggle: () => void;
  }

  let { show = false, toggle }: Props = $props();

  let pendingPath: string | null = $state(null);
  let pendingLabel = $state("");
  let errorMessage = $state("");

  // ディスクから読み直す（ワークスペースのフォルダーを外で書き換えたとき）。
  let reloadBusy = $state(false);
  let reloadMessage = $state("");

  async function reloadFromDisk() {
    if (!activeWorkspacePath || reloadBusy) return;
    reloadBusy = true;
    reloadMessage = "";
    try {
      await workspace_graph_store.reload(activeWorkspacePath);
      reloadMessage = "ディスクの内容を読み込み直しました。";
    } catch (error) {
      reloadMessage = userErrorMessage(error);
    } finally {
      reloadBusy = false;
    }
  }

  // 旧形式のフォルダーを、別の場所へ変換して書き出す（移行のための一時的な機能）。
  let convertBusy = $state(false);
  let convertMessage = $state("");

  async function convertLegacy() {
    if (convertBusy) return;
    convertBusy = true;
    convertMessage = "";
    errorMessage = "";
    try {
      const result = await platform.wsConvertLegacy();
      if (result.error) {
        errorMessage = result.error;
      } else if (result.path) {
        // 書き出した先を、追加できる状態にする（「追加」を押すと開く）。
        pendingPath = result.path;
        pendingLabel = result.path.split(/[/\\]/).pop() ?? "";
        convertMessage = `書き出しました（本文にまとめたメモ: ${result.merged ?? 0} 件）。「追加」で開けます。`;
      }
    } catch (error) {
      errorMessage = userErrorMessage(error);
    } finally {
      convertBusy = false;
    }
  }

  async function handleSelectDirectory() {
    errorMessage = "";
    const result = await workspace_store.selectDirectory();
    if (result.error) {
      errorMessage = result.error;
      return;
    }
    if (result.path) {
      pendingPath = result.path;
      if (!pendingLabel) {
        pendingLabel = result.path.split(/[/\\]/).pop() ?? "";
      }
    }
  }

  async function handleAdd() {
    if (!pendingPath) return;
    const label = pendingLabel.trim() || (pendingPath.split(/[/\\]/).pop() ?? pendingPath);
    workspace_store.addWorkspace(pendingPath, label);
    // 追加したフォルダーをそのまま開く。以前は開いているワークスペースが
    // あると登録だけで、「切り替え」を押すまで画面に何も出なかった。
    await openWorkspace(pendingPath);
    pendingPath = null;
    pendingLabel = "";
  }

  async function handleSetActive(path: string) {
    await openWorkspace(path);
  }

  function handleRemove(path: string) {
    const wasActive = $workspace_store.activeWorkspacePath === path;
    workspace_store.removeWorkspace(path);
    if (wasActive) showOpenedWorkspace($workspace_store.activeWorkspacePath);
  }
  let activeWorkspacePath = $derived($workspace_store.activeWorkspacePath);
  // 開き直したとき・ワークスペースを切り替えたときは、前の結果の表示を消す。
  $effect.pre(() => {
    void show;
    void activeWorkspacePath;
    reloadMessage = "";
  });
</script>

<Modal {show} {toggle} width="33rem" height="auto">
  <div class="container">
    <div class="header">ワークスペース管理</div>

    <div class="body">
      <!-- Registered workspaces -->
      {#if $workspace_store.workspaces.length > 0}
        <div class="section-head">
          <p class="section-label">登録済みワークスペース</p>
          <HelpMark label="登録済みワークスペースについて" section="workspace" item="list" spread />
        </div>
        <ul class="workspace-list">
          {#each $workspace_store.workspaces as ws (ws.path)}
            <li
              class="workspace-item"
              class:active={ws.path === $workspace_store.activeWorkspacePath}
            >
              <div class="ws-info">
                <span class="ws-label">{ws.label}</span>
                <span class="ws-path">{ws.path}</span>
              </div>
              <div class="ws-actions">
                {#if ws.path !== $workspace_store.activeWorkspacePath}
                  <button class="secondary-btn" onclick={() => handleSetActive(ws.path)}>
                    切り替え
                  </button>
                {:else}
                  <!-- 押せる物と見分けるため、塗りも枠も付けない（印と色の文字だけ） -->
                  <span class="active-badge"
                    ><svg viewBox="0 0 24 24" aria-hidden="true"
                      ><path d="M5 12.5l4.5 4.5L19 7.5" /></svg
                    >使用中</span
                  >
                {/if}
                <!-- 読み込み直しは開いているワークスペースへの操作なので、その行に置く。
                     ほかの行は同じ幅を空けて、ごみ箱の位置をそろえる。 -->
                {#if ws.path === $workspace_store.activeWorkspacePath}
                  <IconButton
                    ariaLabel="ディスクから読み込み直す"
                    tooltipContent="ディスクから読み込み直す（アプリの外で書き換えたとき）"
                    variant="text"
                    style="height:1.5rem; width:1.5rem; margin:0; box-shadow:none;"
                    normalColor="var(--fg-muted)"
                    activeColor="var(--theme-color-Primary-text)"
                    disabled={reloadBusy}
                    onclick={reloadFromDisk}
                  >
                    <svg
                      class:Spinning={reloadBusy}
                      viewBox="0 0 24 24"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <path
                        d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4.5h-4.5"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </IconButton>
                {:else}
                  <span class="icon-slot" aria-hidden="true"></span>
                {/if}
                <IconButton
                  ariaLabel="削除"
                  tooltipContent="登録から外す（フォルダーは消さない）"
                  variant="text"
                  style="height:1.5rem; width:1.5rem; margin:0; box-shadow:none;"
                  normalColor="var(--fg-muted)"
                  activeColor="var(--theme-color-Error-text)"
                  onclick={() => handleRemove(ws.path)}
                >
                  <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path
                      d="M3 6H21M8 6V4C8 3.4 8.4 3 9 3H15C15.6 3 16 3.4 16 4V6M10 11V17M14 11V17M5 6L6 20C6 20.6 6.4 21 7 21H17C17.6 21 18 20.6 18 20L19 6"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </IconButton>
              </div>
            </li>
          {/each}
        </ul>
        {#if reloadMessage}<p class="migrate-note" role="status">{reloadMessage}</p>{/if}
      {:else}
        <p class="empty-note">ワークスペースが未登録です。</p>
      {/if}

      <!-- Add new workspace -->
      <div class="add-area">
        <button class="primary-btn" onclick={handleSelectDirectory}>フォルダーを追加…</button>
        {#if pendingPath}
          <span class="pending-path">{pendingPath}</span>
          <input class="label-input" bind:value={pendingLabel} placeholder="ラベル" />
          <button class="primary-btn" onclick={handleAdd}>追加</button>
        {/if}
      </div>
      {#if errorMessage}
        <p class="error">{errorMessage}</p>
      {/if}

      <!-- 手入れの操作。見出しは置かず、ボタンの名前と「?」で足りるようにする -->
      <div class="migrate-area tools">
        <div class="action-row">
          <button class="secondary-btn" disabled={convertBusy} onclick={convertLegacy}>
            {convertBusy ? "変換中…" : "旧形式のフォルダーを変換…"}
          </button>
          <HelpMark label="旧形式の変換について" section="workspace" item="convert" spread />
        </div>
        {#if convertMessage}<p class="migrate-note" role="status">{convertMessage}</p>{/if}
      </div>
    </div>

    <div class="footer">
      <button class="secondary-btn" onclick={toggle}>閉じる</button>
    </div>
  </div>
</Modal>

<style>
  .container {
    display: flex;
    flex-direction: column;
    width: 100%;
    background-color: var(--theme-color-Main-light);
    border-radius: var(--shape-sm);
    overflow: hidden;
  }
  .header {
    padding: var(--sp3) var(--sp4);
    font-weight: bold;
    font-size: 1.05rem;
    color: var(--theme-color-Sub-main);
    background-color: var(--theme-color-Main-main);
    border-bottom: 1px solid var(--border-muted);
  }
  .body {
    padding: var(--sp4);
    display: flex;
    flex-direction: column;
    gap: var(--sp2);
  }
  .section-label {
    font-size: var(--font-body-md);
    font-weight: bold;
    color: var(--fg-muted);
    margin: var(--sp2) 0 var(--sp1);
  }
  .workspace-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp2);
  }
  .workspace-item {
    display: flex;
    align-items: center;
    min-height: 3rem;
    padding: var(--sp2) var(--sp2) var(--sp2) var(--sp3);
    border: 1px solid var(--border-muted);
    border-radius: var(--shape-sm);
    background-color: var(--theme-color-Main-main);
    gap: var(--sp3);
  }
  /* 使用中の行は、枠と淡い地で示す（バッジを塗ると、隣のボタンと見分けにくい）。 */
  .workspace-item.active {
    border-color: var(--theme-color-Primary-text);
    background-color: color-mix(
      in srgb,
      var(--theme-color-Primary-text) 8%,
      var(--theme-color-Main-main)
    );
  }
  .ws-info {
    display: flex;
    flex-direction: column;
    flex: 1;
    overflow: hidden;
  }
  .ws-label {
    font-size: var(--font-body-md);
    color: var(--fg-default);
    font-weight: bold;
  }
  .ws-path {
    font-size: var(--font-label-md);
    color: var(--fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ws-actions {
    display: flex;
    align-items: center;
    gap: var(--sp1);
    flex-shrink: 0;
  }
  .active-badge {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 5.5rem;
    font-size: var(--font-label-md);
    font-weight: 700;
    color: var(--theme-color-Primary-text);
  }
  .icon-slot {
    width: 1.5rem;
    flex: none;
  }
  .Spinning {
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .Spinning {
      animation: none;
    }
  }
  .active-badge svg {
    width: 1rem;
    height: 1rem;
    fill: none;
    stroke: currentcolor;
    stroke-width: 2.4;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  /* 「?」の吹き出しは、この行の幅いっぱいに出す（HelpMark の spread）。 */
  .section-head,
  .action-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--sp1);
  }
  .section-head .section-label {
    margin: 0;
  }
  .section-head {
    margin: var(--sp2) 0 var(--sp1);
  }
  .add-area {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp2);
  }
  .pending-path {
    font-size: var(--font-body-sm);
    color: var(--theme-color-Sub-main);
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .label-input {
    border: 1px solid var(--theme-color-Sub-dark);
    border-radius: var(--shape-xs);
    padding: var(--sp1) var(--sp2);
    font-size: var(--font-body-md);
    background-color: var(--theme-color-Main-dark);
    color: var(--theme-color-Sub-main);
    width: 7.5rem;
  }
  /* 主の操作（フォルダーを選ぶ・追加）はパレットの Primary の面、ほかは枠だけ。以前は補助の操作が
     緑の面で、主の操作より目立っていた。 */
  .primary-btn,
  .secondary-btn {
    align-self: flex-start;
    min-height: 2rem;
    padding: 0 var(--sp4);
    border-radius: var(--shape-sm);
    font-size: var(--font-body-md);
    cursor: pointer;
  }
  /* 主の操作は、パレットの「その上に文字を載せる塗り」用の Primary-text の面に Main-main の文字
     （選択中の SegmentedControl と同じ組）。 */
  .primary-btn {
    border: none;
    background-color: var(--theme-color-Primary-text);
    color: var(--theme-color-Main-main);
    font-weight: 700;
  }
  .primary-btn:hover {
    background-color: color-mix(
      in srgb,
      var(--theme-color-Primary-text) 88%,
      var(--theme-color-Sub-main)
    );
  }
  .secondary-btn {
    border: 1px solid color-mix(in srgb, var(--fg-muted) 60%, transparent);
    background-color: transparent;
    color: var(--fg-default);
  }
  .secondary-btn:hover:not(:disabled) {
    background-color: var(--hover-bg);
  }
  .primary-btn:disabled,
  .secondary-btn:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .primary-btn:focus-visible,
  .secondary-btn:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 2px;
  }
  .empty-note {
    font-size: var(--font-body-md);
    color: var(--theme-color-Sub-dark);
  }
  .error {
    color: var(--theme-color-Error-main);
    font-size: var(--font-body-md);
  }
  .footer {
    display: flex;
    justify-content: flex-end;
    padding: var(--sp3) var(--sp4);
    border-top: 1px solid var(--border-muted);
    background-color: var(--theme-color-Main-main);
  }
  .migrate-area {
    display: flex;
    flex-direction: column;
    gap: var(--sp1);
  }
  .tools {
    margin-top: var(--sp2);
    padding-top: var(--sp3);
    border-top: 1px solid var(--border-muted);
  }
  .migrate-note {
    font-size: var(--font-body-sm);
    color: var(--theme-color-Sub-dark);
    margin: 0;
  }
</style>
