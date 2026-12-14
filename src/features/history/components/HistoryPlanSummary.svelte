<script>
  /**
   * 変更の履歴で、AI の整理（`tm plan apply`）1 回の中身を見せる（段階 23）。
   * 人は計画の全文ではなく、意図と例外（捨てたもの・確認で挙がったこと・注意）を読む。
   * 全文は CLI の `tm plan show`。
   *
   * @typedef {Object} Props
   * @property {import("@app-types/history").HistoryPlan} plan
   * @property {(id: string) => void} onnode ノードを開く
   */
  /** @type {Props} */
  let { plan, onnode } = $props();

  const SHOWN = 5;
  const NODES_SHOWN = 6;
  let open = $state(false);

  const TYPE_LABEL = {
    changed: "意味が変わった",
    missing: "無くなった",
    conflict: "食い違い",
    dangling: "指す先が分からない",
  };

  /** 計画が読めたとき、その中身（読めなければ null）。 */
  let full = $derived(
    plan.missing
      ? null
      : /** @type {Exclude<import("@app-types/history").HistoryPlan, { missing: true }>} */ (plan)
  );
  const cut = (list) => (open ? list : list.slice(0, SHOWN));
  let hidden = $derived(
    full
      ? Math.max(0, full.drops.length - SHOWN) +
          Math.max(0, full.flagged.length - SHOWN) +
          Math.max(0, full.groups.length - SHOWN)
      : 0
  );
  /** 計画が読めなかったときの、記録の本文。 */
  let missingText = $derived(
    plan.missing ? /** @type {{ text: string }} */ (/** @type {unknown} */ (plan)).text : ""
  );
  let reviewText = $derived(
    !full
      ? ""
      : full.counts.rewritten
        ? `本文の書き換え ${full.counts.rewritten} 件・別の AI の確認${full.review.by ? `（${full.review.by}）` : ""}: 要点 ${full.review.points}${full.issues ? `・挙がったこと ${full.issues}` : ""}`
        : "本文の書き換えなし（そのまま運んだだけ）"
  );
</script>

{#snippet nodeRef(node)}
  {#if node.exists}<button type="button" class="NodeLink" onclick={() => onnode(node.id)}
      >{node.name || "（名前のないノード）"}</button
    >{:else}<span class="Gone" title="いまは無いノード"
      >「{node.name || "（名前のないノード）"}」</span
    >{/if}
{/snippet}

<section class="Plan" aria-label="AI の整理の中身" data-history-plan={plan.id}>
  {#if !full}
    <p class="Muted">計画の全文を読めません。記録に残した要約:</p>
    <pre class="Text">{missingText}</pre>
  {:else}
    <p class="Counts">
      変わったノード {full.counts.changed}・足した {full.counts.added}・消した {full.counts.removed}
      <span class="Sep" aria-hidden="true">／</span>
      {reviewText}
    </p>
    <h4>意図</h4>
    <ul class="List">
      {#each cut(full.groups) as group, index (index)}
        <li>
          <span class="Intent">{group.intent}</span>
          {#if group.nodes.length}
            <span class="Nodes">
              —
              {#each group.nodes.slice(0, NODES_SHOWN) as node, nodeIndex (nodeIndex)}{#if nodeIndex}、{/if}{@render nodeRef(
                  node
                )}{/each}{#if group.nodes.length > NODES_SHOWN}
                ほか {group.nodes.length - NODES_SHOWN}{/if}
            </span>
          {/if}
        </li>
      {/each}
    </ul>
    {#if full.drops.length}
      <h4 class="Warn">捨てたもの（{full.drops.length}）</h4>
      <ul class="List Exceptions">
        {#each cut(full.drops) as drop, index (index)}
          <li>
            {@render nodeRef(drop.node)}:
            {#if drop.flagged}<span class="Kind" title="別の AI の確認で挙がった要点"
                >{TYPE_LABEL[drop.flagged.type] ?? drop.flagged.type}</span
              >{/if}
            {#if drop.what === null}ノードごと{:else}<q>{drop.what}</q>{/if}
            {#if drop.flagged?.note}<span class="Muted">（{drop.flagged.note}）</span>{/if}
            <span class="Why">— {drop.why}</span>
          </li>
        {/each}
      </ul>
    {/if}
    {#if full.flagged.length}
      <h4 class="Warn">確認で挙がったこと（{full.flagged.length}）</h4>
      <ul class="List Exceptions">
        {#each cut(full.flagged) as item, index (index)}
          <li>
            {@render nodeRef(item.node)}:
            <span class="Kind">{TYPE_LABEL[item.type] ?? item.type}</span>
            <q>{item.text}</q>{#if item.note}<span class="Muted">（{item.note}）</span>{/if}
            {#if item.why}<span class="Why">— 捨てた理由: {item.why}</span>{/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if full.warnings.length}
      <h4>注意</h4>
      <ul class="List">
        {#each full.warnings as warning, index (index)}<li class="Muted">{warning}</li>{/each}
      </ul>
    {/if}
    {#if hidden || open}
      <button type="button" class="Plain" onclick={() => (open = !open)}
        >{open ? "閉じる" : `ほか ${hidden} 件`}</button
      >
    {/if}
  {/if}
</section>

<style>
  .Plan {
    margin: var(--sp1) 0 0;
    padding: var(--sp1) var(--sp2) var(--sp2);
    border-left: 3px solid color-mix(in srgb, var(--accent-fg) 55%, transparent);
    background-color: color-mix(in srgb, var(--accent-fg) 6%, transparent);
    border-radius: 0 var(--shape-sm) var(--shape-sm) 0;
    font-size: var(--font-body-sm);
  }
  .Counts {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .Sep {
    margin: 0 var(--sp1);
  }
  h4 {
    margin: var(--sp2) 0 2px;
    font-size: var(--font-label-md);
    font-weight: 600;
    color: var(--fg-muted);
  }
  h4.Warn {
    color: var(--theme-color-Warning-main, var(--fg-default));
  }
  .List {
    margin: 0;
    padding-left: 1.1em;
  }
  .List li {
    margin: 2px 0;
    overflow-wrap: anywhere;
  }
  .Intent {
    font-weight: 600;
  }
  .Nodes,
  .Why,
  .Muted {
    color: var(--fg-muted);
  }
  .Kind {
    padding: 0 var(--sp1);
    border-radius: var(--shape-xs);
    background-color: color-mix(in srgb, var(--theme-color-Warning-main) 22%, transparent);
    font-size: var(--font-label-sm);
  }
  q {
    quotes: "「" "」";
  }
  .Text {
    margin: 2px 0 0;
    white-space: pre-wrap;
    font: inherit;
  }
  .NodeLink,
  .Plain {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent-fg);
    font: inherit;
    cursor: pointer;
  }
  .NodeLink {
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .Plain {
    margin-top: var(--sp1);
    font-size: var(--font-label-md);
  }
  .NodeLink:focus-visible,
  .Plain:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
</style>
