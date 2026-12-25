import { get, readonly, writable } from "svelte/store";
import type { FilterState } from "@app-types/app";
import * as platform from "@lib/ipc/platform";
import { filter } from "@features/search/stores/search";
import { fullTextTokens, type BodyHits } from "@features/tasks/utils/tree_control";
import { workspace_graph_store } from "@features/workspace/stores/graph";

/**
 * 絞り込みの「本文」。本文は画面に読み込まず、main が索引で探した結果（語 → 本文にその語を
 * 含むノード）だけを受け取る。
 *
 * 一覧・カラム・日ごと・マップは、欄の値（`filter`）ではなく `applied_filter` で絞る。本文を
 * 探し終えたところで条件と結果を一度に切り替えるので、語を打つたびに、本文で当たる行が
 * いったん消えて戻ることがない。
 */
export interface AppliedFilter {
  filter: FilterState;
  /** 本文の検索がオンで、探し終えているとき。 */
  bodyHits?: BodyHits;
}

const applied = writable<AppliedFilter>({ filter: get(filter) });
export const applied_filter = readonly(applied);

/** 本文を探している最中か（`loading`）、探せなかったか（`error`）。 */
export const body_search_status = writable<"idle" | "loading" | "error">("idle");
/**
 * 探すのが `BODY_SEARCH_SLOW_MS` を超えて続いているか（初めて探すときは、本文を索引に登録する）。
 * ここで初めて「探しています」を出し、名前などで当たるものを先に見せる。
 */
export const BODY_SEARCH_SLOW_MS = 250;
export const body_search_slow = writable(false);

let hits: BodyHits = new Map();
/** 探したあとにノードが変わった（同じ語でも探し直す）。 */
let stale = false;
let workspacePath: string | null = null;
let graph: unknown = null;
let searchNo = 0;
let slowTimer: ReturnType<typeof setTimeout> | undefined;

/** 本文で探す語（本文の検索がオフなら空）。 */
const wantedTokens = () => {
  const value = get(filter);
  return value?.search_memo?.length ? [...new Set(fullTextTokens(value.full_text ?? []))] : [];
};

function apply(withHits: boolean) {
  applied.set(withHits ? { filter: get(filter), bodyHits: hits } : { filter: get(filter) });
}

function settle(status: "idle" | "error") {
  clearTimeout(slowTimer);
  slowTimer = undefined;
  body_search_slow.set(false);
  body_search_status.set(status);
}

async function search(tokens: string[], path: string) {
  const no = ++searchNo;
  try {
    const found = (await platform.wsSearchBodies(path, tokens)).hits;
    if (no !== searchNo) return;
    hits = new Map(tokens.map((token) => [token, new Set(found[token] ?? [])]));
    stale = false;
    settle("idle");
    apply(true);
  } catch {
    if (no !== searchNo) return;
    // 古い結果は使わない。名前などで当たるものは出す。
    hits = new Map();
    settle("error");
    apply(false);
  }
}

function update() {
  const tokens = graph ? wantedTokens() : [];
  if (!tokens.length || !workspacePath) {
    searchNo += 1;
    hits = new Map();
    settle("idle");
    apply(false);
    return;
  }
  if (tokens.every((token) => hits.has(token))) {
    // 語は同じ。いまの結果で絞り、ノードが変わっていれば裏で探し直す。
    if (stale) void search(tokens, workspacePath);
    else searchNo += 1;
    settle("idle");
    apply(true);
    return;
  }
  if (get(body_search_status) !== "loading") {
    body_search_status.set("loading");
    slowTimer = setTimeout(() => {
      body_search_slow.set(true);
      apply(true);
    }, BODY_SEARCH_SLOW_MS);
  } else if (get(body_search_slow)) apply(true);
  void search(tokens, workspacePath);
}

filter.subscribe(() => update());
workspace_graph_store.subscribe((state) => {
  if (state.workspacePath !== workspacePath) {
    workspacePath = state.workspacePath;
    hits = new Map();
  }
  if (state.graph === graph) return;
  graph = state.graph;
  stale = true;
  update();
});

/** 探せなかったときに、もう一度探す。 */
export const retryBodySearch = () => update();
