import { describe, expect, it } from "vitest";
import { buildPathGuides } from "@features/tasks/utils/path_guide";

// root
//   a
//     a1
//     a2
//   b
//     b1
const rows = [
  { path: "root", depth: 0 },
  { path: "root/a", depth: 1 },
  { path: "root/a/a1", depth: 2 },
  { path: "root/a/a2", depth: 2 },
  { path: "root/b", depth: 1 },
  { path: "root/b/b1", depth: 2 },
];

describe("buildPathGuides", () => {
  it("draws nothing without a target", () => {
    const guides = buildPathGuides(rows, []);
    expect(guides.through.size).toBe(0);
    expect(guides.ends.size).toBe(0);
  });

  it("draws one path down to a single row", () => {
    const guides = buildPathGuides(rows, ["root/b/b1"]);
    // root の段の縦線は a の枝をまたいで b まで通し、b で横枝へ曲がる。
    expect(guides.through.get("root/a")).toEqual([0]);
    expect(guides.through.get("root/a/a1")).toEqual([0]);
    expect(guides.through.get("root/a/a2")).toEqual([0]);
    expect(guides.through.has("root/b")).toBe(false);
    expect([...guides.ends].sort()).toEqual(["root/b", "root/b/b1"]);
  });

  it("draws every selected row's path and keeps the line through a turn that continues", () => {
    const guides = buildPathGuides(rows, ["root/a/a1", "root/b/b1"]);
    expect([...guides.ends].sort()).toEqual(["root/a", "root/a/a1", "root/b", "root/b/b1"]);
    // a は root の段の「└」と、b へ続く通しの線を両方持つ。
    expect(guides.through.get("root/a")).toEqual([0]);
    expect(guides.through.get("root/a/a2")).toEqual([0]);
    expect(guides.through.has("root/a/a1")).toBe(true);
  });

  it("keeps two levels on a row that two paths cross", () => {
    const guides = buildPathGuides(rows, ["root/a/a2", "root/b"]);
    // a1 の行は、a の段（a2 へ）と root の段（b へ）の両方が通る。
    expect(guides.through.get("root/a/a1")).toEqual([0, 1]);
  });

  it("ignores targets that are not on screen", () => {
    const guides = buildPathGuides(rows, ["root/c/c1"]);
    expect(guides.through.size).toBe(0);
    expect(guides.ends.size).toBe(0);
  });
});
