<script>
  import { getContext, onDestroy, tick } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import { buildOverview } from "@features/overview/utils/overview";
  import { isoDate } from "@lib/utils/datetime_shortcuts";
  import { statusLabel } from "@lib/utils/status_labels";
  import { showNotice } from "@stores/notice";
  import { table_selected_id } from "@stores";

  /**
   * 俯瞰マップ（マインドマップ風）。いまの範囲を中央の根に置き、1 段目の枝を左右に
   * 振り分けて広げる。枝は曲線でつなぎ、1 段目ごとの色を子孫が受け継ぐ（どの枝の話かが
   * 一目で分かる）。ノードは枠ではなく、枝の色の線の上の文字。既定は根の 1 段だけを開き、
   * 畳んだ枝には子の数と子孫の状態の内訳（細い帯）を出す。押すとそのノードを開く。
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

  /** 枝の色（1 段目ごと。子孫は受け継ぐ）。ダーク・ライトのどちらでも線として見える色。 */
  const PALETTE = [
    "#4f9cf9",
    "#f59e0b",
    "#22c55e",
    "#a855f7",
    "#ef4444",
    "#14b8a6",
    "#ec4899",
    "#84cc16",
  ];

  /** 見えているノードの数（左右の釣り合いを取るため）。 */
  const visibleCount = (node) =>
    1 + node.children.reduce((sum, child) => sum + visibleCount(child), 0);
  /**
   * 1 段目を左右に振り分ける。並びはそのままに、見えている数が釣り合うように前から順に
   * 右・左へ置く（同じなら右）。
   */
  let sides = $derived.by(() => {
    const right = [];
    const left = [];
    let rightWeight = 0;
    let leftWeight = 0;
    (tree?.children ?? []).forEach((child, index) => {
      const item = { node: child, color: PALETTE[index % PALETTE.length], key: `${index}` };
      const weight = visibleCount(child);
      if (rightWeight <= leftWeight) {
        right.push(item);
        rightWeight += weight;
      } else {
        left.push(item);
        leftWeight += weight;
      }
    });
    return { right, left };
  });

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

  // ── 枝の曲線（並べたあとの位置から描く） ──────────────────────────────
  let stage = $state();
  let links = $state([]);
  let size = $state({ width: 0, height: 0 });
  function measure() {
    if (!stage) return;
    const base = stage.getBoundingClientRect();
    const box = (element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left - base.left,
        right: rect.right - base.left,
        top: rect.top - base.top,
        bottom: rect.bottom - base.top,
      };
    };
    const next = [];
    for (const element of stage.querySelectorAll("[data-parent-key]")) {
      const parent = stage.querySelector(`[data-key="${element.dataset.parentKey}"]`);
      if (!parent) continue;
      const a = box(parent);
      const b = box(element);
      const leftSide = element.dataset.side === "left";
      const fromRoot = parent.dataset.key === "root";
      // 根は真ん中から、ほかは線（下の縁）から出す。
      const sy = fromRoot ? (a.top + a.bottom) / 2 : a.bottom - 1;
      const sx = leftSide ? a.left : a.right;
      const ex = leftSide ? b.right : b.left;
      const ey = b.bottom - 1;
      const mid = (sx + ex) / 2;
      next.push({
        d: `M${sx},${sy} C${mid},${sy} ${mid},${ey} ${ex},${ey}`,
        color: element.dataset.color,
        width: fromRoot ? 3 : 1.75,
        key: element.dataset.key,
      });
    }
    links = next;
    size = { width: stage.scrollWidth, height: stage.scrollHeight };
  }
  // 木が変わったら（開閉・名前・状態）、並べ終わってから描き直す。
  $effect(() => {
    void tree;
    void sides;
    tick().then(measure);
  });
  // 範囲が変わったら、根（真ん中）が見える位置へ。
  let canvas = $state();
  let centeredFor;
  $effect(() => {
    const id = rootId;
    if (!canvas || !id || centeredFor === id) return;
    centeredFor = id;
    tick().then(() => {
      const root = canvas?.querySelector('[data-key="root"]');
      if (!root) return;
      const a = canvas.getBoundingClientRect();
      const b = root.getBoundingClientRect();
      canvas.scrollLeft += b.left + b.width / 2 - (a.left + a.width / 2);
      canvas.scrollTop += b.top + b.height / 2 - (a.top + a.height / 2);
    });
  });
  let observer;
  $effect(() => {
    if (!stage || typeof ResizeObserver !== "function") return;
    observer = new ResizeObserver(() => measure());
    observer.observe(stage);
    return () => observer?.disconnect();
  });
  onDestroy(() => observer?.disconnect());
