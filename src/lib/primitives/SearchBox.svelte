<script>
  import IconButton from "@lib/primitives/IconButton.svelte";
  import { tooltip } from "@lib/actions";
  import { filter } from "@stores";
  import { tag_index, active_tag } from "@features/memos/stores/tags";
  let searchMode = $state("full_text");
  function changeMode() {
    terms = [...($filter?.[searchMode] ?? [])];
    search_text = "";
    search_box?.focus();
  }

  let terms = $state([]); // confirmed chips
  let search_text = $state(""); // current in-progress typing
  let search_box = $state(); //bind
  let memoSearchEnabled = $state(false);
  let root_el = $state(); //bind

  const currentFullText = () => {
    const combined = search_text !== "" ? [...terms, search_text] : [...terms];
    return combined.length > 0 ? combined : null;
  };

  // Case-insensitive dedupe (matching itself is case-insensitive), keeping
  // the first occurrence's original casing/order.
  const dedupeTerms = (values) => {
    const seen = new Set();
    const result = [];
    for (const value of values) {
      const key = String(value).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(value);
    }
    return result;
  };

  // 入力中は打鍵ごとに絞り込まず、少し止まってから反映する。絞り込みは
  // ツリー全体をたどるので、大きなワークスペースでは 1 文字ごとに走らせると
  // 入力がもたつく。確定・削除はすぐ反映する。
  // 入力欄から離れたときに前倒しで反映はしない。離れるのはたいてい別の
  // ボタンを押したときで、その mousedown と click の間に絞り込みが変わると
  // 絞り込みの帯が出入りして表がずれ、押したボタンに click が届かない。
  const TYPING_DEBOUNCE_MS = 120;
  let typingTimer;
  const scheduleFilter = () => {
    clearTimeout(typingTimer);
    typingTimer = setTimeout(applyFilter, TYPING_DEBOUNCE_MS);
  };
  $effect(() => () => clearTimeout(typingTimer));

  const applyFilter = () => {
    clearTimeout(typingTimer);
    typingTimer = undefined;
    if (searchMode === "tags" && $active_tag) active_tag.set(null);
    $filter = {
      ...$filter,
      [searchMode]: currentFullText(),
    };
  };

  const confirmChip = () => {
    const value = search_text.trim();
    if (value === "") return;
    // Dedupe case-insensitively (matching is itself case-insensitive), so
    // confirming a term that's already a chip just clears the input instead
    // of adding a duplicate chip.
    const isDuplicate = terms.some((term) => term.toLowerCase() === value.toLowerCase());
    if (!isDuplicate) {
      terms = [...terms, value];
    }
    search_text = "";
    applyFilter();
  };

  const removeLastChip = () => {
    if (terms.length === 0) return;
    terms = terms.slice(0, -1);
    applyFilter();
  };

  const removeChipAt = (index) => {
    terms = terms.filter((_, i) => i !== index);
    applyFilter();
  };

  const clearAll = () => {
    terms = [];
    search_text = "";
    applyFilter();
  };

  const toggleMemoSearch = () => {
    const next = !memoSearchEnabled;
    $filter = {
      ...$filter,
      search_memo: next ? ["1"] : null,
    };
  };

  // Sync FROM the store when it changes externally (e.g. cleared via
  // ActiveFilterBar) and the box isn't focused. Treat all entries as
  // confirmed chips with no in-progress text to keep things simple and
  // avoid feedback loops with applyFilter() above.
  $effect.pre(() => {
    // Compare against the RAW stored value first (not deduped): while the
    // user is actively typing, applyFilter() writes [...terms, search_text]
    // verbatim, and search_text may legitimately equal an already-confirmed
    // term for a moment before Enter/dedupe decides whether to keep it. If
    // we deduped before this comparison, that in-progress state would look
    // like a mismatch and get clobbered.
    const stored = $filter?.[searchMode] ?? [];
    const isFocused =
      typeof document !== "undefined" &&
      root_el &&
      (document.activeElement === search_box || root_el.contains(document.activeElement));
    // 入力の反映待ちのあいだは、ストアが古いのは当然なので外からの変更と
    // みなさない（みなすと入力中の文字を消してしまう）。
    if (!isFocused && typingTimer === undefined) {
      const same =
        stored.length === terms.length + (search_text !== "" ? 1 : 0) &&
        stored.every((v, i) => v === (i < terms.length ? terms[i] : search_text));
      if (!same) {
        // Only once we've established this is a real (external) change do we
        // dedupe, so a store value carrying a duplicate (e.g. round-tripped
        // through ActiveFilterBar) never renders as two identical chips.
        // Write the deduped value back to the store too, so the comparison
        // above converges instead of looping (a lingering raw duplicate
        // would otherwise never match the deduped terms length again) and so
        // ActiveFilterBar reflects the same de-duplicated list.
        const deduped = dedupeTerms(stored);
        terms = deduped;
        search_text = "";
        if (deduped.length !== stored.length) {
          $filter = { ...$filter, [searchMode]: deduped.length > 0 ? deduped : null };
        }
      }
    }
  });

  $effect.pre(() => {
    memoSearchEnabled = ($filter?.search_memo?.length ?? 0) > 0;
  });

  const params = {
    color: "var(--theme-color-Main-main)",
    backgroundColor: "var(--theme-color-Sub-main)",
    wrapped: true,
    force: true,
    content: "一覧を絞る",
  };
