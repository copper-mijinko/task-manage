/**
 * 「止まっている」: 進行中・保留のまま、長く触れていないもの。
 *
 * 最後に触った日は更新の日時（`updated:`。変えたときにエンジンが入れる）、無ければ作成の日時。
 * 日付の部分（記録した場所の日付）で比べる。
 */
export const STALE_DAYS = 14;

const WATCHED = new Set(["In Progress", "Pending"]);

export interface StaleRecord {
  status?: string;
  updatedAt?: string;
  createdAt?: string;
  archived?: boolean;
}

function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

/**
 * 止まっていれば、最後に触った日（YYYY-MM-DD）と経った日数。止まっていなければ `null`。
 *
 * @param today 今日（YYYY-MM-DD、その場所の日付）
 */
export function staleSince(
  record: StaleRecord | undefined,
  today: string,
  days = STALE_DAYS
): { since: string; days: number } | null {
  if (!record || record.archived || !WATCHED.has(record.status ?? "")) return null;
  const last = (record.updatedAt || record.createdAt || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(last)) return null;
  const elapsed = daysBetween(last, today);
  return elapsed >= days ? { since: last, days: elapsed } : null;
}
