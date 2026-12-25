<script>
  import * as platform from "@lib/ipc/platform";
  import { workspace_graph, workspace_graph_store } from "@features/workspace/stores/graph";
  import { history_epoch, openHistoryView } from "@features/history/stores/history";
  import { changeLines, entryHeadline, whoLabel } from "@features/history/utils/describe";
  import { date_time_format } from "@stores/preferences";
  import { formatDateValue } from "@lib/utils/datetime_shortcuts";
  import { onDestroy, untrack } from "svelte";

  /**
   * 属性の欄の「履歴」。このノードの最近の変更を、変更の履歴と同じ文で 3 件出す。
   * 「すべて見る」で、変更の履歴をこのノード（と下のノード）に絞って開く。
   *
   * @typedef {Object} Props
   * @property {string} nodeId
   */
  /** @type {Props} */
  let { nodeId } = $props();

  const SHOWN = 3;
  const RELOAD_MS = 1000;

  let items = $state([]);
  let more = $state(false);
  let loading = $state(true);
  // 一度読み終えたら、読み直しの間も前の結果（0 件なら「ありません」）を出したままにする。
  let loaded = $state(false);
  let unavailable = $state("");

  let workspacePath = $derived($workspace_graph_store.workspacePath);

  let generation = 0;
  async function load() {
    if (!workspacePath || !nodeId) {
      loading = false;
      return;
    }
    const mine = ++generation;
    loading = true;
    try {
      const page = await platform.wsHistoryList(workspacePath, {
        nodeId,
        descendants: false,
        limit: SHOWN,
        passive: true,
      });
      if (mine !== generation) return;
      items = page.entries.slice(0, SHOWN);
      more = page.more || page.entries.length > SHOWN;
      unavailable = "";
    } catch {
      if (mine !== generation) return;
      items = [];
      unavailable = "履歴を読めません";
    } finally {
      if (mine === generation) {
        loading = false;
        loaded = true;
      }
    }
  }
  $effect(() => {
    void [nodeId, workspacePath, $history_epoch];
    untrack(() => void load());
  });
  // このノードを変えたら、少し待って読み直す（変更が続く間は待つ）。
  let timer;
  let lastRevision = $workspace_graph?.revision;
  $effect(() => {
    const current = $workspace_graph?.revision;
    if (current === lastRevision) return;
    lastRevision = current;
    clearTimeout(timer);
    timer = setTimeout(() => void load(), RELOAD_MS);
  });
  onDestroy(() => clearTimeout(timer));

  const pad = (value) => String(value).padStart(2, "0");
  function when(iso) {
    const date = new Date(iso);
    const today = new Date();
    const same = date.toDateString() === today.toDateString();
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return same ? `今日 ${time}` : `${date.getMonth() + 1}/${date.getDate()} ${time}`;
  }
  /** このノードについての文だけ（ノード名は省く）。 */
  function summary(entry) {
    const own = entry.changes.filter((change) => change.id === nodeId);
    const lines = (own.length ? own : entry.changes.slice(0, 1)).flatMap((change) =>
      changeLines(change, (value) => formatDateValue(value, $date_time_format))
    );
    const texts = lines.map((line) =>
      line.segments
        .map((segment) =>
          "node" in segment ? (own.length ? "" : segment.node.name) : segment.text
        )
        .join("")
        .replace(/^\s*[をのに]\s*/, "")
        .trim()
    );
    const rest = texts.length - 2;
    return texts.slice(0, 2).join("、") + (rest > 0 ? `（ほか ${rest} 件）` : "");
  }
</script>

<div class="NodeHistory">
  <h3>履歴</h3>
  {#if loading && !loaded}
    <p class="Muted">読み込んでいます…</p>
  {:else if unavailable}
    <p class="Muted">{unavailable}</p>
  {:else if !items.length}
    <p class="Muted">まだ変更はありません</p>
  {:else}
    <ul>
      {#each items as entry (entry.hash ?? "pending")}
        <li>
          <span class="When"
            >{when(entry.at)}{#if whoLabel(entry)}<span class="Who">・{whoLabel(entry)}</span
              >{/if}</span
          >
          <span class="What">{summary(entry) || entryHeadline(entry)}</span>
        </li>
      {/each}
    </ul>
  {/if}
  <button type="button" class="All" onclick={() => openHistoryView(nodeId)}
    >{more ? "すべて見る" : "変更の履歴を開く"}</button
  >
</div>

<style>
  /* 詳細の概要の節の見出し（所属する場所・リンク元）と同じ大きさ・色。 */
  h3 {
    margin: var(--sp5) 0 var(--sp1);
    color: var(--fg-muted);
    font-size: var(--font-label-md);
    font-weight: 600;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* 狭い欄なので、いつ・誰が を 1 行目に、何を を 2 行目に置く */
  li {
    display: flex;
    flex-direction: column;
    padding: 3px var(--sp2);
    font-size: var(--font-label-md);
  }
  .When {
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-variant-numeric: tabular-nums;
  }
  .What {
    overflow-wrap: anywhere;
  }
  .Muted {
    margin: 0;
    padding: 0 var(--sp2);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
  .All {
    margin: var(--sp1) var(--sp2) 0;
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent-fg);
    font: inherit;
    font-size: var(--font-label-md);
    cursor: pointer;
  }
  .All:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
</style>
