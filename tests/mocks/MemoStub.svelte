<script>
  import { onDestroy } from "svelte";

  export function flush() {}
  export function startEditing() {}
  /**
   * @typedef {Object} Props
   * @property {string} [content]
   * @property {any} [saveMemo]
   * @property {number} [memoIndex]
   * @property {any} [format]
   * @property {string} [currentMemoTitle]
   * @property {any[]} [memoLinkOptions]
   * @property {(title: string) => void} [openMemoLink]
   */

  /** @type {Props} */
  let {
    content = "",
    saveMemo = undefined,
    memoIndex = 0,
    format = undefined,
    currentMemoTitle = "",
    memoLinkOptions = [],
    openMemoLink = undefined,
  } = $props();

  onDestroy(() => {
    if (window.__memoStubSaveOnDestroy) {
      saveMemo?.(window.__memoStubSaveOnDestroy);
    }
  });
</script>

<div
  data-testid="memo-stub"
  data-memo-index={memoIndex}
  data-format={format}
  data-current-memo-title={currentMemoTitle}
  data-has-save={saveMemo ? "true" : "false"}
>
  {typeof content === "string" ? content : "memo-content"}
</div>
<button type="button" data-testid="memo-save" onclick={() => saveMemo?.("edited")}>Save</button>
<!-- 本文のリンクを押したのと同じ（`[[…]]` の中身を渡す）。 -->
<button
  type="button"
  data-testid="memo-open-link"
  data-link-options={JSON.stringify(memoLinkOptions)}
  onclick={(event) => openMemoLink?.(event.currentTarget.dataset.target || "")}>Open link</button
>
