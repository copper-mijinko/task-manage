/**
 * ノードを操作する「…」メニュー（行・詳細・マップ）の決まり。
 *
 * 3 つのメニューは出せる操作が違う（行だけ切り取り・並べ替え、詳細だけ形式の変換、
 * マップだけ「中心にする」）が、出す順番とまとまりはそろえる。どのメニューを開いても
 * 同じ操作が同じあたりにあり、元に戻せない操作はいつも一番下に来るようにする。
 *
 * 1. 名前 2. 追加 3. 切り取り・コピー 4. 見え方（展開・中心にする）
 * 5. 置き場所を変える（移動・この親から外す） 6. 今日・ナレッジ
 * 7. 開く（別のウィンドウ・添付のフォルダ・変更の履歴） 8. 本文の形式 9. 復元・アーカイブ・削除
 */
export const NODE_MENU_GROUPS = [
  "name",
  "add",
  "clipboard",
  "view",
  "place",
  "mark",
  "open",
  "format",
  "remove",
] as const;

export type NodeMenuGroup = (typeof NODE_MENU_GROUPS)[number];

type Item = Record<string, unknown>;

/**
 * まとまりごとの項目を、決まった順に並べ、まとまりの間に区切りを入れる。
 * 空のまとまりは飛ばすので、区切りが続いたり端に来たりしない。
 */
export function nodeMenu(groups: Partial<Record<NodeMenuGroup, Item[]>>): Item[] {
  const result: Item[] = [];
  for (const key of NODE_MENU_GROUPS) {
    const group = groups[key] ?? [];
    if (!group.length) continue;
    if (result.length > 0) result.push({ type: "separator" });
    result.push(...group);
  }
  return result;
}

/** 項目の名前（「3件 」などの件数の前置きを除く）から、どのまとまりかを引く。 */
const GROUP_OF_TITLE: Array<[RegExp, NodeMenuGroup]> = [
  [/^名前を変更$/, "name"],
  [/ノードを追加$/, "add"],
  [/^(切り取り|コピー|子ノードとして貼り付け|別の場所にコピー…)$/, "clipboard"],
  [/^(展開|折りたたむ|中心にする)$/, "view"],
  [/^(上に移動|下に移動|移動…|インデント|アウトデント|この親から外す)$/, "place"],
  [/^(今日に入れる|今日から外す|ナレッジにも置く|ナレッジの置き場所(にする|をやめる))$/, "mark"],
  [/^(別のウィンドウで開く|添付のフォルダを開く|変更の履歴)$/, "open"],
  [/形式に変換$/, "format"],
  [/^(復元|アーカイブ|完全に削除)$/, "remove"],
];

/** テスト用：メニューの名前の並びを、まとまりの並びに直す（知らない名前は "?"）。 */
export function nodeMenuGroupsOf(titles: string[]): string[] {
  return titles.map((title) => {
    const bare = title.replace(/^\d+件 /, "");
    return GROUP_OF_TITLE.find(([pattern]) => pattern.test(bare))?.[1] ?? "?";
  });
}
