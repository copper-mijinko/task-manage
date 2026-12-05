<script>
  import Card from "@lib/primitives/Card.svelte";
  import { modalLayer } from "@lib/actions/modal_layer";
  import CloseButton from "@lib/primitives/CloseButton.svelte";

  /**
   * @typedef {Object} Props
   * @property {boolean} [show]
   * @property {any} toggle
   * @property {string} [width]
   * @property {string} [height]
   * @property {any} [label]
   * @property {any} [labelledBy]
   * @property {boolean} [closeButton] 右上の ×。どのダイアログにも置く（決まり H）。見出しの行に
   *   自分で × を並べるもの（設定・ヘルプ）だけ false にする
   * @property {import('svelte').Snippet} [children]
   */

  /** @type {Props} */
  let {
    show = true,
    toggle,
    width = "90%",
    height = "90%",
    label = undefined,
    labelledBy = undefined,
    closeButton = true,
    children,
  } = $props();
  let layer = $state();

  function handleKeydown(event) {
    if (show && !layer?.hasAttribute("inert") && event.key === "Escape") {
      // 中で開いている吹き出し（「?」など）があれば、Esc はそちらを先に閉じる。
      // この受け口は吹き出しより先に登録されているので、ここで譲る。
      if (layer?.querySelector("[data-escape-first]")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      toggle();
    }
  }
</script>

<svelte:window onkeydowncapture={handleKeydown} />

{#if show}
  <div class="ModalLayer" bind:this={layer} use:modalLayer data-page-search-skip>
    <button
      type="button"
      class="Mask"
      aria-label="ダイアログを閉じる"
      tabindex="-1"
      onclick={toggle}
    ></button>
    <div
      class="Modal"
      style="--width: {width}; --height: {height};"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      aria-labelledby={labelledBy}
      tabindex="-1"
    >
      <Card style="width: 100%; height:100%;">
        {#if children}{@render children()}{:else}
          <h1 style="color:var(--theme-color-Sub-main); display:flex; justify-content:center">
            This is default modal.
          </h1>
        {/if}
      </Card>
      <!-- 中身の後ろに置き、Tab では中身の操作を先に回る（見た目は右上）。 -->
      {#if closeButton}<CloseButton className="ModalClose" onclick={toggle} />{/if}
    </div>
  </div>
{/if}

<style>
  .ModalLayer {
    position: fixed;
    inset: 0;
    z-index: 100000;
    display: grid;
    place-items: center;
  }
  .Mask {
    position: absolute;
    inset: 0;
    background-color: var(--scrim);
  }
  .Modal {
    position: relative;
    display: flex;
    width: var(--width);
    height: var(--height);
    max-width: calc(100vw - 1.5rem);
    max-height: calc(100vh - 1.5rem);
    overflow: auto;
    z-index: 1;
    /* 右上の × のぶん、見出しの右に空ける幅。ダイアログの見出しはこれを padding-right に使う。 */
    --modal-close-space: calc(var(--tap-min) + var(--sp3));
  }
  .Modal :global(.ModalClose) {
    position: absolute;
    top: var(--sp2);
    right: var(--sp2);
    z-index: 2;
  }
</style>
