import { derived, get, writable } from "svelte/store";
import {
  workspace_graph_store,
  workspace_graph,
  can_undo_graph,
  can_redo_graph,
  bodies_epoch,
} from "../stores/graph";
import { createExpansionState } from "./expansion";
import { projectTreeGrid, nodeChanges } from "./tree_projection";
import { filter } from "@features/search/stores/search";
import { applied_filter } from "@features/search/stores/body_search";
import { list_filter_mode } from "@features/search/stores/filter_mode";
import { sort_state } from "@features/tasks/stores/sort";
import { active_tag } from "@features/memos/stores/tags";
import {
  filterMatchStates,
  filterTree,
  hasActiveFilter,
  sortTree,
  stripArchivedNodes,
  stripSettledNodes,
} from "@features/tasks/utils/tree_control";
import {
  selected_ids,
  table_selected_id,
  active_row_path,
  show_archived,
  show_completed,
  selectOnly,
  pending_rename_id,
} from "@stores/ui";
import * as platform from "@lib/ipc/platform";
import { tick } from "svelte";
import { selected_id } from "@stores/ui";
import { navigation_history } from "@stores/navigation_history";
import { showNotice } from "@stores/notice";
import { isoDate } from "@lib/utils/datetime_shortcuts";
import { descendantIds } from "@features/tasks/utils/node_search";
import { rememberPlace } from "@features/tasks/stores/recent_places";

export const TREEGRID_APPLICATION = "task-manage:treegrid-application";

/** 完了にしたノードを、隠す前に一覧へ残しておく時間（通知を出している間）。 */
const SETTLED_NOTICE_MS = 8000;

const SETTLED_STATUSES = ["completed", "canceled"];

/**
 * 終わったノードを隠すか。ステータスの絞り込みで完了・キャンセルを選んでいる
 * ときは、それを見たいということなので隠さない。
 */
function hidesSettled(filters, completed) {
  if (completed) return false;
  const statuses = (filters?.status || []).map((value) => String(value).toLowerCase());
  return !statuses.some((value) => SETTLED_STATUSES.includes(value));
}

/**
 * 表示する木と、隠した終わったノードの id。
 *
 * `completed` は終わったノードも表示するか。`keep` は終わっていても見せておくノード
 * （完了にした直後・辿ってきたノード）。
 *
 * @param {any} project
 * @param {import("@features/search/stores/body_search").AppliedFilter} applied
 * @param {boolean} archived
 * @param {string | null} tag
 * `pinned` は絞り込みの条件に合わなくても残すノード（絞り込み中に追加したもの）。
 *
 * `dim` は絞り込みで合わない行を消さずに残すか（「薄くする」）。そのとき `matchStates` に
 * 行ごとの当たり方（合う／合う行への道）を返し、載っていない行を画面が薄くする。
 *
 * @param {{ completed?: boolean, keep?: Set<string>, pinned?: Set<string>, dim?: boolean }} [options]
 */
function filterProject(
  project,
  { filter: filters, bodyHits },
  archived,
  tag,
  { completed = true, keep, pinned = new Set(), dim = false } = {}
) {
  if (!project)
    return { node: undefined, hiddenSettled: new Set(), shownSettled: 0, matchStates: null };
  let node = archived ? project.data : stripArchivedNodes(project.data);
  let hiddenSettled = new Set();
  let shownSettled = 0;
  if (node && hidesSettled(filters, completed)) {
    const stripped = stripSettledNodes(node, keep);
    node = stripped.tree;
    hiddenSettled = stripped.hiddenIds;
  } else if (node && completed) {
    // 表示しているときも、隠せば何件消えるかを数えておく（一覧の下に「表示中」と出す）。
    shownSettled = stripSettledNodes(node, keep).hiddenIds.size;
  }
  if (dim && node && hasActiveFilter(filters)) {
    // 薄くする: 木は消さない（タグの絞り込みも filters.tags に入っているので、ここで見る）。
    return {
      node,
      hiddenSettled,
      shownSettled,
      matchStates: filterMatchStates(node, filters, pinned, bodyHits),
    };
  }
  if (tag && node) {
    const prune = (item) => {
      const children = item.children.map(prune).filter(Boolean);
      return children.length ||
        pinned.has(item.id) ||
        item.data.tags.some((value) => value.toLowerCase() === tag.toLowerCase())
        ? { ...item, children }
        : null;
    };
    node = prune(node);
  }
  return {
    node: node ? filterTree(node, filters, [], pinned, bodyHits) : null,
    hiddenSettled,
    shownSettled,
    matchStates: null,
  };
}

/**
 * 作った直後で、まだ何も変わっていないノード。名前の入力を Esc で取り消したら
 * 作成ごと取り消す（以前は「新しいノード」「新しいプロジェクト」という空の
 * ノードが残った）。行の追加とサイドバーのプロジェクト追加が書き、名前欄が読む。
 * どのツリー画面からでも取り消せるよう、画面ごとではなくここに 1 つだけ置く。
 *
 * @type {{ id: string, revision?: number, fromId?: string, fromPath?: string, onCancel?: () => void } | null}
 */
let justCreated = null;

/** 作ったノードを「作った直後」として覚える。 */
export function markJustCreated(record) {
  justCreated = record;
}

