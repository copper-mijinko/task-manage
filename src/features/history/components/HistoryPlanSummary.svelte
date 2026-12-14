<script>
  /**
   * 変更の履歴で、AI の整理（`tm plan apply`）1 回の中身を見せる（段階 23）。
   * いつも出すのは意図（とそのノード）だけ。件数・捨てたもの・変わった所は 1 行にまとめ、
   * 押して開く。捨てたものはノードごとにまとめ、別の AI の確認で挙がった要点には印を付ける。
   * 全文は CLI の `tm plan show`。
   *
   * @typedef {Object} Props
   * @property {import("@app-types/history").HistoryPlan} plan
   * @property {(id: string) => void} onnode ノードを開く
   * @property {number} changes 変わった所の数（行の文）
   * @property {boolean} changesOpen 変わった所を開いているか
   * @property {() => void} ontogglechanges 変わった所を開く・閉じる
   */
  /** @type {Props} */
  let { plan, onnode, changes, changesOpen, ontogglechanges } = $props();

  const NODES_SHOWN = 4;
  let dropsOpen = $state(false);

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
  /** 計画が読めなかったときの、記録の本文。 */
  let missingText = $derived(
    plan.missing ? /** @type {{ text: string }} */ (/** @type {unknown} */ (plan)).text : ""
  );

  /**
   * 捨てたもの・確認で挙がったこと（捨てたものに入らなかったもの）を、ノードごとにまとめる。
   * @returns {{ node: import("@app-types/history").HistoryPlanNode,
   *   items: { what: string | null, why: string, type?: string, note?: string }[] }[]}
   */
  function byNode(value) {
    if (!value) return [];
    const groups = new Map();
    const add = (node, item) => {
      if (!groups.has(node.id)) groups.set(node.id, { node, items: [] });
      groups.get(node.id).items.push(item);
    };
    for (const drop of value.drops)
      add(drop.node, {
        what: drop.what,
        why: drop.why,
        ...(drop.flagged ? { type: drop.flagged.type, note: drop.flagged.note } : {}),
      });
    for (const item of value.flagged)
      add(item.node, { what: item.text, why: item.why ?? "", type: item.type, note: item.note });
    return [...groups.values()];
  }
  let dropped = $derived(byNode(full));
  let exceptions = $derived(full ? full.drops.length + full.flagged.length : 0);
  let flaggedCount = $derived(full ? full.issues : 0);
  let meta = $derived.by(() => {
    if (!full) return "";
    const c = full.counts;
    const parts = [`${c.changed + c.added + c.removed} ノード`];
    if (c.added) parts.push(`足した ${c.added}`);
    if (c.removed) parts.push(`消した ${c.removed}`);
    parts.push(
      c.rewritten
        ? `書き換え ${c.rewritten}（確認: ${full.review.by ?? "別の AI"}）`
        : "書き換えなし"
    );
    return parts.join("・");
  });
</script>

{#snippet nodeRef(node)}
  {#if node.exists}<button type="button" class="NodeLink" onclick={() => onnode(node.id)}
      >{node.name || "（名前のないノード）"}</button
    >{:else}<span title="いまは無いノード">「{node.name || "（名前のないノード）"}」</span>{/if}
{/snippet}

<div class="Plan" role="group" aria-label="AI の整理の中身" data-history-plan={plan.id}>
  {#if !full}
    <pre class="Text">{missingText}</pre>
    {#if changes}
      <div class="Meta">
        <button
          type="button"
          class="Plain"
          aria-expanded={changesOpen ? "true" : "false"}
          onclick={ontogglechanges}>変わった所 {changes}</button
        >
      </div>
    {/if}
  {:else}
    <ul class="Intents" aria-label="意図">
      {#each full.groups as group, index (index)}
        <li>
          {group.intent}{#if group.nodes.length}<span class="Nodes">
              {" — "}
              {#each group.nodes.slice(0, NODES_SHOWN) as node, nodeIndex (nodeIndex)}{#if nodeIndex}、{/if}{@render nodeRef(
                  node
                )}{/each}{#if group.nodes.length > NODES_SHOWN}
                ほか {group.nodes.length - NODES_SHOWN}{/if}</span
            >{/if}
        </li>
      {/each}
    </ul>
    <div class="Meta">
      <span>{meta}</span>
      {#if exceptions}
        <button
          type="button"
          class="Plain"
          aria-expanded={dropsOpen ? "true" : "false"}
          onclick={() => (dropsOpen = !dropsOpen)}
          >捨てたもの {full.drops.length}{#if flaggedCount}<span class="Muted"
              >（うち確認で挙がった {flaggedCount}）</span
            >{/if}</button
        >
      {/if}
      {#if changes}
        <button
          type="button"
          class="Plain"
          aria-expanded={changesOpen ? "true" : "false"}
          onclick={ontogglechanges}>変わった所 {changes}</button
        >
      {/if}
    </div>
    {#if dropsOpen}
      <div class="Drops" aria-label="捨てたもの">
        {#each dropped as group (group.node.id)}
          <div class="DropNode">{@render nodeRef(group.node)}</div>
          <ul>
            {#each group.items as item, index (index)}
              <li>
                {#if item.type}<span class="Kind" title="別の AI の確認で挙がった要点"
                    >{TYPE_LABEL[item.type] ?? item.type}</span
                  >{/if}
                {#if item.what === null}ノードごと{:else}<q>{item.what}</q>{/if}
                {#if item.why}<span class="Muted">— {item.why}</span>{/if}
              </li>
            {/each}
          </ul>
        {/each}
        {#each full.warnings as warning, index (index)}
          <p class="Muted">注意: {warning}</p>
        {/each}
      </div>
    {/if}
  {/if}
</div>

<style>
  .Plan {
    margin-top: 2px;
    font-size: var(--font-body-sm);
  }
  .Intents {
    margin: 0;
    padding-left: 1.1em;
  }
  .Intents li {
    margin: 2px 0;
    overflow-wrap: anywhere;
  }
  .Nodes,
  .Muted {
    color: var(--fg-muted);
  }
  .Meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px var(--sp3);
    margin: 2px 0 0 1.1em;
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .Drops {
    margin: var(--sp1) 0 0 1.1em;
    padding-left: var(--sp2);
    border-left: 2px solid var(--border-muted);
  }
  .DropNode {
    margin-top: 2px;
  }
  .Drops ul {
    margin: 0 0 2px;
    padding-left: 1.1em;
  }
  .Drops li {
    margin: 1px 0;
    overflow-wrap: anywhere;
  }
  .Drops p {
    margin: 2px 0 0;
  }
  .Kind {
    margin-right: var(--sp1);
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
    color: var(--fg-muted);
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
  .NodeLink:focus-visible,
  .Plain:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
</style>
