<script>
  import { getContext } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import { findBacklinks } from "@features/memos/utils/memo_links";
  import { memoContentForSearch } from "@features/memos/utils/memo_utils";
  import { showNotice } from "@stores/notice";

  /**
   * リンク元（このノードを本文の `[[…]]` で指しているノード）。本文はふだん読まないので、
   * 開いたときに全ノードの本文を読んでから探す（「探す」と同じ読み込み）。
   *
   * @typedef {Object} Props
   * @property {string} nodeId
   * @property {string} [rootId]
   */
  /** @type {Props} */
  let { nodeId, rootId = undefined } = $props();

  const application = getContext(TREEGRID_APPLICATION);
  const records = application.records;
  const bodiesEpoch = application.bodiesEpoch;

  let bodies = $state(undefined);
  let loading = $state(true);

  async function load() {
    loading = true;
    bodies = (await application.loadAllBodies?.()) ?? undefined;
    loading = false;
  }
  // 最初に表示したときと、外で読み直したとき（本文が変わりうる）に読む。
  let loadedEpoch = undefined;
  $effect(() => {
    const epoch = $bodiesEpoch;
    if (epoch === loadedEpoch) return;
    loadedEpoch = epoch;
    void load();
  });

  /** 本文の文字列。読み込んだ本文が無ければ、いま持っている本文（編集した直後など）。 */
  const bodyText = (id) => memoContentForSearch($records?.[id]?.body ?? bodies?.[id]?.body ?? "");
  let backlinks = $derived(
    nodeId && (bodies || !loading) ? findBacklinks($records ?? {}, bodyText, nodeId, rootId) : []
  );

  async function open(id) {
    const result = await application.navigateToNode(id, { clearFilters: true });
    if (result?.error) showNotice(result.error);
  }
</script>

<section class="Backlinks" aria-label="リンク元">
  <h3>リンク元</h3>
  {#if loading && !bodies}
    <p class="Muted">本文を読み込んでいます…</p>
  {:else if !backlinks.length}
    <p class="Muted">なし</p>
  {:else}
    <ul>
      {#each backlinks as link (link.id)}
        <li>
          <button type="button" class="Link" onclick={() => open(link.id)}>
            <span class="LinkName">{link.name}</span>
            {#if link.path}<span class="Muted">{link.path}</span>{/if}
            <span class="LinkLine">{link.line}</span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  /* 詳細の概要の節の見出し（所属する場所）と同じ大きさ・色。 */
  .Backlinks h3 {
    margin: var(--sp5) 0 var(--sp1);
    color: var(--fg-muted);
    font-size: var(--font-label-md);
    font-weight: 600;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .Link {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: var(--sp1) var(--sp2);
    border: none;
    border-radius: var(--shape-sm);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .Link:hover {
    background-color: var(--hover-bg);
  }
  .Link:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .LinkName {
    font-size: var(--font-body-md);
  }
  .LinkLine {
    font-size: var(--font-label-sm);
    overflow-wrap: anywhere;
  }
  .Muted {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
</style>
