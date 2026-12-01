<script>
  import { getContext, onDestroy, onMount, tick } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import { closeDailyView, daily_grouping } from "@features/daily/stores/daily";
  import { buildDaily, groupByTop } from "@features/daily/utils/daily";
  import { date_time_format } from "@stores/preferences";
  import { formatDateValue, isoDate } from "@lib/utils/datetime_shortcuts";
  import { statusLabel } from "@lib/utils/status_labels";
  import { showNotice } from "@stores/notice";
  import HelpMark from "@lib/primitives/HelpMark.svelte";

  /**
   * 「日ごと」の一覧。一覧のペインで、ツリーの代わりにノードを日付ごとに出す。
   *
   * 上が新しい日付。これから（明日〜1 週間）の予定、今日、これまでの記録（完了した・
   * 入れた）の順。今日の線より上が今週の予定、下が履歴になる。押すとそのノードを開く
   * （一覧はこのまま。今日のものを順に片付けられる）。
   */
  const application = getContext(TREEGRID_APPLICATION);
  const records = application.records;

  const PAST_STEP = 7;
  let past = $state(PAST_STEP);
  let today = $state(isoDate(new Date()));
  let section = $state();
  // 日付が変わったら（開いたまま夜をまたいだら）今日を進める。
  const timer = setInterval(() => {
    const now = isoDate(new Date());
    if (now !== today) today = now;
  }, 60_000);
  onDestroy(() => clearInterval(timer));
  onMount(() => {
    // 開いたら「今日」が見える位置に。
    tick().then(() =>
      section?.querySelector('[data-relation="today"]')?.scrollIntoView?.({ block: "start" })
    );
  });

  let rootId = $derived(Object.values($records ?? {}).find((r) => !r.parents?.length)?.id);
  let inboxId = $derived(Object.keys($records ?? {}).find((id) => application.isInbox(id)));
  let days = $derived(buildDaily($records ?? {}, today, { past, rootId, inboxId }));

  const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
  function dayLabel(date) {
    const [y, m, d] = date.split("-").map(Number);
    return `${formatDateValue(date, $date_time_format)}（${WEEKDAYS[new Date(y, m - 1, d).getDay()]}）`;
  }
  const RELATION = { future: "予定", today: "今日", past: "記録" };
  const KIND = {
    overdue: "期限切れ",
    today: "今日",
    due: "期限",
    start: "開始",
    completed: "完了",
    created: "入れた",
  };

  /** 記録（完了・入れた）には時刻を添える。 */
  const kindLabel = (kind, entry) =>
    (kind === "completed" || kind === "created") && entry.time
      ? `${KIND[kind]} ${entry.time}`
      : KIND[kind];

  daily_grouping.load();
  /** @type {{ value: import("@features/daily/stores/daily").DailyGrouping, label: string }[]} */
  const GROUPINGS = [
    { value: "none", label: "並べる" },
    { value: "project", label: "プロジェクトごと" },
  ];
  /** プロジェクトごとにまとめたときは、所属の先頭（そのプロジェクト）を省く。 */
  function pathFor(entry, grouped) {
    if (!grouped) return entry.path;
    return entry.path.split(" › ").slice(1).join(" › ");
  }

  async function open(entry) {
    const outcome = await application.navigateToNode(entry.id, { clearFilters: true });
    if (outcome?.error) showNotice(outcome.error);
  }
</script>

