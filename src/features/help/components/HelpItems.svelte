<script>
  /**
   * 操作の一覧（左に操作・キー、右に何が起きるか）。ヘルプと「?」の吹き出しで使う。
   *
   * @typedef {Object} Props
   * @property {import("@features/help/content").HelpItem[]} items
   * @property {boolean} [compact] 吹き出し用（詰めて出す）
   */
  /** @type {Props} */
  let { items, compact = false } = $props();
</script>

<dl class="HelpItems" class:Compact={compact}>
  {#each items as item, index (index)}
    <div class="HelpRow">
      <dt class="How">
        {#if item.keys?.length}
          {#each item.keys as combo, comboIndex (comboIndex)}
            {#if comboIndex > 0}<span class="Or">／</span>{/if}
            <span class="Combo">
              {#each combo as key, keyIndex (keyIndex)}
                {#if keyIndex > 0}<span class="Plus" aria-hidden="true">+</span>{/if}
                <kbd>{key}</kbd>
              {/each}
            </span>
          {/each}
          {#if item.how}<span class="HowText">{item.how}</span>{/if}
        {:else}
          <span class="HowText">{item.how}</span>
        {/if}
      </dt>
      <dd class="Does">{item.does}</dd>
    </div>
  {/each}
</dl>

<style>
  .HelpItems {
    display: grid;
    /* 章の中のどのまとまりでも、左の列の幅をそろえる。 */
    grid-template-columns: minmax(0, 17rem) minmax(0, 1fr);
    gap: var(--sp1) var(--sp3);
    margin: 0;
  }
  .HelpItems.Compact {
    grid-template-columns: minmax(0, 11rem) minmax(0, 1fr);
    gap: 3px var(--sp2);
  }
  .HelpRow {
    display: contents;
  }
  .How {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 4px;
    color: var(--fg-default);
    font-weight: 600;
  }
  .Does {
    margin: 0;
    color: var(--fg-muted);
  }
  .Compact .How {
    font-weight: 600;
  }
  .Combo {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .Plus,
  .Or {
    color: var(--fg-muted);
    font-weight: 400;
  }
  kbd {
    padding: 0 5px;
    border: 1px solid var(--border-default);
    border-bottom-width: 2px;
    border-radius: var(--shape-xs);
    background-color: var(--canvas-subtle);
    color: var(--fg-default);
    font-family: inherit;
    font-size: var(--font-label-sm);
    font-weight: 600;
    line-height: 1.5;
    white-space: nowrap;
  }
</style>
