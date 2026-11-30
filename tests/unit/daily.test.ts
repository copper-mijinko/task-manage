import { describe, expect, it } from "vitest";
import { buildDaily, groupByTop, type DailyRecord } from "@features/daily/utils/daily";

const node = (id: string, extra: Partial<DailyRecord> = {}): DailyRecord => ({
  id,
  name: id,
  parents: [{ id: "root" }],
  createdAt: "2026-10-01",
  ...extra,
});

function records(...items: DailyRecord[]): Record<string, DailyRecord> {
  return Object.fromEntries(
    [{ id: "root", name: "WS", parents: [] }, ...items].map((item) => [item.id, item])
  );
}

const TODAY = "2026-11-30";
const view = (map: Record<string, DailyRecord>, options = {}) =>
  buildDaily(map, TODAY, { rootId: "root", inboxId: "inbox", ...options });
const summary = (days: ReturnType<typeof buildDaily>) =>
  days.map((day) => [
    day.date,
    day.relation,
    day.entries.map((e) => `${e.id}:${e.kinds.join("+")}`),
  ]);

describe("buildDaily（日ごとの一覧）", () => {
  it("新しい日付が上。予定（期限・開始）→ 今日 → 記録（完了・入れた）", () => {
    const days = view(
      records(
        node("due", { status: "Open", dueDate: "2026-12-02" }),
        node("start", { status: "Open", startDate: "2026-12-01" }),
        node("done", {
          status: "Completed",
          completedAt: "2026-11-28T17:10:00+09:00",
          createdAt: "2026-11-27T09:10:00+09:00",
        })
      )
    );
    expect(summary(days)).toEqual([
      ["2026-12-02", "future", ["due:due"]],
      ["2026-12-01", "future", ["start:start"]],
      ["2026-11-30", "today", []],
      ["2026-11-28", "past", ["done:completed"]],
      ["2026-11-27", "past", ["done:created"]],
    ]);
    expect(days[3].entries[0].time).toBe("17:10");
  });

  it("今日: 期限切れ・今日に入れたもの・今日の期限・今日完了・今日入れた（1 件にまとめて理由を並べる）", () => {
    const days = view(
      records(
        node("late", { status: "Open", dueDate: "2026-11-20", today: "2026-11-25" }),
        node("picked", { status: "In Progress", today: "2026-11-28" }),
        node("dueToday", { status: "Pending", dueDate: TODAY }),
        node("finished", {
          status: "Completed",
          completedAt: `${TODAY}T08:00:00+09:00`,
          today: TODAY,
        }),
        node("new", { createdAt: `${TODAY}T09:30:00+09:00` })
      )
    );
    const today = days.find((day) => day.relation === "today")!;
    expect(today.entries.map((e) => `${e.id}:${e.kinds.join("+")}`)).toEqual([
      "late:overdue+today",
      "picked:today",
      "dueToday:due",
      "finished:completed",
      "new:created",
    ]);
  });

  it("終わったもの・アーカイブ済み・ルート・Inbox は予定に出さない。期限切れは状態のあるものだけ", () => {
    const days = view(
      records(
        node("closed", { status: "Canceled", dueDate: "2026-12-01", today: TODAY }),
        node("gone", { status: "Open", dueDate: "2026-12-01", archived: true }),
        node("inbox", { status: "Open", today: TODAY }),
        node("memo", { dueDate: "2026-11-01" })
      )
    );
    expect(summary(days)).toEqual([["2026-11-30", "today", []]]);
  });

  it("範囲（既定は前後 7 日）を past で広げる", () => {
    const map = records(node("old", { createdAt: "2026-11-15T10:00:00+09:00" }));
    expect(view(map).map((day) => day.date)).toEqual([TODAY]);
    expect(view(map, { past: 21 }).map((day) => day.date)).toEqual([TODAY, "2026-11-15"]);
  });
});

describe("groupByTop（プロジェクトごとにまとめる）", () => {
  it("1 日の項目を最上位の場所ごとにまとめ、まとまりは最初に出てくる順、中の並びは変えない", () => {
    const map = records(
      node("sales", { name: "営業" }),
      node("dev", { name: "開発" }),
      node("a", { parents: [{ id: "sales" }], status: "Open", today: TODAY }),
      node("b", { parents: [{ id: "a" }], status: "Open", dueDate: TODAY }),
      node("c", { parents: [{ id: "dev" }], status: "Open", today: TODAY }),
      node("dev2", { name: "開発2", status: "Open", today: TODAY })
    );
    const today = view(map).find((day) => day.relation === "today")!;
    const groups = groupByTop(today.entries, map);
    expect(groups.map((group) => [group.name, group.entries.map((entry) => entry.id)])).toEqual([
      ["営業", ["a", "b"]],
      ["開発", ["c"]],
      // ワークスペースの直下のノード自身は、自分のまとまり。
      ["開発2", ["dev2"]],
    ]);
  });
});
