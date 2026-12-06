<script>
  import { viewportPopover } from "@lib/actions/viewport_popover";
  import { onDestroy, tick } from "svelte";
  import {
    NO_STATUS,
    statusChoices,
    statusLabel,
    statusOptionLabel,
  } from "@lib/utils/status_labels";

  /**
   * @typedef {Object} Props
   * @property {string} [status]
   * @property {string} [style]
   * @property {boolean} [disabled]
   * @property {number} [tabIndex]
   * @property {string} [ariaLabel]
   * @property {string} [emptyLabel] - ステータスなしのときの表示（一覧は「—」、詳細は「未設定」）。
   * @property {(detail?: any) => void} [onchange]
   */

  /** @type {Props} */
  let {
    status = "",
    style = "",
    disabled = false,
    tabIndex = 0,
    ariaLabel = "ステータス",
    emptyLabel = "—",
    onchange,
  } = $props();

  // 「無し」は既定値ではなく状態のひとつ。メモから育ったノードは進み具合を
  // 持たないので、そこに「未着手」を出すと未完了ノードの山に埋もれる。
  // 選ぶだけで追跡が始まるよう、専用の操作は作らずここに並べる。
  let STATUSES = $derived(statusChoices(status));

  const color_map = {
    [NO_STATUS]: "transparent",
    Undefined: "var(--fg-muted)",
    Open: "var(--theme-color-Primary-main)",
    "In Progress": "var(--theme-color-Info-main)",
    Pending: "var(--theme-color-Warning-main)",
    Completed: "var(--theme-color-Success-main)",
    Canceled: "var(--theme-color-Sub-main)",
  };

  let open = $state(false);
  let containerEl = $state();
  let popupEl = $state();
  let popupStyle = $state("");

  async function toggle(event) {
    event.stopPropagation();
    if (disabled) return;
    if (open) {
      open = false;
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    popupStyle = `top: ${rect.bottom + 2}px; left: ${rect.left}px; min-width: ${rect.width}px;`;
    open = true;
    await tick();
    popupEl?.focus();
  }

  function select(value) {
    open = false;
    // 選択肢は body 直下に出しているので、閉じるとフォーカスの行き場が無くなる。
    // メニューボタンの作法どおり、開いたボタンへ戻す。
    containerEl?.querySelector("button")?.focus({ preventScroll: true });
    if (value === status) return;
    // Dispatch a change event whose target.value matches the legacy <select> API.
    onchange?.({ target: { value }, value });
  }

  function handleWindowClick(e) {
    if (!open) return;
    if (containerEl && !containerEl.contains(e.target) && popupEl && !popupEl.contains(e.target)) {
      open = false;
    }
  }

  function handleKey(e) {
    if (!open) return;
    if (e.key === "Escape") {
      open = false;
      e.stopPropagation();
    }
  }

  function portal(node) {
    document.body.appendChild(node);
    return {
      destroy() {
        if (node.parentNode) node.parentNode.removeChild(node);
      },
    };
  }

  onDestroy(() => {
    open = false;
  });
</script>

<svelte:window onclick={handleWindowClick} onkeydown={handleKey} />

<span class="s-chip" data-status={status} {style} bind:this={containerEl}>
  <button
    type="button"
    class="s-button"
    tabindex={tabIndex}
    class:s-disabled={disabled}
    style="--status-color: {color_map[status]};"
    aria-label={ariaLabel}
    aria-haspopup="listbox"
    aria-expanded={open}
    {disabled}
    data-current-status={status}
    title={statusOptionLabel(status)}
    onclick={toggle}
  >
    <span class="s-dot" style="--dot-color: {color_map[status]};"></span>
    <!-- 未設定は「ステータスなし」の 7 文字を全行に並べると、列の中でいちばん
         目立つ文字列になってしまう。日付や件数と同じくダッシュにして、
         正式な呼び名は title と選択肢の側に残す。 -->
    <span class="s-label" class:Dash={!status && emptyLabel === "—"}
      >{status ? statusLabel(status) : emptyLabel}</span
    >
    <svg class="s-caret" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M3 4.5L6 7.5L9 4.5"
        stroke="currentColor"
        stroke-width="1.5"
        fill="none"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </button>
</span>

{#if open}
  <ul
    bind:this={popupEl}
    class="s-popup"
    role="listbox"
    tabindex="-1"
    style={popupStyle}
    use:portal
    use:viewportPopover={() => containerEl.getBoundingClientRect()}
  >
    {#each STATUSES as opt}
      <li class="s-option-shell">
        <button
          type="button"
          role="option"
          aria-selected={opt === status}
          class="s-option"
          class:selected={opt === status}
          onclick={() => select(opt)}
        >
          <span class="s-dot s-dot-static" style="--dot-color: {color_map[opt]};" data-status={opt}
          ></span>
          <span class="s-option-label">{statusOptionLabel(opt)}</span>
          {#if opt === status}
            <svg class="s-check" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M3 8.5L6.5 12L13 5"
                stroke="currentColor"
                stroke-width="2"
                fill="none"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          {/if}
        </button>
      </li>
    {/each}
  </ul>
{/if}

<style>
  .s-chip {
    display: inline-flex;
    align-items: center;
    height: 100%;
    width: 100%;
    box-sizing: border-box;
    overflow: hidden;
  }
  .s-button {
    display: inline-flex;
    align-items: center;
    gap: var(--sp1);
    flex: 1 1 auto;
    width: 100%;
    height: 100%;
    /* 行の高さ (32px) に収まる範囲で当たり判定を 24px 以上にする
       (WCAG 2.2 SC 2.5.8)。セルの実高が 23px / 16px しかなかった。 */
    min-height: var(--tap-min);
    padding: 0 var(--sp1);
    background: transparent;
    border: none;
    /* 状態の色はドットが持ち、ラベルは本文色にする。
       アクセント色（例: Warning #ed6c02）は 8px のドットとしては十分でも
       12px の文字としては薄く、ライトテーマの行背景に対して 2.96:1 まで
       落ちて WCAG AA (4.5:1) を満たせなかった。ステータスは全行に出る、
       アプリ中でいちばん反復の多い文字なので影響が大きい。
       ドロップダウンの選択肢（.s-option）は元々この形なので、見た目も
       そちらに揃う。色分けはドットで残り、Open は中抜き、Canceled は
       打ち消し線と、色以外の手掛かりも保つ。 */
    /* 詳細の欄では、ほかの値と同じ大きさ・色にする（--status-font-size・--status-text-color）。 */
    color: var(--status-text-color, var(--theme-color-Sub-main));
    font-size: var(--status-font-size, var(--font-label-md));
    font-weight: 500;
    cursor: pointer;
    min-width: 0;
    text-align: left;
  }
  .s-button:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
    border-radius: var(--shape-xs);
  }
  .s-dot {
    width: var(--sp2);
    height: var(--sp2);
    border-radius: 50%;
    background: var(--dot-color);
    flex-shrink: 0;
    box-sizing: border-box;
  }
  /* ステータス無しは「淡いダッシュ」にして、件数バッジの 0 件表示と流儀を
     揃える。丸を出すと色の無い状態がひとつ増えたようにしか見えない。 */
  .s-chip[data-status=""] .s-dot {
    display: none;
  }
  /* ドロップダウン内では場所だけ残す。display:none にすると「ステータスなし」
     の行だけ文字の開始位置が左へずれ、いま選んでいる項目が他と揃わなかった。
     行のチップ側（上の規則）はダッシュ表示なので消したままでよい。 */
  .s-dot-static[data-status=""] {
    visibility: hidden;
  }
  /* 未設定は、設定済みのステータスとは性質が違うので薄く出す。詳細の日付・タグの
     「未設定」と同じ色（決まり H）。 */
  .s-chip[data-status=""] .s-label {
    color: var(--fg-muted);
  }
  /* 一覧の「—」は空きの印なので、さらに薄くする（日付・添付数の「—」と同じ）。 */
  .s-chip[data-status=""] .s-label.Dash {
    color: var(--empty-dash);
  }
  .s-chip[data-status="Open"] .s-dot {
    background: color-mix(in srgb, var(--dot-color) 30%, transparent);
    border: 1.5px solid var(--dot-color);
  }
  .s-chip[data-status="Canceled"] .s-label {
    text-decoration: line-through;
  }
  /* 終わったノードは一段落とす。急ぐものだけが目に入るようにする方針は
     期限日の色付けと揃える。 */
  .s-chip[data-status="Canceled"] .s-label,
  .s-chip[data-status="Completed"] .s-label {
    opacity: 0.75;
  }
  .s-label {
    /* 一覧ではセルいっぱいに伸ばして ⌄ を右端へ。詳細では値のすぐ後ろに置く
       （--status-label-flex: 0 1 auto）。 */
    flex: var(--status-label-flex, 1 1 auto);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .s-caret {
    width: 0.5625rem;
    height: 0.5625rem;
    flex-shrink: 0;
    /* 行にずらりと並ぶドロップダウン記号は、状態そのものより目立ってしまう。
       ツリー行の中では hover / focus のときだけ出す（詳細ペインなど
       .TableRow の外では今までどおり常時表示）。 */
    opacity: 0.7;
    transition: opacity 0.12s ease;
  }
  :global(.TableRow) .s-caret {
    opacity: 0;
  }
  :global(.TableRow:hover) .s-caret,
  :global(.TableRow:focus-within) .s-caret,
  :global(.TableRow.Selected) .s-caret {
    opacity: 0.7;
  }
  .s-popup {
    position: fixed;
    z-index: 99999999;
    margin: 0;
    padding: var(--sp1) 0;
    list-style: none;
    border-radius: var(--shape-sm);
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 22%, transparent);
    background-color: var(--theme-color-Main-main);
    box-shadow: var(--elevation-3);
    color: var(--theme-color-Sub-main);
    min-width: 6rem;
    animation: s-pop 0.12s ease-out;
  }
  @keyframes s-pop {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
  .s-popup .s-option-shell {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .s-option {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    width: 100%;
    padding: var(--sp1) var(--sp2);
    background: transparent;
    border: none;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-label-md);
    font-weight: 500;
    cursor: pointer;
    text-align: left;
  }
  .s-option:hover,
  .s-option:focus-visible {
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 12%, transparent);
    outline: none;
  }
  .s-option-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .s-dot-static[data-status="Open"] {
    background: color-mix(in srgb, var(--dot-color) 30%, transparent);
    border: 1.5px solid var(--dot-color);
  }
  .s-dot-static[data-status="Canceled"] {
    /* Use a slightly muted dot for Canceled */
    opacity: 0.7;
  }
  .s-check {
    width: 0.675rem;
    height: 0.675rem;
    color: var(--theme-color-Primary-main);
    flex-shrink: 0;
  }
  .s-option.selected {
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 8%, transparent);
  }
</style>
