import { describe, expect, test } from "vitest";
import { buildLinkTargets, resolveLinkTarget } from "@features/memos/utils/memo_links";

/**
 * 本文の `[[…]]` リンクの候補と行き先（specification.md § 6.7）。
 *
 * root ─┬ work ─┬ spec ── notes
 *       │       └ meeting
 *       ├ home ─── meeting        （work の meeting と同じ名前）
 *       └ old（アーカイブ済み）
 */
const records = {
  root: { id: "root", name: "Workspace", parents: [] },
  work: { id: "work", name: "Work", parents: [{ id: "root", order: 0 }] },
  home: { id: "home", name: "Home", parents: [{ id: "root", order: 1 }] },
  spec: { id: "spec", name: "Spec", parents: [{ id: "work", order: 0 }] },
  notes: { id: "notes", name: "Notes", parents: [{ id: "spec", order: 0 }] },
  workMeeting: { id: "workMeeting", name: "Meeting", parents: [{ id: "work", order: 1 }] },
  homeMeeting: { id: "homeMeeting", name: "Meeting", parents: [{ id: "home", order: 0 }] },
  old: { id: "old", name: "Old", archived: true, parents: [{ id: "root", order: 2 }] },
};

describe("buildLinkTargets", () => {
  test("offers the whole workspace except itself, the root and archived nodes; children first", () => {
    const targets = buildLinkTargets(records, "spec", "root");
    expect(targets[0].id).toBe("notes");
    const ids = targets.map((target) => target.id);
    expect(ids).not.toContain("spec");
    expect(ids).not.toContain("root");
    expect(ids).not.toContain("old");
    expect(ids).toEqual(expect.arrayContaining(["work", "home", "workMeeting", "homeMeeting"]));
  });

  test("shows where each node is, and inserts parent/name only for duplicated names", () => {
    const targets = buildLinkTargets(records, "spec", "root");
    const byId = Object.fromEntries(targets.map((target) => [target.id, target]));
    expect(byId.notes).toMatchObject({ apply: "Notes", path: "Work › Spec" });
    expect(byId.workMeeting).toMatchObject({ apply: "Work/Meeting", path: "Work" });
    expect(byId.homeMeeting).toMatchObject({ apply: "Home/Meeting", path: "Home" });
  });
});

describe("resolveLinkTarget", () => {
  test("parent/name picks the node under that parent", () => {
    expect(resolveLinkTarget(records, "Home/Meeting", "spec", "root")).toBe("homeMeeting");
    expect(resolveLinkTarget(records, "work/meeting", "spec", "root")).toBe("workMeeting");
  });

  test("a plain name prefers a child of the current node, then the first one", () => {
    const withChild = {
      ...records,
      childMeeting: { id: "childMeeting", name: "Meeting", parents: [{ id: "spec", order: 1 }] },
    };
    expect(resolveLinkTarget(withChild, "Meeting", "spec", "root")).toBe("childMeeting");
    expect(resolveLinkTarget(records, "Meeting", "spec", "root")).toBe("homeMeeting");
  });

  test("names are matched without case or surrounding spaces; unknown names resolve to nothing", () => {
    expect(resolveLinkTarget(records, "  notes ", "spec", "root")).toBe("notes");
    expect(resolveLinkTarget(records, "No such node", "spec", "root")).toBeUndefined();
    expect(resolveLinkTarget(records, "Old", "spec", "root")).toBeUndefined();
  });

  test("a name that itself contains a slash is matched as a whole first", () => {
    const slashName = {
      ...records,
      ab: { id: "ab", name: "A/B", parents: [{ id: "work", order: 3 }] },
    };
    expect(resolveLinkTarget(slashName, "A/B", "spec", "root")).toBe("ab");
  });
});
