import { describe, expect, it } from "vitest";
import { portalWhen } from "@lib/actions/portal_when";

describe("portalWhen", () => {
  it("moves the element to the body only while enabled, then puts it back in place", () => {
    const host = document.createElement("div");
    const before = document.createElement("i");
    const node = document.createElement("div");
    const after = document.createElement("b");
    host.append(before, node, after);
    document.body.append(host);

    const action = portalWhen(node, false);
    expect(node.parentElement).toBe(host);

    action.update(true);
    expect(node.parentElement).toBe(document.body);

    action.update(false);
    expect(node.parentElement).toBe(host);
    // 元の並び（before と after のあいだ）に戻る。
    expect([...host.children]).toEqual([before, node, after]);

    action.update(true);
    action.destroy();
    expect(node.isConnected).toBe(false);
    host.remove();
  });
});
