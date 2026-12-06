<script lang="ts">
  /**
   * オン・オフの切り替え（つまみが滑る形）。オン・オフの 2 つだけの選択はこの形にそろえる
   * （「今日に入れる」・設定の「一覧の行番号」など）。名前の付いた選択肢から 1 つ選ぶときは SegmentedControl。
   * label を渡すとつまみの右に文字を置く。読み上げの名前は ariaLabel があればそれ、なければ label。
   */
  interface Props {
    checked?: boolean;
    label?: string;
    ariaLabel?: string;
    disabled?: boolean;
    /** sm は欄の中など狭い所に置くとき（つまみと文字を小さく）。 */
    size?: "sm" | "md";
    onchange?: (checked: boolean) => void;
  }

  let {
    checked = false,
    label,
    ariaLabel,
    disabled = false,
    size = "md",
    onchange,
  }: Props = $props();
</script>

<button
  type="button"
  class="Switch"
  class:sm={size === "sm"}
  role="switch"
  aria-checked={checked ? "true" : "false"}
  aria-label={ariaLabel}
  {disabled}
  onclick={() => onchange?.(!checked)}
  ><span class="Track" aria-hidden="true"><span class="Knob"></span></span>{#if label}<span
      class="Label">{label}</span
    >{/if}</button
>

<style>
  .Switch {
    display: inline-flex;
    align-items: center;
    gap: var(--sp2);
    min-height: var(--tap-min);
    padding: 0 var(--sp1);
    border: none;
    border-radius: var(--shape-sm);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-label-md);
    cursor: pointer;
    --knob: 0.875rem;
  }
  .Switch:hover:not(:disabled) {
    background-color: var(--hover-bg);
  }
  .Switch:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .Switch:disabled {
    opacity: 0.58;
    cursor: not-allowed;
  }
  .Track {
    position: relative;
    flex: none;
    width: 2rem;
    height: 1.125rem;
    border-radius: 999px;
    background-color: var(--border-default);
    transition: background-color 0.2s ease;
  }
  .Knob {
    position: absolute;
    top: 0.125rem;
    left: 0.125rem;
    width: var(--knob);
    height: var(--knob);
    border-radius: 50%;
    background-color: var(--theme-color-Main-main);
    box-shadow: 0 1px 2px color-mix(in srgb, var(--theme-color-Black-main) 30%, transparent);
    transition: left 0.2s ease;
  }
  .Switch[aria-checked="true"] .Track {
    background-color: var(--theme-color-Primary-text);
  }
  .Switch[aria-checked="true"] .Knob {
    left: calc(100% - var(--knob) - 0.125rem);
  }
  .Switch.sm {
    gap: var(--sp1);
    min-height: 0;
    padding: 0 2px;
    font-size: var(--font-label-sm);
    --knob: 0.625rem;
  }
  .Switch.sm .Track {
    width: 1.5rem;
    height: 0.875rem;
  }
</style>
