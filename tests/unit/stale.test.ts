import { describe, expect, it } from "vitest";
import { STALE_DAYS, staleSince } from "@features/tasks/utils/stale";

describe("staleSince（止まっている）", () => {
  const today = "2026-11-30";
  it("進行中・保留のまま 14 日以上触れていないもの", () => {
    expect(STALE_DAYS).toBe(14);
    expect(
      staleSince({ status: "In Progress", updatedAt: "2026-11-16T09:00:00+09:00" }, today)
    ).toEqual({
      since: "2026-11-16",
      days: 14,
    });
    expect(
      staleSince({ status: "Pending", updatedAt: "2026-11-17T09:00:00+09:00" }, today)
    ).toBeNull();
    // 更新の日時が無ければ作成の日時。
    expect(staleSince({ status: "Pending", createdAt: "2026-10-01" }, today)?.days).toBe(60);
  });

  it("未着手・完了・状態なし・アーカイブ済みは対象にしない", () => {
    const old = { updatedAt: "2026-01-01T00:00:00+09:00" };
    expect(staleSince({ ...old, status: "Open" }, today)).toBeNull();
    expect(staleSince({ ...old, status: "Completed" }, today)).toBeNull();
    expect(staleSince({ ...old }, today)).toBeNull();
    expect(staleSince({ ...old, status: "In Progress", archived: true }, today)).toBeNull();
  });
});
