<script>
  import { tooltip } from "@lib/actions";
  import HelpItems from "@features/help/components/HelpItems.svelte";
  import { briefItems, helpItem } from "@features/help/content";
  import { openHelp } from "@features/help/stores/help";

  /**
   * ペインのタイトルの横に置く「?」。押すと、そのペインの使い方を小さな吹き出しで出す。
   * 画面に説明の文を常に出しておく代わりに使う（読みたいときだけ開く）。
   * 吹き出しの外を押す・Esc・もう一度押すで閉じる。
   *
   * 中身はヘルプの章（`section`）の要点で、「ヘルプで詳しく」でその章を開く（説明は
   * `@features/help/content` の 1 か所に書く）。
   *
   * @typedef {Object} Props
   * @property {string} label 読み上げとツールチップの名前（例:「マップの操作」）
   * @property {import("@features/help/content").HelpSectionId} section ヘルプの章
   * @property {"start" | "end"} [align] 吹き出しをボタンのどちら側にそろえるか
   * @property {string} [item] 章の 1 項目だけを出す（その項目の `key`）。ボタン 1 つの横に置くとき。
   *   吹き出しには、その項目の説明の文だけを出す
   * @property {boolean} [spread] 吹き出しをボタンでなく、位置を持つ親(position: relative)の幅いっぱいに出す。
   *   ダイアログの中のように、ボタンの右に吹き出しの幅が残っていない場所で使う
   */
  /** @type {Props} */
  let { label, section, item = undefined, align = "start", spread = false } = $props();
  let items = $derived(item ? [] : briefItems(section));
  let single = $derived(item ? helpItem(section, item) : undefined);
  function more() {
    open = false;
    // ヘルプを閉じたら「?」に戻る（ダイアログの中の「?」なら、そのダイアログの操作を続けられる）。
    root?.querySelector("button")?.focus();
    openHelp(section);
  }

  const id = `help-${Math.random().toString(36).slice(2, 10)}`;
  let open = $state(false);
  let root = $state();
  let popover = $state();
  // 下に出すと切れる（ダイアログの下端など）ときは、ボタンの上に出す。
  let above = $state(false);

  /** 吹き出しを切る範囲（はみ出しを隠す・スクロールする祖先。無ければ画面）の下端。 */
  function clipBottom(element) {
    for (let node = element?.parentElement; node; node = node.parentElement) {
      if (getComputedStyle(node).overflowY !== "visible")
        return node.getBoundingClientRect().bottom;
    }
    return window.innerHeight;
  }

  $effect(() => {
    if (!open || !popover) {
      above = false;
      return;
    }
    const rect = popover.getBoundingClientRect();
    above = rect.bottom > clipBottom(popover) && rect.top - rect.height > 0;
  });

  $effect(() => {
    if (!open) return;
    const onPointer = (event) => {
      if (!root?.contains(event.target)) open = false;
    };
    // Esc は吹き出しだけを閉じる（先に受けて止める。ダイアログの中でも、ダイアログは閉じない）。
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        open = false;
        root?.querySelector("button")?.focus();
      }
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
    };
  });
</script>

<span class="HelpMark" class:Spread={spread} bind:this={root}>
  <button
    type="button"
    class="HelpButton"
    aria-label={label}
    aria-expanded={open ? "true" : "false"}
    aria-controls={id}
    use:tooltip={{
      content: label,
      color: "var(--on-theme-tooltip-fg)",
      backgroundColor: "var(--on-theme-tooltip-bg)",
      force: true,
      disable: open,
    }}
    onclick={() => (open = !open)}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true"
      ><circle cx="12" cy="12" r="9" /><path
        d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7M12 17h.01"
      /></svg
    >
  </button>
  {#if open}
    <div
      class="HelpPopover"
      class:AlignEnd={align === "end"}
      class:Above={above}
      bind:this={popover}
      {id}
      role="note"
      aria-label={label}
      data-escape-first
    >
      {#if single}
        <p class="Single">{single.does}</p>
      {:else}
        <HelpItems {items} compact />
      {/if}
      <button type="button" class="More" onclick={more}>ヘルプで詳しく</button>
    </div>
  {/if}
</span>

<style>
  .HelpMark {
    position: relative;
    display: inline-flex;
    flex: none;
    align-items: center;
  }
  .HelpButton {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: calc(var(--tap-min) - 8px);
    min-height: calc(var(--tap-min) - 8px);
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }
  .HelpButton:hover,
  .HelpButton[aria-expanded="true"] {
    background-color: var(--hover-bg);
    color: var(--fg-default);
  }
  .HelpButton:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .HelpButton svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentcolor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .HelpPopover {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 30;
    width: min(30rem, 80vw);
    padding: var(--sp2) var(--sp3);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
    background-color: var(--canvas-overlay, var(--canvas-subtle));
    box-shadow: var(--shadow-popover);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-weight: 400;
    line-height: 1.6;
    text-align: left;
    white-space: normal;
  }
  .Single {
    margin: 0;
    color: var(--fg-default);
    font-size: var(--font-label-md);
  }
  .HelpMark.Spread {
    position: static;
  }
  .Spread .HelpPopover {
    top: calc(100% + var(--sp1));
    right: 0;
    left: 0;
    width: auto;
  }
  .More {
    display: block;
    margin: var(--sp2) 0 0 auto;
    padding: 2px var(--sp1);
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--theme-color-Primary-text);
    font: inherit;
    cursor: pointer;
  }
  .More:hover {
    background-color: var(--hover-bg);
  }
  .More:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .HelpPopover.AlignEnd {
    right: 0;
    left: auto;
  }
  .HelpPopover.Above {
    top: auto;
    bottom: calc(100% + var(--sp1));
  }
</style>
