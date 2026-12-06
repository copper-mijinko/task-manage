<script>
  import { userErrorMessage } from "@lib/utils/error_messages";
  import { getContext } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import IconButton from "@lib/primitives/IconButton.svelte";
  import TaskMenu from "./TaskMenu.svelte";

  const application = getContext(TREEGRID_APPLICATION);

  /**
   * @typedef {Object} Props
   * @property {any} [attachments]
   * @property {any} [taskId]
   * @property {boolean} [readOnly]
   */

  /** @type {Props} */
  let { attachments = [], taskId = null, readOnly = false } = $props();

  let fileInput = $state();
  let isBusy = $state(false);
  let isFileDragActive = $state(false);
  let errorMessage = $state("");
  let attachmentMenu = $state({
    show: false,
    attachment: null,
    position: { x: 0, y: 0, position: "right" },
  });

  let attachmentList = $derived(Array.isArray(attachments) ? attachments : []);
  let canUseAttachments = $derived(Boolean(taskId));
  let attachmentMenuItems = $derived([
    { title: "開く", action: "open" },
    { title: "プログラムから開く", action: "openWith" },
    { title: "フォルダで表示", action: "reveal" },
  ]);
  let attachTooltip = $derived(canUseAttachments ? "添付を追加" : "ノードを選ぶと添付できます");
  // 多いときは先頭の数件だけ出し、残りは「ほか N 件を表示」で開く（属性の欄で、下の
  // 所属する場所・リンク元を押し出さないため）。
  const COLLAPSED_COUNT = 5;
  let showAll = $state(false);
  let hiddenCount = $derived(Math.max(0, attachmentList.length - COLLAPSED_COUNT));
  let visibleAttachments = $derived(
    showAll || hiddenCount <= 1 ? attachmentList : attachmentList.slice(0, COLLAPSED_COUNT)
  );
  /** 名前を、省略してよい前の部分と、いつも見せる拡張子に分ける。 */
  function splitName(name) {
    const dot = name.lastIndexOf(".");
    if (dot <= 0 || name.length - dot > 8) return { stem: name, ext: "" };
    return { stem: name.slice(0, dot), ext: name.slice(dot) };
  }

  function attachmentPath(attachment) {
    return attachment?.relativePath || attachment?.path || attachment?.id || "";
  }

  function formatBytes(size) {
    if (!Number.isFinite(size) || size <= 0) return "";
    const units = ["B", "KB", "MB", "GB"];
    let value = size;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    const precision = value >= 10 || unitIndex === 0 ? 0 : 1;
    return `${value.toFixed(precision)} ${units[unitIndex]}`;
  }

  function chooseFiles() {
    if (!canUseAttachments || isBusy || readOnly) return;
    errorMessage = "";
    fileInput?.click();
  }

  function hasDraggedFiles(event) {
    const transfer = event.dataTransfer;
    if (!transfer) return false;
    if (transfer.files?.length > 0) return true;
    return Array.from(transfer.types ?? []).includes("Files");
  }

  /**
   * 添付を足す。詳細ペインのほかの場所へ落としたファイルもここへ渡される
   * （TaskDetail）。足した数を返す（足せなかったら 0）。
   */
  export async function addFiles(files) {
    return (await saveFiles(files)).length;
  }
  /**
   * 添付を足して、足した添付（名前と本文に書く場所）を返す。本文に落としたファイルを
   * 添付にしてリンクを書くとき（TaskDetail → MarkdownMemo）に使う。
   */
  export async function attach(files) {
    return (await saveFiles(files)).map(({ name, relativePath }) => ({ name, relativePath }));
  }
  /** 添付のフォルダーを開く。`attachment` を渡すと、そのファイルを選んだ状態で開く。 */
  async function openFolder(attachment) {
    closeAttachmentMenu();
    errorMessage = "";
    try {
      await application.openAssetFolder(
        taskId,
        attachment ? attachmentPath(attachment) : undefined
      );
    } catch (e) {
      errorMessage = userErrorMessage(e);
    }
  }
  /** 添付を保存して記録する。足した添付を返す（足せなかったら空）。 */
  async function saveFiles(files) {
    if (readOnly || isBusy || !canUseAttachments) return [];
    const fileList = Array.from(files ?? []);
    if (fileList.length === 0) return [];
    const id = taskId;
    const existing = [...attachmentList];
    isBusy = true;
    errorMessage = "";
    try {
      const added = [];
      for (const file of fileList) {
        const relativePath = await application.saveAsset(id, file);
        added.push({ id: crypto.randomUUID(), name: file.name, relativePath, size: file.size });
      }
      await application.update(id, { attachments: [...existing, ...added] });
      return added;
    } catch (e) {
      errorMessage = userErrorMessage(e);
      return [];
    } finally {
      isBusy = false;
    }
  }

  async function attachFiles(event) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    await saveFiles(files);
  }

  function handleDragEnter(event) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (canUseAttachments && !isBusy) {
      isFileDragActive = true;
    }
  }

  function handleDragOver(event) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (canUseAttachments && !isBusy) {
      isFileDragActive = true;
    }
  }

  function handleDragLeave(event) {
    if (!hasDraggedFiles(event)) return;
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
    isFileDragActive = false;
  }

  async function handleDrop(event) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    isFileDragActive = false;
    await saveFiles(event.dataTransfer?.files);
  }

  async function openAttachment(attachment, chooseProgram = false) {
    closeAttachmentMenu();
    errorMessage = "";
    try {
      await application.openAsset(taskId, attachmentPath(attachment), chooseProgram);
    } catch (e) {
      errorMessage = userErrorMessage(e);
    }
  }

  function openAttachmentMenu(event, attachment) {
    if (!canUseAttachments || isBusy) return;
    event.preventDefault();
    event.stopPropagation();
    const x = event.clientX;
    const y = event.clientY;
    attachmentMenu = {
      show: true,
      attachment,
      position: {
        x,
        y,
        position: x > window.innerWidth - 240 ? "left" : "right",
      },
    };
  }

  function closeAttachmentMenu() {
    attachmentMenu = {
      ...attachmentMenu,
      show: false,
    };
  }

  function handleAttachmentMenuOpen() {
    if (attachmentMenu.attachment) {
      openAttachment(attachmentMenu.attachment);
    }
  }

  function handleAttachmentMenuOpenWith() {
    if (attachmentMenu.attachment) {
      openAttachment(attachmentMenu.attachment, true);
    }
  }

  // 一覧から外すだけで、ファイルは残す（「元に戻す」で添付を戻せるように）。
  async function deleteAttachment(attachment) {
    if (readOnly || !canUseAttachments || isBusy) return;
    closeAttachmentMenu();
    // 元に戻せる操作なので確認は挟まず、通知の「元に戻す」で戻せるようにする。
    // 以前はブラウザ標準の確認（ボタンが OK / Cancel）で止めていた。
    errorMessage = "";
    try {
      const result = await application.update(taskId, {
        attachments: attachmentList.filter((item) => item.id !== attachment.id),
      });
      application.notifyUndoable(result, `「${attachment.name}」を添付から外しました`);
    } catch (e) {
      errorMessage = userErrorMessage(e);
    }
  }