</script>

<div class="SearchBoxRoot" data-page-search-skip bind:this={root_el}>
  <select
    class="SearchMode"
    aria-label="絞り込みの対象"
    title="全文: 名前・状態・日付などすべての項目 / タグ: タグ名"
    bind:value={searchMode}
    onchange={changeMode}
  >
    <option value="full_text">全文</option><option value="tags">タグ</option>
  </select>
  <datalist id="task-search-tags"
    >{#each [...$tag_index.keys()] as tag}<option value={tag}></option>{/each}</datalist
  >
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="SearchChips"
    class:is-empty={terms.length === 0}
    onclick={(e) => {
      if (e.target instanceof Element && e.target.closest("button")) return;
      search_box?.focus();
    }}
  >
    {#each terms as term, i (i + ":" + term)}
      <span class="SearchChip">
        <span>{term}</span>
        <button
          type="button"
          class="SearchChipX"
          aria-label={`「${term}」を削除`}
          title={`「${term}」を削除`}
          onclick={(event) => {
            event.stopPropagation();
            removeChipAt(i);
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 7L17 17M17 7L7 17" />
          </svg>
        </button>
      </span>
    {/each}
    <input
      class="SearchBoxInput"
      type="text"
      bind:this={search_box}
      bind:value={search_text}
      draggable="false"
      list={searchMode === "tags" ? "task-search-tags" : undefined}
      placeholder={terms.length === 0
        ? searchMode === "tags"
          ? "タグ名で一覧を絞り込み"
          : "一覧を絞る"
        : ""}
      aria-label="ノード一覧を絞り込み"
      oninput={scheduleFilter}
      onclick={(e) => {
        e.stopPropagation();
      }}
      onkeydown={(e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if ("Enter" == e.key) {
          confirmChip();
        } else if ("Backspace" == e.key && search_text === "") {
          removeLastChip();
        } else if ("Escape" == e.key) {
          clearAll();
          search_box.focus();
        }
      }}
      use:tooltip={params}
    />
  </div>
  <IconButton
    onclick={() => {
      confirmChip();
      search_box?.focus();
    }}
    ariaLabel="入力を絞り込み条件に追加"
    tooltipContent="入力を絞り込み条件に追加"
    variant="text"
    use_ripple={true}
    normalColor="var(--theme-color-Sub-main)"
    activeColor="var(--theme-color-Sub-main)"
    style={"margin: 0; box-shadow: none; width: var(--tap-min); height: var(--tap-min); --backgroundColor: transparent; flex-shrink: 0;"}
  >
    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"
      ><path
        d="M15.7955 15.8111L21 21M18 10.5C18 14.6421 14.6421 18 10.5 18C6.35786 18 3 14.6421 3 10.5C3 6.35786 6.35786 3 10.5 3C14.6421 3 18 6.35786 18 10.5Z"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      ></path></svg
    >
  </IconButton>
  <!-- 本文も対象にするかの切り替え。絵（クリップボード）では意味が伝わらなかったので、
       「本文」と書いたオン・オフのボタンにする。オンは面と強調の色で示す。 -->
  <button
    type="button"
    class="MemoToggle"
    class:on={memoSearchEnabled}
    onclick={toggleMemoSearch}
    aria-label={memoSearchEnabled ? "メモ本文を検索対象から外す" : "メモ本文も検索する"}
    aria-pressed={memoSearchEnabled ? "true" : "false"}
    use:tooltip={{
      content: memoSearchEnabled ? "メモを検索対象から除外" : "メモも検索対象に含める",
    }}>本文</button
  >
</div>

<style>
  .SearchMode {
    color: var(--fg-default);
    background: var(--canvas-default);
    border: 1px solid var(--border-muted);
    border-radius: var(--shape-sm);
    height: 1.5rem;
    font: inherit;
  }
  .SearchBoxRoot {
    width: clamp(6.75rem, 100%, 16.5rem);
    max-width: 100%;
    min-height: 1.5rem;
    height: auto;
    margin: 0;
    display: flex;
    flex-direction: row;
    align-items: center;
    box-sizing: border-box;
    min-width: 0;
    gap: var(--sp1);
    /* Match Task Detail input style */
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 30%, transparent);
    border-radius: var(--shape-xs);
    background-color: var(--theme-color-Main-light);
    transition:
      border-color 0.12s ease,
      box-shadow 0.12s ease;
  }
  .SearchBoxRoot:focus-within {
    border-color: var(--theme-color-Primary-main);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--theme-color-Primary-main) 18%, transparent);
  }
  .SearchChips {
    display: flex;
    flex: 1 1 auto;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px var(--sp1);
    min-width: 0;
    min-height: 1.5rem;
    padding: 1px 0 1px var(--sp1);
    box-sizing: border-box;
    cursor: text;
  }
  .SearchChips.is-empty {
    padding-left: var(--sp2);
  }
  .SearchChip {
    display: inline-flex;
    align-items: center;
    gap: var(--sp1);
    min-width: 0;
    max-width: min(7.5rem, 100%);
    min-height: 0.9375rem;
    padding: 0 var(--sp1);
    border-radius: var(--shape-pill);
    border: 1px solid var(--theme-color-Primary-main);
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 18%, transparent);
    color: var(--theme-color-Sub-main);
    font-size: var(--font-label-md);
    font-weight: 500;
    white-space: nowrap;
  }
  .SearchChip > span {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .SearchChipX {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 0.75rem;
    height: 0.75rem;
    padding: 0;
    margin: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: inherit;
    cursor: pointer;
    flex-shrink: 0;
  }
  .SearchChipX:hover {
    background-color: var(--theme-color-Primary-main);
    color: var(--theme-color-Main-light);
  }
  .SearchChipX svg {
    width: 0.525rem;
    height: 0.525rem;
    fill: none;
    stroke: currentcolor;
    stroke-width: 2.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .SearchBoxInput {
    box-sizing: border-box;
    margin: 0;
    padding: 0 var(--sp2) 0 0;
    /* 1.125rem = 実寸 18px。入力欄も SC 2.5.8 の対象なので 24px を下限にする。 */
    min-height: var(--tap-min);
    flex: 1 1 auto;
    width: auto;
    min-width: 3rem;
    border: none;
    background: transparent;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-body-md);
    outline: none;
  }
  .SearchBoxInput::placeholder {
    color: color-mix(in srgb, var(--theme-color-Sub-main) 55%, transparent);
  }
  .MemoToggle {
    flex-shrink: 0;
    min-height: calc(var(--tap-min) - 4px);
    margin: 0 2px;
    padding: 0 var(--sp2);
    border: 1px solid var(--border-muted);
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: var(--font-label-sm);
    cursor: pointer;
  }
  .MemoToggle:hover {
    background-color: var(--hover-bg);
    color: var(--fg-default);
  }
  .MemoToggle.on {
    border-color: var(--accent-fg);
    background-color: var(--accent-subtle);
    color: var(--accent-fg);
    font-weight: 600;
  }
  .MemoToggle:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: var(--focus-ring-offset);
  }
</style>
