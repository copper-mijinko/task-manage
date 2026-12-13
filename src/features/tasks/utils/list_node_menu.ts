import { MENU_ICON } from "@features/tasks/utils/menu_icons";
import { nodeMenu } from "@features/tasks/utils/node_menu";

type Item = Record<string, unknown>;

/** ノード 1 つ分のメニューを組むのに要るもの。 */
export interface ListNodeMenuContext {
  id: string;
  /** そのノード（または置いてある辺）がアーカイブ済みか。 */
  archived: boolean;
  /** 範囲の根・Inbox など、消したり動かしたりできないノードか。 */
  protectedNode: boolean;
  /** いま選んでいるノード（2 件以上で、このノードを含むときは件数付きの一括の項目になる）。 */
  selectedIds: ReadonlySet<string>;
  isToday: boolean;
  /** ナレッジの置き場所（無ければ null）。 */
  knowledgeId: string | null;
  /** すでにナレッジの置き場所の下にもあるか。 */
  inKnowledge: boolean;
  /** 親の数（2 以上で「この親から外す」）。 */
  parentCount: number;
  /** 貼り付けるものがあるか。 */
  hasClipboard: boolean;
  /** 名前の変更のキー（一覧・カラムは Enter・F2、マップは F2）。 */
  renameShortcut?: string;
  /** 見方ごとの「見え方」の項目（マップの「中心にする」など）。 */
  view?: Item[];
}

/**
 * 一覧の行・カラム・マップで共通の、ノードのメニュー。出す項目・名前・キー・止める
 * 条件をここ 1 か所で決め、どの見方で開いても同じメニューになるようにする（以前は
 * マップだけ切り取り・コピー・貼り付け・移動・別のウィンドウが無かった）。
 * まとまりと順番は node_menu.ts の決まり。
 */
export function listNodeMenu(context: ListNodeMenuContext): Item[] {
  const { id, archived, protectedNode, selectedIds, isToday, knowledgeId, inKnowledge } = context;
  const isMulti = selectedIds.size > 1 && selectedIds.has(id);
  const count = isMulti ? `${selectedIds.size}件 ` : "";
  const knowledgeReason = !knowledgeId
    ? "ナレッジの置き場所がありません"
    : id === knowledgeId
      ? "このノードがナレッジの置き場所です"
      : inKnowledge
        ? "すでにナレッジにあります"
        : isMulti
          ? "1 行ずつ行います"
          : "";
  return nodeMenu({
    name: [
      {
        title: "名前を変更",
        action: "rename",
        shortcut: context.renameShortcut ?? "Enter",
        disabled: isMulti || archived || protectedNode,
        icon: MENU_ICON.rename,
      },
    ],
    add: [
      {
        title: "下にノードを追加",
        action: "addBelow",
        shortcut: "Ctrl+Shift+N",
        disabled: isMulti || archived,
        icon: MENU_ICON.addBelow,
      },
      {
        title: "子ノードを追加",
        action: "addChild",
        shortcut: "Ctrl+Enter",
        disabled: isMulti || archived,
        icon: MENU_ICON.addChild,
      },
    ],
    clipboard: [
      {
        title: `${count}切り取り`,
        action: "cutTask",
        shortcut: "Ctrl+X",
        disabled: archived || protectedNode,
        icon: MENU_ICON.cut,
      },
      { title: `${count}コピー`, action: "copyTask", shortcut: "Ctrl+C", icon: MENU_ICON.copy },
      {
        title: "子ノードとして貼り付け",
        action: "pasteTask",
        shortcut: "Ctrl+V",
        disabled: archived || !context.hasClipboard,
        icon: MENU_ICON.paste,
      },
    ],
    view: context.view ?? [],
    place: [
      ...(protectedNode
        ? []
        : [
            {
              title: `${count}移動…`,
              action: "moveTo",
              disabled: archived,
              icon: MENU_ICON.moveTo,
            },
          ]),
      ...(!isMulti && !protectedNode && context.parentCount > 1
        ? [{ title: "この親から外す", action: "detach", icon: MENU_ICON.detach }]
        : []),
    ],
    mark: protectedNode
      ? []
      : [
          {
            title: isToday ? "今日から外す" : "今日に入れる",
            action: isToday ? "unsetToday" : "setToday",
            icon: MENU_ICON.today,
          },
          {
            title: "ナレッジにも置く",
            action: "addToKnowledge",
            disabled: Boolean(knowledgeReason),
            disabledReason: knowledgeReason,
            icon: MENU_ICON.knowledge,
          },
        ],
    open: [
      {
        title: "別のウィンドウで開く",
        action: "openWindow",
        shortcut: "中クリック",
        disabled: isMulti,
        icon: MENU_ICON.openWindow,
      },
      {
        title: "添付のフォルダを開く",
        action: "openAttachmentsFolder",
        disabled: isMulti,
        icon: MENU_ICON.attachmentsFolder,
      },
      // このノードと配下の変更の履歴（段階 20）。
      {
        title: "変更の履歴",
        action: "showHistory",
        disabled: isMulti,
        icon: MENU_ICON.history,
      },
    ],
    remove: protectedNode
      ? []
      : archived
        ? [
            { title: `${count}復元`, action: "restoreTask", icon: MENU_ICON.restore },
            {
              title: `${count}完全に削除`,
              action: "permanentDeleteTask",
              icon: MENU_ICON.trash,
              danger: true,
            },
          ]
        : [
            {
              title: `${count}アーカイブ`,
              action: "deleteTask",
              shortcut: "Delete",
              icon: MENU_ICON.archive,
              caution: true,
            },
            {
              title: `${count}完全に削除`,
              action: "permanentDeleteTask",
              icon: MENU_ICON.trash,
              danger: true,
            },
          ],
  });
}