</script>

<div
  class="attachments-field"
  class:FileDragActive={isFileDragActive && canUseAttachments && !isBusy}
  role="group"
  aria-label="添付"
  data-testid="task-attachments"
  ondragenter={handleDragEnter}
  ondragover={handleDragOver}
  ondragleave={handleDragLeave}
  ondrop={handleDrop}
>
  <!-- 見出しは件数と「添付を追加」だけ。受け口の説明は出さない（ファイルは詳細の
       どこに落としても添付になる。ヘルプに書く）。 -->
  <div class="attachments-header">
    <span class="attachment-label" id="lbl-attachment-count">添付</span>
    <output class="attachment-count" aria-labelledby="lbl-attachment-count"
      >{attachmentList.length}</output
    >
    <IconButton
      tooltipContent={attachTooltip}
      ariaLabel="添付を追加"
      variant="text"
      disabled={!canUseAttachments || isBusy || readOnly}
      activeColor={"var(--theme-color-Primary-text)"}
      normalColor={"var(--theme-color-Sub-main)"}
      onclick={chooseFiles}
    >
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M21.4 11.6L12.2 20.8C9.7 23.3 5.6 23.3 3.1 20.8C0.6 18.3 0.6 14.2 3.1 11.7L12.7 2.1C14.5 0.4 17.3 0.4 19.1 2.1C20.8 3.9 20.8 6.7 19.1 8.5L9.8 17.8C8.8 18.8 7.2 18.8 6.2 17.8C5.2 16.8 5.2 15.2 6.2 14.2L14.8 5.6"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </IconButton>
    <IconButton
      tooltipContent="添付のフォルダを開く"
      ariaLabel="添付のフォルダを開く"
      variant="text"
      disabled={!canUseAttachments || isBusy}
      activeColor={"var(--theme-color-Primary-text)"}
      normalColor={"var(--theme-color-Sub-main)"}
      onclick={() => openFolder()}
    >
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M3 7.5C3 6.4 3.9 5.5 5 5.5H9.4L11.2 7.3H19C20.1 7.3 21 8.2 21 9.3V10.5"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M3.4 10.5H20.6L18.8 18.5C18.6 19.4 17.8 20 16.9 20H5.5C4.6 20 3.8 19.4 3.6 18.5L2.3 12C2.1 11.2 2.7 10.5 3.4 10.5Z"
          stroke="currentColor"
          stroke-width="2"
          stroke-linejoin="round"
        />
      </svg>
    </IconButton>
    <input
      bind:this={fileInput}
      data-testid="attachment-file-input"
      type="file"
      multiple
      class="attachment-input"
      onchange={attachFiles}
    />
  </div>

  {#if !canUseAttachments}<p>添付はワークスペースで利用できます。</p>{:else if readOnly}<p>
      アーカイブ済みのため、添付の変更はできません。
    </p>{/if}
  {#if attachmentList.length > 0}
    <ul class="attachment-list" aria-label="添付ファイル">
      {#each visibleAttachments as attachment (attachmentPath(attachment))}
        <li class="attachment-item">
          <button
            type="button"
            class="attachment-open"
            title={attachment.name}
            disabled={!canUseAttachments || isBusy}
            onclick={() => openAttachment(attachment)}
            oncontextmenu={(event) => openAttachmentMenu(event, attachment)}
          >
            <span class="file-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path
                  d="M14 2H6C5.4 2 5 2.4 5 3V21C5 21.6 5.4 22 6 22H18C18.6 22 19 21.6 19 21V7L14 2Z"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linejoin="round"
                />
                <path
                  d="M14 2V7H19"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linejoin="round"
                />
              </svg>
            </span>
            <span class="attachment-name"
              ><span class="attachment-stem">{splitName(attachment.name).stem}</span><span
                class="attachment-ext">{splitName(attachment.name).ext}</span
              ></span
            >
            {#if formatBytes(attachment.size)}
              <span class="attachment-size">{formatBytes(attachment.size)}</span>
            {/if}
          </button>
          <button
            type="button"
            class="attachment-menu"
            aria-label={attachment.name + "の操作"}
            data-task-menu-trigger
            onclick={(event) => openAttachmentMenu(event, attachment)}>…</button
          >
          <span class="attachment-delete">
            <IconButton
              tooltipContent={`添付を削除 ${attachment.name}`}
              ariaLabel={`添付を削除 ${attachment.name}`}
              variant="text"
              disabled={!canUseAttachments || isBusy || readOnly}
              activeColor={"var(--theme-color-Error-main)"}
              normalColor={"var(--theme-color-Sub-main)"}
              onclick={() => deleteAttachment(attachment)}
            >
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M3 6H21M8 6V4C8 3.4 8.4 3 9 3H15C15.6 3 16 3.4 16 4V6M10 11V17M14 11V17M5 6L6 20C6 20.6 6.4 21 7 21H17C17.6 21 18 20.6 18 20L19 6"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </IconButton>
          </span>
        </li>
      {/each}
    </ul>
    {#if hiddenCount > 1}
      <button type="button" class="attachment-more" onclick={() => (showAll = !showAll)}
        >{showAll ? "少なく表示" : `ほか ${hiddenCount} 件を表示`}</button
      >
    {/if}
  {/if}

  <!-- 0 件のとき「添付 (0)」(タブ)・「添付 0」(見出し)・「添付なし」(枠) で
       同じことを 3 回言っていた。枠は入力欄のようにも見えるのに押せず、
       すぐ下のドロップ領域と点線の箱が 2 つ縦に並んでいた。件数はタブが
       言っているので、ここは受け口だけを出す。
       ドロップを受けるのは実際にはこの帯ではなく添付欄ぜんたい
       (.attachments-field の ondrop) なので、文言もそう書く。 -->
  {#if errorMessage}
    <div class="attachment-error" role="alert">{errorMessage}</div>
  {/if}

  <TaskMenu
    menuItems={attachmentMenuItems}
    position={attachmentMenu.position}
    show={attachmentMenu.show}
    onaction={(item) =>
      item.action === "openWith"
        ? handleAttachmentMenuOpenWith()
        : item.action === "reveal"
          ? openFolder(attachmentMenu.attachment)
          : handleAttachmentMenuOpen()}
    onclose={closeAttachmentMenu}
  />
</div>

<style>
  .attachments-field {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: var(--sp1);
    border-radius: var(--shape-sm);
    outline: 1px dashed transparent;
    outline-offset: 2px;
    color: var(--theme-color-Sub-main);
  }
  .attachments-field.FileDragActive {
    outline-color: var(--theme-color-Primary-main);
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 8%, transparent);
  }
  .attachments-header {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: var(--sp1);
  }
  .attachment-label {
    flex: 0 0 auto;
    min-width: 0;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-label-md);
    font-weight: 500;
    line-height: 1.3;
    user-select: none;
  }
  .attachment-count {
    min-width: 1.125rem;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-body-sm);
    font-weight: 600;
  }
  .attachment-input {
    display: none;
  }
  .attachment-list {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    /* Keep rows packed at the top when the list is given more height than
       its content (fixed-split mode stretches it to fill the pane). */
    align-content: start;
    gap: 0;
    min-width: 0;
    margin: 0;
    padding: 0;
    /* Height behavior is mode-dependent and owned by TaskDetail.svelte:
       fixed-split mode gives the list the remaining pane height with an
       internal overflow-y scroll; auto-detail mode caps it with a viewport
       clamp. See the `.detail-pane... :global(.attachment-list)` rules. */
    list-style: none;
  }
  .attachment-item {
    position: relative;
    display: flex;
    align-items: center;
    min-width: 0;
    min-height: 1.5rem;
    /* 1 件ずつ枠で囲まない（多いと枠が積み重なって読みにくい）。ホバーで面を付ける。 */
    border-radius: var(--shape-xs);
  }
  .attachment-item:hover,
  .attachment-item:focus-within {
    background-color: var(--hover-bg);
  }
  .attachment-open {
    display: grid;
    grid-template-columns: 0.825rem minmax(0, 1fr) auto;
    align-items: center;
    flex: 1 1 auto;
    min-width: 0;
    height: 1.5rem;
    gap: var(--sp2);
    padding: 0 var(--sp2);
    border: 0;
    background: transparent;
    color: var(--theme-color-Sub-main);
    cursor: pointer;
  }
  .attachment-open:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }
  .file-icon {
    display: flex;
    width: 0.825rem;
    height: 0.825rem;
    color: var(--theme-color-Primary-main);
  }
  .file-icon svg {
    width: 100%;
    height: 100%;
  }
  /* 長い名前は前の部分だけ省き、拡張子はいつも見せる（種類が分かるように）。 */
  .attachment-name {
    display: flex;
    min-width: 0;
    white-space: nowrap;
    text-align: left;
    font-size: var(--font-body-sm);
    color: var(--fg-default);
  }
  .attachment-stem {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .attachment-ext {
    flex: 0 0 auto;
  }
  /* 「…」は行の「…」と同じく、ホバー・フォーカスのときだけ出す（並ぶと枠が目立った）。 */
  .attachment-menu {
    flex: 0 0 auto;
    width: var(--tap-min);
    height: 1.5rem;
    padding: 0;
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    cursor: pointer;
    opacity: 0;
  }
  .attachment-menu:hover {
    background-color: var(--hover-bg);
    color: var(--fg-default);
  }
  .attachment-item:hover .attachment-menu,
  .attachment-item:focus-within .attachment-menu {
    opacity: 1;
  }
  .attachment-more {
    align-self: flex-start;
    min-height: var(--tap-min);
    padding: 0 var(--sp2);
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--accent-fg);
    font: inherit;
    font-size: var(--font-label-md);
    cursor: pointer;
  }
  .attachment-more:hover {
    background-color: var(--hover-bg);
  }
  .attachment-size {
    color: var(--theme-color-Sub-main);
    opacity: 0.72;
    font-size: var(--font-label-md);
    white-space: nowrap;
  }
  .attachment-delete {
    display: flex;
    flex: 0 0 auto;
    opacity: 0;
    transition: opacity 0.12s ease;
  }
  .attachment-item:hover .attachment-delete,
  .attachment-item:focus-within .attachment-delete,
  .attachment-delete:focus-within {
    opacity: 1;
  }
  .attachment-error {
    color: var(--theme-color-Error-main);
    font-size: var(--font-label-md);
    font-weight: 600;
  }
</style>
