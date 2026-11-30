<script>
  import { getContext } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import { buildOverview } from "@features/overview/utils/overview";
  import { isoDate } from "@lib/utils/datetime_shortcuts";
  import { statusLabel } from "@lib/utils/status_labels";
  import { showNotice } from "@stores/notice";
  import { table_selected_id } from "@stores";

  /**
   * 俯瞰マップ。いまの範囲を根に、左から右へ広げる。名前は折り返して何行にも書けるので、
   * 長い名前もはみ出さない。既定は根の 1 段だけを開き、畳んだ枝には子の数と、子孫の
   * 状態の内訳（帯）を出す。どこが進み・止まり・溜まっているかを一目で見るためのもの。
   * カードを押すとそのノードを開く（詳細ペイン）。
   */
  const application = getContext(TREEGRID_APPLICATION);
  const records = application.records;
  const scope = application.scope;

  let expanded = $state(new Set());
  let lastScope = $state(undefined);
  // 範囲を変えたら、開いた枝は閉じる（根の 1 段から見直す）。
  $effect(() => {
    if ($scope !== lastScope) {
      lastScope = $scope;
      expanded = new Set();
    }
  });
  let today = isoDate(new Date());
  let rootId = $derived(
    $scope || Object.values($records ?? {}).find((record) => !record.parents?.length)?.id
  );
  let tree = $derived(rootId ? buildOverview($records ?? {}, rootId, expanded, today) : null);

  function toggle(id) {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expanded = next;
  }
  /** 開いている枝をすべて閉じる / 見えている枝を 1 段ずつ開く。 */
  function collapseAll() {
    expanded = new Set();
  }
  function expandVisible() {
    const next = new Set(expanded);
    const walk = (node) => {
      if (node.childCount && !node.repeat && !node.cycle) next.add(node.id);
      node.children.forEach(walk);
    };
    if (tree) walk(tree);
    expanded = next;
  }

  async function open(id) {
    const outcome = await application.navigateToNode(id, { clearFilters: true });
    if (outcome?.error) showNotice(outcome.error);
  }

  const total = (b) => b.done + b.doing + b.waiting + b.rest;
  const SEGMENTS = [
    { key: "done", label: "完了" },
    { key: "doing", label: "進行中" },
    { key: "waiting", label: "保留" },
    { key: "rest", label: "未着手・なし" },
  ];
  const breakdownText = (b) =>
    SEGMENTS.filter((segment) => b[segment.key])
      .map((segment) => `${segment.label} ${b[segment.key]}`)
      .join("・");
</script>

