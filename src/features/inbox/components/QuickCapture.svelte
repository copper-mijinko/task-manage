<script>
  import { tick } from "svelte";
  import { workspace_store } from "@features/workspace/stores/workspace";
  import {
    workspaceApplication,
    workspaceNavigation,
  } from "@features/workspace/application/workspace";
  import { modalLayer } from "@lib/actions/modal_layer";
  import CloseButton from "@lib/primitives/CloseButton.svelte";
  import { isoDate } from "@lib/utils/datetime_shortcuts";
  import HelpMark from "@features/help/components/HelpMark.svelte";

  /**
   * 名前の中の `#タグ`（空白の後か先頭の # から次の空白まで）をタグにし、名前からは外す。
   * 押さなくても書くだけで付けられる。
   */
  function splitTags(text) {
    const tags = [];
    const name = text
      .replace(/(^|\s)#([^\s#]+)/g, (_, space, tag) => {
        if (!tags.includes(tag)) tags.push(tag);
        return space;
      })
      .replace(/\s+/g, " ")
      .trim();
    return { name, tags };
  }

  /**
   * @typedef {Object} Props
   * @property {boolean} [show] - Lightweight quick-capture overlay. Designed for "tap → type → enter →
gone" flow, so this is intentionally simpler than the full Modal
primitive (no Card chrome, no padding-aware layout).
   * @property {any} [onclose]
   */

  /** @type {Props} */
  let { show = false, onclose = undefined } = $props();

  let inputEl = $state();
  let value = $state("");
  let recentAdds = $state([]);
  let busy = $state(false);
  let errorMessage = $state("");
  /** 「今日」を押しておくと、足したものを今日に入れる（日ごとの「今日」に出る）。 */
  let forToday = $state(false);
  let parsed = $derived(splitTags(value));

  async function opened() {
    value = "";
    recentAdds = [];
    errorMessage = "";
    forToday = false;
    await tick();
    inputEl?.focus();
  }

  function close() {
    onclose?.();
  }

  async function handleAdd(closeAfter) {
    const { name, tags } = splitTags(value);
    if (!name || busy) return;
    if (!workspaceReady) {
      errorMessage = "ワークスペースを設定してください";
      return;
    }
    busy = true;
    errorMessage = "";
    const result = await workspaceApplication.capture($workspace_store.activeWorkspacePath, name, {
      tags,
      today: forToday ? isoDate(new Date()) : undefined,
    });
    busy = false;
    if (!result.success) {
      errorMessage = result.error || "追加に失敗しました";
      return;
    }
    recentAdds = [name, ...recentAdds].slice(0, 5);
    value = "";
    if (closeAfter) {
      close();
    } else {
      await tick();
      inputEl?.focus();
    }
  }

  function handleKeydown(e) {
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      close();
      return;
    }
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      handleAdd(e.shiftKey);
    }
  }

  function handleCardKeydown(e) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.stopPropagation();
    e.preventDefault();
    close();
  }

  function handleMaskMousedown(e) {
    if (e.target === e.currentTarget) {
      close();
    }
  }
  let workspaceReady = $derived(Boolean($workspace_store.activeWorkspacePath));
  // 開いた瞬間に入力をリセットしてフォーカスする。
  $effect.pre(() => {
    if (show) void opened();
  });
</script>

