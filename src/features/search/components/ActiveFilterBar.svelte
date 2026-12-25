<script lang="ts">
  import { filter } from "@features/search/stores/search";
  import { active_tag } from "@features/memos/stores/tags";
  import { tokenizeFullTextQuery } from "@features/tasks/utils/tree_control";
  import { statusLabel } from "@lib/utils/status_labels";
  import {
    body_search_slow,
    body_search_status,
    retryBodySearch,
  } from "@features/search/stores/body_search";
  import {
    list_filter_mode,
    type FilterMode,
    type FilterModeStore,
  } from "@features/search/stores/filter_mode";
  import { tooltip } from "@lib/actions";

  /**
   * 掛けている絞り込みの帯。一覧とマップの両方に出し、同じ絞り込み（`filter`）を外せる。
   * 合わないものを「隠す／薄くする」も、ここで切り替える（一覧とマップで別々に覚える）。
   */
  let { mode = list_filter_mode }: { mode?: FilterModeStore } = $props();
  $effect(() => mode.load());
  const MODES: { value: FilterMode; label: string; title: string }[] = [
    { value: "hide", label: "隠す", title: "合わないものを隠す（合うものへの道は残す）" },
    { value: "dim", label: "薄くする", title: "合わないものを消さずに薄くする" },
  ];
  const tip = (content: string) => ({
    content,
    color: "var(--on-theme-tooltip-fg)",
    backgroundColor: "var(--on-theme-tooltip-bg)",
    force: true,
  });
  const labels: Record<string, string> = {
    full_text: "検索",
    name: "ノード名",
    status: "ステータス",
    tags: "タグ",
    "start date": "開始日",
    "due date": "期限日",
    attachments: "添付数",
  };
  let chips = $derived(
    Object.entries($filter).flatMap(([key, values]) => {
      if (!labels[key] || !values?.length) return [];
      if (["start date", "due date", "attachments"].includes(key)) {
        if (!values.some(Boolean)) return [];
        return [
          {
            key,
            index: -1,
            label: labels[key],
            value: (values[0] || "指定なし") + " 〜 " + (values[1] || "指定なし"),
          },
        ];
      }
      return values.map((value, index) => ({
        key,
        index,
        label: key === "full_text" && $filter.search_memo?.length ? "検索(メモ含む)" : labels[key],
        value:
          key === "full_text"
            ? tokenizeFullTextQuery(value.trim()).join(" ")
            : key === "status"
              ? statusLabel(value)
              : value || "未設定",
      }));
    })
  );
  function removeChip(key: string, index: number) {
    const values = $filter[key] ?? [];
    if (key === "tags" && $active_tag) active_tag.set(null);
    filter.update((f) => ({
      ...f,
      [key]: index === -1 ? [] : values.filter((_, i) => i !== index),
    }));
  }
  function clearAll() {
    active_tag.set(null);
    filter.set({ search_memo: $filter.search_memo });
  }
</script>

{#if chips.length}
  <div class="ActiveFilterBar" role="status" aria-live="polite">
    <span class="Label">絞り込み中</span>
    {#each chips as chip (chip.key + ":" + chip.index)}
      <span class="Chip">
        <span class="ChipKind">{chip.label}</span><span class="ChipValue">{chip.value}</span>
        <button
          type="button"
          class="ChipClear"
          aria-label={chip.key === "full_text"
            ? "検索フィルタ「" + chip.value + "」を削除"
            : chip.label + "フィルタ「" + chip.value + "」を削除"}
          onclick={() => removeChip(chip.key, chip.index)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><path
              d="M7 7L17 17M17 7L7 17"
              stroke="currentColor"
              stroke-width="2"
              fill="none"
            /></svg
          >
        </button>
      </span>
    {/each}
    <span class="FilterMode ui-segmented" role="radiogroup" aria-label="合わないもの">
      {#each MODES as item (item.value)}
        <button
          type="button"
          role="radio"
          class="ui-segment"
          aria-checked={$mode === item.value ? "true" : "false"}
          use:tooltip={tip(item.title)}
          onclick={() => mode.set(item.value)}>{item.label}</button
        >
      {/each}
    </span>
    <button type="button" class="ClearAll" onclick={clearAll}>すべてクリア</button>
    {#if $filter.search_memo?.length && $body_search_status === "loading" && $body_search_slow}
      <!-- 本文を探し終えるまで、件数は確定しない（少なく見える）ので、そう伝える。初めて探す
           ときは、本文を索引に登録するので時間がかかる。 -->
      <span
        class="BodyStatus"
        data-testid="body-search-loading"
        title="検索結果は、本文を探し終えると確定します">本文を探しています…</span
      >
    {:else if $filter.search_memo?.length && $body_search_status === "error"}
      <span class="BodyStatus BodyError" data-testid="body-search-error"
        >本文を探せませんでした
        <button type="button" class="ClearAll" onclick={retryBodySearch}>もう一度探す</button></span
      >
    {/if}
  </div>
{/if}

<style>
  .ActiveFilterBar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp2);
    padding: var(--sp1) var(--sp3);
    box-sizing: border-box;
    width: 100%;
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 8%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--theme-color-Primary-main) 24%, transparent);
    color: var(--theme-color-Sub-main);
    font-size: var(--font-label-md);
    flex-shrink: 0;
  }
  /* 帯の高さを変えない（出入りで下のツリーがガタつかないよう、同じ行の右端に置く）。 */
  .BodyStatus {
    margin-left: auto;
    font-size: var(--font-label-md);
    white-space: nowrap;
  }
  .BodyError {
    color: var(--theme-color-Error-main);
  }
  .Label {
    display: inline-flex;
    align-items: center;
    gap: var(--sp1);
    color: var(--theme-color-Primary-main);
    font-weight: 600;
  }

  .Chip {
    display: inline-flex;
    align-items: center;
    gap: var(--sp1);
    max-width: min(15rem, 100%);
    padding: 0.075rem var(--sp1) 0.075rem var(--sp2);
    border-radius: var(--shape-pill);
    border: 1px solid var(--theme-color-Primary-main);
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 18%, transparent);
    color: var(--theme-color-Sub-main);
    font-size: var(--font-label-md);
    font-weight: 500;
    white-space: nowrap;
    min-width: 0;
  }
  .ChipKind {
    color: var(--theme-color-Primary-main);
    font-weight: 700;
    flex-shrink: 0;
  }
  .ChipValue {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 600;
  }
  .ChipClear {
    width: 0.825rem;
    height: 0.825rem;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    margin: 0;
    border: none;
    border-radius: 50%;
    background-color: transparent;
    color: var(--theme-color-Sub-main);
    cursor: pointer;
  }
  .ChipClear:hover {
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 30%, transparent);
    color: var(--theme-color-Primary-main);
  }
  .ChipClear:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
  .ChipClear svg {
    width: 0.5625rem;
    height: 0.5625rem;
  }
  .ClearAll {
    margin-left: auto;
    padding: 0.1125rem var(--sp2);
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 30%, transparent);
    border-radius: var(--shape-xs);
    background-color: transparent;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-label-sm);
    cursor: pointer;
  }
  .ClearAll:hover {
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 12%, transparent);
  }
  .ClearAll:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
</style>