{#snippet entryList(dayItem, entries, grouped)}
  <ul class="Entries">
    {#each entries as entry (entry.id)}
      <li>
        <button
          type="button"
          class="Entry"
          class:Done={entry.kinds.includes("completed") && dayItem.relation !== "future"}
          onclick={() => open(entry)}
        >
          <span class="EntryMain">
            {#if entry.kinds.includes("completed")}<span class="Check" aria-hidden="true">✓</span
              >{/if}
            <span class="EntryName">{entry.name}</span>
            {#each entry.kinds as kind (kind)}
              <span class="Kind" data-kind={kind}>{kindLabel(kind, entry)}</span>
            {/each}
          </span>
          <span class="EntryMeta">
            {#if pathFor(entry, grouped)}<span>{pathFor(entry, grouped)}</span>{/if}
            {#if entry.status}<span>{statusLabel(entry.status)}</span>{/if}
            {#if entry.kinds.includes("overdue") && entry.dueDate}<span
                >期限 {formatDateValue(entry.dueDate, $date_time_format)}</span
              >{/if}
          </span>
        </button>
      </li>
    {/each}
  </ul>
{/snippet}

<section class="DailyView" aria-label="日ごと" bind:this={section}>
  <div class="DailyBar">
    <strong class="DailyTitle">日ごと</strong>
    <HelpMark label="日ごとの見方">
      <ul>
        <li>
          上がこれから（明日〜1 週間）の予定、<b>今日</b
          >の線より下がこれまでの記録（完了した・入れた）
        </li>
        <li>押すとそのノードを開く（一覧はこのまま。今日のものを順に片付けられる）</li>
        <li><b>まとめ方</b>: そのまま並べるか、プロジェクトごとにまとめるか</li>
        <li>今日やるものは、行のメニューの「今日に入れる」で選ぶ</li>
      </ul>
    </HelpMark>
    <!-- まとめ方: そのまま並べる（今日まず何をやるか）か、プロジェクトごと（件数が多い日・振り返り）。 -->
    <div class="Grouping" role="radiogroup" aria-label="まとめ方">
      {#each GROUPINGS as option (option.value)}
        <button
          type="button"
          role="radio"
          aria-checked={$daily_grouping === option.value ? "true" : "false"}
          class="GroupingOption"
          onclick={() => daily_grouping.set(option.value)}>{option.label}</button
        >
      {/each}
    </div>
    <button type="button" class="CloseButton" onclick={closeDailyView}>一覧に戻る</button>
  </div>
  <div class="Days">
    {#each days as dayItem (dayItem.date)}
      <section
        class="Day"
        class:Today={dayItem.relation === "today"}
        data-relation={dayItem.relation}
        aria-label={`${dayLabel(dayItem.date)} ${RELATION[dayItem.relation]}`}
      >
        <h3 class="DayHeading">
          <span>{dayLabel(dayItem.date)}</span>
          <span class="DayRelation">{RELATION[dayItem.relation]}</span>
        </h3>
        {#if dayItem.entries.length === 0}
          <p class="Empty">
            今日やるものはまだありません（行のメニューの「今日に入れる」で選べます）
          </p>
        {/if}
        {#if $daily_grouping === "project"}
          {#each groupByTop(dayItem.entries, $records ?? {}) as group (group.id)}
            <div class="Group" role="group" aria-label={group.name}>
              <h4 class="GroupHeading">{group.name}</h4>
              {@render entryList(dayItem, group.entries, true)}
            </div>
          {/each}
        {:else}
          {@render entryList(dayItem, dayItem.entries, false)}
        {/if}
      </section>
    {/each}
    <button type="button" class="MoreButton" onclick={() => (past += PAST_STEP)}
      >さらに前の {PAST_STEP} 日</button
    >
  </div>
</section>

<style>
  .DailyView {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
  }
  .DailyBar {
    display: flex;
    align-items: center;
    gap: var(--sp3);
    padding: var(--sp2) var(--sp3);
    border-bottom: 1px solid var(--border-muted);
  }
  .DailyTitle {
    font-size: var(--font-body-md);
  }
  .CloseButton,
  .MoreButton {
    flex: 0 0 auto;
    min-height: var(--tap-min);
    padding: 0 var(--sp3);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
    background-color: transparent;
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-label-md);
    cursor: pointer;
  }
  .CloseButton:hover,
  .MoreButton:hover,
  .Entry:hover {
    background-color: var(--hover-bg);
  }
  .CloseButton:focus-visible,
  .MoreButton:focus-visible,
  .Entry:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .Grouping {
    display: inline-flex;
    flex: 0 0 auto;
    margin-left: auto;
    padding: 2px;
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
  }
  .GroupingOption {
    min-height: calc(var(--tap-min) - 6px);
    padding: 0 var(--sp2);
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: var(--font-label-sm);
    white-space: nowrap;
    cursor: pointer;
  }
  .GroupingOption[aria-checked="true"] {
    background-color: var(--hover-bg);
    color: var(--fg-default);
    font-weight: 600;
  }
  .GroupingOption:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .Group + .Group {
    margin-top: var(--sp1);
  }
  .GroupHeading {
    margin: 0;
    padding: var(--sp1) var(--sp2) 0;
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-weight: 600;
  }
  .Days {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 0 var(--sp2) var(--sp3);
  }
  .Day {
    padding-top: var(--sp2);
  }
  .Day.Today {
    margin: var(--sp2) 0;
    border-top: 2px solid var(--theme-color-Primary-main);
    border-bottom: 2px solid var(--theme-color-Primary-main);
  }
  .DayHeading {
    display: flex;
    align-items: baseline;
    gap: var(--sp2);
    margin: 0;
    padding: var(--sp1) var(--sp2);
    font-size: var(--font-label-md);
  }
  .Day.Today .DayHeading {
    color: var(--theme-color-Primary-main);
  }
  .DayRelation {
    color: var(--fg-muted);
    font-weight: normal;
  }
  .Empty {
    margin: 0;
    padding: var(--sp1) var(--sp2) var(--sp2);
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .Entries {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .Entry {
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
  .EntryMain {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp2);
  }
  .EntryName {
    font-size: var(--font-body-md);
  }
  .Entry.Done .EntryName {
    color: var(--fg-muted);
  }
  .Check {
    color: var(--theme-color-Success-main, var(--fg-muted));
    font-weight: 600;
  }
  .Kind {
    padding: 0 6px;
    border: 1px solid var(--border-muted);
    border-radius: 999px;
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    white-space: nowrap;
  }
  .Kind[data-kind="overdue"] {
    border-color: var(--theme-color-Error-main, var(--border-default));
    color: var(--theme-color-Error-main, var(--fg-default));
  }
  .Kind[data-kind="today"] {
    border-color: var(--theme-color-Primary-main);
    color: var(--theme-color-Primary-main);
  }
  .EntryMeta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp3);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
  .MoreButton {
    display: block;
    margin: var(--sp3) auto 0;
  }
</style>
