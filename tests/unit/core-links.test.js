// 本文の [[…]] リンク（core）。行き先の決め方が画面（memo_links.ts）と同じこと。
import { describe, expect, test } from "vitest";
import { buildLinkTargets, resolveLinkTarget as uiResolve } from "@features/memos/utils/memo_links";
import { resolveLinkTarget, linkTextFor, linksIn, rewriteLinks } from "../../core/query/links.js";

/**
 * root ─┬ work ─┬ spec ── notes
 *       │       └ meeting
 *       ├ home ─┬ meeting        （work の meeting と同じ名前）
 *       │       └ a/b            （名前に / を含む）
 *       └ old（アーカイブ済み）
 */
const nodes = {
  root: { id: "root", name: "Workspace", parents: [] },
  work: { id: "work", name: "Work", parents: [{ id: "root", order: 0 }] },
  home: { id: "home", name: "Home", parents: [{ id: "root", order: 1 }] },
  spec: { id: "spec", name: "Spec", parents: [{ id: "work", order: 0 }] },
  notes: { id: "notes", name: "Notes", parents: [{ id: "spec", order: 0 }] },
  workMeeting: { id: "workMeeting", name: "Meeting", parents: [{ id: "work", order: 1 }] },
  homeMeeting: { id: "homeMeeting", name: "Meeting", parents: [{ id: "home", order: 0 }] },
  slash: { id: "slash", name: "a/b", parents: [{ id: "home", order: 1 }] },
  old: { id: "old", name: "Old", archived: true, parents: [{ id: "root", order: 2 }] },
};
const graph = { rootId: "root", nodes };

describe("core のリンクの決め方は画面と同じ", () => {
  const texts = [
    "Spec",
    "spec ",
    "Notes",
    "Meeting",
    "Work/Meeting",
    "home/meeting",
    "Nobody/Meeting",
    "a/b",
    "Old",
    "Workspace",
    "",
    "Missing",
  ];
  const selves = [undefined, "spec", "work", "home", "workMeeting", "homeMeeting", "notes"];
  test.each(selves.flatMap((self) => texts.map((text) => [self, text])))(
    "from %s, [[%s]]",
    (self, text) => {
      expect(resolveLinkTarget(graph, text, self)).toBe(uiResolve(nodes, text, self, "root"));
    }
  );

  test.each(selves.filter(Boolean))("書く文字（重なれば 親/名前）from %s", (self) => {
    for (const target of buildLinkTargets(nodes, self, "root"))
      expect(linkTextFor(graph, target.id, self)).toBe(target.apply);
  });
});

describe("リンクを読む・書き換える", () => {
  test("行き先の文字と表示の文字", () => {
    expect(linksIn("see [[Spec]] and [[Work/Meeting|the meeting]]\n[[ ]]")).toEqual([
      { text: "Spec", index: 4, raw: "[[Spec]]" },
      {
        text: "Work/Meeting",
        display: "the meeting",
        index: 17,
        raw: "[[Work/Meeting|the meeting]]",
      },
      { text: " ", index: 46, raw: "[[ ]]" },
    ]);
    expect(linksIn("no links")).toEqual([]);
  });

  test("当たるものだけを書き換え、表示の文字は残す", () => {
    const body = "[[Meeting]] / [[Home/Meeting|家の]] / [[Spec]] / [[Missing]]";
    const { body: next, count } = rewriteLinks(body, graph, "spec", (id) =>
      id === "homeMeeting" ? "Home/Weekly" : undefined
    );
    // spec から見た [[Meeting]] は、親の下の並び順で最初の homeMeeting（order 0）。
    expect(next).toBe("[[Home/Weekly]] / [[Home/Weekly|家の]] / [[Spec]] / [[Missing]]");
    expect(count).toBe(2);
    // 子が優先: work から見た [[Meeting]] は自分の子の workMeeting なので変えない。
    expect(
      rewriteLinks("[[Meeting]]", graph, "work", (id) => (id === "homeMeeting" ? "X" : undefined))
        .count
    ).toBe(0);
  });
});
