import { staleSince } from "@features/tasks/utils/stale";

/**
 * 俯瞰マップ（マインドマップ）の形。
 *
 * 範囲（どこを中心にするか）から、開いている枝だけを広げる。畳んだ枝には、子の数と、
 * 子孫の状態の内訳（完了・進行中・保留・未着手やなし）を添える。アーカイブ済み（ノードごと・
 * その親の下だけ）は出さない。
 *
 * 一覧（ツリー）と違い、ノードはマップに 1 回だけ置く。
 * - 複数の親を持つノードの 2 か所目（`repeat`）と、祖先に戻る循環（`cycle`）は、中身を
 *   出さない小さな印にして、`targetKey`（実際に置いた場所）へ線を引く。網の目の形が見える
 * - 大きいワークスペースでも読めるように、1 つの枝に出す子の数（`limits`、残りは
 *   `hiddenCount`）と、開ける深さ（`maxDepth`。それより深い所は中心を移して見る）を絞る
 * - 状態で絞るとき（`statuses`）は、一致するノードと、一致するものを子孫に持つノードだけを
 *   残す（後者は `matched: false` にして薄く出す。どこを通って一致にたどり着くかが分かる）。
 *   子孫に一致が無い枝は出さない（`prune: false` なら出して薄くする）
 */
export interface OverviewRecord {
  id: string;
  name?: string;
  status?: string;
  archived?: boolean;
  parents?: { id: string; order?: number; archived?: boolean }[];
  updatedAt?: string;
  createdAt?: string;
}

export interface Breakdown {
  done: number;
  doing: number;
  waiting: number;
  rest: number;
}

export interface OverviewNode {
  id: string;
  /** マップの中の置き場所（根は `root`、1 段目は `0`・`1`…、その下は `0/2` のように続く）。 */
  key: string;
  /** 中心からの段（中心は 0）。 */
  depth: number;
  name: string;
  status?: string;
  /** 子の数（アーカイブしていないもの）。 */
  childCount: number;
  /** 子孫の数（同じノードは 1 回）。 */
  descendantCount: number;
  /** 子孫の状態の内訳。 */
  breakdown: Breakdown;
  /** 親の数（アーカイブしていないもの）。 */
  parentCount: number;
  /** 状態で絞っているとき、このノード自身が一致するか（絞っていなければいつも true）。 */
  matched: boolean;
  /** 状態で絞っているとき、一致する子孫の数。 */
  matchCount?: number;
  /** 止まっている（進行中・保留のまま 14 日以上触れていない）なら、触れていない日数。 */
  staleDays?: number;
  expanded: boolean;
  /** これ以上は開けない深さ（開く代わりに中心を移す）。 */
  deep?: true;
  /** 開いているのに、数を絞って出していない子の数。 */
  hiddenCount?: number;
  /** ほかの場所に置いたノード（`targetKey` がその場所）。 */
  repeat?: true;
  /** 祖先に戻る循環（`targetKey` がその祖先）。 */
  cycle?: true;
  targetKey?: string;
  children: OverviewNode[];
}

export interface OverviewOptions {
  /** ノードごとの、出す子の数（無ければ既定）。 */
  limits?: Map<string, number>;
  /** 中心の子の既定の数。 */
  rootLimit?: number;
  /** 中心以外の子の既定の数。 */
  childLimit?: number;
  /** 開ける深さ（中心からの段）。 */
  maxDepth?: number;
  /** 状態で絞る（内訳の区分）。空・無しなら絞らない。 */
  statuses?: Set<keyof Breakdown>;
  /** 絞っているとき、子孫に一致が無い枝を出さない（既定）。false なら出す（薄くする）。 */
  prune?: boolean;
  /**
   * 一致するか（状態・文字などをまとめた条件）。渡したら `statuses` の代わりに使う。
   */
  predicate?: (id: string) => boolean;
  /**
   * 終わったノード（完了・キャンセル）を出さない。一覧と同じく、終わっていても子孫に
   * 終わっていないものがあれば、そこへの道として残す。
   */
  hideSettled?: boolean;
  /** 条件や子の数に関わらず出すノード（マップで足したばかりのノードなど）。 */
  pinned?: Set<string>;
}

