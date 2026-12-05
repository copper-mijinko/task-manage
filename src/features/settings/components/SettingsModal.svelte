<script lang="ts">
  import Modal from "@lib/primitives/Modal.svelte";
  import CloseButton from "@lib/primitives/CloseButton.svelte";
  import SegmentedControl from "@lib/primitives/SegmentedControl.svelte";
  import Switch from "@lib/primitives/Switch.svelte";
  import {
    date_time_format,
    tree_ancestors,
    tree_row_numbers,
    tree_stack_limit,
    TREE_STACK_LIMIT_DEFAULT,
    TREE_STACK_LIMIT_MAX,
    TREE_STACK_LIMIT_MIN,
    ui_density,
    type DateFormat,
    type TreeAncestors,
    type UiDensity,
  } from "@stores/preferences";
  import { formatDate, formatTime } from "@lib/utils/datetime_shortcuts";
  import { windowZoom } from "@lib/ipc/platform";
  let zoomPercent = $state(100);
  async function changeZoom(action: "in" | "out" | "reset") {
    zoomPercent = await windowZoom(action);
  }

  interface Props {
    show?: boolean;
    toggle: () => void;
  }

  let { show = false, toggle }: Props = $props();

  type CategoryId = "appearance" | "datetime-format" | "about";

  type Category = {
    id: CategoryId;
    label: string;
  };

  const categories: Category[] = [
    {
      id: "appearance",
      label: "外観",
    },
    {
      id: "datetime-format",
      label: "日時フォーマット",
    },
    {
      id: "about",
      label: "バージョン情報",
    },
  ];

  const appVersion = __APP_VERSION__;
  const appName = __APP_NAME__;

  let selected: CategoryId = $state(categories[0].id);

  // Reset selection + refresh preview every time the modal opens.
  let now = $state(new Date());

  const formatOptions = [
    { value: "slash", label: "2026/05/26" },
    { value: "iso", label: "2026-05-26" },
    { value: "japanese", label: "2026年5月26日" },
  ];

  const densityOptions = [
    { value: "comfortable", label: "標準" },
    { value: "compact", label: "コンパクト" },
  ];

  function handleFormatChange(event: { value: string }) {
    date_time_format.set(event.value as DateFormat);
  }

  const ancestorOptions = [
    { value: "stack", label: "積む" },
    { value: "trail", label: "パンくず" },
  ];
  function handleAncestorsChange(event: { value: string }) {
    tree_ancestors.set(event.value as TreeAncestors);
  }
  // 打っている途中（空など）は決めず、欄を出るか Enter で決める。決められない値は元に戻す。
  // 「制限なし」を外したら、その前に使っていた数に戻す。
  let lastStackLimit = $state(TREE_STACK_LIMIT_DEFAULT);
  $effect.pre(() => {
    if ($tree_stack_limit > 0) lastStackLimit = $tree_stack_limit;
  });
  function commitStackLimit(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const value = Number(input.value);
    if (value >= TREE_STACK_LIMIT_MIN) tree_stack_limit.set(value);
    input.value = String(lastStackLimit);
  }
  function toggleUnlimited(unlimited: boolean) {
    tree_stack_limit.set(unlimited ? 0 : lastStackLimit);
  }
  function handleDensityChange(event: { value: string }) {
    ui_density.set(event.value as UiDensity);
  }
  $effect.pre(() => {
    if (show) void windowZoom("get").then((value) => (zoomPercent = value));
  });
  $effect.pre(() => {
    if (show) {
      now = new Date();
      selected = categories[0].id;
    }
  });
  let previewDate = $derived(formatDate(now, $date_time_format));
  let previewTime = $derived(formatTime(now, $date_time_format));
</script>

<!-- 項目は少ないので、中身に見合う大きさにする（以前は画面の 8 割で、下半分が空いていた）。 -->
<Modal
  {show}
  {toggle}
  width="min(46rem, 90%)"
  height="min(32rem, 85%)"
  label="設定"
  closeButton={false}
