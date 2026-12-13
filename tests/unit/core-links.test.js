// 本文の [[…]] リンク（core）。行き先の決め方が画面（memo_links.ts）と同じこと。
import { describe, expect, test } from "vitest";
import {
  buildLinkTargets,
  linkDisplayText,
  resolveLinkTarget as uiResolve,
} from "@features/memos/utils/memo_links";
import { resolveLinkTarget, linkTextFor, linksIn, rewriteLinks } from "../../core/query/links.js";

/**
 * root ─┬ work ─┬ spec ── notes
 *       │       └ meeting
 *       ├ home ─┬ meeting        （work の meeting と同じ名前）
 *       │       └ a/b ── Child   （名前に / を含む）
 *       ├ 12/10 定例（work の下にも、同じ名前のもう 1 つ）
 *       ├ Spec の下にも Child（a/b の下の Child と同じ名前）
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
  childOfSlash: { id: "childOfSlash", name: "Child", parents: [{ id: "slash", order: 0 }] },
  childOfSpec: { id: "childOfSpec", name: "Child", parents: [{ id: "spec", order: 1 }] },
  dateTop: { id: "dateTop", name: "12/10 定例", parents: [{ id: "root", order: 3 }] },
  dateWork: { id: "dateWork", name: "12/10 定例", parents: [{ id: "work", order: 2 }] },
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
    "12/10 定例",
    "12\\/10 定例",
    "Work/12\\/10 定例",
    "Work/12/10 定例",
    "a\\/b/Child",
    "a/b/Child",
    "Home/a\\/b/Child",
    "Work/Spec/Notes",
    "Home/Spec/Notes",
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

describe("名前に / を含むノードへのリンク", () => {
  test("エスケープした経路で当たり、以前の書き方も読む", () => {
    expect(resolveLinkTarget(graph, "Work/12\\/10 定例", "home")).toBe("dateWork");
    expect(resolveLinkTarget(graph, "12\\/10 定例", "work")).toBe("dateWork"); // 子が先
    expect(resolveLinkTarget(graph, "a\\/b/Child", "work")).toBe("childOfSlash");
    expect(resolveLinkTarget(graph, "Home/a\\/b/Child", "work")).toBe("childOfSlash");
    expect(resolveLinkTarget(graph, "a/b/Child", "work")).toBe("childOfSlash"); // 以前の書き方
    expect(resolveLinkTarget(graph, "Home/Spec/Notes", undefined)).toBeUndefined();
  });

  test("重なる名前の候補は、名前の中の / をエスケープして書く", () => {
    const apply = Object.fromEntries(
      buildLinkTargets(nodes, "home", "root").map((target) => [target.id, target.apply])
    );
    expect(apply.dateWork).toBe("Work/12\\/10 定例");
    expect(apply.childOfSlash).toBe("a\\/b/Child");
    expect(uiResolve(nodes, apply.childOfSlash, "home", "root")).toBe("childOfSlash");
    expect(linkDisplayText("a\\/b/Child")).toBe("a/b/Child");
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
