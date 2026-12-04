import { describe, expect, it, test } from "vitest";
import {
  applySuggestion,
  buildFindIndex,
  findInIndex,
  findNodes,
  lastTerm,
  suggestTerms,
  type FindRecord,
} from "@features/search/utils/find_nodes";

/** 「探す」ビューの検索（specification.md § 5.3）。 */
const records = {
  root: { id: "root", name: "Workspace", parents: [] },
  work: { id: "work", name: "Work", parents: [{ id: "root" }], createdAt: "2026-01-01" },
  spec: {
    id: "spec",
    name: "API spec",
    parents: [{ id: "work" }],
    tags: ["design"],
    createdAt: "2026-03-01",
    body: "認証は token で行う。期限は 30 日。",
  },
  notes: {
    id: "notes",
    name: "Meeting notes",
    parents: [{ id: "spec" }],
    createdAt: "2026-05-01",
    body: "API の認証について話した",
  },
  old: { id: "old", name: "API old", archived: true, parents: [{ id: "work" }] },
};

describe("findNodes", () => {
  test("searches names, tags and bodies, and excludes the root and archived nodes", () => {
    const ids = findNodes(records, undefined, "api", { rootId: "root" }).map((r) => r.id);
    expect(ids).toEqual(["spec", "notes"]);
    expect(findNodes(records, undefined, "design", { rootId: "root" }).map((r) => r.id)).toEqual([
      "spec",
    ]);
  });

  test("all words must match somewhere in the node", () => {
    expect(findNodes(records, undefined, "API 認証", { rootId: "root" }).map((r) => r.id)).toEqual([
      "spec",
      "notes",
    ]);
    expect(findNodes(records, undefined, "API 予算", { rootId: "root" })).toEqual([]);
  });

  test("shows where it is, what matched and the body around the match", () => {
    const [notes] = findNodes(records, undefined, "認証について", { rootId: "root" });
    expect(notes).toMatchObject({
      id: "notes",
      path: "Work › API spec",
      matchedIn: ["body"],
      createdAt: "2026-05-01",
    });
    expect(notes.snippet).toEqual({ before: "API の", match: "認証について", after: "話した" });
  });

  test("names matching every word come first, then newer ones", () => {
    const withMore = {
      ...records,
      later: {
        id: "later",
        name: "Later",
        parents: [{ id: "work" }],
        createdAt: "2026-09-01",
        body: "api",
      },
    };
    expect(findNodes(withMore, undefined, "api", { rootId: "root" }).map((r) => r.id)).toEqual([
      "spec",
      "later",
      "notes",
    ]);
  });

  test("uses read bodies when the record has not loaded its body", () => {
    const lazy = { ...records, notes: { ...records.notes, body: undefined } };
    expect(findNodes(lazy, undefined, "話した", { rootId: "root" })).toEqual([]);
    expect(
      findNodes(lazy, { notes: { body: "API の認証について話した" } }, "話した", {
        rootId: "root",
      }).map((r) => r.id)
    ).toEqual(["notes"]);
  });

  test("an empty query finds nothing", () => {
    expect(findNodes(records, undefined, "   ", { rootId: "root" })).toEqual([]);
  });
});

describe("探す語の候補と索引", () => {
  const records: Record<string, FindRecord> = {
    root: { id: "root", name: "Root", parents: [] },
    a: { id: "a", name: "見積書 v2", tags: ["営業"], parents: [{ id: "root" }] },
    b: { id: "b", name: "見積の概算", tags: ["営業", "見積"], parents: [{ id: "root" }] },
    c: { id: "c", name: "議事録", body: "見積について話した", parents: [{ id: "root" }] },
  };

  it("索引で探しても findNodes と同じ結果", () => {
    const index = buildFindIndex(records, undefined, { rootId: "root" });
    expect(findInIndex(index, records, "見積", { rootId: "root" })).toEqual(
      findNodes(records, undefined, "見積", { rootId: "root" })
    );
  });

  it("入力中の最後の語から、タグ・名前・最近の語を候補に出す（前から一致を先に）", () => {
    expect(lastTerm("営業 見")).toBe("見");
    expect(lastTerm("営業 ")).toBe("");
    const suggestions = suggestTerms(records, "見", { extra: ["見積 2026"] });
    expect(suggestions).toContain("見積");
    expect(suggestions).toContain("見積書 v2");
    expect(suggestions).toContain("見積 2026");
    // 入れ終わった語は出さない。
    expect(suggestTerms(records, "見積 ")).toEqual([]);
  });

  it('候補で最後の語を置き換える（空白を含む語は "…" で囲む）', () => {
    expect(applySuggestion("営業 見", "見積")).toBe("営業 見積 ");
    expect(applySuggestion("見", "見積書 v2")).toBe('"見積書 v2" ');
  });
});
