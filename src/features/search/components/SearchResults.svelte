<script>
  import { getContext, onMount, tick } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import { search_view, closeSearchView } from "@features/search/stores/search";
  import { findNodes } from "@features/search/utils/find_nodes";
  import { date_time_format } from "@stores/preferences";
  import { formatDateValue } from "@lib/utils/datetime_shortcuts";
  import { statusLabel } from "@lib/utils/status_labels";
  import { showNotice } from "@stores/notice";
  import {
    loadSavedSearches,
    saveSearch,
    saved_searches,
  } from "@features/search/stores/saved_searches";

  /**
   * 「探す」ビュー。一覧のペインで、ツリーの代わりに検索結果を出す。
   *
   * 一覧の絞り込みは「木を細らせる」もので、どこが一致したか・いつのものかが
   * 見えない。ここでは本文も既定で対象にし、1 件ずつ、一致した箇所・所属・
   * 作成日を出す。押すとそのノードを開く（絞り込みは外す）。
   */
  const application = getContext(TREEGRID_APPLICATION);
  const records = application.records;
  const bodiesEpoch = application.bodiesEpoch;

  let input = $state();
  let bodies = $state(undefined);
  let loading = $state(true);
  let query = $state($search_view.query ?? "");

  async function loadBodies() {
    loading = true;
    bodies = (await application.loadAllBodies()) ?? undefined;
    loading = false;
  }

  onMount(() => {
    void loadBodies();
    tick().then(() => input?.focus());
  });
  // 外で読み直したら（ワークスペースの読み直しなど）、本文も読み直す。
  let lastEpoch = $bodiesEpoch;
  $effect(() => {
    if ($bodiesEpoch !== lastEpoch) {
      lastEpoch = $bodiesEpoch;
      void loadBodies();
    }
  });
  // ヘッダーから語を渡して開き直したとき。
  $effect(() => {
    if ($search_view.open && $search_view.query && $search_view.query !== query)
      query = $search_view.query;
  });

  let rootId = $derived(Object.values($records ?? {}).find((r) => !r.parents?.length)?.id);
  let results = $derived(findNodes($records ?? {}, bodies, query, { rootId }));

  loadSavedSearches();
  let alreadySaved = $derived($saved_searches.some((item) => item.query === query.trim()));
  function save() {
    if (saveSearch(query))
      showNotice(`「${query.trim()}」を保存しました（サイドバーの「保存した検索」）`);
  }

  async function open(result) {
    const outcome = await application.navigateToNode(result.id, { clearFilters: true });
    if (outcome?.error) {
      showNotice(outcome.error);
      return;
    }
    closeSearchView();
  }
</script>

<section class="SearchView" aria-label="探す">
  <div class="SearchBar">
    <input
      bind:this={input}
      class="SearchInput"
      type="search"
      aria-label="ノードを探す（名前・タグ・本文）"
      placeholder="名前・タグ・本文から探す"
      bind:value={query}
      onkeydown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          closeSearchView();
        } else if (event.key === "Enter" && results[0]) {
          event.preventDefault();
          void open(results[0]);
        }
      }}
    />
    <button
      type="button"
      class="CloseButton"
      disabled={!query.trim() || alreadySaved}
      title={alreadySaved
        ? "この語は保存してあります（サイドバーの「保存した検索」）"
        : "この語を保存して、サイドバーからすぐ探せるようにします"}
      onclick={save}>{alreadySaved ? "保存済み" : "保存"}</button
    >
    <button type="button" class="CloseButton" onclick={closeSearchView}>一覧に戻る</button>
  </div>
  <p class="Summary" role="status">
    {#if !query.trim()}
      探す語を入れてください（空白で区切ると、すべての語を含むものを探します）
    {:else if loading && !results.length}
      本文を読み込みながら探しています…
    {:else}
      {results.length} 件{#if results.length >= 200}（多いので最初の 200 件）{/if}
    {/if}
  </p>
  <ul class="Results" aria-label="探した結果">
    {#each results as result (result.id)}
      <li>
        <button type="button" class="Result" onclick={() => open(result)}>
          <span class="ResultName">{result.name}</span>
          {#if result.path}<span class="ResultPath">{result.path}</span>{/if}
          {#if result.snippet}
            <span class="ResultSnippet"
              >{result.snippet.before}<mark>{result.snippet.match}</mark>{result.snippet
                .after}</span
            >
          {/if}
          <span class="ResultMeta">
            {#if result.status}<span>{statusLabel(result.status)}</span>{/if}
            {#if result.createdAt}<span
                >作成 {formatDateValue(result.createdAt, $date_time_format)}</span
              >{/if}
            {#if result.dueDate}<span
                >期限 {formatDateValue(result.dueDate, $date_time_format)}</span
              >{/if}
            <span class="ResultWhere"
              >{result.matchedIn
                .map((part) => ({ name: "名前", tags: "タグ", body: "本文" })[part])
                .join("・")}で一致</span
            >
          </span>
        </button>
      </li>
    {/each}
  </ul>
</section>

<style>
  .SearchView {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
  }
  .SearchBar {
    display: flex;
    gap: var(--sp2);
    padding: var(--sp2) var(--sp3);
    border-bottom: 1px solid var(--border-muted);
  }
  .SearchInput {
    flex: 1 1 auto;
    min-width: 0;
    min-height: var(--tap-min);
    padding: 0 var(--sp2);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
    background-color: var(--canvas-default);
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-body-md);
  }
  .SearchInput:focus-visible,
  .CloseButton:focus-visible,
  .Result:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .CloseButton {
    flex: 0 0 auto;
    padding: 0 var(--sp3);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
    background-color: transparent;
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-label-md);
    cursor: pointer;
  }
  .CloseButton:hover:not(:disabled) {
    background-color: var(--hover-bg);
  }
  .CloseButton:disabled {
    color: var(--fg-muted);
    cursor: default;
  }
  .Summary {
    margin: 0;
    padding: var(--sp1) var(--sp3);
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .Results {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    margin: 0;
    padding: 0 var(--sp2) var(--sp2);
    list-style: none;
  }
  .Result {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: var(--sp2) var(--sp2);
    border: none;
    border-bottom: 1px solid var(--border-muted);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .Result:hover {
    background-color: var(--hover-bg);
  }
  .ResultName {
    font-weight: 600;
    font-size: var(--font-body-md);
  }
  .ResultPath,
  .ResultMeta {
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .ResultMeta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp3);
  }
  .ResultSnippet {
    font-size: var(--font-body-sm);
    overflow-wrap: anywhere;
  }
  .ResultSnippet mark {
    background-color: color-mix(in srgb, var(--theme-color-Warning-main) 35%, transparent);
    color: inherit;
    border-radius: 2px;
  }
</style>
