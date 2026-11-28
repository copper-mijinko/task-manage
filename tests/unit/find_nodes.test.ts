import { describe, expect, test } from "vitest";
import { findNodes } from "@features/search/utils/find_nodes";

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
