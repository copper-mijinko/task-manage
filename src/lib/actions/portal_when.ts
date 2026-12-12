/**
 * `enabled` のあいだだけ、要素を document.body へ移して出す（外したら元の場所へ戻す）。
 *
 * 浮かべて出す部品（position: fixed）でも、祖先が display: none だと描かれない。
 * カラム表示のあいだ一覧のツリーは隠して描いたままにするので、ツリーに付いている一括操作の
 * バーをそのときだけ外へ出す。ふだんは元の場所のまま（Tab の順番を変えない）。
 */
export function portalWhen(node: HTMLElement, enabled: boolean) {
  const placeholder = document.createComment("portal");
  node.before(placeholder);
  const apply = (on: boolean) => {
    if (on && node.parentElement !== document.body) document.body.appendChild(node);
    else if (!on && placeholder.parentNode && node.previousSibling !== placeholder)
      placeholder.after(node);
  };
  apply(enabled);
  return {
    update(next: boolean) {
      apply(next);
    },
    destroy() {
      // 外へ出していたら自分で片付ける（Svelte は元の場所の範囲しか消さない）。
      if (node.parentElement === document.body) node.remove();
      placeholder.remove();
    },
  };
}