export const OVERVIEW_ROOT_LIMIT = 24;
export const OVERVIEW_CHILD_LIMIT = 12;
export const OVERVIEW_MAX_DEPTH = 3;

function childIndex(records: Record<string, OverviewRecord>) {
  const index = new Map<string, { id: string; order: number }[]>();
  for (const record of Object.values(records ?? {})) {
    if (!record || record.archived) continue;
    for (const parent of record.parents ?? []) {
      if (parent.archived) continue;
      const list = index.get(parent.id) ?? [];
      list.push({ id: record.id, order: parent.order ?? 0 });
      index.set(parent.id, list);
    }
  }
  for (const list of index.values())
    list.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return index;
}

export function bucket(status?: string): keyof Breakdown {
  if (status === "Completed" || status === "Canceled") return "done";
  if (status === "In Progress") return "doing";
  if (status === "Pending") return "waiting";
  return "rest";
}

/** 中心の 1 段目の置き場所は `0`・`1`…、その下は親の置き場所に続ける。 */
const childKey = (parentKey: string, index: number) =>
  parentKey === "root" ? `${index}` : `${parentKey}/${index}`;

/**
 * @param records ノード（`id` → ノード）
 * @param rootId 中心にするノード
 * @param expanded 開いている枝（ノードの id）。中心はいつも開く
 * @param today 今日（YYYY-MM-DD）。止まっているかの判断に使う
 */
export function buildOverview(
  records: Record<string, OverviewRecord>,
  rootId: string,
  expanded: Set<string>,
  today: string,
  {
    limits = new Map(),
    rootLimit = OVERVIEW_ROOT_LIMIT,
    childLimit = OVERVIEW_CHILD_LIMIT,
    maxDepth = OVERVIEW_MAX_DEPTH,
    statuses,
    prune = true,
    predicate,
    hideSettled = false,
    pinned,
  }: OverviewOptions = {}
): OverviewNode | null {
  if (!records?.[rootId]) return null;
  const index = childIndex(records);
  const filtering = Boolean(predicate) || (!!statuses?.size && statuses.size < 4);
  const matches = (id: string) =>
    !filtering || (predicate ? predicate(id) : statuses!.has(bucket(records[id]?.status)));
  const settled = (id: string) => bucket(records[id]?.status) === "done";
  const summaryCache = new Map<
    string,
    { count: number; breakdown: Breakdown; matchCount: number; unsettled: number }
  >();
  /** 子孫の数と内訳（同じノードは 1 回。循環は 1 度だけたどる）。 */
  const summarize = (id: string) => {
    const cached = summaryCache.get(id);
    if (cached) return cached;
    const seen = new Set<string>([id]);
    const queue = [id];
    const breakdown: Breakdown = { done: 0, doing: 0, waiting: 0, rest: 0 };
    let count = 0;
    let matchCount = 0;
    let unsettled = 0;
    for (let head = 0; head < queue.length; head += 1) {
      for (const child of index.get(queue[head]) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        queue.push(child.id);
        count += 1;
        breakdown[bucket(records[child.id]?.status)] += 1;
        if (filtering && matches(child.id)) matchCount += 1;
        if (!settled(child.id)) unsettled += 1;
      }
    }
    const value = { count, breakdown, matchCount, unsettled };
    summaryCache.set(id, value);
    return value;
  };
  const parentCount = (record?: OverviewRecord) =>
    (record?.parents ?? []).filter(
      (parent) => !parent.archived && records[parent.id] && !records[parent.id].archived
    ).length;
  /** 置いたノード → 置き場所。 */
  const placed = new Map<string, string>();
  const visit = (
    id: string,
    key: string,
    depth: number,
    ancestors: Map<string, string>
  ): OverviewNode => {
    const record = records[id];
    // 絞っているときは、一致するか一致を子孫に持つ子だけ。
    const children = (index.get(id) ?? []).filter(
      (child) =>
        pinned?.has(child.id) ||
        ((!hideSettled || !settled(child.id) || summarize(child.id).unsettled > 0) &&
          (!filtering || !prune || matches(child.id) || summarize(child.id).matchCount > 0))
    );
    const { count, breakdown, matchCount } = summarize(id);
    const stale = staleSince(record, today);
    const base: OverviewNode = {
      id,
      key,
      depth,
      name: record?.name || "（名前なし）",
      status: record?.status,
      childCount: children.length,
      descendantCount: count,
      breakdown,
      parentCount: parentCount(record),
      matched: matches(id),
      ...(filtering ? { matchCount } : {}),
      ...(stale ? { staleDays: stale.days } : {}),
      expanded: false,
      children: [],
    };
    const ancestor = ancestors.get(id);
    if (ancestor !== undefined) return { ...base, cycle: true, targetKey: ancestor };
    const elsewhere = placed.get(id);
    if (elsewhere !== undefined) return { ...base, repeat: true, targetKey: elsewhere };
    placed.set(id, key);
    const deep = depth >= maxDepth;
    const open = depth === 0 || (!deep && expanded.has(id));
    if (!open || !children.length) return deep && children.length ? { ...base, deep } : base;
    const limit = limits.get(id) ?? (depth === 0 ? rootLimit : childLimit);
    const shownChildren = children.filter(
      (child, position) => position < limit || pinned?.has(child.id)
    );
    const next = new Map(ancestors).set(id, key);
    return {
      ...base,
      expanded: true,
      ...(children.length > shownChildren.length
        ? { hiddenCount: children.length - shownChildren.length }
        : {}),
      children: shownChildren.map((child, position) =>
        visit(child.id, childKey(key, position), depth + 1, next)
      ),
    };
  };
  return visit(rootId, "root", 0, new Map());
}

