/**
 * カラム表示（Mac の Finder のカラム表示に寄せた見方）の列を組み立てる。
 *
 * 一覧と同じ投影（絞り込み・並べ替え・完了を隠すを当てた木）をそのまま使う。
 * 経路は一覧の行と同じ「根から / でつないだ id」で、選択（`active_row_path`）を一覧・
 * マップと共有する。
 */

/** 一覧の投影の木のノード（使う所だけ）。 */
export interface ColumnTreeNode {
  id: string;
  cycleReference?: boolean;
  archived?: boolean;
  data: { name?: string; status?: string };
  children: ColumnTreeNode[];
}

/** 列に並ぶ 1 項目。 */
export interface ColumnItem {
  node: ColumnTreeNode;
  /** この項目の経路（一覧の行の経路と同じ）。 */
  path: string;
  /** 子の列を開けるか（子があり、循環で打ち切った所でない）。 */
  opens: boolean;
}

/** 1 本の列: ある親の子を並べたもの。 */
export interface Column {
  /** この列の親（列に並ぶのはこのノードの子）。 */
  parent: ColumnTreeNode;
  parentPath: string;
  items: ColumnItem[];
  /** この列で、選んだ経路が通る項目の経路（無ければ null）。 */
  trailPath: string | null;
}

export const opensColumn = (node: ColumnTreeNode) =>
  !node.cycleReference && node.children.length > 0;

function itemsOf(parent: ColumnTreeNode, parentPath: string): ColumnItem[] {
  return parent.children.map((node) => ({
    node,
    path: `${parentPath}/${node.id}`,
    opens: opensColumn(node),
  }));
}

/**
 * 経路のうち、いまの木でたどれるところまで（根から順に）。経路の先が絞り込みや
 * 削除で消えていたら、残っている祖先までに縮める。根が違えば根だけ。
 */
export function resolvePath(
  root: ColumnTreeNode | null | undefined,
  path: string | null | undefined
): { nodes: ColumnTreeNode[]; path: string } {
  if (!root) return { nodes: [], path: "" };
  const ids = (path ?? "").split("/").filter(Boolean);
  const nodes = [root];
  if (ids[0] !== root.id) return { nodes, path: root.id };
  let node = root;
  for (const id of ids.slice(1)) {
    // 循環で打ち切った項目の先へは進まない（中身を出さない）。
    if (node.cycleReference) break;
    const next = node.children.find((child) => child.id === id);
    if (!next) break;
    nodes.push(next);
    node = next;
  }
  return { nodes, path: nodes.map((item) => item.id).join("/") };
}

/**
 * 列を組み立てる。1 本目は根の子。経路の各ノードが子を持てば、その子を次の列に並べる
 * （選んだノードが子を持てば、その中身の列まで出す。Finder でフォルダを選ぶと中身が
 * 出るのと同じ）。
 */
export function buildColumns(
  root: ColumnTreeNode | null | undefined,
  activePath: string | null | undefined
): Column[] {
  if (!root) return [];
  const { nodes } = resolvePath(root, activePath);
  const columns: Column[] = [];
  let parentPath = root.id;
  for (let index = 0; index < nodes.length; index += 1) {
    const parent = nodes[index];
    if (index > 0 && !opensColumn(parent)) break;
    const next = nodes[index + 1];
    columns.push({
      parent,
      parentPath,
      items: itemsOf(parent, parentPath),
      trailPath: next ? `${parentPath}/${next.id}` : null,
    });
    if (next) parentPath = `${parentPath}/${next.id}`;
  }
  return columns;
}

/** 経路の親の経路（根なら null）。 */
export function parentPathOf(path: string): string | null {
  const parts = path.split("/");
  return parts.length > 1 ? parts.slice(0, -1).join("/") : null;
}

/**
 * 横に送る位置。いま操作している列と、その次の列（開いた中身）が見えるようにする。
 * 送る位置は列の始まりにそろえる（左の列が途中で切れて、閉じた列のように見えないように）。
 * 両方が収まらなければ、いま操作している列を左端に置く。送らなくてよければ null。
 */
