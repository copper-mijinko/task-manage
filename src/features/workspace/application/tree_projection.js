import { projectGraphTree } from "../utils/graph_projection";

/**
 * グラフのノードを、一覧の行が持つ値（列の名前で引ける形）にする。一覧の行と、マップの
 * 絞り込み（一覧と同じ条件で当たりを見る）が使う。`read` はまとめて読んだ本文。
 */
export function nodeRowData(node, read) {
  return {
    name: node.name,
    status: node.status ?? "",
    "start date": node.startDate,
    "due date": node.dueDate,
    // 作成の日時（以前の版は日付だけ）。いつ入れたかで並べ替えて取り出せるよう、列に出せる。
    created: node.createdAt,
    // 完了にした日時（完了のときだけ）。
    completed: node.completedAt,
    // 最後に変えた日時（「止まっている」の判断と、詳細の記録に使う）。
    updated: node.updatedAt,
    // 「今日に入れる」で入れた日（外すまで残る）。
    today: node.today,
    // グラフの値をそのまま渡す（下流では書き換えない）。深く複製すると、
    // 変更のたびに全ノードの本文と添付を写すことになる。
    body: read ? read.body : node.body,
    format: node.format,
    bodyLoaded: node.bodyLoaded !== false || Boolean(read),
    tags: node.tags || [],
    attachments: node.attachments || [],
  };
}

// A disposable view model. Domain records never become mutable TreeTable objects.
//
// 読み込みでは本文を読まない（`bodyLoaded: false`）。`bodies` は、本文の検索などで
// まとめて読んだ本文（`node_bodies`）で、あればそれを本文として渡す。
export function projectTreeGrid(graph, rootId, bodies) {
  if (!graph?.nodes[rootId]) return undefined;
  const rows = projectGraphTree(graph, { rootId });
  const occurrences = new Map();
  let root;
  for (const row of rows) {
    const node = row.node;
    // その辺だけがアーカイブされている場合も、この出現は archived として扱う
    // （ノード自体は残るので、他の親の下の行は通常表示のまま）。
    const edge = row.parentId
      ? (node.parents || []).find((parent) => parent.id === row.parentId)
      : undefined;
    const read = node.bodyLoaded === false ? bodies?.[node.id] : undefined;
    const item = {
      id: node.id,
      archived: node.archived || edge?.archived || undefined,
      archivedEdge: edge?.archived || undefined,
      cycleReference: row.cycleReference,
      data: nodeRowData(node, read),
      children: [],
    };
    occurrences.set(row.occurrenceId, item);
    const parentPath = row.occurrenceId.split("/").slice(0, -1).join("/");
    if (parentPath) occurrences.get(parentPath)?.children.push(item);
    else root = item;
  }
  return { data: root, headers: [], truncated: rows.truncated };
}

export function nodeChanges(patch) {
  const result = {};
  const names = { "start date": "startDate", "due date": "dueDate" };
  for (const [key, value] of Object.entries(patch)) {
    const field = names[key] || key;
    if (
      [
        "name",
        "status",
        "startDate",
        "dueDate",
        "body",
        "format",
        "tags",
        "attachments",
        "archived",
        "today",
      ].includes(field)
    )
      result[field] =
        ["status", "startDate", "dueDate", "today"].includes(field) && !value ? undefined : value;
  }
  return result;
}
