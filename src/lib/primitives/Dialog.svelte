<script>
  import Modal from "@lib/primitives/Modal.svelte";
  import CloseButton from "@lib/primitives/CloseButton.svelte";

  /**
   * @typedef {Object} Props
   * @property {boolean} [show]
   * @property {any} toggle
   * @property {any} header
   * @property {any} content
   * @property {any} [callback]
   * @property {string | false} [ok] - false なら確定ボタンを出さない。 確定ボタンのラベル。既定は英語の "ok" だったが、UI 全体が日本語なので
言語が混ざるうえ、"ok" は「何が起きるか」を述べない。呼び出し側は
「アーカイブする」「完全に削除」のように動作を名指しするのが望ましい。
   * @property {string} [cancel]
   * @property {boolean} [danger] - 取り消せない操作（完全削除など）の確認かどうか。true のとき確定ボタンを
赤（.ui-action.danger）にして、通常の確認（.ui-action.primary）と見分けられるようにする。
   * @property {boolean} [caution] - 注意の操作（アーカイブなど、消えるが戻せる）の確認。確定ボタンを黄
（.ui-action.caution）にする。danger が優先。
   * @property {string} [width]
   * @property {string} [height]
   */

  /** @type {Props} */
  let {
    show = false,
    toggle,
    header,
    content,
    callback = undefined,
    ok = "実行",
    cancel = "キャンセル",
    danger = false,
    caution = false,
    width = "24rem",
    height = "auto",
  } = $props();

  const dialogHeaderId = `dialog-header-${Math.random().toString(36).slice(2)}`;
</script>

<Modal {show} {toggle} {width} {height} labelledBy={dialogHeaderId} closeButton={false}>
  <div class="container">
    <!-- 右上の × は見出しの行に並べる（外の枠に置くと見出しが折り返す）。 -->
    <div class="header">
      <span class="title" id={dialogHeaderId}>{header}</span>
      <CloseButton onclick={toggle} />
    </div>
    <div class="content">{content}</div>
    {#if ok || cancel}
      <!-- 確かめ・念押しのダイアログは、右上の × に加えて「キャンセル」も置く。
           確定は主の塗り（.primary）、元に戻せない操作は赤（.danger）。 -->
      <div class="control ui-dialog-actions">
        {#if cancel}
          <button type="button" class="ui-action" onclick={toggle}>{cancel}</button>
        {/if}
        {#if ok}
          <button
            type="button"
            class="ui-action"
            class:primary={!danger && !caution}
            class:caution={caution && !danger}
            class:danger
            onclick={() => {
              callback();
              toggle();
            }}>{ok}</button
          >
        {/if}
      </div>
    {/if}
  </div>
</Modal>

<style>
  .container {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    background-color: var(--theme-color-Main-light);
    border-radius: var(--shape-md);
    overflow: hidden;
  }
  .header {
    display: flex;
    align-items: center;
    width: 100%;
    margin: 0;
    box-sizing: border-box;
    font-weight: 600;
    font-size: var(--font-title-md);
    color: var(--theme-color-Sub-main);
    padding: var(--sp2) var(--sp2) var(--sp2) var(--sp4);
    gap: var(--sp2);
    border-bottom: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 18%, transparent);
    background-color: var(--theme-color-Main-main);
  }
  .title {
    flex: 1 1 auto;
    min-width: 0;
  }
  .content {
    display: flex;
    width: 100%;
    padding: var(--sp4);
    margin: 0;
    box-sizing: border-box;
    font-size: var(--font-body-md);
    line-height: 1.5;
    color: var(--theme-color-Sub-main);
    overflow-y: auto;
    flex: 1;
    white-space: pre-wrap;
  }
  .control {
    width: 100%;
    padding: var(--sp2) var(--sp4);
    margin: 0;
    box-sizing: border-box;
    border-top: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 12%, transparent);
  }
</style>
