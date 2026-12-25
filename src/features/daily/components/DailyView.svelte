<script>
  import { getContext, onDestroy, onMount, tick } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import { daily_grouping } from "@features/daily/stores/daily";
  import { buildDaily, groupByTop } from "@features/daily/utils/daily";
  import { date_time_format } from "@stores/preferences";
  import { formatDateValue, isoDate } from "@lib/utils/datetime_shortcuts";
  import { statusLabel } from "@lib/utils/status_labels";
  import { showNotice } from "@stores/notice";
  import HelpMark from "@features/help/components/HelpMark.svelte";
  import ActiveFilterBar from "@features/search/components/ActiveFilterBar.svelte";
  import { applied_filter } from "@features/search/stores/body_search";
  import { list_filter_mode } from "@features/search/stores/filter_mode";
  import { filterMatchStates, hasActiveFilter } from "@features/tasks/utils/tree_control";
  import { projectTreeGrid } from "@features/workspace/application/tree_projection";
  import { workspace_graph } from "@features/workspace/stores/graph";
  import { table_selected_id } from "@stores";

  /**
   * 「日ごと」の一覧。一覧のペインで、ツリーの代わりにノードを日付ごとに出す。
   *
   * 上が新しい日付。これから（明日〜1 週間）の予定、今日、これまでの記録（完了した・
   * 入れた）の順。今日の欄より上が今週の予定、下が履歴になる。押すとそのノードを開く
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
  let allDays = $derived(buildDaily($records ?? {}, today, { past, rootId, inboxId }));

  // 絞り込みは一覧・マップ・カラムと同じもの・同じ当たり方（名前で合ったノードの子孫も合う）。
  // 日ごとはワークスペース全体を見るので、全体の木で当たり方を調べる。「隠す」なら合わない
  // ものを出さず、「薄くする」なら薄く出す。
  let filtering = $derived(hasActiveFilter($applied_filter.filter));
  let matchStates = $derived.by(() => {
    if (!filtering || !$workspace_graph) return null;
    const whole = projectTreeGrid($workspace_graph, $workspace_graph.rootId);
    return filterMatchStates(
      whole?.data,
      $applied_filter.filter,
      undefined,
      $applied_filter.bodyHits
    );
  });
  const matches = (id) => !matchStates || matchStates.get(id) === "match";
  let days = $derived(
    matchStates && $list_filter_mode !== "dim"
      ? allDays.map((day) => ({ ...day, entries: day.entries.filter((e) => matches(e.id)) }))
      : allDays
  );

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
    // 合う項目は絞り込んだまま開ける（一覧にも出ている）。一覧で見えないときだけ外す。
    const outcome = await application.navigateToNode(entry.id, { clearFilters: "ifHidden" });
    if (outcome?.error) showNotice(outcome.error);
  }
</script>

{#snippet entryList(dayItem, entries, grouped)}
  <!-- どの項目も同じ形（繰り返し）: 左に状態の点、名前と右端に種類、下に
       状態・場所・期限をいつも同じ順で。 -->
  <ul class="Entries">
    {#each entries as entry (entry.id)}
      <li>
        <button
          type="button"
          class="Entry"
          class:Done={entry.kinds.includes("completed") && dayItem.relation !== "future"}
          class:Current={$table_selected_id === entry.id}
          class:Unmatched={!matches(entry.id)}
          aria-current={$table_selected_id === entry.id ? "true" : undefined}
          data-status={entry.status ?? ""}
          onclick={() => open(entry)}
        >
          {#if entry.kinds.includes("completed")}<span class="Check" aria-hidden="true">✓</span
            >{:else}<span class="Dot" aria-hidden="true"></span>{/if}
          <span class="EntryName">{entry.name}</span>
          <span class="Kinds">
            {#each entry.kinds as kind (kind)}
              <span class="Kind" data-kind={kind}>{kindLabel(kind, entry)}</span>
            {/each}
          </span>
          <span class="EntryMeta">
            {#if entry.status}<span>{statusLabel(entry.status)}</span>{/if}
            {#if pathFor(entry, grouped)}<span class="EntryPath">{pathFor(entry, grouped)}</span
              >{/if}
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
    <HelpMark label="日ごとの見方" section="daily" />
    <!-- まとめ方: そのまま並べる（今日まず何をやるか）か、プロジェクトごと（件数が多い日・振り返り）。 -->
    <div class="Grouping ui-segmented" role="radiogroup" aria-label="まとめ方">
      {#each GROUPINGS as option (option.value)}
        <button
          type="button"
          role="radio"
          aria-checked={$daily_grouping === option.value ? "true" : "false"}
          class="ui-segment"
          onclick={() => daily_grouping.set(option.value)}>{option.label}</button
        >
      {/each}
    </div>
    <!-- 一覧へは、「一覧の出し方」の「一覧」で戻る（同じことをするボタンを 2 つ置かない）。 -->
  </div>
  <ActiveFilterBar />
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
            {filtering
              ? "絞り込みに合うものはありません"
              : "今日やるものはありません。行のメニューの「今日に入れる」で足せます"}
          </p>
        {/if}
        {#if $daily_grouping === "project"}
          {#each groupByTop(dayItem.entries, $records ?? {}) as group (group.id)}
            <div class="Group" role="group" aria-label={group.name}>
              <h4 class="GroupHeading">
                <span>{group.name}</span><span class="GroupCount">{group.entries.length} 件</span>
              </h4>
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
  .MoreButton {
    display: block;
    margin: var(--sp4) auto 0;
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
  .MoreButton:hover,
  .Entry:hover {
    background-color: var(--hover-bg);
  }
  .MoreButton:focus-visible,
  .Entry:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .Grouping {
    margin-left: auto;
  }
  .Days {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 0 var(--sp2) var(--sp4);
  }

  /* 間隔は 3 段（近接）: 項目どうしは詰め、プロジェクトのまとまりの間は少し、
     日と日の間はいちばん広く空けて細い線で区切る。以前はどれも同じくらいの間隔で、
     どこまでが一つの日なのか読み取れなかった。 */
  .Day {
    --day-bg: var(--canvas-default);
    padding-bottom: var(--sp3);
    background-color: var(--day-bg);
  }
  .Day + .Day {
    margin-top: var(--sp3);
    border-top: 1px solid var(--border-muted);
  }
  /* 今日の欄は、見出しを強調の色にし、面をごく薄く塗る（予定と記録の境目）。
     枠で囲むと、上下の日の区切り線と二重になって見えた。 */
  .Day.Today {
    --day-bg: color-mix(in srgb, var(--accent-subtle) 45%, var(--canvas-default));
    border-top-color: color-mix(in srgb, var(--accent-fg) 45%, transparent);
  }
  .Day.Today + .Day {
    border-top-color: color-mix(in srgb, var(--accent-fg) 45%, transparent);
  }
  /* 日の見出しは、スクロールしても上に残す（いまどの日を見ているかが分かる）。 */
  .DayHeading {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: baseline;
    gap: var(--sp2);
    margin: 0;
    padding: var(--sp3) var(--sp2) var(--sp1);
    background-color: var(--day-bg);
    font-size: var(--font-body-md);
    font-weight: 600;
  }
  .Day.Today .DayHeading {
    color: var(--accent-fg);
  }
  .DayRelation {
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-weight: normal;
  }
  .Empty {
    margin: 0;
    padding: var(--sp1) var(--sp2) 0;
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .Group {
    --entry-mark: 0.75rem;
    margin-top: var(--sp2);
  }
  /* プロジェクトの名前は、項目の名前の位置（点の右）にそろえ、件数を添える。 */
  .GroupHeading {
    display: flex;
    align-items: baseline;
    gap: var(--sp1);
    margin: 0 0 2px;
    padding: 0 var(--sp2) 0 calc(var(--sp2) + var(--entry-mark) + var(--sp2));
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-weight: 600;
  }
  .GroupCount {
    font-weight: normal;
  }
  .Entries {
    --entry-mark: 0.75rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* 期限切れが何百件もある日でも、見えていない項目の配置の計算は飛ばす（開いたときの
     「今日」への移動が、全項目の配置を待たない）。大きさは 1 行ぶんの見込みで取っておく。 */
  .Entries > li {
    content-visibility: auto;
    contain-intrinsic-size: auto 42px;
  }
  /* 項目: [印] [名前 ……… 種類] / [空き] [状態・場所・期限]。 */
  .Entry {
    display: grid;
    grid-template-columns: var(--entry-mark) minmax(0, 1fr) auto;
    gap: 1px var(--sp2);
    align-items: baseline;
    width: 100%;
    padding: 0.3125rem var(--sp2);
    border: none;
    border-radius: var(--shape-sm);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .Dot,
  .Check {
    grid-column: 1;
    justify-self: center;
  }
  /* 状態の点は一覧・マップと同じ色（色だけに頼らず、下の行に状態の名前も出す）。 */
  .Dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background-color: var(--border-default);
    transform: translateY(-1px);
  }
  .Entry[data-status="Open"] .Dot {
    border: 1.5px solid var(--theme-color-Primary-main);
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 30%, transparent);
  }
  .Entry[data-status="In Progress"] .Dot {
    background-color: var(--theme-color-Info-main);
  }
  .Entry[data-status="Pending"] .Dot {
    background-color: var(--theme-color-Warning-main);
  }
  .Entry[data-status="Canceled"] .Dot {
    background-color: var(--theme-color-Sub-main);
  }
  .EntryName {
    grid-column: 2;
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: var(--font-body-md);
  }
  /* 詳細に出しているもの（一覧・マップ・カラムの選択と同じ）。 */
  .Entry.Current {
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 16%, transparent);
  }
  /* 「薄くする」で絞っているときの、合わないもの（一覧と同じ薄さ）。 */
  .Entry.Unmatched > * {
    opacity: 0.35;
  }
  .Entry.Done .EntryName {
    color: var(--fg-muted);
  }
  .Check {
    color: var(--theme-color-Success-main, var(--fg-muted));
    font-size: var(--font-label-sm);
    font-weight: 600;
  }
  /* 種類は右端にそろえる（どの項目でも同じ列に並ぶ）。 */
  .Kinds {
    grid-column: 3;
    display: flex;
    gap: var(--sp2);
    justify-content: flex-end;
  }
  /* 種類と時刻（「入れた 20:11」など）は押せないので、枠も塗りも付けない。色の文字だけ
     （枠付きだとボタンに見えた）。色は文字に載せる *-text（コントラストはテストで固定）。 */
  .Kind {
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    white-space: nowrap;
  }
  .Kind[data-kind="overdue"] {
    color: var(--theme-color-Error-text);
  }
  .Kind[data-kind="today"] {
    color: var(--theme-color-Primary-text);
  }
  .EntryMeta {
    grid-column: 2 / 4;
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--sp3);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
  .EntryMeta:empty {
    display: none;
  }
  .EntryPath {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
