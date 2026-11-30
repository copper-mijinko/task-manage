import { staleSince } from "@features/tasks/utils/stale";

/**
 * 俯瞰マップ（左から右へ広げる木）の形。
 *
 * 範囲（どこを根にするか）から、開いている枝だけを広げる。畳んだ枝には、子の数と、
 * 子孫の状態の内訳（完了・進行中・保留・未着手やなし）を添える。複数の親を持つノードは
 * 最初に出てきた場所だけで中身を出し、ほかの場所では `repeat` にする（中身を繰り返さない）。
 * 循環は印（`cycle`）を付けて打ち切る。アーカイブ済み（ノードごと・その親の下だけ）は出さない。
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
  name: string;
  status?: string;
  /** 子の数（アーカイブしていないもの）。 */
  childCount: number;
  /** 子孫の数（同じノードは 1 回）。 */
  descendantCount: number;
  /** 子孫の状態の内訳。 */
  breakdown: Breakdown;
  /** 止まっている（進行中・保留のまま 14 日以上触れていない）なら、触れていない日数。 */
  staleDays?: number;
  expanded: boolean;
  repeat?: true;
  cycle?: true;
  children: OverviewNode[];
}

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

function bucket(status?: string): keyof Breakdown {
  if (status === "Completed" || status === "Canceled") return "done";
  if (status === "In Progress") return "doing";
  if (status === "Pending") return "waiting";
  return "rest";
}

/**
 * @param records ノード（`id` → ノード）
 * @param rootId 根にするノード（いまの範囲）
 * @param expanded 開いている枝（ノードの id）。根はいつも開く
 * @param today 今日（YYYY-MM-DD）。止まっているかの判断に使う
 */
export function buildOverview(
  records: Record<string, OverviewRecord>,
  rootId: string,
  expanded: Set<string>,
  today: string
): OverviewNode | null {
  if (!records?.[rootId]) return null;
  const index = childIndex(records);
  const summaryCache = new Map<string, { count: number; breakdown: Breakdown }>();
  /** 子孫の数と内訳（同じノードは 1 回。循環は 1 度だけたどる）。 */
  const summarize = (id: string) => {
    const cached = summaryCache.get(id);
    if (cached) return cached;
    const seen = new Set<string>([id]);
    const queue = [id];
    const breakdown: Breakdown = { done: 0, doing: 0, waiting: 0, rest: 0 };
    let count = 0;
    for (let head = 0; head < queue.length; head += 1) {
      for (const child of index.get(queue[head]) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        queue.push(child.id);
        count += 1;
        breakdown[bucket(records[child.id]?.status)] += 1;
      }
    }
    const value = { count, breakdown };
    summaryCache.set(id, value);
    return value;
  };
  const shown = new Set<string>();
  const visit = (id: string, ancestors: Set<string>, isRoot: boolean): OverviewNode => {
    const record = records[id];
    const children = index.get(id) ?? [];
    const { count, breakdown } = summarize(id);
    const stale = staleSince(record, today);
    const base: OverviewNode = {
      id,
      name: record?.name || "（名前なし）",
      status: record?.status,
      childCount: children.length,
      descendantCount: count,
      breakdown,
      ...(stale ? { staleDays: stale.days } : {}),
      expanded: false,
      children: [],
    };
    if (ancestors.has(id)) return { ...base, cycle: true };
    if (shown.has(id) && children.length) return { ...base, repeat: true };
    shown.add(id);
    const open = isRoot || expanded.has(id);
    if (!open || !children.length) return base;
    const next = new Set(ancestors).add(id);
    return {
      ...base,
      expanded: true,
      children: children.map((child) => visit(child.id, next, false)),
    };
  };
  return visit(rootId, new Set(), true);
}