>
  <div class="Container">
    <header class="Header">
      <h2 class="Title">設定</h2>
      <CloseButton onclick={toggle} />
    </header>

    <div class="Body">
      <nav class="Sidebar" aria-label="設定カテゴリ">
        <ul class="CategoryList">
          {#each categories as cat (cat.id)}
            <li>
              <button
                type="button"
                class="CategoryRow"
                class:Selected={selected === cat.id}
                aria-current={selected === cat.id ? "page" : undefined}
                onclick={() => (selected = cat.id)}
              >
                <span class="CategoryLabel">{cat.label}</span>
              </button>
            </li>
          {/each}
        </ul>
      </nav>

      <section class="Detail" aria-live="polite">
        {#if selected === "appearance"}
          <header class="DetailHeader">
            <h3 class="DetailTitle">外観</h3>
          </header>

          <div class="Field">
            <span class="FieldLabel">表示密度</span>
            <SegmentedControl
              options={densityOptions}
              value={$ui_density}
              ariaLabel="表示密度"
              size="md"
              onchange={handleDensityChange}
            />
          </div>

          <div class="Field">
            <span class="FieldLabel">一覧の行番号</span>
            <!-- オン・オフは「今日に入れる」と同じスイッチ（Switch）にそろえる。 -->
            <Switch
              checked={$tree_row_numbers}
              ariaLabel="一覧の行番号"
              onchange={(next) => tree_row_numbers.set(next)}
            />
          </div>

          <div class="Field">
            <span class="FieldLabel">一覧の上の階層</span>
            <SegmentedControl
              options={ancestorOptions}
              value={$tree_ancestors}
              ariaLabel="一覧の上の階層"
              size="md"
              onchange={handleAncestorsChange}
            />
          </div>

          {#if $tree_ancestors === "stack"}
            <div class="Field">
              <label class="FieldLabel" for="settings-stack-limit">積む段数（最大）</label>
              <div class="FieldControls">
                <input
                  id="settings-stack-limit"
                  class="NumberInput"
                  type="number"
                  min={TREE_STACK_LIMIT_MIN}
                  max={TREE_STACK_LIMIT_MAX}
                  step="1"
                  value={lastStackLimit}
                  disabled={$tree_stack_limit === 0}
                  onchange={commitStackLimit}
                />
                <span class="FieldUnit">段</span>
                <span class="UnlimitedSwitch">
                  <Switch
                    checked={$tree_stack_limit === 0}
                    label="制限なし"
                    onchange={toggleUnlimited}
                  />
                </span>
              </div>
            </div>
          {/if}

          <div class="Field">
            <span class="FieldLabel" id="settings-zoom-label">表示倍率</span>
            <!-- マップの拡大・縮小と同じ形（−・倍率・＋）。倍率を押すと 100% に戻す。 -->
            <div class="ZoomControls" role="group" aria-labelledby="settings-zoom-label">
              <button
                type="button"
                class="ZoomTool"
                aria-label="縮小"
                title="縮小"
                onclick={() => changeZoom("out")}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true"
                  ><circle cx="10.5" cy="10.5" r="6.5" /><path
                    d="M15.5 15.5L20 20M7.5 10.5h6"
                  /></svg
                >
              </button>
              <button
                type="button"
                class="ZoomTool ZoomValue"
                aria-label={`表示倍率 ${zoomPercent}%（押すと 100% に戻す）`}
                title="100%"
                onclick={() => changeZoom("reset")}>{zoomPercent}%</button
              >
              <button
                type="button"
                class="ZoomTool"
                aria-label="拡大"
                title="拡大"
                onclick={() => changeZoom("in")}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true"
                  ><circle cx="10.5" cy="10.5" r="6.5" /><path
                    d="M15.5 15.5L20 20M7.5 10.5h6M10.5 7.5v6"
                  /></svg
                >
              </button>
            </div>
          </div>
        {:else if selected === "datetime-format"}
          <header class="DetailHeader">
            <h3 class="DetailTitle">日時フォーマット</h3>
          </header>

          <div class="Field">
            <span class="FieldLabel">日付の表記</span>
            <SegmentedControl
              options={formatOptions}
              value={$date_time_format}
              ariaLabel="日付・時刻フォーマット"
              size="md"
              onchange={handleFormatChange}
            />
          </div>

          <div class="Preview">
            <span class="PreviewLabel">プレビュー</span>
            <div class="PreviewRow">
              <span class="PreviewKey">日付 (Ctrl+;)</span>
              <code class="PreviewValue">{previewDate}</code>
            </div>
            <div class="PreviewRow">
              <span class="PreviewKey">時刻 (Ctrl+:)</span>
              <code class="PreviewValue">{previewTime}</code>
            </div>
          </div>
        {:else if selected === "about"}
          <header class="DetailHeader">
            <h3 class="DetailTitle">バージョン情報</h3>
          </header>

          <dl class="AboutList">
            <div class="AboutRow">
              <dt class="AboutKey">アプリ名</dt>
              <dd class="AboutValue">{appName}</dd>
            </div>
            <div class="AboutRow">
              <dt class="AboutKey">バージョン</dt>
              <dd class="AboutValue"><code>{appVersion}</code></dd>
            </div>
          </dl>
        {/if}
      </section>
    </div>
  </div>
</Modal>

<style>
  .Container {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    background-color: var(--theme-color-Main-light);
    border-radius: var(--shape-md);
    overflow: hidden;
  }
  .Header {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    padding: var(--sp3) var(--sp4);
    border-bottom: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 20%, transparent);
    background-color: var(--theme-color-Main-main);
    flex-shrink: 0;
  }
  .Title {
    flex: 1 1 auto;
    margin: 0;
    font-size: var(--font-title-md);
    font-weight: 600;
    color: var(--theme-color-Sub-main);
  }

  .Body {
    display: flex;
    flex: 1 1 auto;
    min-height: 0;
  }

  .Sidebar {
    flex: 0 0 13.5rem;
    min-width: 0;
    border-right: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 18%, transparent);
    background-color: var(--theme-color-Main-main);
    overflow-y: auto;
    padding: var(--sp2) 0;
  }
  .CategoryList {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .CategoryRow {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: var(--sp2) var(--sp3);
    border: none;
    background: transparent;
    color: var(--theme-color-Sub-light);
    cursor: pointer;
    text-align: left;
    border-left: 3px solid transparent;
    transition: background-color 0.12s ease;
  }
  .CategoryRow:hover {
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 8%, transparent);
  }
  .CategoryRow:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .CategoryRow.Selected {
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 12%, transparent);
    border-left-color: var(--theme-color-Primary-main);
  }
  .CategoryLabel {
    font-size: var(--font-body-md);
    font-weight: 500;
    color: var(--theme-color-Sub-light);
  }

  .Detail {
    flex: 1 1 auto;
    min-width: 0;
    overflow-y: auto;
    padding: var(--sp4) var(--sp4) var(--sp4);
    display: flex;
    flex-direction: column;
    gap: var(--sp3);
  }
  .DetailHeader {
    display: flex;
    flex-direction: column;
    gap: var(--sp1);
  }
  .DetailTitle {
    margin: 0;
    font-size: var(--font-title-md);
    font-weight: 600;
    color: var(--theme-color-Sub-light);
  }

  .FieldControls {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    flex-shrink: 0;
  }
  .Field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp3);
    /* 項目ごとの箱はやめ、区切り線で並べる。 */
    padding: var(--sp3) 0;
    border-bottom: 1px solid var(--border-muted);
  }
  .FieldLabel {
    font-size: var(--font-body-md);
    font-weight: 500;
    color: var(--theme-color-Sub-light);
  }
  .NumberInput {
    width: 4rem;
    padding: var(--sp1) var(--sp2);
    font: inherit;
    font-size: var(--font-body-md);
    color: var(--theme-color-Sub-light);
    background: var(--theme-color-Main-dark);
    border: 1px solid var(--theme-color-Sub-dark);
    border-radius: var(--shape-xs);
    text-align: right;
  }
  .NumberInput:disabled {
    opacity: 0.5;
  }
  .FieldUnit {
    font-size: var(--font-body-md);
    color: var(--theme-color-Sub-light);
  }
  .UnlimitedSwitch {
    margin-left: var(--sp2);
  }

  .Preview {
    display: flex;
    flex-direction: column;
    gap: var(--sp1);
    padding: var(--sp3);
    border: 1px dashed color-mix(in srgb, var(--theme-color-Sub-main) 28%, transparent);
    border-radius: var(--shape-sm);
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 4%, transparent);
  }
  .PreviewLabel {
    font-size: var(--font-label-sm);
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--theme-color-Sub-main);
  }
  .PreviewRow {
    display: flex;
    align-items: center;
    gap: var(--sp3);
    padding: var(--sp1) 0;
  }
  .PreviewKey {
    flex: 0 0 6rem;
    font-size: var(--font-body-sm);
    color: var(--theme-color-Sub-main);
  }
  .PreviewValue {
    padding: 2px var(--sp2);
    border-radius: var(--shape-xs);
    background-color: var(--theme-color-Main-light);
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 18%, transparent);
    font-family: "Consolas", "Courier New", monospace;
    font-size: var(--font-body-sm);
    color: var(--theme-color-Sub-light);
  }

  .AboutList {
    display: flex;
    flex-direction: column;
    gap: 0;
    margin: 0;
    padding: 0;
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 18%, transparent);
    border-radius: var(--shape-sm);
    background-color: var(--theme-color-Main-main);
    overflow: hidden;
  }
  .AboutRow {
    display: flex;
    align-items: center;
    gap: var(--sp3);
    padding: var(--sp2) var(--sp3);
    border-top: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 12%, transparent);
  }
  .AboutRow:first-child {
    border-top: none;
  }
  .AboutKey {
    flex: 0 0 6rem;
    margin: 0;
    font-size: var(--font-body-sm);
    font-weight: 500;
    color: var(--theme-color-Sub-main);
  }
  .AboutValue {
    flex: 1 1 auto;
    margin: 0;
    font-size: var(--font-body-md);
    color: var(--theme-color-Sub-light);
  }
  .AboutValue code {
    padding: 2px var(--sp2);
    border-radius: var(--shape-xs);
    background-color: var(--theme-color-Main-light);
    border: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 18%, transparent);
    font-family: "Consolas", "Courier New", monospace;
    font-size: var(--font-body-sm);
  }
  .ZoomControls {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  /* マップのツールバーの拡大・縮小（.MapTool）と同じ作り（決まり H）。 */
  .ZoomTool {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: var(--tap-min);
    min-height: var(--tap-min);
    padding: 0;
    border: 0;
    border-radius: var(--shape-sm);
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    cursor: pointer;
  }
  .ZoomTool svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentcolor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .ZoomTool:hover {
    background-color: var(--hover-bg);
    color: var(--fg-default);
  }
  .ZoomTool:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .ZoomValue {
    min-width: 3.25rem;
    font-size: var(--font-label-md);
    font-variant-numeric: tabular-nums;
  }
</style>
