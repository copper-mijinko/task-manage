<script>
  import { getContext } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import Modal from "@lib/primitives/Modal.svelte";
  import NodePicker from "./NodePicker.svelte";
  import { nodePathLabels } from "@features/tasks/utils/node_search";

  /**
   * 選んだノードの置き場所をまとめて決めるダイアログ（一括操作の「置き場所…」）。
   * 「移す」はいまの親（表示している行の親）から移し、「ここにも置く」はいまの場所は
   * そのままに、ほかの親の下にも置く（多親）。
   *
   * @typedef {Object} Props
   * @property {{ id: string, path?: string }[]} items 選んだノードと、表示している行の経路
   * @property {() => void} [onclose]
   */

  /** @type {Props} */
  let { items, onclose } = $props();

  const application = getContext(TREEGRID_APPLICATION);
  const records = application.records;
  const tree = application.tree;

  let target = $state("");
  let mode = $state("move");
  let busy = $state(false);

  let candidates = $derived.by(() => {
    const chosen = new Set(items.map((item) => item.id));
    const paths = nodePathLabels($tree?.data);
    return Object.values($records ?? {})
      .filter((record) => !chosen.has(record.id) && !record.archived)
      .map((record) => ({ id: record.id, name: record.name, path: paths[record.id] ?? "" }));
  });

  async function apply() {
    busy = true;
    try {
      if (await application.placeMany(items, target, mode)) onclose?.();
    } finally {
      busy = false;
    }
  }
</script>

<Modal label="置き場所を選ぶ" width="26rem" height="auto" toggle={() => !busy && onclose?.()}>
  <div class="BulkPlaceDialog">
    <h2>{items.length} 件の置き場所</h2>
    <fieldset class="Modes" disabled={busy}>
      <legend>置き方</legend>
      <label><input type="radio" bind:group={mode} value="move" /> 移す（いまの親から外す）</label>
      <label
        ><input type="radio" bind:group={mode} value="link" /> ここにも置く（いまの場所はそのまま）</label
      >
    </fieldset>
    <NodePicker
      {candidates}
      value={target}
      label="置き場所"
      disabled={busy}
      onchange={({ id }) => (target = id)}
    />
    <div class="Actions ui-dialog-actions">
      <span class="Spacer"></span>
      <button type="button" class="ui-action" disabled={busy} onclick={() => onclose?.()}
        >キャンセル</button
      >
      <button type="button" class="ui-action primary" disabled={busy || !target} onclick={apply}
        >{mode === "link" ? "ここにも置く" : "移す"}</button
      >
    </div>
  </div>
</Modal>

<style>
  .BulkPlaceDialog {
    display: flex;
    flex-direction: column;
    gap: var(--sp2);
    padding: var(--sp1) 0;
  }
  h2 {
    margin: 0;
    padding-right: var(--modal-close-space);
    font-size: var(--font-title-md);
  }
  .Modes {
    display: flex;
    flex-direction: column;
    gap: var(--sp1);
    margin: 0;
    padding: 0;
    border: 0;
    font-size: var(--font-label-md);
  }
  .Modes legend {
    padding: 0;
    margin-bottom: var(--sp1);
    color: color-mix(in srgb, var(--theme-color-Sub-main) 75%, transparent);
  }
  .Spacer {
    flex: 1;
  }
</style>
