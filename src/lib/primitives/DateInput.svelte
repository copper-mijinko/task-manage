<script>
  import { dueDateUrgency, dueDateUrgencyLabel } from "@lib/utils/date_urgency";
  import { tick } from "svelte";
  import { date_time_format } from "@stores/preferences";
  import { formatDateValue, formatDateValueShort } from "@lib/utils/datetime_shortcuts";

  let editing = $state(false);
  let input = $state();
  async function beginEdit() {
    if (disabled) return;
    editing = true;
    await tick();
    input?.focus();
  }

  /**
   * @typedef {Object} Props
   * @property {boolean} [is_dark]
   * @property {string} [backgroundColor]
   * @property {string} [color]
   * @property {boolean} [disabled]
   * @property {string} [value]
   * @property {string} [id]
   * @property {string} [style]
   * @property {string} [inheritedDate]
   * @property {string} [ariaLabel]
   * @property {number} [tabIndex]
   * @property {boolean} [displayOnly]
   * @property {boolean} [short] - 今年の日付は年を省いて出す（一覧のセル）。ツールチップは年まで。
   * @property {boolean} [showUrgency] - true のときだけ期限としての差し迫り具合を枠線と文字色に出す。
開始日のような「期限ではない日付」は false にする。過ぎた開始日は
進行中ノードのごく普通の状態で、警告色にすると本当の期限切れが埋もれる。
   * @property {any} [status] - 期限の色付けを抑えるためのノードステータス（完了 / 中止なら急かさない）。
   * @property {string} [emptyLabel] - 日付が無いときの表示（一覧は「—」、詳細は「未設定」）。
   * @property {(detail?: any) => void} [onchange]
   */

  /** @type {Props} */
  let {
    is_dark = false,
    backgroundColor = "var(--theme-color-Main-light)",
    color = "var(--theme-color-Sub-main)",
    disabled = false,
    value = "",
    id = "",
    style = "",
    inheritedDate = "",
    ariaLabel = "日付",
    tabIndex = 0,
    displayOnly = false,
    short = false,
    showUrgency = true,
    status = undefined,
    emptyLabel = "—",
    onchange,
  } = $props();

  let displayDate = $derived(value || inheritedDate || "");
  let isInherited = $derived(!value && !!inheritedDate);
  let urgency = $derived(showUrgency ? dueDateUrgency(displayDate, status) : "none");
  let borderColor = $derived(
    urgency === "overdue"
      ? "var(--theme-color-Error-main)"
      : urgency === "today" || urgency === "due-soon"
        ? "var(--theme-color-Warning-main)"
        : "var(--theme-color-Main-dark)"
  );
  // 枠線は視認しやすい原色のまま（UI 要素は 3:1）、文字だけ AA を満たす
  // 濃さの変種にする。同じ色で両方やると 12px の日付が読めない。
  let textColor = $derived(
    urgency === "overdue"
      ? "var(--theme-color-Error-text)"
      : urgency === "today" || urgency === "due-soon"
        ? "var(--theme-color-Warning-text)"
        : color
  );
  let inputTitle = $derived(
    isInherited
      ? `親ノードの期限: ${inheritedDate}`
      : showUrgency
        ? dueDateUrgencyLabel(displayDate, status)
        : undefined
  );
</script>

<div
  class="Container"
  class:Overdue={urgency === "overdue"}
  class:DueSoon={urgency === "today" || urgency === "due-soon"}
  class:DueToday={urgency === "today"}
  style="--dark:{is_dark
    ? 'dark'
    : ''}; --backgroundColor: {backgroundColor}; --borderColor: {borderColor}; --color-datetime: {textColor};"
>
  {#if displayOnly && !editing}
    <button
      class="DateValue"
      tabindex={tabIndex}
      class:Inherited={isInherited}
      class:Empty={!displayDate}
      class:Dash={!displayDate && emptyLabel === "—"}
      {disabled}
      title={inputTitle}
      aria-label={ariaLabel}
      onclick={(event) => {
        event.stopPropagation();
        beginEdit();
      }}
    >
      {(short ? formatDateValueShort : formatDateValue)(displayDate, $date_time_format) ||
        emptyLabel}{#if isInherited}<span aria-label="親から継承"> ↳</span>{/if}
    </button>
  {:else}
    <input
      bind:this={input}
      {style}
      class="Date"
      class:Inherited={isInherited}
      id={id || undefined}
      type="date"
      {disabled}
      value={displayDate}
      title={inputTitle}
      aria-label={ariaLabel}
      {onchange}
      onblur={() => (editing = false)}
      onclick={(e) => {
        e.stopPropagation();
      }}
    />
  {/if}
</div>

<style>
  .DateValue {
    font: inherit;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    width: 100%;
    height: 100%;
    /* 行の高さ (32px) に収まる範囲で当たり判定を 24px 以上にする
       (WCAG 2.2 SC 2.5.8)。セルの実高が 23px / 16px しかなかった。 */
    min-height: var(--tap-min);
    display: inline-flex;
    align-items: center;
    text-align: left;
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--color-datetime);
    cursor: pointer;
    padding: 0 var(--sp1);
  }
  .DateValue:hover {
    background: var(--hover-bg);
  }
  /* 日付が無いとき（「—」「未設定」）は、値がある日付と見分けられるよう薄く出す。
     詳細のステータス・タグの「未設定」と同じ色（決まり H）。 */
  .DateValue.Empty {
    color: var(--fg-muted);
  }
  /* 一覧の「—」は値ではなく空きの印。列がにぎやかにならないよう、さらに薄くする
     （添付数などの空きの「—」と同じ）。 */
  .DateValue.Empty.Dash {
    color: var(--empty-dash);
  }
  .DateValue.Inherited {
    font-style: italic;
  }
  .Container {
    position: relative;
    display: flex;
    align-items: center;
    width: 100%;
    height: 100%;
    gap: 2px;
  }
  .Date {
    height: 100%;
    width: 100%;
    background-color: var(--backgroundColor);
    color: var(--color-datetime);
    border: 1px solid var(--borderColor);
    border-radius: var(--shape-xs);
    color-scheme: var(--dark);
    position: relative;
    display: flex;
    margin: 0;
    padding: 0 var(--sp1);
    box-sizing: border-box;
    font-weight: 500;
    font-size: var(--font-label-md);
    cursor: pointer;
  }
  .Container.Overdue .Date,
  .Container.DueSoon .Date {
    font-weight: 600;
  }
  /* Overdue used to be flagged with a leading ⚠ glyph that reserved 24px of
     padding inside the input. In a tree column that is ~96px wide it pushed
     the date itself out of view, so the urgency badge hid the very value it
     was flagging. The state is now carried by the red border, the bold red
     text, a thicker leading edge (a non-colour cue that survives a
     colour-vision deficiency) and the `期限切れ: …` tooltip.
     当日の期限も同じ太い縁を付ける。色だけだと「あと数日」と区別が付かず、
     今日出さないといけないものが埋もれるため。 */
  .Container.Overdue .Date,
  .Container.DueToday .Date {
    border-left-width: 3px;
  }
  .Date.Inherited {
    opacity: 0.65;
    border-style: dashed;
    font-weight: 400;
  }
  /* Hide the native calendar picker icon — clicking the input opens the picker */
  .Date::-webkit-calendar-picker-indicator {
    background: transparent;
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    cursor: pointer;
    color: transparent;
    opacity: 0;
  }
</style>