{#snippet card(node, isRoot)}
  <div
    class="Card"
    class:Root={isRoot}
    class:Selected={$table_selected_id === node.id}
    class:Repeat={node.repeat}
    data-status={node.status ?? ""}
  >
    <button
      type="button"
      class="CardName"
      title={[
        node.name,
        node.status ? statusLabel(node.status) : "",
        node.repeat ? "ほかの場所にもある（中身は先に出した所）" : "",
      ]
        .filter(Boolean)
        .join("\n")}
      onclick={() => open(node.id)}
    >
      <span class="StatusDot" aria-hidden="true"></span>
      <span class="NameText">{node.name}</span>
    </button>
    {#if application.isInbox?.(node.id) && node.childCount}
      <span class="Badge Warn" title={`未仕分け ${node.childCount} 件`}
        >未仕分け {node.childCount}</span
      >
    {/if}
    {#if node.staleDays}
      <span class="Badge Warn" title={`止まっています（${node.staleDays} 日更新なし）`}
        >{node.staleDays}日</span
      >
    {/if}
    {#if node.cycle}<span class="Badge" title="循環しているので、ここで打ち切っています">↻</span
      >{/if}
    {#if node.childCount && !isRoot && !node.repeat && !node.cycle}
      <button
        type="button"
        class="Toggle"
        aria-expanded={node.expanded ? "true" : "false"}
        aria-label={`${node.name}の子 ${node.childCount} 件を${node.expanded ? "畳む" : "開く"}`}
        onclick={() => toggle(node.id)}>{node.expanded ? "▾" : "▸"}{node.childCount}</button
      >
    {/if}
    {#if node.descendantCount > 0 && !node.cycle}
      <span
        class="Breakdown"
        role="img"
        aria-label={`子孫 ${node.descendantCount} 件の状態：${breakdownText(node.breakdown)}`}
        title={`子孫 ${node.descendantCount} 件：${breakdownText(node.breakdown)}`}
      >
        {#each SEGMENTS as segment (segment.key)}
          {#if node.breakdown[segment.key]}
            <span
              class="Segment"
              data-segment={segment.key}
              style:flex-grow={node.breakdown[segment.key] / total(node.breakdown)}
            ></span>
          {/if}
        {/each}
      </span>
    {/if}
  </div>
{/snippet}

{#snippet branch(node, isRoot)}
  <li
    class="Branch"
    role="treeitem"
    aria-selected={$table_selected_id === node.id}
    aria-expanded={node.childCount ? node.expanded : undefined}
  >
    {@render card(node, isRoot)}
    {#if node.expanded && node.children.length}
      <ul class="Kids" role="group">
        {#each node.children as child, index (child.id + ":" + index)}
          {@render branch(child, false)}
        {/each}
      </ul>
    {/if}
  </li>
{/snippet}

<section class="OverviewMap" aria-label="マップ">
  <div class="MapBar">
    <span class="MapHint">左から右へ広げた全体。帯は子孫の状態の内訳</span>
    <span class="Legend" aria-hidden="true">
      {#each SEGMENTS as segment (segment.key)}
        <span class="LegendItem"
          ><span class="Swatch" data-segment={segment.key}></span>{segment.label}</span
        >
      {/each}
    </span>
    <button type="button" class="BarButton" onclick={expandVisible}>1 段開く</button>
    <button type="button" class="BarButton" onclick={collapseAll}>すべて畳む</button>
  </div>
  <div class="MapCanvas">
    {#if tree}
      <ul class="Tree" role="tree" aria-label="俯瞰マップ">
        {@render branch(tree, true)}
      </ul>
    {/if}
  </div>
</section>

<style>
  .OverviewMap {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
  }
  .MapBar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp2) var(--sp3);
    padding: var(--sp2) var(--sp3);
    border-bottom: 1px solid var(--border-muted);
    font-size: var(--font-label-sm);
  }
  .MapHint {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--fg-muted);
  }
  .Legend {
    display: inline-flex;
    flex-wrap: wrap;
    gap: var(--sp2);
    color: var(--fg-muted);
  }
  .LegendItem {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .Swatch {
    width: 10px;
    height: 10px;
    border-radius: 2px;
  }
  .BarButton {
    min-height: var(--tap-min);
    padding: 0 var(--sp2);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    cursor: pointer;
  }
  .BarButton:hover,
  .CardName:hover,
  .Toggle:hover {
    background-color: var(--hover-bg);
  }
  .BarButton:focus-visible,
  .CardName:focus-visible,
  .Toggle:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
  .MapCanvas {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: var(--sp2) var(--sp3);
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* 左から右へ: カードの右に子の列を置き、線でつなぐ。俯瞰なので、カードは 1 行の
     小さなラベルにして、一度に多く見えるようにする。 */
  .Branch {
    display: flex;
    align-items: center;
  }
  .Kids {
    position: relative;
    display: flex;
    flex-direction: column;
    margin-left: 10px;
  }
  .Kids::before {
    content: "";
    position: absolute;
    top: 50%;
    left: -10px;
    width: 10px;
    border-top: 1px solid var(--border-default);
  }
  .Kids > :global(li) {
    position: relative;
    padding: 2px 0 2px 12px;
  }
  .Kids > :global(li)::before {
    content: "";
    position: absolute;
    top: 50%;
    left: 0;
    width: 12px;
    border-top: 1px solid var(--border-default);
  }
  .Kids > :global(li)::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    border-left: 1px solid var(--border-default);
  }
  .Kids > :global(li:first-child)::after {
    top: 50%;
  }
  .Kids > :global(li:last-child)::after {
    bottom: 50%;
  }
  .Kids > :global(li:only-child)::after {
    display: none;
  }
  .Card {
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    flex: none;
    max-width: 12rem;
    padding: 1px 4px 3px 2px;
    overflow: hidden;
    border: 1px solid var(--border-muted);
    border-radius: var(--shape-xs);
    background-color: var(--canvas-default);
  }
  .Card.Root {
    border-color: var(--border-default);
    font-weight: 600;
  }
  .Card.Selected {
    border-color: var(--theme-color-Primary-main);
    box-shadow: 0 0 0 1px var(--theme-color-Primary-main);
  }
  .Card.Repeat {
    border-style: dashed;
  }
  .CardName {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    min-height: var(--tap-min);
    padding: 0 2px;
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-label-md);
    line-height: 1.25;
    text-align: left;
    cursor: pointer;
  }
  .NameText {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow-wrap: anywhere;
  }
  .StatusDot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background-color: var(--border-default);
  }
  .Card[data-status="Open"] .StatusDot {
    background-color: var(--theme-color-Primary-main);
  }
  .Card[data-status="In Progress"] .StatusDot {
    background-color: var(--theme-color-Info-main);
  }
  .Card[data-status="Pending"] .StatusDot {
    background-color: var(--theme-color-Warning-main);
  }
  .Card[data-status="Completed"] .StatusDot,
  .Card[data-status="Canceled"] .StatusDot {
    background-color: var(--theme-color-Success-main);
  }
  .Badge {
    flex: none;
    padding: 0 4px;
    border-radius: 999px;
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    line-height: 1.4;
    white-space: nowrap;
  }
  .Badge.Warn {
    background-color: color-mix(in srgb, var(--theme-color-Warning-main) 18%, transparent);
    color: var(--theme-color-Warning-main);
  }
  /* 子孫の状態の内訳は、カードの下の縁に細い帯で。 */
  .Breakdown {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    display: flex;
    height: 3px;
    background-color: var(--border-muted);
  }
  .Segment {
    flex-basis: 0;
    min-width: 2px;
  }
  [data-segment="done"] {
    background-color: var(--theme-color-Success-main);
  }
  [data-segment="doing"] {
    background-color: var(--theme-color-Info-main);
  }
  [data-segment="waiting"] {
    background-color: var(--theme-color-Warning-main);
  }
  [data-segment="rest"] {
    background-color: color-mix(in srgb, var(--fg-muted) 55%, transparent);
  }
  .Toggle {
    flex: none;
    min-width: var(--tap-min);
    min-height: calc(var(--tap-min) - 6px);
    padding: 0 4px;
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: var(--font-label-sm);
    white-space: nowrap;
    cursor: pointer;
  }
</style>
