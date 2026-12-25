<script>
  import CloseButton from "@lib/primitives/CloseButton.svelte";
  import { getContext, onDestroy, tick, untrack } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import { search_view, closeSearchView } from "@features/search/stores/search";
  import {
    applySuggestion,
    bodySnippet,
    buildFindIndex,
    findInIndex,
    searchTokens,
    suggestTerms,
  } from "@features/search/utils/find_nodes";
  import { date_time_format } from "@stores/preferences";
  import { formatDateValue } from "@lib/utils/datetime_shortcuts";
  import { statusLabel } from "@lib/utils/status_labels";
  import { showNotice } from "@stores/notice";
  import { modalLayer } from "@lib/actions/modal_layer";
  import { get } from "svelte/store";
  import { list_view } from "@features/overview/stores/list_view";
  import { map_trail } from "@features/overview/stores/map_trail";
  import {
    loadSavedSearches,
    saveSearch,
    saved_searches,
  } from "@features/search/stores/saved_searches";
  import {
    loadRecentSearches,
    recent_searches,
    rememberSearch,
  } from "@features/search/stores/recent_searches";

  /**
   * 「探す」（Ctrl+K）。どこからでも開くモーダル。名前・タグ・本文・添付ファイル名から
   * 探して、押すとそのノードを開いて閉じる。
   *
   * - 入力はそのまま速く打てる。探すのは打つのが止まってから（少し待つ）で、本文は
   *   main が索引で探す（全部の本文を画面に読み込まない）。抜粋は、出している結果の分だけ読む。結果は先頭から少しずつ出し、下まで見たら続きを出す
   * - 入力中の語から、タグ・ノードの名前・最近探した語・保存した検索を候補に出す
   *   （押すか Tab で入れる）
   */
  const application = getContext(TREEGRID_APPLICATION);
  const records = application.records;
  const bodiesEpoch = application.bodiesEpoch;

  const PAGE = 30;
  const WAIT_MS = 120;

  let input = $state();
  let query = $state($search_view.query ?? "");
  let settled = $state($search_view.query ?? "");
  /** 本文に語を含むノード（語 → id の集合）。 */
  let bodyHits = $state.raw(undefined);
  let loading = $state(false);
  /** 結果に添える本文（id → 本文）。 */
  let bodies = $state.raw({});
  let shown = $state(PAGE);
  let active = $state(0);
  let list = $state();
  let sentinel = $state();

  loadSavedSearches();
  loadRecentSearches();

  // 本文を探す。語が変わったときと、ノードが変わった・読み直したとき。
  let searching = Promise.resolve();
  let searchNo = 0;
  async function searchBodies(words) {
    const no = ++searchNo;
    if (!words.length) {
      loading = false;
      return;
    }
    loading = true;
    const hits = await application.searchBodies(words);
    if (no !== searchNo) return;
    bodyHits = hits;
    loading = false;
  }
  $effect(() => {
    void $records;
    void $bodiesEpoch;
    const words = searchTokens(settled);
    untrack(() => {
      asked.clear();
      bodies = {};
      searching = searchBodies(words);
    });
  });

  // 打つのが止まってから探す。
  let timer;
  $effect(() => {
    const value = query;
    clearTimeout(timer);
    timer = setTimeout(() => {
      settled = value;
      shown = PAGE;
      active = 0;
      list?.scrollTo?.({ top: 0 });
    }, WAIT_MS);
  });
  onDestroy(() => clearTimeout(timer));

  let rootId = $derived(Object.values($records ?? {}).find((r) => !r.parents?.length)?.id);
  let index = $derived(buildFindIndex($records ?? {}, undefined, { rootId }));
  let results = $derived(findInIndex(index, $records ?? {}, settled, { rootId, bodyHits }));
  let visible = $derived(results.slice(0, shown));
  let suggestions = $derived(
    suggestTerms($records ?? {}, query, {
      extra: [...$recent_searches, ...$saved_searches.map((item) => item.query)],
    })
  );

  // 本文で一致した結果の抜粋。出している分だけ、本文を読む。
  const asked = new Set();
  $effect(() => {
    const wanted = visible.filter(
      (result) => result.matchedIn.includes("body") && !result.snippet && !asked.has(result.id)
    );
    for (const { id } of wanted) {
      asked.add(id);
      void application.loadBody(id).then((loaded) => {
        if (loaded && asked.has(id)) bodies = { ...bodies, [id]: loaded.body };
      });
    }
  });
  const snippetFor = (result) =>
    result.snippet ?? (result.id in bodies ? bodySnippet(bodies[result.id], settled) : undefined);

  // 下まで見たら続きを出す。
  $effect(() => {
    if (!sentinel || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && shown < results.length) shown += PAGE;
      },
      { root: list }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  let alreadySaved = $derived($saved_searches.some((item) => item.query === query.trim()));
  function save() {
    if (saveSearch(query)) showNotice(`「${query.trim()}」を保存しました`);
  }
  function suggest(value) {
    query = applySuggestion(query, value);
    input?.focus();
  }

  async function open(result) {
    rememberSearch(settled);
    const outcome = await application.navigateToNode(result.id, { clearFilters: true });
    if (outcome?.error) {
      showNotice(outcome.error);
      return;
    }
    // マップを出しているときは、開いたノードの親を中心にして、ノードが 1 周目に見えるように
    // する（深い所のノードは、そのままではマップに出ていない）。たどった道は範囲から親まで。
    if (get(list_view) === "map" && outcome?.path) {
      const ids = outcome.path.split("/");
      map_trail.set({ scope: get(application.scope) || ids[0], trail: ids.slice(1, -1) });
    }
    closeSearchView();
  }

  function move(delta) {
    if (!results.length) return;
    active = Math.max(0, Math.min(results.length - 1, active + delta));
    if (active >= shown) shown = active + PAGE;
    queueMicrotask(() =>
      list?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" })
    );
  }

  // Esc は、入力欄にフォーカスが入る前（開いた直後）でも閉じる。ほかの画面の Esc（選択を
  // 外すなど）より先に受ける。
  $effect(() => {
    const onKey = (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      closeSearchView();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  async function openActive() {
    await tick();
    // 名前などで見つからなければ、本文を探し終えるのを待つ。
    if (!results[active]) await searching;
    const result = results[active];
    if (result) void open(result);
  }

  function onKeydown(event) {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSearchView();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      move(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      move(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      // 打った直後でも、いまの語で探してから開く。
      if (settled !== query) {
        settled = query;
        active = 0;
      }
      void openActive();
    } else if (event.key === "Tab" && !event.shiftKey && suggestions.length) {
      event.preventDefault();
      suggest(suggestions[0]);
    }
  }
</script>

<div
  class="PaletteMask"
  use:modalLayer
  role="presentation"
  data-page-search-skip
  onmousedown={(event) => {
    if (event.target === event.currentTarget) closeSearchView();
  }}
>
  <div class="Palette" role="dialog" aria-modal="true" aria-label="探す">
    <div class="SearchBar">
      <svg class="SearchIcon" viewBox="0 0 24 24" aria-hidden="true"
        ><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg
      >
      <input
        bind:this={input}
        class="SearchInput"
        type="search"
        role="combobox"
        aria-expanded={results.length ? "true" : "false"}
        aria-controls="search-results"
        aria-activedescendant={results.length ? `search-result-${active}` : undefined}
        aria-label="探す"
        placeholder="名前・タグ・本文・添付ファイル名"
        data-modal-autofocus
        bind:value={query}
        onkeydown={onKeydown}
      />
      <button
        type="button"
        class="SaveButton"
        disabled={!query.trim() || alreadySaved}
        title={alreadySaved ? "保存済み" : "この語を保存して、サイドバーからすぐ探せるようにします"}
        onclick={save}>{alreadySaved ? "保存済みの検索" : "この検索を保存"}</button
      >
      <!-- ほかのダイアログと同じ右上の ×（決まり H）。 -->
      <CloseButton onclick={closeSearchView} />
    </div>
    {#if suggestions.length}
      <div class="Suggestions" role="group" aria-label="探す語の候補">
        {#each suggestions as suggestion (suggestion)}
          <button type="button" class="Suggestion" onclick={() => suggest(suggestion)}
            >{suggestion}</button
          >
        {/each}
        <span class="SuggestionKey" aria-hidden="true">Tab で先頭を入れる</span>
      </div>
    {/if}
    <p class="Summary" role="status">
      {#if !settled.trim()}
        {#if $recent_searches.length}
          最近探した語:
          {#each $recent_searches.slice(0, 5) as recent (recent)}
            <button type="button" class="Recent" onclick={() => (query = recent)}>{recent}</button>
          {/each}
        {:else}
          探す語を入れてください
        {/if}
      {:else if loading && !results.length}
        本文を探しています…
      {:else}
        {results.length} 件{#if results.length >= 200}（先頭 200 件）{/if}{#if loading}・本文を探しています{/if}
      {/if}
    </p>
    <ul class="Results" id="search-results" role="listbox" aria-label="探した結果" bind:this={list}>
      {#each visible as result, i (result.id)}
        {@const snippet = snippetFor(result)}
        <li
          role="option"
          id={`search-result-${i}`}
          data-index={i}
          aria-selected={i === active ? "true" : "false"}
        >
          <button
            type="button"
            class="Result"
            class:Active={i === active}
            tabindex="-1"
            onmouseenter={() => (active = i)}
            onclick={() => open(result)}
          >
            <span class="ResultName">{result.name}</span>
            {#if result.path}<span class="ResultPath">{result.path}</span>{/if}
            {#if snippet}
              <span class="ResultSnippet"
                >{snippet.before}<mark>{snippet.match}</mark>{snippet.after}</span
              >
            {/if}
            {#if result.file}<span class="ResultPath">添付: {result.file}</span>{/if}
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
                  .map(
                    (part) => ({ name: "名前", tags: "タグ", body: "本文", files: "添付" })[part]
                  )
                  .join("・")}で一致</span
              >
            </span>
          </button>
        </li>
      {/each}
      {#if shown < results.length}
        <li class="More" bind:this={sentinel} aria-hidden="true">続きを読み込んでいます…</li>
      {/if}
    </ul>
  </div>
</div>

<style>
  .PaletteMask {
    position: fixed;
    inset: 0;
    z-index: 1000;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 10vh;
    background-color: var(--scrim);
  }
  .Palette {
    display: flex;
    flex-direction: column;
    width: min(720px, 92vw);
    max-height: 75vh;
    overflow: hidden;
    border: 1px solid var(--border-default);
    border-radius: var(--shape-md);
    background-color: var(--canvas-default);
    box-shadow: var(--shadow-dialog);
  }
  .SearchBar {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    padding: var(--sp2) var(--sp3);
    border-bottom: 1px solid var(--border-muted);
  }
  .SearchIcon {
    flex: none;
    width: 18px;
    height: 18px;
    fill: none;
    stroke: var(--fg-muted);
    stroke-width: 1.8;
    stroke-linecap: round;
  }
  .SearchInput {
    flex: 1 1 auto;
    min-width: 0;
    min-height: var(--tap-min);
    padding: 0 var(--sp1);
    border: 0;
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-body-md);
  }
  .SearchInput:focus-visible {
    outline: none;
  }
  .SaveButton,
  .Suggestion,
  .Recent {
    flex: none;
    padding: 0 var(--sp2);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-label-md);
    cursor: pointer;
  }
  .SaveButton {
    min-height: calc(var(--tap-min) - 6px);
  }
  .SaveButton:hover:not(:disabled),
  .Suggestion:hover,
  .Recent:hover {
    background-color: var(--hover-bg);
  }
  .SaveButton:disabled {
    color: var(--fg-muted);
    cursor: default;
  }
  .SaveButton:focus-visible,
  .Suggestion:focus-visible,
  .Recent:focus-visible,
  .Result:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .Suggestions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp1);
    padding: var(--sp1) var(--sp3);
    border-bottom: 1px solid var(--border-muted);
  }
  .Suggestion,
  .Recent {
    border-radius: 999px;
    line-height: 1.6;
  }
  .SuggestionKey {
    margin-left: auto;
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
  .Summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp1);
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
    padding: 0 var(--sp2) var(--sp1);
    list-style: none;
  }
  .Result {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: var(--sp2);
    border: none;
    border-bottom: 1px solid var(--border-muted);
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .Result.Active {
    background-color: var(--hover-bg);
    box-shadow: inset 3px 0 0 var(--theme-color-Primary-main);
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
    border-radius: 2px;
    background-color: color-mix(in srgb, var(--theme-color-Warning-main) 35%, transparent);
    color: inherit;
  }
  .More {
    padding: var(--sp2);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    text-align: center;
  }
</style>
