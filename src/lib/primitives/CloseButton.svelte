<script>
  /**
   * ダイアログ・窓の右上の ×（閉じる）。どのダイアログも同じ形・同じ名前にする
   * （決まり H）。確かめや念押しのダイアログは「キャンセル」も残すが、× は必ず置く。
   *
   * @typedef {Object} Props
   * @property {() => void} onclick
   * @property {string} [label] 読み上げの名前（既定「閉じる」）
   * @property {string} [className] 置き場所を決める class（呼び出し側の CSS で使う）
   * @property {string} [testid]
   */

  /** @type {Props} */
  let { onclick, label = "閉じる", className = "", testid = undefined } = $props();
</script>

<button
  type="button"
  class={`CloseButton ${className}`}
  aria-label={label}
  title={label}
  data-testid={testid}
  {onclick}
>
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M6 6L18 18M18 6L6 18" />
  </svg>
</button>

<style>
  .CloseButton {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: var(--tap-min);
    height: var(--tap-min);
    padding: 0;
    margin: 0;
    border: none;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }
  .CloseButton:hover {
    background-color: var(--hover-bg);
    color: var(--fg-default);
  }
  .CloseButton:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  svg {
    width: 1rem;
    height: 1rem;
    fill: none;
    stroke: currentcolor;
    stroke-width: 2;
    stroke-linecap: round;
  }
</style>