export function createTreeGridApplication(workspacePath) {
  // 一覧の「隠す／薄くする」はアプリの設定に覚えている。
  list_filter_mode.load();
  const scope = writable("");
  const error = writable("");
  const tree = derived([workspace_graph, scope], ([graph, root]) =>
    projectTreeGrid(graph, root || graph?.rootId)
  );
  const closed_row_paths = createExpansionState(tree, scope, workspacePath);
  /**
   * 完了にした直後のノード。通知を出している間は一覧に残し、どの行が
   * 片付いたのかを見せてから隠す（いきなり消えると、何が起きたか分からない）。
   */
  const lingering = writable(new Set());
  /**
   * 絞り込み中に追加したノード。条件に合わなくても、絞り込みを解除するまで
   * 一覧に残す（追加したとたんに消えると、どこへ行ったか分からず名前も
   * 入れられない）。行には「絞り込み外」の印を付ける。
   */
  const pinned = writable(new Set());
  const projected = derived(
    [
      tree,
      applied_filter,
      sort_state,
      show_archived,
      active_tag,
      show_completed,
      lingering,
      pinned,
      list_filter_mode,
    ],
    ([project, applied, sort, archived, tag, completed, keep, pinnedIds, mode]) => {
      const { node, hiddenSettled, shownSettled, matchStates } = filterProject(
        project,
        applied,
        archived,
        tag,
        { completed, keep, pinned: pinnedIds, dim: mode === "dim" }
      );
      return { node: node ? sortTree(node, sort) : node, hiddenSettled, shownSettled, matchStates };
    }
  );
  const filtered = derived(projected, (value) => value.node);
  /**
   * 「薄くする」で絞っているときの行ごとの当たり方（id → "match" | "path"）。
   * 載っていない行は条件に合わない。隠しているときと絞っていないときは null。
   */
  const filter_states = derived(projected, (value) => value.matchStates);
  /**
   * 終わっていても一覧に残すノードを足す。`ms` を渡すとその時間のあとに外す。
   * 見ているプロジェクトが変わったら、すべて外す。
   */
  function keepVisible(id, ms) {
    lingering.update((set) => new Set(set).add(id));
    if (ms)
      setTimeout(
        () =>
          lingering.update((set) => {
            if (!set.has(id)) return set;
            const next = new Set(set);
            next.delete(id);
            return next;
          }),
        ms
      );
  }
  const stopClearingLingering = scope.subscribe(() => {
    lingering.set(new Set());
    pinned.set(new Set());
  });
  /** 絞り込み（タグを含む）を何か掛けているか。 */
  const filtering = () =>
    Boolean(get(active_tag)) ||
    Object.entries(get(filter) ?? {}).some(
      ([key, value]) => key !== "search_memo" && Array.isArray(value) && value.length > 0
    );
  // 絞り込みをすべて外したら、残していたノードも普通の行に戻す。
  const stopClearingPinned = derived([filter, active_tag], () => filtering()).subscribe(
    (active) => {
      if (!active && get(pinned).size) pinned.set(new Set());
    }
  );
  /** 隠している終わったノードの数（一覧の下に出す）。 */
  const hiddenSettledCount = derived(projected, (value) => value.hiddenSettled.size);
  /** 表示している終わったノードの数（「完了・キャンセルを表示」のとき）。 */
  const shownSettledCount = derived(projected, (value) => value.shownSettled ?? 0);
  const records = derived(workspace_graph, (graph) => graph?.nodes || {});
  const graphNow = () => get(workspace_graph);
  const occurrenceOf = (id) => {
    const root = get(tree)?.data;
    if (!root) return undefined;
    const pending = [{ node: root, path: root.id }];
    while (pending.length) {
      const { node, path } = pending.pop();
      if (node.id === id && !node.cycleReference) return path;
      for (const child of [...node.children].reverse())
        pending.push({ node: child, path: `${path}/${child.id}` });
    }
  };
  function revealOccurrence(path) {
    if (!path) return;
    const parts = path.split("/");
    for (let end = 1; end < parts.length; end++)
      closed_row_paths.delete(parts.slice(0, end).join("/"));
    active_row_path.set(path);
  }
  function hasOccurrence(path) {
    const [rootId, ...parts] = path.split("/");
    let node = get(tree)?.data;
    if (node?.id !== rootId) return false;
    for (const id of parts) node = node?.children.find((child) => child.id === id);
    return Boolean(node);
  }
  async function dispatchMove(commands, nodeId, parentPath) {
    const currentScope = get(scope);
    const result = await dispatch(commands);
    if (result && parentPath && get(scope) === currentScope && get(table_selected_id) === nodeId) {
      const requested = `${parentPath}/${nodeId}`;
      const destination = hasOccurrence(requested)
        ? requested
        : `${occurrenceOf(parentPath.split("/").at(-1))}/${nodeId}`;
      if (hasOccurrence(destination)) revealOccurrence(destination);
    }
    return result;
  }
  const ids = () =>
    [...new Set(get(selected_ids).size ? get(selected_ids) : [get(table_selected_id)])].filter(
      Boolean
    );
  const context = (id = get(table_selected_id), path = get(active_row_path)) => {
    const parts = (path || "").split("/");
    if (parts.at(-1) !== id) throw new Error("操作する行を選択してください。");
    return { id, parentId: parts.at(-2), path };
  };
  const siblings = (parentId) =>
    Object.values(graphNow()?.nodes || {})
      .filter((n) => n.parents.some((p) => p.id === parentId))
      .sort(
        (a, b) =>
          a.parents.find((p) => p.id === parentId).order -
            b.parents.find((p) => p.id === parentId).order ||
          a.name.localeCompare(b.name) ||
          a.id.localeCompare(b.id)
      );
  async function dispatch(commands) {
    error.set("");
    try {
      const list = Array.isArray(commands) ? commands : [commands];
      if (!list.length) return;
      return await workspace_graph_store.execute(
        list.length === 1 ? list[0] : { type: "batch", commands: list },
        "tree",
        workspacePath
      );
    } catch (e) {
      error.set(e.message);
      return undefined;
    }
  }
  /**
   * 操作の結果を知らせ、「元に戻す」を添える（アーカイブ・添付を外すなど、
   * 確認ダイアログで止めない操作）。通知の「元に戻す」は、その後に別の変更が
   * 入っていたら、無関係な段を戻さないよう何もしない。
   */
  function notifyUndoable(result, message, timeout = 8000) {
    if (!result) return;
    const revision = result.graph?.revision;
    showNotice(message, {
      actionLabel: "元に戻す",
      timeout,
      action: () => {
        if (graphNow()?.revision !== revision) {
          showNotice(
            "このあとに別の変更があるため、ここからは戻せません。「元に戻す」ボタンを使ってください。"
          );
          return;
        }
        workspace_graph_store.undo().catch((e) => error.set(e.message));
      },
    });
  }
  const SETTLED_LABELS = { Completed: "完了", Canceled: "キャンセル" };
  /**
   * ステータスを完了・キャンセルにしたら、隠れることを知らせる。行は通知の間だけ
   * 残してから隠す。もともと終わっていたノードや、隠さない設定のときは何もしない。
   */
  async function updateStatus(targets, patch) {
    const label = SETTLED_LABELS[patch?.status];
    const graph = graphNow();
    const settling = label
      ? targets.filter((id) => !SETTLED_LABELS[graph?.nodes?.[id]?.status])
      : [];
    const hides = settling.length > 0 && hidesSettled(get(filter), get(show_completed));
    if (hides) settling.forEach((id) => keepVisible(id, SETTLED_NOTICE_MS));
    const result = await dispatch(
      targets.map((id) => ({ type: "update-node", nodeId: id, changes: nodeChanges(patch) }))
    );
    if (!result || !hides) return result;
    const name = graph?.nodes?.[settling[0]]?.name || "（名前なし）";
    notifyUndoable(
      result,
      `${settling.length === 1 ? `「${name}」` : `${settling.length} 件`}を${label}にしました。一覧からは隠れます`,
      SETTLED_NOTICE_MS
    );
    return result;
  }
  const update = (id, patch) => updateStatus([id], patch);
  const updateMany = (patch, targets = ids()) => updateStatus(targets, patch);
  const isFreshNode = (nodeId) =>
    justCreated?.id === nodeId && graphNow()?.revision === justCreated.revision;
  async function cancelCreation(nodeId) {
    const created = justCreated;
    justCreated = null;
    if (!created || created.id !== nodeId || graphNow()?.revision !== created.revision)
      return false;
    try {
      await workspace_graph_store.undo({ quiet: true });
    } catch (e) {
      error.set(e.message);
      return false;
    }
    // 追加を始めた場所へ戻る（行の追加なら元の行、プロジェクトなら元の画面）。
    if (created.onCancel) {
      created.onCancel();
      return true;
    }
    if (created.fromId) selectOnly(created.fromId);
    if (created.fromPath && hasOccurrence(created.fromPath)) revealOccurrence(created.fromPath);
    return true;
  }
  async function add(id = get(table_selected_id), action = "append", path = get(active_row_path)) {
    id ||= get(scope) || graphNow().rootId;
    const parentId =
      action === "append" || id === get(tree)?.data.id ? id : context(id, path).parentId;
    const list = siblings(parentId);
    const index = list.findIndex((n) => n.id === id);
    const order =
      action === "append" || index < 0
        ? undefined
        : (list[index].parents.find((p) => p.id === parentId).order +
            (list[index + 1]?.parents.find((p) => p.id === parentId).order ??
              list[index].parents.find((p) => p.id === parentId).order + 2)) /
          2;
    const result = await dispatch({
      type: "create-node",
      parentId,
      node: { name: "新しいノード" },
      order,
    });
    if (result?.selectedNodeIds[0] && filtering())
      pinned.update((set) => new Set(set).add(result.selectedNodeIds[0]));
    if (result?.selectedNodeIds[0]) {
      justCreated = {
        id: result.selectedNodeIds[0],
        revision: result.graph?.revision,
        fromId: id,
        fromPath: path,
      };
      closed_row_paths.expandNodeEverywhere(parentId);
      selectOnly(result.selectedNodeIds[0]);
      // 作った行をそのまま名前入力にする。既定名「新しいノード」のまま
      // 放置されて同名の行が並ぶのを防ぐ。
      pending_rename_id.set(result.selectedNodeIds[0]);
      const parentPath = parentId === id ? path : path?.split("/").slice(0, -1).join("/");
      const visibleParent = parentPath || occurrenceOf(parentId);
      if (visibleParent) revealOccurrence(`${visibleParent}/${result.selectedNodeIds[0]}`);
    }
  }
  async function move(direction, targets = ids(), path = get(active_row_path)) {
    const anchor = context(path?.split("/").at(-1), path);
    if (!anchor.parentId) return;
    const list = siblings(anchor.parentId);
    if (!targets.every((id) => list.some((n) => n.id === id))) {
      error.set("同じ親の行を選択してください。");
      return;
    }
    const chosen = list.filter((n) => targets.includes(n.id));
    let parentId = anchor.parentId;
    let ordered;
    if (direction === "indent") {
      const first = list.findIndex((n) => n.id === chosen[0].id);
      parentId = list[first - 1]?.id;
    } else if (direction === "outdent") parentId = path.split("/").at(-3);
    else {
      ordered = [...list];
      const indexes = chosen.map((n) => list.indexOf(n));
      if (indexes.at(-1) - indexes[0] + 1 !== indexes.length) return;
      const start = indexes[0],
        delta = direction === "up" ? -1 : 1;
      if (start + delta < 0 || indexes.at(-1) + delta >= list.length) return;
      ordered.splice(start, chosen.length);
      ordered.splice(start + delta, 0, ...chosen);
    }
    if (!parentId) return;
    if (direction === "outdent") {
      // もとの親のすぐ後ろに出す（末尾に回すと、親から離れた位置に飛んで
      // どこへ行ったか分からなくなる）。祖父母の子を並べ直し、出す行には
      // 親の付け替えと並び順を同時に指定する。
      const grandChildren = siblings(parentId).filter((n) => !targets.includes(n.id));
      const at = grandChildren.findIndex((n) => n.id === anchor.parentId) + 1;
      const next = [...grandChildren];
      next.splice(at > 0 ? at : next.length, 0, ...chosen);
      const outdentCommands = next.map((n, order) => ({
        type: "move",
        childId: n.id,
        fromParentId: chosen.includes(n) ? anchor.parentId : parentId,
        toParentId: parentId,
        order,
      }));
      await dispatchMove(outdentCommands, anchor.id, path.split("/").slice(0, -2).join("/"));
      closed_row_paths.expandNodeEverywhere(parentId);
      return;
    }
    const commands = ordered
      ? ordered.map((n, order) => ({
          type: "move",
          childId: n.id,
          fromParentId: parentId,
          toParentId: parentId,
          order,
        }))
      : chosen.map((n) => ({
          type: "move",
          childId: n.id,
          fromParentId: anchor.parentId,
          toParentId: parentId,
        }));
    const parentPath =
      direction === "indent"
        ? `${path.split("/").slice(0, -1).join("/")}/${parentId}`
        : path.split("/").slice(0, -1).join("/");
    await dispatchMove(commands, anchor.id, parentPath);
    closed_row_paths.expandNodeEverywhere(parentId);
  }
  let clipboard = [];
  /** 切り取りなら、貼り付けで複製せずに移す。移す元の親もここに持つ。 */
  let cutSources = null;
  const copied = writable([]);
  /**
   * @param {string} id
   * @param {{ clearFilters?: boolean | "ifHidden" }} [options] true は必ず絞り込みを外す。
   *   "ifHidden" は、絞り込みのままでは見えないときだけ外す。
   */
  async function navigateToNode(id, { clearFilters = false } = {}) {
    const graph = graphNow();
    if (!graph?.nodes[id]) return { error: "所属先が見つかりません。" };
    const findPath = (root) => {
      const pending = root ? [{ node: root, path: root.id }] : [];
      while (pending.length) {
        const { node, path } = pending.pop();
        if (node.id === id && !node.cycleReference) return path;
        for (const child of [...node.children].reverse())
          pending.push({ node: child, path: `${path}/${child.id}` });
      }
    };
    const localPath = findPath(get(tree)?.data);
    const targetProject = localPath ? get(tree) : projectTreeGrid(graph, graph.rootId);
    const targetPath = localPath || findPath(targetProject?.data);
    if (!targetPath) return { error: "表示上限または循環参照のため、所属先へ到達できません。" };
    if (graph.nodes[id].archived && !get(show_archived))
      return { error: "所属先はアーカイブ済みです。表示メニューでアーカイブを表示してください。" };
    if (clearFilters === true) {
      filter.set({});
      active_tag.set(null);
    }
    // 終わったノードへ移るときは、隠していてもそのノードだけは見せる。
    // 本文のリンクや親の欄から辿ってきたのに「表示できません」では行き止まりになる。
    if (["Completed", "Canceled"].includes(graph.nodes[id].status)) keepVisible(id);
    const visibleUnderFilter = () =>
      findPath(
        filterProject(targetProject, get(applied_filter), get(show_archived), get(active_tag), {
          completed: get(show_completed),
          keep: get(lingering),
          pinned: get(pinned),
          dim: get(list_filter_mode) === "dim",
        }).node
      );
    let visiblePath = visibleUnderFilter();
    // "ifHidden": 絞り込みのまま見えるなら外さない（マップ・日ごとから開くとき）。
    if (!visiblePath && clearFilters === "ifHidden") {
      filter.set({});
      active_tag.set(null);
      visiblePath = visibleUnderFilter();
    }
    if (!visiblePath)
      return { filtered: true, error: "絞り込み条件により所属先を表示できません。" };
    navigation_history.pushSelection();
    if (!localPath) {
      selected_id.set(graph.rootId);
      scope.set(graph.rootId);
      await tick();
      if (graphNow() !== graph || get(scope) !== graph.rootId)
        return { error: "表示範囲が変更されました。もう一度お試しください。" };
    }
    selectOnly(id);
    revealOccurrence(visiblePath);
    navigation_history.pushSelection();
    return { path: visiblePath };
  }
  /** その行がアーカイブされている理由（ノード側か、辺側か）。 */
  function archiveStateOf(nodeId, path) {
    const node = graphNow()?.nodes?.[nodeId];
    const parentId = (path || "").split("/").at(-2);
    return {
      node: Boolean(node?.archived),
      edge: Boolean(node?.parents?.find((parent) => parent.id === parentId)?.archived),
      /** その行以外にも出現があるか（＝アーカイブ範囲を選ばせる意味があるか）。 */
      shared: (node?.parents || []).length > 1,
      /** いくつの親の下に置かれているか。 */
      places: (node?.parents || []).length,
    };
  }
  /**
   * その行を復元する。辺だけアーカイブされていたのか、ノードごとだったのかは
   * 画面からは同じに見えるので、立っている方を（両方なら両方を）まとめて外す。
   *
   * 経路上の祖先も一緒に外す。中間をアーカイブすると配下の行もまとめて消える
   * 仕様なので、祖先が畳まれたままだと「復元したのに戻らない」行ができる。
   * 外すのは押した行の経路だけなので、多親ノードの別の親側は巻き添えにしない
   * （旧 JSON モードの restoreNode と同じ考え方）。
   */
  function restoreOccurrence(nodeId, path) {
    const graph = graphNow();
    const parts = (path || "").split("/").filter(Boolean);
    if (parts.at(-1) !== nodeId || parts.length < 2) {
      // 経路が分からないときは、そのノードだけ戻す。
      const state = archiveStateOf(nodeId, path);
      return state.node
        ? dispatch([{ type: "update-node", nodeId, changes: { archived: false } }])
        : Promise.resolve();
    }
    const commands = [];
    const restoredNodes = new Set();
    for (let index = 1; index < parts.length; index += 1) {
      const childId = parts[index];
      const parentId = parts[index - 1];
      const node = graph?.nodes?.[childId];
      if (!node) continue;
      if (node.parents?.find((parent) => parent.id === parentId)?.archived)
        commands.push({ type: "archive-edge", childId, parentId, archived: false });
      if (node.archived && !restoredNodes.has(childId)) {
        restoredNodes.add(childId);
        commands.push({ type: "update-node", nodeId: childId, changes: { archived: false } });
      }
    }
    if (commands.length === 0) return Promise.resolve();
    return dispatch(commands);
  }
  return {
    navigateToNode,
    scope,
    error,
    tree,
    filtered,
    filter_states,
    filter_mode: list_filter_mode,
    records,
    isProtected: (id) => id === graphNow()?.rootId || id === graphNow()?.inboxId,
    isInbox: (id) => Boolean(id) && id === graphNow()?.inboxId,
    /** ナレッジの置き場所（`kind: knowledge`）。無ければ undefined。 */
    knowledgeId: derived(workspace_graph, (graph) => graph?.knowledgeId),
    isKnowledge: (id) => Boolean(id) && id === graphNow()?.knowledgeId,
    /** ナレッジの置き場所を決める（`null` で外す）。取り消せる通知を出す。 */
    setKnowledge: async (id) => {
      const name = id ? graphNow()?.nodes?.[id]?.name || "（名前なし）" : "";
      const result = await dispatch({ type: "set-knowledge", nodeId: id ?? null });
      notifyUndoable(
        result,
        id ? `「${name}」をナレッジの置き場所にしました` : "ナレッジの置き場所をやめました"
      );
      return result;
    },
    /**
     * 「ナレッジにも置く」。いまの置き場所はそのままに、ナレッジの置き場所を親として
     * 足す（多親）。すでにナレッジにあるものは飛ばす。
     */
    addToKnowledge: async (targets = ids()) => {
      const graph = graphNow();
      const knowledgeId = graph?.knowledgeId;
      if (!knowledgeId) return undefined;
      const adding = targets.filter(
        (id) =>
          id !== knowledgeId &&
          graph.nodes[id] &&
          !graph.nodes[id].parents?.some((parent) => parent.id === knowledgeId)
      );
      if (!adding.length) return undefined;
      const result = await dispatch(
        adding.map((childId) => ({ type: "link", childId, parentId: knowledgeId }))
      );
      const place = graph.nodes[knowledgeId]?.name || "ナレッジ";
      notifyUndoable(
        result,
        adding.length === 1
          ? `「${graph.nodes[adding[0]].name || "（名前なし）"}」を「${place}」にも置きました`
          : `${adding.length} 件を「${place}」にも置きました`
      );
      return result;
    },
    update,
    updateMany,
    /** 隠している終わったノードの数。 */
    hiddenSettledCount,
    shownSettledCount,
    /** 絞り込み中に追加したので、条件に合わなくても残しているノード。 */
    pinnedIds: pinned,
    /**
     * ノードの本文。読み込みでは本文を読まない（`bodyLoaded: false`）ので、開いたときに
     * 読む。本文を持っていればそれを返す。読めなければ `undefined`（呼ぶ側は、空の本文と
     * みなして保存しないこと）。
     */
    async loadBody(id) {
      const node = graphNow()?.nodes[id];
      if (!node) return undefined;
      if (node.bodyLoaded !== false) return { body: node.body ?? "", format: node.format };
      try {
        return await platform.wsReadNodeBody(workspacePath, id);
      } catch (e) {
        error.set(e.message);
        return undefined;
      }
    },
    bodiesEpoch: bodies_epoch,
    /** 全ノードの本文（`id` → `{ body, format }`）。全メモの形式変換のとき。 */
    async loadAllBodies() {
      try {
        return await platform.wsReadAllNodeBodies(workspacePath);
      } catch (e) {
        error.set(e.message);
        return undefined;
      }
    },
    /**
     * 本文に語を含むノード（語 → id の集合）。本文は main が索引で探し、画面には読み込まない。
     * 失敗したら `undefined`。
     */
    async searchBodies(words) {
      try {
        const { hits } = await platform.wsSearchBodies(workspacePath, words);
        return new Map(Object.entries(hits).map(([word, found]) => [word, new Set(found)]));
      } catch (e) {
        error.set(e.message);
        return undefined;
      }
    },
    /** 本文に `[[` を含むノードの本文（リンク元を探すため）。 */
    async loadLinkBodies() {
      try {
        return (await platform.wsSearchBodies(workspacePath, ["[["], true)).bodies;
      } catch (e) {
        error.set(e.message);
        return undefined;
      }
    },
    add,
    move,
    dispatch,
    closed: closed_row_paths,
    canUndo: can_undo_graph,
    canRedo: can_redo_graph,
    dispose: () => {
      stopClearingLingering();
      stopClearingPinned();
      closed_row_paths.dispose();
    },
    workspacePath,
    openDetail: (nodeId, name, path = get(active_row_path)) =>
      platform.openTaskDetailWindow({
        workspacePath,
        projectId: get(scope),
        taskId: nodeId,
        taskName: name,
        occurrencePath: path,
      }),
    /** ノードごとアーカイブ（そのノードの行がすべて片付く）。 */
    /**
     * 「今日に入れる」（期限を書かずに、今日やるものを選ぶ）。入れた日を記録し、外すまで
     * 残る（次の日にも持ち越す）。`on` が false なら外す。
     */
    setToday: async (targets = ids(), on = true) => {
      const names = targets.map((id) => graphNow()?.nodes?.[id]?.name || "（名前なし）");
      const result = await updateMany({ today: on ? isoDate(new Date()) : undefined }, targets);
      notifyUndoable(
        result,
        `${targets.length === 1 ? `「${names[0]}」` : `${targets.length} 件`}を${on ? "今日に入れました" : "今日から外しました"}`
      );
      return result;
    },
    isToday: (id) => Boolean(graphNow()?.nodes?.[id]?.today),
    /**
     * 選んだノードにタグをまとめて足す・外す（1 回の「元に戻す」で戻る）。変わらない
     * ノードには何もしない。
     */
    tagMany: async (targets = ids(), { add = [], remove = [] } = {}) => {
      const graph = graphNow();
      const key = (tag) => tag.toLocaleLowerCase();
      const removing = new Set(remove.map(key));
      const commands = [];
      for (const id of targets) {
        const node = graph?.nodes?.[id];
        if (!node || id === graph.rootId) continue;
        const before = node.tags ?? [];
        const kept = before.filter((tag) => !removing.has(key(tag)));
        const tags = [...kept];
        for (const tag of add)
          if (!tags.some((existing) => key(existing) === key(tag))) tags.push(tag);
        if (tags.length !== before.length || tags.some((tag, i) => tag !== before[i]))
          commands.push({ type: "update-node", nodeId: id, changes: { tags } });
      }
      if (!commands.length) return undefined;
      const result = await dispatch(commands);
      const what = [
        add.length ? `タグ「${add.join("・")}」を足しました` : "",
        remove.length ? `タグ「${remove.join("・")}」を外しました` : "",
      ]
        .filter(Boolean)
        .join("、");
      notifyUndoable(result, `${commands.length} 件に${what}`);
      return result;
    },
    /**
     * 選んだノードをまとめて置く。`move` はいまの親（表示している行の親）から移し、
     * `link` はいまの場所はそのままに、ほかの親の下にも置く（多親）。置けないもの
     * （置き場所そのもの・その祖先・すでにその下にあるもの）は飛ばして知らせる。
     *
     * @param {{ id: string, path?: string }[]} items
     * @param {string} targetId
     * @param {"move" | "link"} mode
     */
    placeMany: async (items, targetId, mode = "move") => {
      const graph = graphNow();
      if (!graph?.nodes?.[targetId]) return undefined;
      const records = graph.nodes;
      const commands = [];
      let skipped = 0;
      for (const { id, path } of items) {
        const node = records[id];
        const underTarget = node?.parents?.some((parent) => parent.id === targetId);
        // 置き場所がこのノード自身か、その子孫なら、循環になるので置かない。
        const loops = id === targetId || descendantIds(records, id).has(targetId);
        if (!node || id === graph.rootId || underTarget || loops) {
          skipped += 1;
          continue;
        }
        if (mode === "link") {
          commands.push({ type: "link", childId: id, parentId: targetId });
          continue;
        }
        const fromParentId = (path || "").split("/").at(-2) ?? node.parents?.[0]?.id;
        if (!node.parents?.some((parent) => parent.id === fromParentId)) {
          skipped += 1;
          continue;
        }
        commands.push({ type: "move", childId: id, fromParentId, toParentId: targetId });
      }
      if (!commands.length) {
        showNotice("置けるノードがありません");
        return undefined;
      }
      const result = await dispatch(commands);
      if (result) rememberPlace(targetId);
      const place = records[targetId].name || "（名前なし）";
      notifyUndoable(
        result,
        `${commands.length} 件を「${place}」${mode === "link" ? "にも置きました" : "へ移しました"}` +
          (skipped ? `（${skipped} 件は飛ばしました）` : "")
      );
      return result;
    },
    /**
     * ファイルから、添付つきのノードを作る（1 ファイル 1 ノード。名前は拡張子を除いた
     * ファイル名）。ノードは 1 回の「元に戻す」で消える（ファイルの写しは、画面で添付した
     * ときと同じく残る）。
     *
     * @param {string} parentId
     * @param {File[]} files
     */
    createFromFiles: async (parentId, files) => {
      const list = Array.from(files ?? []).filter((file) => file && file.name);
      if (!list.length || !graphNow()?.nodes?.[parentId]) return undefined;
      const made = list.map((file) => ({
        id: crypto.randomUUID(),
        file,
        relativePath: `./attachments/${safeAttachmentName(file.name)}`,
      }));
      const result = await dispatch(
        made.map(({ id, file, relativePath }) => ({
          type: "create-node",
          parentId,
          id,
          node: {
            name: file.name.replace(/\.[^.]+$/, "") || file.name,
            attachments: [{ id: relativePath, name: file.name, relativePath, size: file.size }],
          },
        }))
      );
      if (!result) return undefined;
      try {
        for (const item of made) {
          const saved = await platform.wsSaveGraphAsset(
            workspacePath,
            item.id,
            item.file.name,
            new Uint8Array(await item.file.arrayBuffer()),
            "attachment"
          );
          // 置いた名前が違えば（重なり・使えない文字）、一覧の参照を合わせる。
          if (saved.relativePath !== item.relativePath)
            await dispatch({
              type: "update-node",
              nodeId: item.id,
              changes: {
                attachments: [
                  {
                    id: saved.relativePath,
                    name: item.file.name,
                    relativePath: saved.relativePath,
                    size: item.file.size,
                  },
                ],
              },
            });
        }
      } catch (e) {
        error.set(e.message);
      }
      const parent = graphNow()?.nodes?.[parentId]?.name || "（名前なし）";
      notifyUndoable(
        result,
        list.length === 1
          ? `「${list[0].name}」からノードを作りました（「${parent}」の下）`
          : `${list.length} 件のファイルからノードを作りました（「${parent}」の下）`
      );
      return result;
    },
    archive: (targets = ids(), archived = true) => updateMany({ archived }, targets),
    /**
     * アーカイブして、取り消せる通知を出す。アーカイブは元に戻せるので確認
     * ダイアログで止めず、代わりに直後の「元に戻す」を用意する（以前は Delete の
     * たびに確認が出ていた）。通知の「元に戻す」は、その後に別の変更が
     * 入っていたら、無関係な段を戻さないよう何もしない。
     */
    archiveWithNotice: async (targets = ids()) => {
      const names = targets.map((id) => graphNow()?.nodes?.[id]?.name || "（名前なし）");
      const result = await updateMany({ archived: true }, targets);
      notifyUndoable(
        result,
        targets.length === 1
          ? `「${names[0]}」をアーカイブしました`
          : `${targets.length} 件をアーカイブしました`
      );
      return result;
    },
    /**
     * アーカイブと完全な削除をまとめて行い、取り消せる通知を出す。完全な削除も
     * 元に戻せる（履歴に残る）ので、確認のあとに「元に戻す」を出す。
     */
    removeWithNotice: async ({ archive = [], remove = [] } = {}) => {
      const nameOf = (id) => graphNow()?.nodes?.[id]?.name || "（名前なし）";
      const message = (() => {
        const total = archive.length + remove.length;
        if (total === 1)
          return archive.length
            ? `「${nameOf(archive[0])}」をアーカイブしました`
            : `「${nameOf(remove[0])}」を完全に削除しました`;
        if (!remove.length) return `${archive.length} 件をアーカイブしました`;
        if (!archive.length) return `${remove.length} 件を完全に削除しました`;
        return `${archive.length} 件をアーカイブし、${remove.length} 件を完全に削除しました`;
      })();
      const result = await dispatch([
        ...archive.map((nodeId) => ({
          type: "update-node",
          nodeId,
          changes: { archived: true },
        })),
        ...remove.map((nodeId) => ({ type: "delete-node", nodeId })),
      ]);
      notifyUndoable(result, message);
      return result;
    },
    notifyUndoable,
    isFreshNode,
    cancelCreation,
    /**
     * その行（＝辺）だけをアーカイブ。ノードは残るので、他の親の下では
     * 今までどおり見える。`path` は行の経路で、親はその末尾ひとつ手前。
     */
    archiveEdge: (nodeId, path, archived = true) =>
      dispatch({
        type: "archive-edge",
        childId: nodeId,
        parentId: context(nodeId, path).parentId,
        archived,
      }),
    /** その行（辺）だけをアーカイブして、取り消せる通知を出す。 */
    archiveEdgeWithNotice: async (nodeId, path) => {
      const name = graphNow()?.nodes?.[nodeId]?.name || "（名前なし）";
      const parentId = context(nodeId, path).parentId;
      const parentName = graphNow()?.nodes?.[parentId]?.name || "（名前なし）";
      const result = await dispatch({
        type: "archive-edge",
        childId: nodeId,
        parentId,
        archived: true,
      });
      notifyUndoable(result, `「${name}」を「${parentName}」の下からアーカイブしました`);
      return result;
    },
    archiveStateOf,
    restoreOccurrence,
    remove: (targets) => dispatch(targets.map((nodeId) => ({ type: "delete-node", nodeId }))),
    copied,
    copy: (targets = ids()) => {
      cutSources = null;
      clipboard = [...targets];
      copied.set(clipboard);
      // コピーは画面が何も変わらないので、何を写したかを知らせる。
      if (!clipboard.length) return;
      const first = graphNow()?.nodes?.[clipboard[0]]?.name || "（名前なし）";
      showNotice(
        `${clipboard.length === 1 ? `「${first}」` : `${clipboard.length} 件`}をコピーしました`
      );
    },
    /**
     * 切り取り（Ctrl+X）。貼り付けで選んだ行の子へ移す。多親ノードは、
     * いま操作している行の親（それ以外は最初に見つかった行の親）から外す。
     */
    cut: (targets = ids()) => {
      const activePath = get(active_row_path) || "";
      const activeId = activePath.split("/").at(-1);
      const sources = targets
        .map((id) => ({
          id,
          parentId:
            id === activeId ? activePath.split("/").at(-2) : occurrenceOf(id)?.split("/").at(-2),
        }))
        .filter((source) => source.parentId);
      if (!sources.length) return;
      clipboard = sources.map((source) => source.id);
      cutSources = sources;
      copied.set(clipboard);
      const first = graphNow()?.nodes?.[clipboard[0]]?.name || "（名前なし）";
      showNotice(
        `${clipboard.length === 1 ? `「${first}」` : `${clipboard.length} 件`}を切り取りました`
      );
    },
    paste: async (targetParentId = get(table_selected_id), mode = "subgraph") => {
      if (!cutSources) {
        return dispatch(
          clipboard.map((nodeId) => ({ type: "copy", nodeId, targetParentId, mode }))
        );
      }
      // 切り取りは 1 回だけ貼れる（移したあとに同じ元の親から外すことはできない）。
      const sources = cutSources;
      const result = await dispatch(
        sources
          .filter((source) => source.id !== targetParentId && source.parentId !== targetParentId)
          .map((source) => ({
            type: "move",
            childId: source.id,
            fromParentId: source.parentId,
            toParentId: targetParentId,
          }))
      );
      if (result) {
        cutSources = null;
        clipboard = [];
        copied.set([]);
        closed_row_paths.expandNodeEverywhere(targetParentId);
      }
      return result;
    },
    copyTo: (nodeId, targetParentId, mode) =>
      dispatch({ type: "copy", nodeId, targetParentId, mode }),
    moveTo: async (nodeId, path, toParentId) => {
      const result = await dispatchMove(
        {
          type: "move",
          childId: nodeId,
          fromParentId: context(nodeId, path).parentId,
          toParentId,
        },
        nodeId,
        occurrenceOf(toParentId)
      );
      // 次に移すときに「最近の置き場所」から選べるように。
      if (result) rememberPlace(toParentId);
      return result;
    },
    detach: (nodeId, path) =>
      dispatch({ type: "detach", childId: nodeId, parentId: context(nodeId, path).parentId }),
    /**
     * マップで線をつなぐ・付け替える・外す。`addParentId` を親に足し、`removeParentId` から
     * 外す（両方なら付け替え）。1 つの段として元に戻せる。循環は作れる（マップは点線で見せる）。
     */
    connect: async ({ childId, addParentId, removeParentId }, message) => {
      const commands = [
        ...(addParentId ? [{ type: "link", childId, parentId: addParentId }] : []),
        ...(removeParentId ? [{ type: "detach", childId, parentId: removeParentId }] : []),
      ];
      const result = await dispatch(commands);
      if (result) {
        if (addParentId) rememberPlace(addParentId);
        notifyUndoable(result, message);
      } else {
        const failure = get(error);
        if (failure) showNotice(failure);
      }
      return result;
    },
    parents: (nodeId, parentIds) => {
      const previous = graphNow().nodes[nodeId].parents.map((p) => p.id);
      return dispatch([
        ...parentIds
          .filter((id) => !previous.includes(id))
          .map((parentId) => ({ type: "link", childId: nodeId, parentId })),
        ...previous
          .filter((id) => !parentIds.includes(id))
          .map((parentId) => ({ type: "detach", childId: nodeId, parentId })),
      ]);
    },
    reorder: ({ draggedIds, draggedPath, targetId, targetPath, mode, operation = "move" }) => {
      const sourceId = draggedPath?.split("/").at(-1);
      if (!draggedIds.includes(sourceId)) return;
      const fromParentId = context(sourceId, draggedPath).parentId;
      const toParentId = mode === "append" ? targetId : context(targetId, targetPath).parentId;
      if (!fromParentId || !toParentId || draggedIds.includes(targetId)) return;
      if (!draggedIds.every((id) => siblings(fromParentId).some((node) => node.id === id))) {
        error.set("同じ親の行を選択してください。");
        return;
      }
      if (operation === "copy") {
        const children = siblings(toParentId);
        const index =
          mode === "append"
            ? children.length
            : children.findIndex((node) => node.id === targetId) +
              (mode === "insert" || mode === "insert_before" ? 0 : 1);
        return dispatch([
          ...(mode === "append"
            ? []
            : children.map((node, i) => ({
                type: "move",
                childId: node.id,
                fromParentId: toParentId,
                toParentId,
                order: i < index ? i : i + draggedIds.length,
              }))),
          ...draggedIds.map((nodeId, i) => ({
            type: "copy",
            nodeId,
            targetParentId: toParentId,
            mode: "subgraph",
            order:
              mode === "append"
                ? Math.max(
                    -1,
                    ...children.map((node) => node.parents.find((p) => p.id === toParentId).order)
                  ) +
                  i +
                  1
                : index + i,
          })),
        ]);
      }
      const ordered = siblings(toParentId)
        .map((node) => node.id)
        .filter((id) => !draggedIds.includes(id));
      const index =
        mode === "append"
          ? ordered.length
          : ordered.indexOf(targetId) + (mode === "insert" || mode === "insert_before" ? 0 : 1);
      ordered.splice(index, 0, ...draggedIds);
      return dispatchMove(
        ordered.map((childId, order) => ({
          type: "move",
          childId,
          fromParentId: draggedIds.includes(childId) ? fromParentId : toParentId,
          toParentId,
          order,
        })),
        draggedIds[0],
        mode === "append" ? targetPath : targetPath.split("/").slice(0, -1).join("/")
      );
    },
    history: async (direction) => {
      error.set("");
      try {
        await workspace_graph_store[direction]();
      } catch (e) {
        error.set(e.message);
      }
    },
    /**
     * `kind` は、本文に貼る画像（"image"）か、添付ファイル（"attachment"）か。
     *
     * @param {string} id
     * @param {File} file
     * @param {import("@app-types/app").GraphAssetKind} [kind]
     */
    saveAsset: async (id, file, kind = "attachment") =>
      (
        await platform.wsSaveGraphAsset(
          workspacePath,
          id,
          file.name || "pasted-image.png",
          new Uint8Array(await file.arrayBuffer()),
          kind
        )
      ).relativePath,
    resolveAsset: async (id, path) =>
      (await platform.wsResolveGraphAsset(workspacePath, id, path)).url,
    openAsset: (id, path, chooseProgram = false) =>
      platform.wsOpenGraphAsset(workspacePath, id, path, chooseProgram),
    /** 添付のフォルダーを開く。`path` を渡すと、そのファイルを選んだ状態で開く。 */
    openAssetFolder: async (id, path) => {
      const result = await platform.wsOpenGraphAssetFolder(workspacePath, id, path);
      if (result && result.success === false)
        throw new Error(result.error || "フォルダーを開けませんでした");
      return result;
    },
  };
}

/** 保存するファイル名（core/store/files.js の safeFileName と同じ規則）。 */
function safeAttachmentName(fileName) {
  const base = String(fileName || "attachment")
    .replace(/\\/g, "/")
    .split("/")
    .at(-1)
    // eslint-disable-next-line no-control-regex -- Windows では制御文字をファイル名に使えない
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .trim()
    .replace(/[. ]+$/, "");
  return !base || base === "." || base === ".." ? "attachment" : base;
}
