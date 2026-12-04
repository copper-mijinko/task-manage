import { describe, it, expect } from "vitest";
import { displayInUse, electronLaunchArgs, hasDisplay } from "../../scripts/agent-ui-launch.mjs";

describe("electronLaunchArgs", () => {
  it("leaves the arguments untouched for a normal user", () => {
    expect(electronLaunchArgs(["."], { root: false })).toEqual(["."]);
  });

  it("adds --no-sandbox when running as root", () => {
    // Electron refuses to start as root without it, which is what makes
    // `npm run dev:agent` unusable inside root containers.
    expect(electronLaunchArgs(["."], { root: true })).toEqual([".", "--no-sandbox"]);
  });

  it("does not duplicate the flag", () => {
    expect(electronLaunchArgs([".", "--no-sandbox"], { root: true })).toEqual([
      ".",
      "--no-sandbox",
    ]);
  });

  it("does not mutate the passed arguments", () => {
    const args = ["."];
    electronLaunchArgs(args, { root: true });
    expect(args).toEqual(["."]);
  });
});

describe("hasDisplay", () => {
  it("detects X11 and Wayland sessions", () => {
    expect(hasDisplay({ DISPLAY: ":0" })).toBe(true);
    expect(hasDisplay({ WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
    expect(hasDisplay({})).toBe(false);
  });
});

describe("displayInUse", () => {
  const io = (files, alivePids = []) => ({
    exists: (path) => path in files,
    read: (path) => files[path],
    alive: (pid) => alivePids.includes(pid),
  });

  it("treats a display whose lock names a live process as taken", () => {
    expect(displayInUse(99, io({ "/tmp/.X99-lock": "  4242\n" }, [4242]))).toBe(true);
  });

  // コンテナの再起動のあとは、ソケットとロックだけが残る。
  it("treats a leftover lock and socket from a dead process as free", () => {
    const files = { "/tmp/.X99-lock": "4242\n", "/tmp/.X11-unix/X99": "" };
    expect(displayInUse(99, io(files, []))).toBe(false);
  });

  it("falls back to the socket when there is no lock", () => {
    expect(displayInUse(99, io({ "/tmp/.X11-unix/X99": "" }))).toBe(true);
    expect(displayInUse(99, io({}))).toBe(false);
  });
});
