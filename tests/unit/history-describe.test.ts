import { describe, expect, it } from "vitest";
import type { HistoryChange, HistoryEntry } from "@app-types/history";
import {
  changeLines,
  entryHeadline,
  entryLines,
  entryTitle,
  lineText,
  revisionLine,
  whoLabel,
} from "@features/history/utils/describe";

const change = (over: Partial<HistoryChange> = {}): HistoryChange => ({
  id: "n1",
  name: "会議室を予約",
  kind: "changed",
  fields: [],
  files: 0,
  ...over,
});

const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  hash: "a".repeat(40),
  from: "b".repeat(40),
  to: "c".repeat(40),
  at: "2026-12-13T10:00:00.000Z",
  origin: "gui",
  actor: null,
  subject: "画面での変更",
  tags: [],
  changes: [],
  total: 0,
  ...over,
});

const texts = (c: HistoryChange, format?: (value: string) => string) =>
  changeLines(c, format).map(lineText);

describe("changeLines", () => {
  it("1 つの欄の変更を、ノード名から始まる 1 行の文にする", () => {
    const lines = changeLines(
      change({ fields: [{ field: "name", before: "会議室を予約", after: "会議室を予約（月曜）" }] })
    );
    expect(lines).toHaveLength(1);
    // ノードの部分は押せる（id を持つ）
    expect(lines[0].segments[0]).toEqual({ node: { id: "n1", name: "会議室を予約" } });
    expect(lineText(lines[0])).toBe(
      "会議室を予約の名前を「会議室を予約」から「会議室を予約（月曜）」に変えた"
    );
  });

  it("欄ごとに 1 行。ステータス・日付・置き場所・本文を言葉で書く", () => {
    const lines = texts(
      change({
        fields: [
          { field: "status", before: "Open", after: "In Progress" },
          { field: "dueDate", before: null, after: "2026-12-20" },
          {
            field: "parents",
            from: [{ id: "k", name: "ナレッジ" }],
            to: [{ id: "s", name: "営業" }],
          },
          { field: "body", added: 2, removed: 1 },
        ],
      }),
      (value) => value.replaceAll("-", "/")
    );
    expect(lines).toEqual([
      "会議室を予約のステータスを 未着手 → 進行中 に",
      "会議室を予約の期限日を なし → 2026/12/20 に",
      "会議室を予約を ナレッジ → 営業 へ移した",
      "会議室を予約の本文を変えた（2 行足し、1 行消した）",
    ]);
  });

  it("本文の行は「本文を見る」のためにノードを持つ", () => {
    const [line] = changeLines(change({ fields: [{ field: "body", added: 1, removed: 0 }] }));
    expect(line.bodyOf).toBe("n1");
    expect(lineText(line)).toBe("会議室を予約の本文に 1 行足した");
  });

  it("置き場所を足しただけ・外しただけ、タグ・今日・アーカイブ", () => {
    expect(
      texts(
        change({
          fields: [
            { field: "parents", from: [], to: [{ id: "s", name: "営業" }] },
            { field: "tags", added: ["急ぎ"], removed: ["あとで"] },
            { field: "today", before: false, after: true },
            { field: "archived", before: false, after: true },
          ],
        })
      )
    ).toEqual([
      "会議室を予約を 営業 にも置いた",
      "会議室を予約にタグ「急ぎ」を付けた・タグ「あとで」を外した",
      "会議室を予約を今日に入れた",
      "会議室を予約をアーカイブした",
    ]);
    expect(
      texts(change({ fields: [{ field: "parents", from: [{ id: "s", name: "営業" }], to: [] }] }))
    ).toEqual(["会議室を予約を 営業 から外した"]);
  });

  it("追加・削除は 1 行。消えたノードは押せない文字で出す", () => {
    expect(texts(change({ kind: "added", parents: [{ id: "s", name: "営業" }] }))).toEqual([
      "会議室を予約を 営業 に追加した",
    ]);
    const [removed] = changeLines(change({ kind: "removed", parents: [] }));
    expect(removed.segments[0]).toEqual({ text: "「会議室を予約」" });
    expect(lineText(removed)).toBe("「会議室を予約」を削除した");
  });

  it("欄が変わらずファイルだけ変わったときも 1 行は出す", () => {
    expect(texts(change({ files: 2 }))).toEqual(["会議室を予約の画像・添付のファイルを変えた"]);
    expect(texts(change())).toEqual(["会議室を予約を変えた"]);
  });
});

