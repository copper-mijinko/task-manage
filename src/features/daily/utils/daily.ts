import { pathOf } from "@features/search/utils/find_nodes";

/**
 * 「日ごと」の一覧。ノードを日付ごとにまとめ、新しい順に並べる。
 *
 * - これから（明日〜1 週間）: 期限・開始がその日の、終わっていないもの（予定）
 * - 今日: 期限切れ・「今日に入れる」で入れたもの・期限や開始が今日のもの（終わっていないもの）と、
 *   今日完了したもの・今日入れたもの
 * - これまで（昨日から前）: その日に完了したもの・入れた（作った）もの（記録）
 *
 * 日付は、記録した日時の日付の部分（記録した場所の日付）で比べる。
 */
export interface DailyRecord {
  id: string;
  name?: string;
  status?: string;
  parents?: { id: string; order?: number }[];
  archived?: boolean;
  createdAt?: string;
  completedAt?: string;
  startDate?: string;
  dueDate?: string;
  today?: string;
}

export type DailyKind = "overdue" | "today" | "due" | "start" | "completed" | "created";

export interface DailyEntry {
  id: string;
  name: string;
  path: string;
  status?: string;
  /** その日に載っている理由（1 つのノードが複数の理由で載ることもある）。 */
  kinds: DailyKind[];
  /** 最上位の場所（ワークスペースの直下のノード）。「プロジェクトごと」にまとめるときに使う。 */
  topId?: string;
  /** 完了・入れた時刻（HH:MM。日付だけの記録には無い）。 */
  time?: string;
  dueDate?: string;
}

export interface DailyDay {
  date: string;
  relation: "future" | "today" | "past";
  entries: DailyEntry[];
}

const SETTLED = new Set(["Completed", "Canceled"]);
// 並べ替えのたびに言語の規則を組み立て直さないよう、1 つを使い回す（localeCompare に
// 言語を渡すと、比べるたびに作り直して、数千件では目に見えて遅い）。
const byName = new Intl.Collator("ja").compare;
const KIND_ORDER: DailyKind[] = ["overdue", "today", "due", "start", "completed", "created"];

/** 最初の親をたどって、ワークスペースの直下のノード（そのノード自身が直下ならそれ）。 */
function topOf(records: Record<string, DailyRecord>, id: string, rootId?: string): string {
  const seen = new Set<string>();
  let current = id;
  while (!seen.has(current)) {
    seen.add(current);
    const parentId = records[current]?.parents?.[0]?.id;
    if (!parentId || parentId === rootId || !records[parentId]) return current;
    current = parentId;
  }
  return current;
}

export interface DailyGroup {
  /** 最上位の場所の id（まとめる先が分からないものは空）。 */
  id: string;
  name: string;
  entries: DailyEntry[];
}

/**
 * 1 日の項目を、最上位の場所（プロジェクト）ごとにまとめる。まとまりの順は、その日の
 * 並び（期限切れ・今日…）で最初に出てくる順。まとまりの中の並びは変えない。
 */
export function groupByTop(
  entries: DailyEntry[],
  records: Record<string, { name?: string }>
): DailyGroup[] {
  const groups = new Map<string, DailyGroup>();
  for (const entry of entries) {
    const id = entry.topId ?? "";
    const group = groups.get(id) ?? {
      id,
      name: (id === entry.id ? entry.name : records[id]?.name) || "（名前なし）",
      entries: [],
    };
    group.entries.push(entry);
    groups.set(id, group);
  }
  return [...groups.values()];
}

const day = (value?: string) => (value ? value.slice(0, 10) : undefined);
const time = (value?: string) => (value && value.length > 10 ? value.slice(11, 16) : undefined);

function addDays(date: string, offset: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(y, m - 1, d + offset);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
}

/**
 * @param records ノード（`id` → ノード）
 * @param today 今日（YYYY-MM-DD、その場所の日付）
 * @param options.future これから何日先まで（既定 7）
 * @param options.past これまで何日前まで（既定 7）
 */
export function buildDaily(
  records: Record<string, DailyRecord>,
  today: string,
  {
    future = 7,
    past = 7,
    rootId,
    inboxId,
  }: { future?: number; past?: number; rootId?: string; inboxId?: string } = {}
): DailyDay[] {
  const first = addDays(today, -past);
  const last = addDays(today, future);
  /** date → id → entry */
  const byDay = new Map<string, Map<string, DailyEntry>>();
  const add = (date: string | undefined, record: DailyRecord, kind: DailyKind, at?: string) => {
    if (!date || date < first || date > last) return;
    const entries = byDay.get(date) ?? new Map<string, DailyEntry>();
    byDay.set(date, entries);
    const entry = entries.get(record.id) ?? {
      id: record.id,
      name: record.name || "（名前なし）",
      path: pathOf(records, record.id, rootId),
      topId: topOf(records, record.id, rootId),
      status: record.status,
      kinds: [],
      dueDate: record.dueDate,
    };
    if (!entry.kinds.includes(kind)) entry.kinds.push(kind);
    if (at && !entry.time) entry.time = at;
    entries.set(record.id, entry);
  };

  for (const record of Object.values(records ?? {})) {
    if (!record || record.archived || record.id === rootId || record.id === inboxId) continue;
    const open = !SETTLED.has(record.status ?? "");
    if (open) {
      const due = day(record.dueDate);
      const start = day(record.startDate);
      if (due && due < today && record.status) add(today, record, "overdue");
      if (record.today) add(today, record, "today");
      if (due && due >= today) add(due, record, "due");
      if (start && start >= today) add(start, record, "start");
    }
    if (record.status === "Completed")
      add(day(record.completedAt), record, "completed", time(record.completedAt));
    add(day(record.createdAt), record, "created", time(record.createdAt));
  }

  const kindRank = (kind: DailyKind) => KIND_ORDER.indexOf(kind);
  const days: DailyDay[] = [];
  for (let offset = future; offset >= -past; offset -= 1) {
    const date = addDays(today, offset);
    const entries = [...(byDay.get(date)?.values() ?? [])];
    const relation = offset > 0 ? "future" : offset === 0 ? "today" : "past";
    if (!entries.length && relation !== "today") continue;
    // 並べる前に、項目ごとの順位を 1 回だけ求めておく。
    const rank = new Map<DailyEntry, number>();
    for (const entry of entries) {
      entry.kinds.sort((a, b) => kindRank(a) - kindRank(b));
      rank.set(entry, kindRank(entry.kinds[0]));
    }
    entries.sort(
      (a, b) =>
        rank.get(a)! - rank.get(b)! ||
        // 記録は新しい時刻を上に。予定は名前順。
        (b.time ?? "").localeCompare(a.time ?? "") ||
        byName(a.name, b.name)
    );
    days.push({ date, relation, entries });
  }
  return days;
}
