<script>
  /**
   * 名前の前に付ける、置き場所の印。一覧・カラム・マップで同じ形にする。
   *
   * - shared: 同じノードが複数の場所にある（多親）。分かれる線の絵と数。コピーで増えた
   *   別ノードとは、この印で見分ける
   * - inbox: Inbox（入れたものの置き場。ほかのノードと役割が違う）
   * - knowledge: ナレッジの置き場所（「ナレッジにも置く」の行き先）
   * - none: 印なし。`reserve` なら、名前の開始位置をそろえる枠だけ残す（一覧の行）
   *
   * @typedef {"shared" | "inbox" | "knowledge" | "none"} PlaceMarkKind
   */
  /**
   * `decorative`: 押せる名前の中に置くとき。読み上げの名前に混ざらないよう絵として隠す
   * （説明はその名前の title に入れる）。
   * @type {{ kind?: PlaceMarkKind, places?: string[], reserve?: boolean, decorative?: boolean }}
   */
  let { kind = "none", places = [], reserve = false, decorative = false } = $props();
  let role = $derived(decorative ? undefined : "img");
  let sharedLabel = $derived(`同じノードが${places.length}か所にあります: ${places.join(" / ")}`);
</script>

{#if kind === "shared"}
  <span
    class="SharedMark"
    {role}
    aria-label={decorative ? undefined : sharedLabel}
    aria-hidden={decorative ? "true" : undefined}
    title={sharedLabel}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M7.5 12h3.5l5-5.5M11 12l5 5.5"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <circle cx="5" cy="12" r="2.8" fill="currentColor" />
      <circle cx="18" cy="6" r="2.4" fill="currentColor" />
      <circle cx="18" cy="18" r="2.4" fill="currentColor" />
    </svg>
    <span class="SharedMarkCount">{places.length}</span>
  </span>
{:else if kind === "inbox"}
  <span
    class="SharedMarkSingle InboxMark"
    {role}
    aria-label={decorative ? undefined : "Inbox"}
    aria-hidden={decorative ? "true" : undefined}
    title="Inbox"
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M3 12L5.5 5.5C5.7 4.9 6.3 4.5 7 4.5H17C17.7 4.5 18.3 4.9 18.5 5.5L21 12V18C21 18.6 20.6 19 20 19H4C3.4 19 3 18.6 3 18V12Z"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linejoin="round"
      />
      <path
        d="M3 12H8L9.5 14H14.5L16 12H21"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </span>
{:else if kind === "knowledge"}
  <span
    class="SharedMarkSingle InboxMark"
    {role}
    aria-label={decorative ? undefined : "ナレッジの置き場所"}
    aria-hidden={decorative ? "true" : undefined}
    title="ナレッジの置き場所"
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Z"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linejoin="round"
      />
      <path d="M8 9h6M8 13h6" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    </svg>
  </span>
{:else if reserve}
  <!-- ふつうのノード（1 か所だけ）は印を出さない。名前の開始位置を揃える枠だけ残す
       （全部の行に同じ絵が並ぶと、意味のある印が埋もれる）。 -->
  <span class="SharedMarkSingle" aria-hidden="true"></span>
{/if}

<style>
  /* 多親の印。1 か所だけの行の枠と外寸を揃える（ずれると、行ごとに名前の開始位置が
     数 px 動いて読みにくい）。 */
  .SharedMark {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 1px;
    justify-content: center;
    box-sizing: border-box;
    width: 0.975rem;
    height: 0.7875rem;
    padding: 0 1px;
    margin-right: 2px;
    border-radius: var(--shape-pill);
    background-color: color-mix(in srgb, var(--accent-fg) 14%, transparent);
    color: var(--accent-fg);
    line-height: 1;
    white-space: nowrap;
    user-select: none;
  }
  .SharedMark svg {
    flex: 0 0 0.7125rem;
    width: 0.7125rem;
    height: 0.7125rem;
  }
  /* 1 か所だけの行の枠（中は空）と、Inbox・ナレッジの印。 */
  .SharedMarkSingle {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    width: 0.975rem;
    height: 0.7875rem;
    margin-right: 2px;
    color: color-mix(in srgb, var(--fg-muted) 58%, transparent);
  }
  .SharedMarkSingle svg {
    width: 0.7125rem;
    height: 0.7125rem;
  }
  .SharedMarkSingle.InboxMark {
    color: var(--accent-fg);
    opacity: 1;
  }
  .SharedMarkCount {
    font-size: var(--font-label-sm);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
</style>
