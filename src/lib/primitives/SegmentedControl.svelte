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
    onchange?: (detail: { value: string }) => void;
  }

  let {
    options = [],
    value = "",
    disabled = false,
    ariaLabel = "Segmented control",
    onchange,
  }: Props = $props();

  function choose(option: SegmentOption) {
    if (disabled || option.disabled || option.value === value) {
      return;
    }
    onchange?.({ value: option.value });
  }
</script>

<!-- 見た目は .ui-segmented / .ui-segment（public/global.css）。一覧の出し方（一覧／マップ／
     日ごと）・日ごとのまとめ方・マップの絞り方と同じ作りで、どこに置いても同じ大きさ・同じ面。 -->
<div class="SegmentedControl ui-segmented" role="group" aria-label={ariaLabel}>
  {#each options as option (option.value)}
    <button
      type="button"
      class={`SegmentOption ui-segment ${option.className ?? ""}`}
      aria-pressed={option.value === value}
      aria-label={option.ariaLabel ?? option.label}
      disabled={disabled || option.disabled}
      onclick={() => choose(option)}
    >
      {option.label}
    </button>
  {/each}
</div>