</script>

{#snippet label(node, color, depth, key, parentKey, side)}
  <div
    class="Node"
    class:Top={depth === 1}
    class:Selected={$table_selected_id === node.id}
    class:Repeat={node.repeat}
    style:--branch={color}
    data-status={node.status ?? ""}
    data-key={key}
    data-parent-key={parentKey}
    data-side={side}
    data-color={color}
  >
    <button
      type="button"
      class="NodeName"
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
    {#if node.descendantCount > 0 && !node.cycle && !node.expanded}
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
    {#if node.childCount && !node.repeat && !node.cycle}
      <button
        type="button"
        class="Toggle"
        aria-expanded={node.expanded ? "true" : "false"}
        aria-label={`${node.name}の子 ${node.childCount} 件を${node.expanded ? "畳む" : "開く"}`}
        onclick={() => toggle(node.id)}>{node.expanded ? "−" : `+${node.childCount}`}</button
      >
    {/if}
  </div>
{/snippet}

{#snippet branch(node, color, depth, key, parentKey, side)}
  <li
    class="Branch"
    class:LeftBranch={side === "left"}
    role="treeitem"
    aria-selected={$table_selected_id === node.id}
    aria-expanded={node.childCount ? node.expanded : undefined}
  >
    {@render label(node, color, depth, key, parentKey, side)}
    {#if node.expanded && node.children.length}
      <ul class="Kids" role="group">
        {#each node.children as child, index (child.id + ":" + index)}
          {@render branch(child, color, depth + 1, `${key}/${index}`, key, side)}
        {/each}
      </ul>
    {/if}
  </li>
{/snippet}

<section class="OverviewMap" aria-label="マップ">
  <div class="MapBar">
    <span class="MapHint">中央がいまの範囲。枝の色は 1 段目ごと、帯は子孫の状態の内訳</span>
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
  <div class="MapCanvas" bind:this={canvas}>
    {#if tree}
      <div class="Stage" bind:this={stage} role="tree" aria-label="俯瞰マップ">
        <svg
          class="Links"
          width={size.width}
          height={size.height}
          viewBox={`0 0 ${size.width} ${size.height}`}
          aria-hidden="true"
        >
          {#each links as link (link.key)}
            <path d={link.d} stroke={link.color} stroke-width={link.width} />
          {/each}
        </svg>
        <ul class="Side SideLeft" role="group" id="overview-left">
          {#each sides.left as item (item.key)}
            {@render branch(item.node, item.color, 1, item.key, "root", "left")}
          {/each}
        </ul>
        <div
          class="RootItem"
          role="treeitem"
          aria-selected={$table_selected_id === tree.id}
          aria-expanded="true"
          aria-owns="overview-left overview-right"
        >
          <div
            class="Node RootNode"
            class:Selected={$table_selected_id === tree.id}
            data-key="root"
          >
            <button type="button" class="NodeName" title={tree.name} onclick={() => open(tree.id)}>
              <span class="NameText">{tree.name}</span>
            </button>
            {#if tree.descendantCount > 0}
              <span
                class="Breakdown"
                role="img"
                aria-label={`子孫 ${tree.descendantCount} 件の状態：${breakdownText(tree.breakdown)}`}
                title={`子孫 ${tree.descendantCount} 件：${breakdownText(tree.breakdown)}`}
              >
                {#each SEGMENTS as segment (segment.key)}
                  {#if tree.breakdown[segment.key]}
                    <span
                      class="Segment"
                      data-segment={segment.key}
                      style:flex-grow={tree.breakdown[segment.key] / total(tree.breakdown)}
                    ></span>
                  {/if}
                {/each}
              </span>
            {/if}
          </div>
        </div>
        <ul class="Side SideRight" role="group" id="overview-right">
          {#each sides.right as item (item.key)}
            {@render branch(item.node, item.color, 1, item.key, "root", "right")}
          {/each}
        </ul>
      </div>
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
  .NodeName:hover,
  .Toggle:hover {
    background-color: var(--hover-bg);
  }
  .BarButton:focus-visible,
  .NodeName:focus-visible,
  .Toggle:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
  .MapCanvas {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: var(--sp3);
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* 中央に根、左右に 1 段目。広いときは中央に寄せる。 */
  .Stage {
    position: relative;
    display: flex;
    align-items: center;
    width: max-content;
    min-width: 100%;
    min-height: 100%;
    justify-content: center;
    gap: 36px;
  }
  .Links {
    position: absolute;
    top: 0;
    left: 0;
    overflow: visible;
    pointer-events: none;
  }
  .Links path {
    fill: none;
    stroke-linecap: round;
    opacity: 0.85;
  }
  .Side {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .SideLeft {
    align-items: flex-end;
  }
  .SideRight {
    align-items: flex-start;
  }
  .Branch {
    display: flex;
    align-items: center;
    padding: 3px 0;
  }
  .LeftBranch {
    flex-direction: row-reverse;
  }
  .Kids {
    display: flex;
    flex-direction: column;
    margin-left: 32px;
  }
  .LeftBranch > .Kids {
    align-items: flex-end;
    margin-right: 32px;
    margin-left: 0;
  }
  /* ノード: 枠ではなく、枝の色の線（下の縁）の上の文字。 */
  .Node {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    max-width: 13rem;
    padding: 0 2px;
    border-bottom: 2px solid var(--branch, var(--border-default));
    border-radius: var(--shape-xs) var(--shape-xs) 0 0;
  }
  .Node.Top {
    border-bottom-width: 3px;
    font-weight: 600;
  }
  .Node.Repeat {
    border-bottom-style: dashed;
  }
  .Node.Selected {
    background-color: color-mix(
      in srgb,
      var(--branch, var(--theme-color-Primary-main)) 22%,
      transparent
    );
  }
  .RootNode {
    padding: 6px 14px;
    border: 2px solid var(--border-default);
    border-radius: 999px;
    background-color: var(--canvas-subtle);
    font-weight: 700;
    flex-direction: column;
    gap: 4px;
  }
  .RootNode.Selected {
    border-color: var(--theme-color-Primary-main);
  }
  .NodeName {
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
  .RootNode .NodeName {
    font-size: var(--font-body-md);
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
  .Node[data-status="Open"] .StatusDot {
    background-color: var(--theme-color-Primary-main);
  }
  .Node[data-status="In Progress"] .StatusDot {
    background-color: var(--theme-color-Info-main);
  }
  .Node[data-status="Pending"] .StatusDot {
    background-color: var(--theme-color-Warning-main);
  }
  .Node[data-status="Completed"] .StatusDot,
  .Node[data-status="Canceled"] .StatusDot {
    background-color: var(--theme-color-Success-main);
  }
  .Badge {
    flex: none;
    padding: 0 4px;
    border-radius: 999px;
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-weight: 400;
    line-height: 1.4;
    white-space: nowrap;
  }
  .Badge.Warn {
    background-color: color-mix(in srgb, var(--theme-color-Warning-main) 18%, transparent);
    color: var(--theme-color-Warning-main);
  }
  /* 子孫の状態の内訳（畳んだ枝と根）。 */
  .Breakdown {
    display: flex;
    flex: none;
    width: 2.5rem;
    height: 4px;
    overflow: hidden;
    border-radius: 2px;
    background-color: var(--border-muted);
  }
  .RootNode .Breakdown {
    width: 100%;
    min-width: 3rem;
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
    border: 1px solid color-mix(in srgb, var(--branch, var(--border-default)) 60%, transparent);
    border-radius: 999px;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: var(--font-label-sm);
    font-weight: 400;
    white-space: nowrap;
    cursor: pointer;
  }
</style>