describe("見出し・誰が・名前", () => {
  it("誰が: 画面・アプリの外・AI の名前。始まりは空", () => {
    expect(whoLabel({ origin: "gui", actor: null })).toBe("画面");
    expect(whoLabel({ origin: "external", actor: null })).toBe("アプリの外");
    expect(whoLabel({ origin: "cli", actor: "Claude" })).toBe("Claude");
    expect(whoLabel({ origin: "cli", actor: null })).toBe("CLI");
    expect(whoLabel({ origin: "start", actor: null })).toBe("");
  });

  it("見出し: 画面は何か所、AI は付けた件名、元に戻す・やり直しは言葉で", () => {
    expect(entryHeadline(entry({ total: 3 }))).toBe("で 3 か所を変えた");
    expect(entryHeadline(entry({ subject: "画面で元に戻す", total: 1 }))).toBe("で元に戻した");
    expect(entryHeadline(entry({ subject: "画面でやり直す", total: 1 }))).toBe("でやり直した");
    expect(entryHeadline(entry({ origin: "external", total: 2 }))).toBe("で 2 か所を変えた");
    expect(entryHeadline(entry({ origin: "cli", actor: "Claude", subject: "営業を整理" }))).toBe(
      "営業を整理"
    );
    expect(
      entryHeadline(entry({ origin: "cli", actor: "Claude", subject: "CLI での変更", total: 4 }))
    ).toBe("が 4 か所を変えた");
    expect(entryHeadline(entry({ origin: "start", subject: "" }))).toBe("履歴をとり始めた");
    expect(entryHeadline(entry({ origin: "start", subject: "添付と画像の記録を始める" }))).toBe(
      "添付と画像の履歴をとり始めた"
    );
    expect(entryHeadline(entry({ subject: "添付と画像の変更", total: 0 }))).toBe(
      "で 添付と画像を変えた"
    );
  });

  it("名前（確認・知らせ）: 1 か所だけの画面の変更はその文、件名は「誰: 件名」", () => {
    const one = entry({
      total: 1,
      changes: [
        change({ fields: [{ field: "name", before: "会議室を予約", after: "会議室（月曜）" }] }),
      ],
    });
    expect(entryTitle(one)).toBe(
      "画面: 会議室を予約の名前を「会議室を予約」から「会議室（月曜）」に変えた"
    );
    const many = entry({
      total: 2,
      changes: [
        change({ fields: [{ field: "today", before: false, after: true }] }),
        change({
          id: "n2",
          name: "見積書",
          fields: [{ field: "archived", before: false, after: true }],
        }),
      ],
    });
    expect(entryTitle(many)).toBe("画面 で 2 か所を変えた");
    expect(entryTitle(entry({ origin: "cli", actor: "Claude", subject: "営業を整理" }))).toBe(
      "Claude: 営業を整理"
    );
    // 戻した・取り消した記録は件名のまま（「画面:」を重ねない）
    expect(
      entryTitle(entry({ subject: "取り消し: 「営業を整理」", revertOf: "d".repeat(40) }))
    ).toBe("取り消し: 「営業を整理」");
    expect(entryTitle(entry({ origin: "start", subject: "" }))).toBe("履歴をとり始めた");
  });

  it("entryLines は全部のノードの行をつなぐ", () => {
    const lines = entryLines(
      entry({
        changes: [
          change({ fields: [{ field: "order" }] as HistoryChange["fields"] }),
          change({ id: "n2", name: "見積書", kind: "added" }),
        ],
      })
    ).map(lineText);
    expect(lines).toEqual(["会議室を予約の並び順を変えた", "見積書を追加した"]);
  });
});

describe("revisionLine（戻す確認の、いまから何が変わるか）", () => {
  it("変わる欄を並べる・戻ってくる・無くなる", () => {
    const show = (segments: ReturnType<typeof revisionLine>) =>
      segments.map((s) => ("node" in s ? s.node.name : s.text)).join("");
    expect(
      show(
        revisionLine({
          id: "n1",
          name: "認証",
          change: "changed",
          fields: ["status", "parents", "body"],
        })
      )
    ).toBe("認証のステータス・置き場所・本文が戻る");
    expect(show(revisionLine({ id: "n1", name: "認証", change: "added", fields: [] }))).toBe(
      "認証が戻る（いまは無いノード）"
    );
    const gone = revisionLine({ id: "n1", name: "認証", change: "removed", fields: [] });
    expect(gone.some((s) => "node" in s)).toBe(false);
    expect(show(gone)).toBe("「認証」が無くなる（その前には無かった）");
  });
});
