import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readGraph: vi.fn(),
  reload: vi.fn(),
  search: vi.fn(),
  graphUpdated: undefined as ((event: Record<string, unknown>) => void) | undefined,
}));
vi.mock("@lib/ipc/platform", () => ({
  wsReadGraph: (...args: unknown[]) => mocks.readGraph(...args),
  wsReloadWorkspace: (...args: unknown[]) => mocks.reload(...args),
  wsSearchBodies: (...args: unknown[]) => mocks.search(...args),
  onWorkspaceGraphUpdated: (callback: typeof mocks.graphUpdated) => {
    mocks.graphUpdated = callback;
  },
}));

import {
  applied_filter,
  BODY_SEARCH_SLOW_MS,
  body_search_slow,
  body_search_status,
  retryBodySearch,
} from "@features/search/stores/body_search";
import { filter } from "@features/search/stores/search";
import { workspace_graph_store } from "@features/workspace/stores/graph";

const graph = (revision: number) => ({
  schemaVersion: 1 as const,
  workspaceId: "w",
  rootId: "root",
  revision,
  nodes: { root: { id: "root", name: "Root", parents: [], createdAt: "2026-01-01" } },
});
/** 語ごとの当たり。 */
const found = (hits: Record<string, string[]>) => ({ hits });
/** 自分で終わらせる検索。 */
function held() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  mocks.search.mockImplementationOnce(
    () => new Promise((ok, ng) => ([resolve, reject] = [ok, ng]))
  );
  return { resolve: (value: unknown) => resolve(value), reject: (error: Error) => reject(error) };
}
const flush = () => vi.advanceTimersByTimeAsync(0);
const words = () => get(applied_filter).filter.full_text;
const hitIds = (word: string) => [...(get(applied_filter).bodyHits?.get(word) ?? [])];
let no = 0;

describe("絞り込みの「本文」（body_search）", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    mocks.search.mockReset();
    mocks.search.mockResolvedValue(found({}));
    mocks.readGraph.mockResolvedValue(graph(1));
    filter.set({});
    await workspace_graph_store.load(`w${++no}`);
  });
  afterEach(() => {
    filter.set({});
    vi.useRealTimers();
  });

  it("オフのときは、すぐに絞り、本文を探さない", () => {
    filter.set({ full_text: ["契約"] });
    expect(get(applied_filter)).toEqual({ filter: { full_text: ["契約"] } });
    filter.set({ full_text: [], search_memo: ["1"] });
    expect(mocks.search).not.toHaveBeenCalled();
    expect(get(body_search_status)).toBe("idle");
  });

  it("語を小文字に分けて探し、見つけたところで条件と結果を一度に切り替える", async () => {
    const search = held();
    filter.set({ full_text: ["API 契約"], search_memo: ["1"] });
    expect(mocks.search).toHaveBeenCalledWith(`w${no}`, ["api", "契約"]);
    // 探している間は、前の絞り込みのまま（行がいったん消えて戻らないように）。
    expect(words()).toBeUndefined();
    expect(get(body_search_status)).toBe("loading");
    search.resolve(found({ api: ["a"], 契約: ["a", "b"] }));
    await flush();
    expect(words()).toEqual(["API 契約"]);
    expect(hitIds("契約")).toEqual(["a", "b"]);
    expect(get(body_search_status)).toBe("idle");
  });

  it("続けて打つと、最後の語の結果だけを使う", async () => {
    const first = held();
    const second = held();
    filter.set({ full_text: ["契"], search_memo: ["1"] });
    filter.set({ full_text: ["契約"], search_memo: ["1"] });
    second.resolve(found({ 契約: ["a"] }));
    await flush();
    first.resolve(found({ 契: ["a", "b"] }));
    await flush();
    expect(words()).toEqual(["契約"]);
    expect(hitIds("契")).toEqual([]);
  });

  it("時間がかかるときだけ、名前などで当たるものを先に出して知らせる", async () => {
    const search = held();
    filter.set({ full_text: ["契約"], search_memo: ["1"] });
    await vi.advanceTimersByTimeAsync(BODY_SEARCH_SLOW_MS - 10);
    expect(get(body_search_slow)).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(get(body_search_slow)).toBe(true);
    expect(words()).toEqual(["契約"]);
    search.resolve(found({ 契約: ["a"] }));
    await flush();
    expect(get(body_search_slow)).toBe(false);
    expect(hitIds("契約")).toEqual(["a"]);
    // 速く終われば、知らせない。
    filter.set({ full_text: ["見積"], search_memo: ["1"] });
    await vi.advanceTimersByTimeAsync(BODY_SEARCH_SLOW_MS * 2);
    expect(get(body_search_slow)).toBe(false);
  });

  it("探せなければ、本文なしで絞って知らせ、もう一度探せる", async () => {
    mocks.search.mockRejectedValueOnce(new Error("disk"));
    filter.set({ full_text: ["契約"], search_memo: ["1"] });
    await flush();
    expect(get(body_search_status)).toBe("error");
    expect(get(applied_filter)).toEqual({
      filter: { full_text: ["契約"], search_memo: ["1"] },
    });
    mocks.search.mockResolvedValueOnce(found({ 契約: ["a"] }));
    retryBodySearch();
    await flush();
    expect(get(body_search_status)).toBe("idle");
    expect(hitIds("契約")).toEqual(["a"]);
  });

  it("ほかの条件を変えただけなら、探し直さずにすぐ切り替える", async () => {
    mocks.search.mockResolvedValue(found({ 契約: ["a"] }));
    filter.set({ full_text: ["契約"], search_memo: ["1"] });
    await flush();
    filter.set({ full_text: ["契約"], search_memo: ["1"], status: ["Open"] });
    expect(get(applied_filter).filter.status).toEqual(["Open"]);
    expect(hitIds("契約")).toEqual(["a"]);
    expect(mocks.search).toHaveBeenCalledTimes(1);
  });

  it("ノードが変わると、いまの結果を出したまま探し直す（途中で条件が変わっても）", async () => {
    mocks.search.mockResolvedValue(found({ 契約: ["a"] }));
    filter.set({ full_text: ["契約"], search_memo: ["1"] });
    await flush();
    held();
    mocks.graphUpdated?.({ workspacePath: `w${no}`, graph: graph(2) });
    expect(mocks.search).toHaveBeenCalledTimes(2);
    expect(get(body_search_status)).toBe("idle");
    expect(hitIds("契約")).toEqual(["a"]);
    mocks.search.mockResolvedValue(found({ 契約: ["a", "b"] }));
    filter.set({ full_text: ["契約"], search_memo: ["1"], status: ["Open"] });
    await flush();
    expect(hitIds("契約")).toEqual(["a", "b"]);
  });

  it("別のワークスペースを開くと、前の結果を使わない", async () => {
    mocks.search.mockResolvedValue(found({ 契約: ["a"] }));
    filter.set({ full_text: ["契約"], search_memo: ["1"] });
    await flush();
    const search = held();
    await workspace_graph_store.load(`w${++no}`);
    expect(hitIds("契約")).toEqual([]);
    expect(mocks.search).toHaveBeenLastCalledWith(`w${no}`, ["契約"]);
    search.resolve(found({ 契約: ["z"] }));
    await flush();
    expect(hitIds("契約")).toEqual(["z"]);
  });
});
