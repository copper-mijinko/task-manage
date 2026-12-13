<script>
  import Modal from "@lib/primitives/Modal.svelte";

  /**
   * 履歴の 1 件に印（名前）を付ける。大きな整理の前などに付けておくと、あとで探しやすい。
   *
   * @typedef {Object} Props
   * @property {() => void} [oncancel]
   * @property {(name: string) => void} [onsubmit]
   */
  /** @type {Props} */
  let { oncancel, onsubmit } = $props();
  let name = $state("");
  let valid = $derived(/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,62}$/u.test(name.trim()));

  function submit(event) {
    event.preventDefault();
    if (valid) onsubmit?.(name.trim());
  }
</script>

<Modal show toggle={() => oncancel?.()} width="24rem" height="auto" label="印を付ける">
  <form class="Mark" onsubmit={submit}>
    <h2>印を付ける</h2>
    <label>
      <span>印の名前</span>
      <input type="text" bind:value={name} placeholder="例: 整理前" data-modal-autofocus />
    </label>
    <p class="Hint">文字・数字と「.」「_」「-」が使えます（空白は使えません）。</p>
    <div class="ui-dialog-actions">
      <button type="button" class="ui-action" onclick={() => oncancel?.()}>やめる</button>
      <button type="submit" class="ui-action primary" disabled={!valid}>付ける</button>
    </div>
  </form>
</Modal>

<style>
  .Mark {
    padding: var(--sp4);
    color: var(--fg-default);
    background: var(--canvas-default);
  }
  h2 {
    margin: 0 0 var(--sp3);
    padding-right: var(--modal-close-space);
    font-size: var(--font-title-md);
  }
  label {
    display: flex;
    flex-direction: column;
    gap: var(--sp1);
    font-size: var(--font-label-md);
  }
  input {
    min-height: var(--tap-min);
    padding: 0 var(--sp2);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
    background: var(--canvas-default);
    color: var(--fg-default);
    font: inherit;
  }
  .Hint {
    margin: var(--sp1) 0 var(--sp3);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
</style>
