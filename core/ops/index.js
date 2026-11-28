/**
 * CLI の書く操作（`add`・`move` など）を、グラフのコマンドにする。
 *
 * 操作の列は、1 つずつ今のグラフに当てながらコマンドに直す。後の操作は前の操作の
 * 結果を見る（前に足したノードを名前や `$別名` で指せる）。まとめて 1 回のコマンド
 * （`batch`）にするので、アプリの「元に戻す」1 回で全部戻る。
 *
 * どれもグラフを書き換えない（ファイルにも書かない）。書くのは呼ぶ側。
 */
const crypto = require("crypto");
const { executeGraphCommand } = require("../workspace-graph-engine");
const { QueryError, resolveRef, namePath } = require("../query");

const ORIGIN = "cli";
const STATUS = {
  open: "Open",
  未着手: "Open",
  todo: "Open",
  pending: "Pending",
  保留: "Pending",
  "in progress": "In Progress",
  進行中: "In Progress",
  doing: "In Progress",
  completed: "Completed",
  完了: "Completed",
  done: "Completed",
  canceled: "Canceled",
  cancelled: "Canceled",
  キャンセル: "Canceled",
  none: null,
  なし: null,
};
/** エンジンの断りの文言（英語のもの）を、CLI の利用者向けにする。 */
const ENGINE_MESSAGES = {
  "Self edges are not allowed": "自分自身の下には置けません",
  "Duplicate edges are not allowed": "すでにその親の下にあります",
  "The workspace root cannot have a parent": "ワークスペースのいちばん上は、ほかの下に置けません",
  "The workspace root is protected": "ワークスペースのいちばん上は変えられません",
  "Edge not found": "その親の下にはありません",
};
const OPS = ["add", "move", "link", "unlink", "tag", "done", "set", "archive"];

/** 状態の名前を正式な値にする。`none`・`なし` は `null`（状態を外す）。 */
function canonicalStatus(value) {
  const key = String(value).trim().toLocaleLowerCase();
  if (!Object.hasOwn(STATUS, key))
    throw new QueryError(
      "USAGE",
      `知らない状態です: ${value}（open・pending・in progress・completed・canceled・none、または日本語の名前）`
    );
  return STATUS[key];
}

function canonicalDate(value, label) {
  if (value === null || value === "" || value === "none") return null;
  const text = String(value).trim().replaceAll("/", "-");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(text)))
    throw new QueryError("USAGE", `${label}は YYYY-MM-DD で指定してください: ${value}`);
  return text;
}

const tagList = (value) =>
  []
    .concat(value ?? [])
    .flatMap((item) => String(item).split(","))
    .map((item) => item.trim())
    .filter(Boolean);

/** `add`・`set` の項目（名前・状態・日付・タグ・本文）を、ノードの欄にする。 */
function fieldsOf(op, graph, nodeId) {
  /** @type {Record<string, any>} */
  const fields = {};
  if (op.name !== undefined) {
    const name = String(op.name).replace(/\s+/g, " ").trim();
    if (!name) throw new QueryError("USAGE", "名前が空です");
    fields.name = name;
  }
  if (op.status !== undefined) fields.status = canonicalStatus(op.status);
  if (op.start !== undefined) fields.startDate = canonicalDate(op.start, "開始日");
  if (op.due !== undefined) fields.dueDate = canonicalDate(op.due, "期限");
  if (op.tags !== undefined) fields.tags = [...new Set(tagList(op.tags))];
  if (op.body !== undefined) {
    if (nodeId && graph.nodes[nodeId].format === "quill")
      throw new QueryError("USAGE", "リッチテキストの本文は CLI では変えられません");
    fields.body = String(op.body);
  }
  return fields;
}

/** 新しいノードには、値の無い欄を書かない。 */
const withoutEmpty = (fields) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));

