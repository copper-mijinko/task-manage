import { describe, expect, test } from "vitest";
import {
  buildLinkTargets,
  findBacklinks,
  resolveLinkTarget,
} from "@features/memos/utils/memo_links";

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

  test("a node with the same name as the open node is not counted as duplicated by it", () => {
    // 自分は候補に入らないので、Meeting を開いているとき、もう 1 つの Meeting は重ならない。
    const fromWork = buildLinkTargets(records, "workMeeting", "root");
    expect(fromWork.find((target) => target.id === "homeMeeting")?.apply).toBe("Meeting");
    // 同じグラフで別のノードを開けば、また重なる（使い回しても結果は変わらない）。
    const fromSpec = buildLinkTargets(records, "spec", "root");
    expect(fromSpec.find((target) => target.id === "homeMeeting")?.apply).toBe("Home/Meeting");
  });

  test("a changed graph gives fresh candidates", () => {
    buildLinkTargets(records, "spec", "root");
    const renamed = { ...records, home: { ...records.home, name: "House" } };
    const targets = buildLinkTargets(renamed, "spec", "root");
    expect(targets.find((target) => target.id === "homeMeeting")).toMatchObject({
      apply: "House/Meeting",
      path: "House",
    });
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

describe("findBacklinks（リンク元）", () => {
  const records = {
    root: { id: "root", name: "WS", parents: [] },
    a: { id: "a", name: "設計", parents: [{ id: "root", order: 0 }] },
    b: { id: "b", name: "議事録", parents: [{ id: "root", order: 1 }] },
    c: { id: "c", name: "メモ", parents: [{ id: "a", order: 0 }] },
    d: { id: "d", name: "古い", parents: [{ id: "root", order: 2 }], archived: true },
  };
  const bodies: Record<string, string> = {
    b: "前置き\n- 詳しくは [[設計]] を見る\n- [[設計|こちら]] も",
    c: "[[WS/設計]] ではなく [[議事録]]",
    d: "[[設計]]",
  };

  it("本文の [[…]] がこのノードを指すノードを、リンクを書いた行つきで返す（アーカイブ済み・自分は除く）", () => {
    // [[WS/設計]] は「親/名前」で設計を指す。1 つのノードは 1 件（最初にリンクを書いた行）。
    expect(findBacklinks(records, (id) => bodies[id] ?? "", "a", "root")).toEqual([
      { id: "c", name: "メモ", path: "設計", line: "[[WS/設計]] ではなく [[議事録]]" },
      { id: "b", name: "議事録", path: "", line: "- 詳しくは [[設計]] を見る" },
    ]);
    expect(findBacklinks(records, (id) => bodies[id] ?? "", "b", "root")).toEqual([
      { id: "c", name: "メモ", path: "設計", line: "[[WS/設計]] ではなく [[議事録]]" },
    ]);
  });
});
