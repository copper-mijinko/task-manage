<script lang="ts">
  type SegmentOption = {
    value: string;
    label: string;
    ariaLabel?: string;
    disabled?: boolean;
    className?: string;
  };

  interface Props {
    options?: SegmentOption[];
    value?: string;
    disabled?: boolean;
    ariaLabel?: string;
    size?: "sm" | "md";
    onchange?: (detail: { value: string }) => void;
  }

  let {
    options = [],
    value = "",
    disabled = false,
    ariaLabel = "Segmented control",
    size = "sm",
    onchange,
  }: Props = $props();

  function choose(option: SegmentOption) {
    if (disabled || option.disabled || option.value === value) {
      return;
    }
    onchange?.({ value: option.value });
  }
</script>

<div
  class="SegmentedControl"
  class:sm={size === "sm"}
  class:md={size === "md"}
  role="group"
  aria-label={ariaLabel}
>
  {#each options as option (option.value)}
    <button
      type="button"
      class={`SegmentOption ${option.className ?? ""}`}
      class:active={option.value === value}
      aria-pressed={option.value === value}
      aria-label={option.ariaLabel ?? option.label}
      disabled={disabled || option.disabled}
      onclick={() => choose(option)}
    >
      {option.label}
    </button>
  {/each}
</div>

<style>
  /* 「一覧の出し方」（一覧／マップ／日ごと）・日ごとのまとめ方と同じ見た目の切り替え。
     枠の中に選択肢を並べ、選んだものだけ面を敷いて太字にする（塗りの強調色は使わない）。 */
  .SegmentedControl {
    display: inline-flex;
    align-items: stretch;
    flex: 0 0 auto;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
  }
  .SegmentOption {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: var(--segment-min-width);
    height: var(--segment-height);
    padding: 0 var(--sp2);
    margin: 0;
    border: 0;
    border-radius: var(--shape-xs);
    background-color: transparent;
    color: var(--fg-muted);
    font-size: var(--font-label-md);
    line-height: 1;
    cursor: pointer;
    transition:
      background-color 0.12s ease,
      color 0.12s ease;
  }
  .SegmentOption.active {
    background-color: var(--hover-bg);
    color: var(--fg-default);
    font-weight: 600;
    cursor: default;
  }
  .SegmentOption:not(.active):hover {
    color: var(--fg-default);
  }
  .SegmentOption:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }

  .SegmentOption:disabled {
    opacity: 0.58;
    cursor: not-allowed;
  }

  .SegmentedControl.sm {
    --segment-height: 1.35rem;
    --segment-min-width: 2.1375rem;
  }

  .SegmentedControl.md {
    --segment-height: 1.425rem;
    --segment-min-width: 3.6rem;
  }
</style>
