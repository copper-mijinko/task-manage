<script>
  import Modal from "@lib/primitives/Modal.svelte";
  import NodePicker from "@features/tasks/components/NodePicker.svelte";
  import { getContext } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import { nodePathLabels } from "@features/tasks/utils/node_search";
  import * as platform from "@lib/ipc/platform";
  import { workspace_graph_store } from "@features/workspace/stores/graph";
  import { userErrorMessage } from "@lib/utils/error_messages";
  import { entryTitle, revisionLine } from "@features/history/utils/describe";

  /**
   * 履歴から戻す・取り消す前の確認。すぐには変えず、まず「いまから何が変わるか」を見せる
   * （段階 19 の dry-run と同じ中身）。範囲はワークスペース全体か、あるノードの下だけ。
   *
   * @typedef {Object} Props
   * @property {any} entry 履歴の 1 件
   * @property {"restore" | "revert"} action restore: この変更の前に戻す / revert: この変更だけ取り消す
   * @property {string} workspacePath
   * @property {string | null} [scopeId] 最初に選んでおくノード（履歴をノードで絞っているとき）
   * @property {() => void} [oncancel]
   * @property {(result: any, label: string) => void} [ondone]
   * @property {(id: string) => void} [onnode]
   */
  /** @type {Props} */
  let { entry, action, workspacePath, scopeId = null, oncancel, ondone, onnode } = $props();

  const application = getContext(TREEGRID_APPLICATION);
  const records = application.records;
  const tree = application.tree;

  // 履歴をノードで絞って開いたときは、そのノードの下だけを最初に選ぶ。
  // svelte-ignore state_referenced_locally
  let under = $state(scopeId);
  let picking = $state(false);
  let preview = $state(null);
  let loading = $state(true);
  let error = $state("");
  let busy = $state(false);

  let label = $derived(entryTitle(entry));
  let when = $derived(
    new Date(entry.at).toLocaleString([], {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
  );
  let title = $derived(action === "revert" ? `「${label}」だけ取り消す` : `「${label}」の前に戻す`);
  let rev = $derived(action === "revert" ? entry.hash : entry.from);
  let underName = $derived(under ? ($records?.[under]?.name ?? "") : "");
  let candidates = $derived.by(() => {
    const paths = nodePathLabels($tree?.data);
    return Object.values($records ?? {}).map((record) => ({
      id: record.id,
      name: record.name,
      path: paths[record.id] ?? "",
    }));
  });

  let generation = 0;
  async function load() {
    const mine = ++generation;
    loading = true;
    error = "";
    try {
      const result = await platform.wsHistoryRevision(workspacePath, {
        action,
        rev,
        ...(under ? { under } : {}),
        dryRun: true,
      });
      if (mine === generation) preview = result;
    } catch (err) {
      if (mine === generation) {
        preview = null;
        error = userErrorMessage(err);
      }
    } finally {
      if (mine === generation) loading = false;
    }
  }
  $effect(() => {
    void [under, rev, action];
    void load();
  });

  let blocked = $derived(
    Boolean(preview?.conflicts?.length || preview?.problems?.length || !preview?.changes?.length)
  );

  async function confirm() {
    if (blocked || busy) return;
    busy = true;
    try {
      const reason = action === "revert" ? `「${label}」` : `「${label}」の前に戻す`;
      const result = await workspace_graph_store.revise({
        action,
        rev,
        ...(under ? { under } : {}),
        reason,
      });
      const within = under ? `「${underName}」の下を` : "";
      ondone?.(
        result,
        action === "revert"
          ? `${within}「${label}」を取り消しました`
          : `${within}「${label}」の前に戻しました`
      );
    } catch (err) {
      error = userErrorMessage(err);
    } finally {
      busy = false;
    }
  }
</script>

<Modal show toggle={() => oncancel?.()} width="34rem" height="auto" label={title}>
  <div class="Revision">
    <h2>{title}</h2>
    <p class="When">{when} の変更</p>
    <div class="Range" role="radiogroup" aria-label="戻す範囲">
      <span>戻す範囲:</span>
      <div class="ui-segmented">
        <button
          type="button"
          role="radio"
          class="ui-segment"
          aria-checked={under || picking ? "false" : "true"}
          onclick={() => {
            under = null;
            picking = false;
          }}>ワークスペース全体</button
        >
        <button
          type="button"
          role="radio"
          class="ui-segment"
          aria-checked={under || picking ? "true" : "false"}
          onclick={() => (picking = true)}
          >{under ? `「${underName}」の下だけ` : "ノードの下だけ…"}</button
        >
      </div>
    </div>
    {#if picking}
      <div class="Picker">
        <NodePicker
          {candidates}
          value={under ?? ""}
          label="どのノードの下を戻すか"
          onchange={({ id }) => {
            under = id;
            picking = false;
          }}
        />
      </div>
    {/if}
    <div class="Preview" role="status" aria-live="polite">
      {#if loading}
        <p class="Muted">いまから何が変わるかを調べています…</p>
      {:else if error}
        <p class="Error">{error}</p>
      {:else if preview}
        {#if preview.conflicts.length}
          <p class="Error">
            このあとに同じノードが変わっているため、取り消せません:
            {preview.conflicts.map((item) => `「${item.name}」`).join("・")}。
            「この変更の前に戻す」なら、そのあとの変更もまとめて戻せます。
          </p>
        {:else if preview.problems.length}
          <p class="Error">{preview.problems.join("\n")}</p>
        {:else if !preview.changes.length}
          <p class="Muted">戻すものはありません（いまと同じです）。</p>
        {:else}
          <p class="Lead">いまから次の {preview.changes.length} か所が変わります</p>
          <ul class="Changes">
            {#each preview.changes as change (change.id)}
              <li>
                {#each revisionLine(change) as segment, index (index)}
                  {#if "node" in segment}<button
                      type="button"
                      class="NodeLink"
                      onclick={() => onnode?.(segment.node.id)}>{segment.node.name}</button
                    >{:else}{segment.text}{/if}
                {/each}
              </li>
            {/each}
          </ul>
          {#if preview.outside.length}
            <div class="Outside" role="note">
              <strong>下の外にも影響があります:</strong>
              <ul>
                {#each preview.outside as item (item.id)}
                  <li>
                    「{item.name}」が{item.leaves.length
                      ? `「${item.leaves.map((ref) => ref.name).join("・")}」から外れる`
                      : ""}{item.leaves.length && item.joins.length ? "・" : ""}{item.joins.length
                      ? `「${item.joins.map((ref) => ref.name).join("・")}」に入る`
                      : ""}
                  </li>
                {/each}
              </ul>
            </div>
          {/if}
        {/if}
      {/if}
    </div>
    {#if !blocked}
      <p class="Note">
        {action === "revert"
          ? "取り消した"
          : "戻した"}あとも、いまの状態は履歴に残ります。すぐなら「元に戻す」（Ctrl+Z）で戻せます。
      </p>
    {/if}
    <div class="ui-dialog-actions">
      <button type="button" class="ui-action" onclick={() => oncancel?.()}>やめる</button>
      <button
        type="button"
        class="ui-action primary"
        disabled={blocked || loading || busy}
        onclick={confirm}
        >{preview?.changes?.length && !blocked
          ? `${preview.changes.length} か所を${action === "revert" ? "取り消す" : "戻す"}`
          : action === "revert"
            ? "取り消す"
            : "戻す"}</button
      >
    </div>
  </div>
</Modal>

<style>
  .Revision {
    padding: var(--sp4);
    color: var(--fg-default);
    background: var(--canvas-default);
  }
  h2 {
    margin: 0;
    padding-right: var(--modal-close-space);
    font-size: var(--font-title-md);
    overflow-wrap: anywhere;
  }
  .When,
  .Muted,
  .Note {
    margin: var(--sp1) 0 var(--sp2);
    color: var(--fg-muted);
    font-size: var(--font-label-md);
  }
  .Range {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp2);
    margin: var(--sp2) 0;
    font-size: var(--font-label-md);
  }
  .Picker {
    margin-bottom: var(--sp2);
  }
  .Preview {
    max-height: 40vh;
    overflow: auto;
  }
  .Lead {
    margin: var(--sp2) 0 var(--sp1);
    font-size: var(--font-body-sm);
  }
  .Changes {
    margin: 0;
    padding-left: 1.2em;
    font-size: var(--font-body-sm);
  }
  .Changes li {
    margin: 2px 0;
  }
  .NodeLink {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent-fg);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }
  .Outside {
    margin-top: var(--sp2);
    padding: var(--sp2);
    border-radius: var(--shape-sm);
    background-color: color-mix(in srgb, var(--theme-color-Warning-main) 18%, transparent);
    font-size: var(--font-body-sm);
  }
  .Outside ul {
    margin: var(--sp1) 0 0;
    padding-left: 1.2em;
  }
  .Error {
    margin: var(--sp2) 0;
    color: var(--danger-fg);
    font-size: var(--font-body-sm);
    white-space: pre-line;
  }
</style>
