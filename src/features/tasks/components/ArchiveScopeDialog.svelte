<script>
  /**
   * 多親ノードをアーカイブするときの範囲選択。
   *
   * 行は「ノードの辺」なので、同じノードが複数の場所に出る。片付けたいのが
   * その場所だけなのか、ノードごとなのかは操作した人にしか分からないので、
   * 出現が 2 つ以上あるときだけここで聞く（1 つしかなければ差が無いので出さない）。
   */
  import Modal from "@lib/primitives/Modal.svelte";

  /**
   * @typedef {Object} Props
   * @property {any} [target] - 対象。`null` の間は閉じている。`{ name, places }` を持つ。
   * @property {(detail?: any) => void} [oncancel]
   * @property {(detail?: any) => void} [onedge]
   * @property {(detail?: any) => void} [onnode]
   */

  /** @type {Props} */
  let { target = null, oncancel, onedge, onnode } = $props();

  // 文章はテンプレートで組み立てる（マークアップに混ぜると、整形のたびに
  // 「2 か所」のような余計な空白が入る）。
  let message = $derived(
    `「${target?.name ?? ""}」は${
      target?.places ? `${target.places}か所` : "複数の場所"
    }に置かれています。この行だけ片付けますか、ノードごとまとめて片付けますか？`
  );
</script>

<Modal
  show={Boolean(target)}
  toggle={() => oncancel?.()}
  width="25.5rem"
  height="auto"
  label="アーカイブの範囲を選択"
>
  <div class="ArchiveScope">
    <h2>アーカイブの範囲</h2>
    <p>{message}</p>
    <div class="ArchiveScopeActions ui-dialog-actions">
      <button type="button" class="ui-action" onclick={() => oncancel?.()}>キャンセル</button>
      <button type="button" class="ui-action" onclick={() => onedge?.()}>この場所だけ</button>
      <button type="button" class="ui-action caution" onclick={() => onnode?.()}>ノード全体</button>
    </div>
  </div>
</Modal>

<style>
  .ArchiveScope {
    padding: var(--sp4);
    color: var(--fg-default);
    background: var(--canvas-default);
  }
  .ArchiveScope h2 {
    margin: 0 0 var(--sp2);
    padding-right: var(--modal-close-space);
    font-size: var(--font-title-md);
  }
  .ArchiveScope p {
    margin: 0 0 var(--sp3);
    font-size: var(--font-body-sm);
    line-height: 1.6;
  }
  .ArchiveScopeActions {
    flex-wrap: nowrap;
  }
</style>