export function columnScrollLeft(
  columns: { start: number; end: number }[],
  active: number,
  scrollLeft: number,
  width: number
): number | null {
  const current = columns[active];
  if (!current) return null;
  const last = columns[Math.min(columns.length - 1, active + 1)];
  const aligned = columns.some((column) => column.start === scrollLeft);
  if (aligned && current.start >= scrollLeft && last.end <= scrollLeft + width) return null;
  // 右端の列が収まる、いちばん左の境目。いま操作している列より右には行かない。
  const fits = columns.find(
    (column) => column.start >= last.end - width && column.start <= current.start
  );
  const left = fits ? fits.start : current.start;
  return left === scrollLeft ? null : left;
}

/** 一度に開いて見せる列の数。それより左（上の親）の列は細い帯に畳む。 */
export const SHOWN_COLUMNS = 3;
/** 畳んだ列（帯）の幅。 */
export const COLLAPSED_COLUMN_WIDTH = 28;
/** 開いた列をペインに収めるとき、これより細くしない幅（名前が読める幅）。 */
export const SHOWN_COLUMN_MIN = 120;

export interface ColumnLayout {
  /** 開いて見せる最初の列。これより左は畳む。 */
  firstShown: number;
  /**
   * 帯が並びきらないとき、まとめて 1 本の「…」の帯にする左の列の数（0 ならまとめない）。
   * 「…」の帯は `merged - 1` 本目の位置に置き、それより左の列は描かない。
   */
  merged: number;
  /** 列ごとの見せる幅（畳んだ列は帯の幅、描かない列は 0）。 */
  widths: number[];
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/**
 * 列の並べ方。開いて見せるのは、いま操作している列とその中身の列を含む右から
 * `shown` 本（中身の列がなければ、いま操作している列を右端にした `shown` 本）。
 * それより左の列は、親があるとわかる細い帯に畳む。帯は、開いた列を `min` の幅で
 * 残せるだけ並べ、並びきらない古い方は 1 本の「…」の帯にまとめる。開いた列が
 * ペインに収まらなければ、同じ割合で `min` まで縮める。
 */
export function columnLayout(
  widths: number[],
  active: number,
  available: number,
  { shown = SHOWN_COLUMNS, collapsed = COLLAPSED_COLUMN_WIDTH, min = SHOWN_COLUMN_MIN } = {}
): ColumnLayout {
  const last = Math.min(widths.length - 1, active + 1);
  const firstShown = Math.max(0, last - (shown - 1));
  const open = widths.slice(firstShown);
  const maxStrips = available
    ? Math.max(1, Math.floor((available - open.length * min) / collapsed))
    : Infinity;
  const merged = firstShown > maxStrips ? firstShown - maxStrips + 1 : 0;
  const strips = Math.min(firstShown, maxStrips);
  const room = available - strips * collapsed;
  const total = sum(open);
  const fitted =
    !available || total <= room
      ? open
      : open.map((width) =>
          Math.max(Math.min(width, min), Math.floor((width * Math.max(0, room)) / total))
        );
  return {
    firstShown,
    merged,
    widths: [
      ...Array.from({ length: firstShown }, (_, index) =>
        merged && index < merged - 1 ? 0 : collapsed
      ),
      ...fitted,
    ],
  };
}

/** 絞り込みの一致の一覧の 1 件。 */
export interface ColumnMatch {
  node: ColumnTreeNode;
  /** 最初に見つかった場所の経路（一覧の行の経路と同じ）。 */
  path: string;
  /** 根の下からこのノードの親までの祖先（場所の表示に使う）。 */
  ancestors: ColumnTreeNode[];
}

/**
 * 木を上から順にたどって、それ自身が条件に合うノードを集める（絞り込みの一致の一覧）。
 * 同じノードが別の親の下にもあるとき（多親）は最初の場所の 1 件だけにする。根と、
 * 循環で打ち切った所の先は数えない。
 */
export function collectMatches(
  root: ColumnTreeNode | null | undefined,
  isMatch: (node: ColumnTreeNode) => boolean
): ColumnMatch[] {
  const matches: ColumnMatch[] = [];
  if (!root) return matches;
  const seen = new Set<string>();
  const visit = (parent: ColumnTreeNode, parentPath: string, ancestors: ColumnTreeNode[]) => {
    for (const node of parent.children) {
      const path = `${parentPath}/${node.id}`;
      if (!seen.has(node.id) && isMatch(node)) {
        seen.add(node.id);
        matches.push({ node, path, ancestors });
      }
      if (!node.cycleReference) visit(node, path, [...ancestors, node]);
    }
  };
  visit(root, root.id, []);
  return matches;
}
