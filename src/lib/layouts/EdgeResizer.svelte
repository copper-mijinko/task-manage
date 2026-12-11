<script>
  /**
   * ペインの端に置く区切り線。ドラッグ・キーでペインの幅を変える。
   *
   * 一覧と詳細の間の区切り線（SplitPanes）と同じ見た目・操作にそろえる:
   * ふだんは線だけ、ホバー・ドラッグ中は強調の色の太い線。矢印キーで 16px ずつ、
   * Home/End で最小・最大、Enter かダブルクリックで既定の幅に戻す。
   * 幅 0 のフレックスの子として、2 つのペインの境目に置く（つかむ所は境目の左右 6px）。
   *
   * @typedef {Object} Props
   * @property {number} width いまの幅（px）
   * @property {number} min
   * @property {number} max
   * @property {number} defaultWidth 既定の幅（Enter・ダブルクリックで戻す）
   * @property {"left" | "right"} pane 幅を変えるペインが、区切り線のどちら側にあるか
   * @property {string} label 読み上げ・ツールチップの名前
   * @property {(width: number) => void} onpreview ドラッグ中の幅
   * @property {(width: number) => void} oncommit 決まった幅（覚える）
   */

  /** @type {Props} */
  let { width, min, max, defaultWidth, pane, label, onpreview, oncommit } = $props();

  let dragging = $state(false);
  // フォーカスできる区切り線（aria-valuenow 付き）は、ARIA では操作できる部品
  // （window splitter）。コンパイラの静的な検査は separator を操作できない要素と
  // みなすので、役割とフォーカスはまとめて渡す（SplitPanes の区切り線と同じ扱い）。
  const splitterRole = { role: "separator", tabindex: 0 };
  const STEP = 16;

  const clamp = (value) => Math.round(Math.min(Math.max(value, min), Math.max(min, max)));
  /** 右へ動かしたときに幅が増えるか（ペインが区切り線の左にある）。 */
  const grows = () => (pane === "left" ? 1 : -1);

  function onPointerDown(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture?.(event.pointerId);
    const startX = event.clientX;
    const startWidth = width;
    let latest = startWidth;
    dragging = true;
    const move = (moveEvent) => {
      latest = clamp(startWidth + (moveEvent.clientX - startX) * grows());
      onpreview(latest);
    };
    const end = () => {
      dragging = false;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (latest !== startWidth) oncommit(latest);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }

  function onKeyDown(event) {
    let next = null;
    if (event.key === "ArrowLeft") next = width - STEP * grows();
    else if (event.key === "ArrowRight") next = width + STEP * grows();
    else if (event.key === "Home") next = min;
    else if (event.key === "End") next = max;
    else if (event.key === "Enter") next = defaultWidth;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    oncommit(clamp(next));
  }
</script>

<div class="EdgeResizer">
  <div
    class="Handle"
    class:Dragging={dragging}
    {...splitterRole}
    aria-orientation="vertical"
    aria-label={label}
    aria-valuenow={Math.round(width)}
    aria-valuemin={Math.round(min)}
    aria-valuemax={Math.round(Math.max(min, max))}
    title={label}
    onpointerdown={onPointerDown}
    onkeydown={onKeyDown}
    ondblclick={() => oncommit(clamp(defaultWidth))}
  ></div>
</div>

<style>
  .EdgeResizer {
    position: relative;
    flex: 0 0 0;
    width: 0;
    align-self: stretch;
  }
  .Handle {
    position: absolute;
    top: 0;
    bottom: 0;
    left: -6px;
    z-index: 5;
    width: 12px;
    cursor: col-resize;
    touch-action: none;
    user-select: none;
  }
  /* 境目の線はペインの枠線が受け持つ。ここはホバー・ドラッグ中だけ強調の線を出す
     （SplitPanes の区切り線と同じ、境目を中心に左右 2px ずつ）。 */
  .Handle::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 4px;
    width: 4px;
    border-radius: 1.5px;
    background-color: var(--theme-color-Primary-main);
    opacity: 0;
    transition: opacity 0.15s ease;
  }
  .Handle:hover::before,
  .Handle.Dragging::before {
    opacity: 1;
  }
  .Handle:focus-visible {
    outline: none;
  }
  .Handle:focus-visible::before {
    opacity: 1;
  }
</style>
