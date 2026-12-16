<script>
  import CloseButton from "@lib/primitives/CloseButton.svelte";
  import TaskMenu from "@features/tasks/components/TaskMenu.svelte";
  import { getContext, onDestroy, untrack } from "svelte";
  import { get } from "svelte/store";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import { modalLayer } from "@lib/actions/modal_layer";
  import { MENU_ICON } from "@features/tasks/utils/menu_icons";
  import { showNotice } from "@stores/notice";
  import { userErrorMessage } from "@lib/utils/error_messages";
  import { date_time_format } from "@stores/preferences";
  import { formatDateValue } from "@lib/utils/datetime_shortcuts";
  import * as platform from "@lib/ipc/platform";
  import { workspace_graph, workspace_graph_store } from "@features/workspace/stores/graph";
  import {
    closeHistoryView,
    history_epoch,
    history_view,
    bumpHistoryEpoch,
  } from "@features/history/stores/history";
  import { entryHeadline, entryLines, whoLabel } from "@features/history/utils/describe";
  import HistoryRevisionDialog from "./HistoryRevisionDialog.svelte";
  import HistoryMarkDialog from "./HistoryMarkDialog.svelte";
  import HistoryPlanSummary from "./HistoryPlanSummary.svelte";

  /**
   * 変更の履歴（段階 20、Ctrl+H）。「いつ・誰が・何を変えたか」を文で 1 列に並べる。
   * 行の「⋯」から、その変更だけ取り消す・その変更の前に戻す・印を付ける。
   * git の言葉（記録・時点・ハッシュ）は出さない。仕組みは docs/history.md。
   */
  const application = getContext(TREEGRID_APPLICATION);
  const records = application.records;

  const PAGE = 20;
  const LINES_SHOWN = 4;
  const WAIT_MS = 250;
  const RELOAD_MS = 800;

  let entries = $state([]);
  let more = $state(false);
  let cursor = $state(undefined);
  let loading = $state(true);
  // 一度読み終えたら、読み直しの間も前の結果（0 件なら「ありません」）を出したままにする。
  let loaded = $state(false);
  // 最初の読み込みが長いとき（はじめての取り込みなど）は、待っている理由を出す。
  const SLOW_MS = 3000;
  let slow = $state(false);
  $effect(() => {
    if (!loading || loaded) {
      slow = false;
      return;
    }
    const timer = setTimeout(() => (slow = true), SLOW_MS);
    return () => clearTimeout(timer);
  });
  let loadingMore = $state(false);
  let error = $state("");
  let query = $state("");
  let settled = $state("");
  /** 誰が: "" はすべて。"gui" / "external" / "cli:<名前>"。 */
  let who = $state("");
  let descendants = $state(true);
  /** 「ほか n か所」を開いた行。 */
  let expanded = $state(new Set());
  /** 本文の差分を開いた行（`<行>:<ノード>` → 行の差分）。 */
  /** @type {Record<string, { loading: boolean, lines: any[] }>} */
  let bodies = $state({});
  let menu = $state({ show: false, entry: null, position: { x: 0, y: 0, position: "left" } });
  let menuTrigger;
  let revision = $state(null);
  let marking = $state(null);
  let list = $state();
  let sentinel = $state();
  /** 一度でも見た CLI の名前（「誰が」の選択肢）。 */
  let actors = $state([]);

  let workspacePath = $derived($workspace_graph_store.workspacePath);
  let nodeId = $derived($history_view.nodeId);
  let nodeName = $derived(nodeId ? ($records?.[nodeId]?.name ?? "") : "");

  /**
   * @param {string} value
   * @returns {import("@app-types/history").HistoryQuery["who"]}
   */
  function whoFilter(value) {
    if (value === "gui" || value === "external") return { origin: value };
    if (value.startsWith("cli:")) return { origin: "cli", actor: value.slice(4) };
    return undefined;
  }

  function options(extra = {}) {
    return {
      limit: PAGE,
      ...(settled.trim() ? { query: settled.trim() } : {}),
      ...(whoFilter(who) ? { who: whoFilter(who) } : {}),
      ...(nodeId ? { nodeId, descendants } : {}),
      ...extra,
    };
  }

  function noteActors(list) {
    const seen = new Set(actors);
    for (const entry of list) if (entry.origin === "cli" && entry.actor) seen.add(entry.actor);
    if (seen.size !== actors.length) actors = [...seen].sort();
  }

  let loadGeneration = 0;
  async function load() {
    if (!workspacePath) {
      loading = false;
      return;
    }
    const mine = ++loadGeneration;
    loading = true;
    try {
      const page = await platform.wsHistoryList(workspacePath, options());
      if (mine !== loadGeneration) return;
      entries = page.entries;
      more = page.more;
      cursor = page.cursor;
      error = "";
      noteActors(page.entries);
    } catch (err) {
      if (mine !== loadGeneration) return;
      entries = [];
      more = false;
      error = userErrorMessage(err);
    } finally {
      if (mine === loadGeneration) {
        loading = false;
        loaded = true;
      }
    }
  }

  async function loadMore() {
    if (!more || loadingMore || !cursor || !workspacePath) return;
    loadingMore = true;
    const mine = loadGeneration;
    try {
      const page = await platform.wsHistoryList(workspacePath, options({ cursor }));
      if (mine !== loadGeneration) return;
      entries = [...entries, ...page.entries];
      more = page.more;
      cursor = page.cursor;
      noteActors(page.entries);
    } catch (err) {
      showNotice(userErrorMessage(err));
    } finally {
      loadingMore = false;
    }
  }

  // 条件が変わったら読み直す（文字は打つのが止まってから）。
  let timer;
  $effect(() => {
    const value = query;
    clearTimeout(timer);
    timer = setTimeout(() => (settled = value), WAIT_MS);
  });
  $effect(() => {
    // 読む条件と、履歴が増えたかもしれない合図。
    void [settled, who, nodeId, descendants, workspacePath, $history_epoch];
    untrack(() => void load());
  });
  // ワークスペースが変わったら（画面・CLI・外の変更）、少し待って読み直す。
  let reloadTimer;
  let lastRevision = $workspace_graph?.revision;
  $effect(() => {
    const current = $workspace_graph?.revision;
    if (current === lastRevision) return;
    lastRevision = current;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => void load(), RELOAD_MS);
  });
  onDestroy(() => {
    clearTimeout(timer);
    clearTimeout(reloadTimer);
  });

  // 下まで見たら続きを読む。
  $effect(() => {
    if (!sentinel || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(
      (items) => {
        if (items.some((item) => item.isIntersecting)) void loadMore();
      },
      { root: list }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  // ── 見せ方 ──

  const pad = (value) => String(value).padStart(2, "0");
  function dayKey(iso) {
    const date = new Date(iso);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  function dayLabel(iso) {
    const date = new Date(iso);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const key = dayKey(iso);
    const short = `${date.getMonth() + 1}/${date.getDate()}`;
    if (key === dayKey(today.toISOString())) return `今日 ${short}`;
    if (key === dayKey(yesterday.toISOString())) return `昨日 ${short}`;
    return date.getFullYear() === today.getFullYear()
      ? short
      : `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
  }
  const timeOf = (iso) => {
    const date = new Date(iso);
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  const formatDate = (value) => formatDateValue(value, $date_time_format);
  const rowKey = (entry) => entry.hash ?? "pending";

  /** ノードに絞っているときは、そのノードの文を先に出す（ほかのノードの文は後ろへ）。 */
  function scopedFirst(lines) {
    if (!nodeId) return lines;
    const mine = (line) => line.segments.some((segment) => segment.node?.id === nodeId);
    return [...lines.filter(mine), ...lines.filter((line) => !mine(line))];
  }

  let rows = $derived(
    entries.map((entry, index) => ({
      entry,
      lines: scopedFirst(entryLines(entry, formatDate)),
      day: dayKey(entry.at),
      newDay: index === 0 || dayKey(entries[index - 1].at) !== dayKey(entry.at),
    }))
  );

  function toggleExpanded(entry) {
    const next = new Set(expanded);
    const key = rowKey(entry);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    expanded = next;
  }

  async function toggleBody(entry, id) {
    const key = `${rowKey(entry)}:${id}`;
    if (bodies[key]) {
      const { [key]: _removed, ...rest } = bodies;
      bodies = rest;
      return;
    }
    bodies = { ...bodies, [key]: { loading: true, lines: [] } };
    try {
      const change = await platform.wsHistoryBody(workspacePath, entry.from, entry.to, id);
      bodies = { ...bodies, [key]: { loading: false, lines: change.lines } };
    } catch (err) {
      const { [key]: _removed, ...rest } = bodies;
      bodies = rest;
      showNotice(userErrorMessage(err));
    }
  }

  /** 本文の差分は、変わった行の前後 2 行だけ出す（離れた所は「…」）。 */
  function bodyExcerpt(lines) {
    const keep = new Set();
    lines.forEach((line, index) => {
      if (line.type === "same") return;
      for (let i = Math.max(0, index - 2); i <= Math.min(lines.length - 1, index + 2); i++)
        keep.add(i);
    });
    const result = [];
    let last = -1;
    for (const index of [...keep].sort((a, b) => a - b)) {
      if (last >= 0 && index > last + 1) result.push({ type: "gap", text: "…" });
      result.push(lines[index]);
      last = index;
    }
    return result;
  }

  async function openNode(id) {
    if (!$records?.[id]) {
      showNotice("このノードはいまはありません");
      return;
    }
    const result = await application.navigateToNode(id, { clearFilters: true });
    if (result?.error) {
      showNotice(result.error);
      return;
    }
    closeHistoryView();
  }

  // ── 行の「⋯」 ──

  function menuItemsFor(entry) {
    if (!entry) return [];
    const items = [];
    if (entry.hash && !entry.first && !entry.pending)
      items.push({ title: "この変更だけ取り消す…", action: "revert", icon: MENU_ICON.restore });
    if (!entry.first)
      items.push({ title: "この変更の前に戻す…", action: "before", icon: MENU_ICON.restore });
    if (entry.hash) {
      if (items.length) items.push({ type: "separator" });
      items.push({ title: "印を付ける…", action: "mark", icon: MENU_ICON.today });
      for (const tag of entry.tags)
        items.push({ title: `印「${tag}」を外す`, action: "unmark", tag });
    }
    return items;
  }

  function openMenu(event, entry) {
    menuTrigger = event.currentTarget;
    const box = menuTrigger.getBoundingClientRect();
    menu = {
      show: !(menu.show && menu.entry === entry),
      entry,
      position: { x: box.right, y: box.bottom, position: "left" },
    };
  }
  function closeMenu() {
    menu = { ...menu, show: false };
    menuTrigger?.focus?.();
  }

  async function onMenuAction(item) {
    const entry = menu.entry;
    menu = { ...menu, show: false };
    if (!entry) return;
    if (item.action === "revert" || item.action === "before")
      revision = { entry, action: item.action === "revert" ? "revert" : "restore" };
    else if (item.action === "mark") marking = entry;
    else if (item.action === "unmark") {
      try {
        await platform.wsHistoryMark(workspacePath, entry.hash, item.tag, true);
        showNotice(`印「${item.tag}」を外しました`);
        bumpHistoryEpoch();
      } catch (err) {
        showNotice(userErrorMessage(err));
      }
    }
  }

  async function mark(name) {
    const entry = marking;
    marking = null;
    try {
      await platform.wsHistoryMark(workspacePath, entry.hash, name, false);
      showNotice(`印「${name}」を付けました`);
      bumpHistoryEpoch();
    } catch (err) {
      showNotice(userErrorMessage(err));
    }
  }

  // Esc で閉じる（確認やメニューを出しているときは、そちらが先に受ける）。
  $effect(() => {
    const onKey = (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (revision || marking || menu.show) return;
      event.preventDefault();
      event.stopPropagation();
      closeHistoryView();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  function clearNode() {
    history_view.update((state) => ({ ...state, nodeId: null }));
  }

  // 戻したあと: 通知と「元に戻す」（ふつうの操作と同じく 1 段）。
  function afterRevision(result, label) {
    revision = null;
    bumpHistoryEpoch();
    if (!result?.changed) return;
    const revisionNow = get(workspace_graph)?.revision;
    showNotice(`${label}（${result.changes.length} か所）`, {
      actionLabel: "元に戻す",
      timeout: 15000,
      action: () => {
        if (get(workspace_graph)?.revision !== revisionNow) {
          showNotice(
            "このあとに別の変更があるため、ここからは戻せません。「元に戻す」ボタンを使ってください。"
          );
          return;
        }
        workspace_graph_store.undo().catch(() => {});
      },
    });
  }
</script>

<div
  class="HistoryMask"
  use:modalLayer
  role="presentation"
  data-page-search-skip
  onmousedown={(event) => {
    if (event.target === event.currentTarget) closeHistoryView();
  }}
>
  <div class="HistoryPanel" role="dialog" aria-modal="true" aria-label="変更の履歴">
    <header class="Bar">
      <h2>変更の履歴</h2>
      <input
        class="Search"
        type="search"
        aria-label="履歴を探す"
        placeholder="ノード名・件名・本文"
        data-modal-autofocus
        bind:value={query}
      />
      <select class="Who" aria-label="誰が" bind:value={who}>
        <option value="">誰が: すべて</option>
        <option value="gui">画面</option>
        {#each actors as actor (actor)}
          <option value={`cli:${actor}`}>{actor}</option>
        {/each}
        <option value="external">アプリの外</option>
      </select>
      <CloseButton onclick={closeHistoryView} />
    </header>
    {#if nodeId}
      <div class="Scope" role="group" aria-label="絞り込んでいるノード">
        <span>「{nodeName || "（いまは無いノード）"}」</span>
        <label class="Check"
          ><input type="checkbox" bind:checked={descendants} /> 下のノードも</label
        >
        <button type="button" class="Plain" onclick={clearNode}>すべての履歴を見る</button>
      </div>
    {/if}
    <div class="Feed" bind:this={list} aria-busy={loading ? "true" : "false"}>
      {#if error}
        <p class="Empty" role="alert">{error}</p>
      {:else if loading && !loaded}
        <p class="Empty">
          読み込んでいます…{#if slow}<span class="Slow"
              >はじめて開くときは、ワークスペースのファイルを記録に取り込みます。添付が多い・OneDrive
              などの同期フォルダーにあると、数分かかることがあります。</span
            >{/if}
        </p>
      {:else if !entries.length}
        <p class="Empty">
          {settled.trim() || who || nodeId ? "当てはまる変更はありません" : "まだ変更はありません"}
        </p>
      {/if}
      <ol class="Entries" aria-label="変更（新しい順）">
        {#each rows as row (rowKey(row.entry))}
          {@const entry = row.entry}
          {@const open = expanded.has(rowKey(entry))}
          {@const shown = open ? row.lines : entry.plan ? [] : row.lines.slice(0, LINES_SHOWN)}
          {@const places = row.lines.length + (entry.total - entry.changes.length)}
          {#if row.newDay}
            <li class="Day" aria-hidden="true">{dayLabel(entry.at)}</li>
          {/if}
          <li class="Entry" data-history-entry={entry.hash ?? "pending"}>
            <span class="Time" title={new Date(entry.at).toLocaleString()}>{timeOf(entry.at)}</span>
            <div class="Main">
              <div class="Headline">
                {#if whoLabel(entry)}<span class="Who-{entry.origin} Chip">{whoLabel(entry)}</span
                  >{/if}
                <span class="Subject">{entryHeadline(entry)}</span>
                {#each entry.tags as tag (tag)}<span class="Tag">{tag}</span>{/each}
                {#if entry.pending}<span
                    class="Pending"
                    title="同じ人の変更が続いている間は、1 つにまとめています">続いている変更</span
                  >{/if}
              </div>
              {#if entry.plan}
                <HistoryPlanSummary
                  plan={entry.plan}
                  onnode={openNode}
                  changes={places}
                  changesOpen={open}
                  ontogglechanges={() => toggleExpanded(entry)}
                />
              {/if}
              {#if shown.length}
                <ul class="Lines">
                  {#each shown as line, index (index)}
                    <li>
                      {#each line.segments as segment, segmentIndex (segmentIndex)}
                        {#if "node" in segment}<button
                            type="button"
                            class="NodeLink"
                            onclick={() => openNode(segment.node.id)}>{segment.node.name}</button
                          >{:else}{segment.text}{/if}
                      {/each}
                      {#if line.bodyOf}
                        <button
                          type="button"
                          class="Plain"
                          aria-expanded={bodies[`${rowKey(entry)}:${line.bodyOf}`]
                            ? "true"
                            : "false"}
                          onclick={() => toggleBody(entry, line.bodyOf)}
                          >{bodies[`${rowKey(entry)}:${line.bodyOf}`]
                            ? "本文を閉じる"
                            : "本文を見る"}</button
                        >
                        {@const body = bodies[`${rowKey(entry)}:${line.bodyOf}`]}
                        {#if body}
                          <div class="Body" aria-label="本文の変わった所">
                            {#if body.loading}
                              <span class="Muted">読み込んでいます…</span>
                            {:else}
                              {#each bodyExcerpt(body.lines) as bodyLine, lineIndex (lineIndex)}
                                <div class="BodyLine BodyLine-{bodyLine.type}">
                                  <span class="Mark" aria-hidden="true"
                                    >{bodyLine.type === "add"
                                      ? "+"
                                      : bodyLine.type === "del"
                                        ? "−"
                                        : " "}</span
                                  ><span class="sr-only"
                                    >{bodyLine.type === "add"
                                      ? "足した行: "
                                      : bodyLine.type === "del"
                                        ? "消した行: "
                                        : ""}</span
                                  >{bodyLine.text || " "}
                                </div>
                              {/each}
                            {/if}
                          </div>
                        {/if}
                      {/if}
                    </li>
                  {/each}
                </ul>
              {/if}
              {#if !entry.plan && (row.lines.length > LINES_SHOWN || entry.total > entry.changes.length)}
                <button type="button" class="Plain More" onclick={() => toggleExpanded(entry)}>
                  {open
                    ? "閉じる"
                    : `ほか ${row.lines.length - LINES_SHOWN + (entry.total - entry.changes.length)} か所`}
                </button>
              {/if}
            </div>
            {#if menuItemsFor(entry).length}
              <button
                type="button"
                class="Dots"
                data-task-menu-trigger
                aria-label="この変更の操作"
                aria-haspopup="menu"
                aria-expanded={menu.show && menu.entry === entry ? "true" : "false"}
                onclick={(event) => openMenu(event, entry)}>⋯</button
              >
            {/if}
          </li>
        {/each}
        {#if more}
          <li class="Day" bind:this={sentinel}>
            {#if loadingMore}読み込んでいます…{:else}<button
                type="button"
                class="Plain"
                onclick={loadMore}>さらに前を見る</button
              >{/if}
          </li>
        {/if}
      </ol>
    </div>
  </div>
</div>
<TaskMenu
  show={menu.show}
  position={menu.position}
  menuItems={menuItemsFor(menu.entry)}
  onaction={onMenuAction}
  onclose={closeMenu}
/>
{#if revision}
  <HistoryRevisionDialog
    entry={revision.entry}
    action={revision.action}
    {workspacePath}
    scopeId={nodeId && descendants ? nodeId : null}
    oncancel={() => (revision = null)}
    ondone={afterRevision}
    onnode={openNode}
  />
{/if}
{#if marking}
  <HistoryMarkDialog oncancel={() => (marking = null)} onsubmit={mark} />
{/if}

<style>
  .HistoryMask {
    position: fixed;
    inset: 0;
    z-index: 1000;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 6vh;
    background-color: var(--scrim);
  }
  .HistoryPanel {
    display: flex;
    flex-direction: column;
    width: min(760px, 94vw);
    max-height: 86vh;
    overflow: hidden;
    border: 1px solid var(--border-default);
    border-radius: var(--shape-md);
    background-color: var(--canvas-default);
    box-shadow: var(--shadow-dialog);
  }
  .Bar {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    padding: var(--sp2) var(--sp3);
    border-bottom: 1px solid var(--border-muted);
  }
  h2 {
    flex: none;
    margin: 0 var(--sp2) 0 0;
    font-size: var(--font-title-sm, 1rem);
    font-weight: 600;
  }
  .Search,
  .Who {
    min-height: calc(var(--tap-min) - 6px);
    padding: 0 var(--sp2);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
    background: var(--canvas-default);
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-label-md);
  }
  .Search {
    flex: 1 1 auto;
    min-width: 0;
  }
  .Who {
    flex: none;
    max-width: 12em;
  }
  .Search:focus-visible,
  .Who:focus-visible,
  .Plain:focus-visible,
  .NodeLink:focus-visible,
  .Dots:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
  .Scope {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp3);
    padding: var(--sp1) var(--sp3);
    border-bottom: 1px solid var(--border-muted);
    font-size: var(--font-label-md);
  }
  .Check {
    display: inline-flex;
    align-items: center;
    gap: var(--sp1);
    color: var(--fg-muted);
  }
  .Feed {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 0 0 var(--sp2);
  }
  .Empty {
    margin: 0;
    padding: var(--sp4) var(--sp3);
    color: var(--fg-muted);
    font-size: var(--font-body-sm);
  }
  .Slow {
    display: block;
    margin-top: var(--sp2);
    max-width: 36em;
  }
  .Entries {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .Day {
    padding: var(--sp2) var(--sp3) var(--sp1);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
  .Entry {
    display: grid;
    grid-template-columns: 3.2em minmax(0, 1fr) auto;
    gap: var(--sp2);
    align-items: start;
    padding: var(--sp2) var(--sp3);
    border-top: 1px solid var(--border-muted);
  }
  .Time {
    padding-top: 2px;
    color: var(--fg-muted);
    font-size: var(--font-label-md);
    font-variant-numeric: tabular-nums;
  }
  .Main {
    min-width: 0;
  }
  /* 長い件名でも、誰の変更かの印と同じ行から書き始めて文として折り返す */
  .Headline {
    font-size: var(--font-body-md);
    overflow-wrap: anywhere;
  }
  .Headline > :not(:last-child) {
    margin-right: var(--sp1);
  }
  .Chip,
  .Tag,
  .Pending {
    padding: 0 var(--sp2);
    border-radius: var(--shape-xs);
    font-size: var(--font-label-sm);
    display: inline-block;
    line-height: 1.7;
    white-space: nowrap;
  }
  .Chip {
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 18%, transparent);
  }
  .Who-cli {
    background-color: color-mix(in srgb, var(--accent-fg) 22%, transparent);
  }
  .Who-external {
    background-color: color-mix(in srgb, var(--theme-color-Warning-main) 24%, transparent);
  }
  .Tag {
    border-radius: 999px;
    background-color: color-mix(in srgb, var(--theme-color-Warning-main) 30%, transparent);
  }
  .Pending {
    color: var(--fg-muted);
    border: 1px dashed var(--border-default);
  }
  .Lines {
    margin: var(--sp1) 0 0;
    padding-left: 1.1em;
    font-size: var(--font-body-sm);
  }
  .Lines li {
    margin: 2px 0;
    overflow-wrap: anywhere;
  }
  .NodeLink,
  .Plain {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent-fg);
    font: inherit;
    cursor: pointer;
  }
  .NodeLink {
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .Plain {
    margin-left: var(--sp2);
    font-size: var(--font-label-md);
  }
  .More {
    margin: var(--sp1) 0 0 1.1em;
  }
  .Body {
    margin: var(--sp1) 0 var(--sp1);
    padding: var(--sp1) var(--sp2);
    border-radius: var(--shape-sm);
    background-color: var(--canvas-subtle, var(--hover-bg));
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--font-label-md);
    white-space: pre-wrap;
  }
  .BodyLine-add {
    background-color: color-mix(in srgb, var(--success-fg) 18%, transparent);
  }
  .BodyLine-del {
    background-color: color-mix(in srgb, var(--danger-fg) 18%, transparent);
  }
  .BodyLine-gap {
    color: var(--fg-muted);
  }
  .Mark {
    display: inline-block;
    width: 1.2em;
    color: var(--fg-muted);
  }
  .Muted {
    color: var(--fg-muted);
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  .Dots {
    width: var(--tap-min);
    height: calc(var(--tap-min) - 8px);
    border: 0;
    border-radius: var(--shape-sm);
    background: transparent;
    color: var(--fg-muted);
    font-size: 1.1rem;
    cursor: pointer;
  }
  .Dots:hover {
    background-color: var(--hover-bg);
  }
</style>