/** 見えているノードの数（印を含む）。 */
export function visibleCount(node: OverviewNode): number {
  return 1 + node.children.reduce((sum, child) => sum + visibleCount(child), 0);
}

/**
 * 見えている枝を 1 段ずつ開く。見えるノードが `budget` を超えそうなら、そこで止める
 * （大きいワークスペースで一度に数千件を描かない）。
 *
 * @returns 開く枝の集まりと、途中で止めたか
 */
export function expandLevel(
  tree: OverviewNode,
  expanded: Set<string>,
  { budget = 200, childLimit = OVERVIEW_CHILD_LIMIT, maxDepth = OVERVIEW_MAX_DEPTH } = {}
): { expanded: Set<string>; stopped: boolean; added: number } {
  const next = new Set(expanded);
  let count = visibleCount(tree);
  let stopped = false;
  const candidates: OverviewNode[] = [];
  const walk = (node: OverviewNode) => {
    if (
      !node.expanded &&
      node.childCount &&
      !node.repeat &&
      !node.cycle &&
      node.depth > 0 &&
      node.depth < maxDepth
    )
      candidates.push(node);
    node.children.forEach(walk);
  };
  walk(tree);
  // 浅い枝から。
  candidates.sort((a, b) => a.depth - b.depth);
  for (const node of candidates) {
    const adds = Math.min(node.childCount, childLimit);
    if (count + adds > budget) {
      stopped = true;
      break;
    }
    count += adds;
    next.add(node.id);
  }
  return { expanded: next, stopped, added: next.size - expanded.size };
}

/**
 * `ancestorId` が `id` の祖先（または同じノード）か。親をたどって調べる（アーカイブした辺は
 * たどらない）。`id` の子に `ancestorId` をつなぐと輪になるかの判断に使う。
 */
export function isAncestor(
  records: Record<string, OverviewRecord>,
  ancestorId: string,
  id: string
): boolean {
  const seen = new Set<string>();
  const queue = [id];
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    if (current === ancestorId) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const parent of records[current]?.parents ?? []) {
      if (!parent.archived && records[parent.id]) queue.push(parent.id);
    }
  }
  return false;
}
