/**
 * ノード操作メニュー（行・詳細・マップの「…」）のアイコン。
 *
 * 同じ操作は、どのメニューでも同じ形にする（決まり H）。すべて 24×24 の線の
 * アイコンで、`TaskMenu` が塗らずに線（2px・角丸）で描く。以前は塗りの形と線の
 * 形が混ざり、両方に塗りと線を掛けていたので、小さく潰れて見分けにくかった。
 */
export type MenuIcon = { viewBox: string; path: string };

const icon = (path: string): MenuIcon => ({ viewBox: "0 0 24 24", path });

export const MENU_ICON = {
  rename: icon("M4 20h4L19 9l-4-4L4 16v4ZM14 6l4 4"),
  addBelow: icon("M12 5v14M5 12h14"),
  /** ツールバーの「子ノード追加」と同じ形（＋は付けない）。 */
  addChild: icon("M5 4v8a2 2 0 0 0 2 2h7M11 11l3 3-3 3"),
  cut: icon(
    "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM8.1 7.9 20 20M8.1 16.1 20 4"
  ),
  copy: icon("M9 9h11v11H9zM5 15H4V4h11v1"),
  paste: icon("M9 4h6v3H9zM9 5H6v15h12V5h-3"),
  collapse: icon("M6 9l6 6 6-6"),
  expand: icon("M9 6l6 6-6 6"),
  /** 移動・インデントはツールバーのボタンと同じ形。 */
  moveUp: icon("M12 19V5M5 12l7-7 7 7"),
  moveDown: icon("M12 5v14M5 12l7 7 7-7"),
  /** 別の親の下へ（フォルダーへ入れる矢印）。Inbox の行の近道も同じ形。 */
  moveTo: icon("M3 6h6l2 2h10v11H3zM10 13.5h7M14 10.5l3 3-3 3"),
  indent: icon("M3 4h11M3 12h11M3 20h11M17 8l4 4-4 4"),
  outdent: icon("M21 4H10M21 12H10M21 20H10M7 8l-4 4 4 4"),
  center: icon("M12 3v3M12 18v3M3 12h3M18 12h3M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z"),
  today: icon(
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"
  ),
  knowledge: icon("M5 4h10a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2V4ZM5 18a2 2 0 0 1 2-2h10M20 7v14H8"),
  knowledgePlace: icon("M6 3h12v18l-6-4-6 4V3Z"),
  detach: icon("M5 12h14"),
  /** ツールバーの「復元」と同じ形。 */
  /** 別のウィンドウで開く（窓から外へ出る矢印）。 */
  openWindow: icon("M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"),
  /** 添付のフォルダーを開く（添付欄の見出しのボタンと同じ形）。 */
  attachmentsFolder: icon(
    "M3 7.5a2 2 0 0 1 2-2h4.4l1.8 1.8H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"
  ),
  /** 本文の形式を変える（行き来する 2 本の矢印）。詳細の「⋯」だけ。 */
  convert: icon("M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4"),
  restore: icon("M3 12a9 9 0 1 1 3.6 7.2M3 12V6M3 12h6"),
  /** 変更の履歴（時計。ヘッダーの「履歴」と同じ形）。 */
  history: icon("M12 3a9 9 0 1 1-9 9M3 4v5h5M12 7v5l3 2"),
  /** アーカイブ（元に戻せる）。箱にしまう形で、ごみ箱と見分ける。 */
  archive: icon("M3 4h18v4H3zM5 8v12h14V8M10 12h4"),
  /** 完全に削除（元に戻せない）。メニューでは赤で出す。 */
  trash: icon("M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"),
} satisfies Record<string, MenuIcon>;