/** 1 つの操作を、グラフのコマンドにする。 */
function commandsOf(op, current, ref, aliases, newId) {
  /** @type {any[]} */
  const step = [];
  /** @type {Record<string, any>} */
  const result = { op: op.op };
  switch (op.op) {
    case "add": {
      const parentId =
        op.to === undefined ? current.inboxId || current.rootId : ref(op.to, "置き場所");
      const id = newId();
      const node = withoutEmpty(fieldsOf({ ...op, name: op.name ?? "" }, current));
      step.push({ type: "create-node", id, parentId, node });
      if (op.as) aliases.set(String(op.as).replace(/^\$/, ""), id);
      Object.assign(result, { id, parent: parentId });
      break;
    }
    case "move": {
      const id = ref(op.node, "ノード");
      const toParentId = ref(op.to, "移動先");
      const parents = (current.nodes[id].parents ?? []).map((parent) => parent.id);
      let fromParentId;
      if (op.from !== undefined) fromParentId = ref(op.from, "移動元");
      else if (parents.length === 1) fromParentId = parents[0];
      else
        throw new QueryError(
          "AMBIGUOUS",
          "親が複数あります。from（--from）で移動元の親を指定してください",
          {
            candidates: parents.map((parentId) => ({
              id: parentId,
              path: namePath(current, parentId).join("/"),
            })),
          }
        );
      step.push({ type: "move", childId: id, fromParentId, toParentId });
      Object.assign(result, { id, from: fromParentId, to: toParentId });
      break;
    }
    case "link": {
      const id = ref(op.node, "ノード");
      const parentId = ref(op.to, "親");
      step.push({ type: "link", childId: id, parentId });
      Object.assign(result, { id, to: parentId });
      break;
    }
    case "unlink": {
      const id = ref(op.node, "ノード");
      const parentId = ref(op.from, "外す親");
      if ((current.nodes[id].parents ?? []).length <= 1)
        throw new QueryError("CONFLICT", "親が 1 つしかないので外せません（移すときは move）");
      step.push({ type: "detach", childId: id, parentId });
      Object.assign(result, { id, from: parentId });
      break;
    }
    case "tag": {
      const id = ref(op.node, "ノード");
      const before = current.nodes[id].tags ?? [];
      const remove = new Set(tagList(op.remove));
      const tags = [...new Set([...before.filter((tag) => !remove.has(tag)), ...tagList(op.add)])];
      step.push({ type: "update-node", nodeId: id, changes: { tags } });
      Object.assign(result, { id, tags });
      break;
    }
    case "done": {
      const id = ref(op.node, "ノード");
      step.push({ type: "update-node", nodeId: id, changes: { status: "Completed" } });
      Object.assign(result, { id, status: "Completed" });
      break;
    }
    case "set": {
      const id = ref(op.node, "ノード");
      const changes = fieldsOf(op, current, id);
      if (!Object.keys(changes).length)
        throw new QueryError(
          "USAGE",
          "変える項目がありません（name・status・start・due・tags・body）"
        );
      step.push({ type: "update-node", nodeId: id, changes });
      Object.assign(result, { id, changes: Object.keys(changes) });
      break;
    }
    case "archive": {
      const id = ref(op.node, "ノード");
      if (op.from !== undefined) {
        // その親の下でだけアーカイブ（ほかの親の下には残る）。
        const parentId = ref(op.from, "親");
        step.push({ type: "archive-edge", childId: id, parentId, archived: true });
        Object.assign(result, { id, from: parentId });
      } else {
        step.push({
          type: "update-node",
          nodeId: id,
          changes: { archived: true, archivedAt: new Date().toISOString() },
        });
        Object.assign(result, { id });
      }
      break;
    }
    default:
      throw new QueryError("USAGE", `知らない操作です: ${op.op}（${OPS.join("・")}）`);
  }
  return { step, result };
}

/**
 * 操作の列を、グラフのコマンドにする。
 *
 * @param {any} graph 今のグラフ
 * @param {any[]} ops 操作の列（`docs/cli.md` の「書く」）
 * @param {{ newId?: () => string }} [options]
 * @returns {{ command: any, graph: any, results: any[] }} `command` はまとめた 1 回のコマンド、
 *   `graph` は当てたあとのグラフ（書いてはいない）、`results` は操作ごとの結果
 */
function planOps(graph, ops, { newId = () => crypto.randomUUID() } = {}) {
  if (!Array.isArray(ops) || ops.length === 0)
    throw new QueryError("USAGE", "操作がありません（ops は 1 件以上の配列）");
  if (ops.length > 1000) throw new QueryError("USAGE", "一度に実行できる操作は 1000 件までです");
  const aliases = new Map();
  const commands = [];
  const results = [];
  let current = graph;

  ops.forEach((op, index) => {
    try {
      if (!op || typeof op !== "object") throw new QueryError("USAGE", "操作はオブジェクトです");
      const ref = (value, label) => {
        if (value === undefined || value === null || value === "")
          throw new QueryError("USAGE", `${label}を指定してください`);
        const text = String(value);
        if (text.startsWith("$")) {
          const id = aliases.get(text.slice(1));
          if (!id) throw new QueryError("NOT_FOUND", `別名 ${text} はまだありません`);
          return id;
        }
        return resolveRef(current, text);
      };
      const { step, result } = commandsOf(op, current, ref, aliases, newId);
      for (const command of step) current = executeGraphCommand(current, command, ORIGIN).graph;
      commands.push(...step);
      results.push({ ...result, name: current.nodes[result.id]?.name ?? null });
    } catch (error) {
      // エンジンが断ったもの（循環・重複・保護されたノード）は、いまのグラフとの競合。
      const code = error instanceof QueryError ? error.code : "CONFLICT";
      const message = ENGINE_MESSAGES[error.message] ?? error.message;
      throw new QueryError(code, `${index + 1} 件目（${op?.op ?? "?"}）: ${message}`, {
        index,
        ...(error.detail ?? {}),
      });
    }
  });

  return { command: { type: "batch", commands }, graph: current, results };
}

module.exports = { planOps, canonicalStatus, ORIGIN, OPS };