{#if show}
  <div
    class="QuickCaptureMask"
    use:modalLayer
    onmousedown={handleMaskMousedown}
    role="presentation"
    data-page-search-skip
  >
    <!-- Esc はカードのどこにフォーカスがあっても閉じる（入力欄の外にいるときも）。 -->
    <div
      class="QuickCaptureCard"
      tabindex="-1"
      role="dialog"
      aria-modal="true"
      aria-label="Inboxへクイック追加"
      onkeydown={handleCardKeydown}
    >
      <div class="QuickCaptureHeader">
        <svg class="HeaderIcon" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M3 12L5.5 5.5C5.7 4.9 6.3 4.5 7 4.5H17C17.7 4.5 18.3 4.9 18.5 5.5L21 12V18C21 18.6 20.6 19 20 19H4C3.4 19 3 18.6 3 18V12Z"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linejoin="round"
            fill="none"
          />
          <path
            d="M3 12H8L9.5 14H14.5L16 12H21"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
            fill="none"
          />
        </svg>
        <span>Inboxへ追加</span>
        <HelpMark label="クイック追加の使い方" section="capture" />
        <CloseButton className="CloseBtn" testid="quick-capture-close" onclick={close} />
      </div>

      <input
        bind:this={inputEl}
        bind:value
        onkeydown={handleKeydown}
        placeholder="思いついたことを入力"
        class="QuickCaptureInput"
        data-testid="quick-capture-input"
        data-modal-autofocus
        type="text"
        aria-label="追加するノード名"
        disabled={!workspaceReady}
      />

      <div class="CaptureExtras">
        <!-- オン・オフの切り替えなので、ボタンでなくスイッチ（つまみが滑る形）で出す。 -->
        <button
          type="button"
          class="TodayToggle"
          role="switch"
          aria-checked={forToday ? "true" : "false"}
          onclick={() => {
            forToday = !forToday;
            // 続けて Enter で足せるよう、入力欄に戻す。
            inputEl?.focus();
          }}
          ><span class="TodayTrack" aria-hidden="true"><span class="TodayKnob"></span></span
          >今日に入れる</button
        >
        {#each parsed.tags as tag (tag)}<span class="TagChip">#{tag}</span>{/each}
      </div>
      <!-- ダイアログの下の操作の並び（.ui-dialog-actions: 右寄せ・間を空ける）。繰り返し使う
           「追加」(Enter) が主の操作で右、「追加して閉じる」(Shift+Enter) は副で左。 -->
      <div class="capture-actions ui-dialog-actions">
        <button
          type="button"
          class="ui-action"
          disabled={busy || !workspaceReady || !parsed.name}
          onclick={() => handleAdd(true)}>追加して閉じる</button
        >
        <button
          type="button"
          class="ui-action primary"
          disabled={busy || !workspaceReady || !parsed.name}
          onclick={() => handleAdd(false)}>追加</button
        >
      </div>
      {#if !workspaceReady || errorMessage}
        <div class="QuickCaptureMeta">
          {#if !workspaceReady}
            <span class="MetaWarn"
              >ワークスペースが未設定です。先にワークスペースを追加してください。</span
            >
          {:else}
            <span class="MetaError">{errorMessage}</span>
          {/if}
        </div>
      {/if}

      {#if recentAdds.length > 0}
        <div class="RecentList" aria-live="polite">
          <span class="RecentLabel">追加済み:</span>
          <ul>
            {#each recentAdds as item, i (i + "-" + item)}
              <li>{item}</li>
            {/each}
          </ul>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .QuickCaptureMask {
    position: fixed;
    inset: 0;
    background-color: var(--scrim);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding-top: 18vh;
    z-index: 99999;
    backdrop-filter: blur(2px);
  }
  .CaptureExtras {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp2);
    margin-top: var(--sp2);
  }
  /* オン・オフの切り替え。つまみが滑るスイッチの形にする（ボタンの形ではオン・オフの
     切り替えに見えなかった）。オンは帯を Primary.text で塗り、つまみが右へ寄る。 */
  .TodayToggle {
    display: inline-flex;
    align-items: center;
    gap: var(--sp2);
    min-height: var(--tap-min);
    padding: 0 var(--sp1);
    border: none;
    border-radius: var(--shape-sm);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-label-md);
    cursor: pointer;
  }
  .TodayToggle:hover {
    background-color: var(--hover-bg);
  }
  .TodayToggle:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .TodayTrack {
    position: relative;
    flex: none;
    width: 2rem;
    height: 1.125rem;
    border-radius: 999px;
    background-color: var(--border-default);
    transition: background-color 0.2s ease;
  }
  .TodayKnob {
    position: absolute;
    top: 0.125rem;
    left: 0.125rem;
    width: 0.875rem;
    height: 0.875rem;
    border-radius: 50%;
    background-color: var(--theme-color-Main-main);
    box-shadow: 0 1px 2px color-mix(in srgb, var(--theme-color-Black-main) 30%, transparent);
    transition: left 0.2s ease;
  }
  .TodayToggle[aria-checked="true"] .TodayTrack {
    background-color: var(--theme-color-Primary-text);
  }
  .TodayToggle[aria-checked="true"] .TodayKnob {
    left: calc(100% - 1rem);
  }
  .TagChip {
    padding: 0 var(--sp2);
    border-radius: 999px;
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 14%, transparent);
    color: var(--theme-color-Sub-light);
    font-size: var(--font-label-sm);
  }
  .QuickCaptureCard {
    width: min(640px, 92vw);
    background-color: var(--theme-color-Main-main);
    border: 1px solid color-mix(in srgb, var(--theme-color-Primary-main) 35%, transparent);
    border-radius: var(--shape-md, var(--shape-sm));
    box-shadow: var(--elevation-4);
    padding: var(--sp4);
    display: flex;
    flex-direction: column;
    gap: var(--sp2);
  }
  .QuickCaptureHeader {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    color: var(--theme-color-Sub-main);
    font-size: var(--font-title-md);
    font-weight: 600;
  }
  .HeaderIcon {
    width: 1.05rem;
    height: 1.05rem;
    color: var(--theme-color-Primary-main);
    flex-shrink: 0;
  }
  .QuickCaptureHeader :global(.CloseBtn) {
    margin-left: auto;
  }
  .QuickCaptureInput {
    width: 100%;
    box-sizing: border-box;
    border: 1.5px solid color-mix(in srgb, var(--theme-color-Primary-main) 40%, transparent);
    background-color: var(--theme-color-Main-light);
    color: var(--theme-color-Sub-main);
    border-radius: var(--shape-sm);
    padding: var(--sp3);
    font-size: 0.825rem;
    outline: none;
  }
  .QuickCaptureInput:focus {
    border-color: var(--theme-color-Primary-main);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--theme-color-Primary-main) 25%, transparent);
  }
  .QuickCaptureInput:disabled {
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 8%, transparent);
    color: color-mix(in srgb, var(--theme-color-Sub-main) 60%, transparent);
  }
  .QuickCaptureMeta {
    font-size: var(--font-label-md);
    min-height: 0.825rem;
  }
  .MetaError {
    color: var(--theme-color-Error-main);
  }
  .MetaWarn {
    color: var(--theme-color-Warning-main);
  }
  .RecentList {
    display: flex;
    flex-direction: column;
    gap: var(--sp1);
    padding-top: var(--sp2);
    border-top: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 14%, transparent);
  }
  .RecentLabel {
    font-size: var(--font-label-md);
    color: color-mix(in srgb, var(--theme-color-Sub-main) 65%, transparent);
  }
  .RecentList ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .RecentList li {
    padding: 0.1125rem var(--sp2);
    background-color: color-mix(in srgb, var(--theme-color-Success-main) 8%, transparent);
    border-left: 2px solid var(--theme-color-Success-main);
    color: var(--theme-color-Sub-main);
    font-size: var(--font-body-sm);
    border-radius: var(--shape-xs);
  }
</style>
