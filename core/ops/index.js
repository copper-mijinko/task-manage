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
const { QueryError, resolveRef, namePath, childrenOf } = require("../query");
const { joinPath } = require("../query/names");
const { localDate } = require("../time");
const restructure = require("./restructure");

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
const OPS = [
  "add",
  "move",
  "link",
  "unlink",
  "order",
  "tag",
  "done",
  "set",
  "archive",
  "restore",
  "attach",
  "rename",
  "merge",
  "split",
  "move-attachment",
];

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
function fieldsOf(op, graph, nodeId, bodies) {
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
  // 「今日に入れる」: true で入れる（入れた日を記録）、false・none で外す。
  if (op.today !== undefined)
    fields.today = op.today === true || op.today === "true" ? localDate() : null;
  if (op.body !== undefined && op.bodyAppend !== undefined)
    throw new QueryError("USAGE", "body（置き換え）と bodyAppend（追記）は一緒に使えません");
  if (op.body !== undefined || op.bodyAppend !== undefined) {
    if (nodeId && graph.nodes[nodeId].format === "quill")
      throw new QueryError("USAGE", "リッチテキストの本文は CLI では変えられません");
    fields.body =
      op.body !== undefined
        ? String(op.body)
        : appendText(currentBody(graph, nodeId, bodies), String(op.bodyAppend));
  }
  return fields;
}

/**
 * いまの本文。読み込みで本文を読んでいないノードは、呼ぶ側が渡した `bodies` から。
 *
 * @param {Record<string, string> | undefined} bodies
 */
function currentBody(graph, nodeId, bodies) {
  if (!nodeId) return "";
  const node = graph.nodes[nodeId];
  if (node.bodyLoaded !== false) return typeof node.body === "string" ? node.body : "";
  if (!bodies || !Object.hasOwn(bodies, nodeId))
    throw new QueryError("USAGE", "本文を読めていないので追記できません");
  return bodies[nodeId];
}

/** 本文の末尾に段落として足す。 */
function appendText(body, text) {
  const base = body.replace(/\s+$/, "");
  return base ? `${base}\n\n${text}` : text;
}

/** 本文に書く画像の参照（画面で画像を貼ったときと同じ形）。 */
function imageMarkdown(file) {
  const alt = String(file.name ?? "")
    .replace(/\.[^.]+$/, "")
    .trim();
  return `![${alt}](${file.relativePath})`;
}

/** 新しいノードには、値の無い欄を書かない。 */
const withoutEmpty = (fields) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));

/**
 * 並び順の指定（`before`・`after`・`first`・`last`）。指定が無ければ `null`（末尾に付く）。
 *
 * @returns {{ kind: "first" | "last" } | { kind: "before" | "after", siblingId: string } | null}
 */
function positionOf(op, ref) {
  /** @type {("before" | "after" | "first" | "last")[]} */
  const kinds = ["before", "after", "first", "last"];
  const given = kinds.filter((key) => op[key] !== undefined && op[key] !== false);
  if (given.length > 1)
    throw new QueryError(
      "USAGE",
      "並び順は before・after・first・last のどれか 1 つで指定してください"
    );
  if (!given.length) return null;
  const kind = given[0];
  if (kind === "first" || kind === "last") return { kind };
  return { kind, siblingId: ref(op[kind], kind === "before" ? "前に置く兄弟" : "後に置く兄弟") };
}

/** 親が 1 つならその親。複数なら指定が要る（候補を返す）。 */
function onlyParent(current, id, label) {
  const parents = (current.nodes[id].parents ?? []).map((parent) => parent.id);
  if (parents.length === 1) return parents[0];
  throw new QueryError("AMBIGUOUS", `親が複数あります。${label}で親を指定してください`, {
    candidates: parents.map((parentId) => ({
      id: parentId,
      path: joinPath(namePath(current, parentId)),
    })),
  });
}

/**
 * 親の下の並び順を決め直すコマンド（画面の「上へ・下へ」・ドラッグと同じく、兄弟の
 * order を 0 から振り直す）。アーカイブ済みの辺は動かさない（動かすと復元されるため）。
 */
function reorderCommands(current, parentId, childId, position) {
  const siblings = childrenOf(current, parentId, { archived: true })
    .filter(({ node, link }) => !link.archived && node.id !== childId)
    .map(({ node }) => node.id);
  let index = siblings.length;
  if (position.kind === "first") index = 0;
  else if (position.kind === "index") index = Math.min(position.index, siblings.length);
  else if (position.kind === "before" || position.kind === "after") {
    const at = siblings.indexOf(position.siblingId);
    if (at === -1)
      throw new QueryError(
        "NOT_FOUND",
        `「${current.nodes[position.siblingId]?.name ?? position.siblingId}」は「${current.nodes[parentId]?.name ?? parentId}」の下にありません`
      );
    index = position.kind === "before" ? at : at + 1;
  }
  siblings.splice(index, 0, childId);
  return siblings
    .map((id, order) => ({ id, order }))
    .filter(
      ({ id, order }) =>
        current.nodes[id].parents.find((parent) => parent.id === parentId)?.order !== order
    )
    .map(({ id, order }) => ({
      type: "move",
      childId: id,
      fromParentId: parentId,
      toParentId: parentId,
      order,
    }));
}

/** 1 つの操作を、グラフのコマンドにする。 */
function commandsOf(op, current, ref, aliases, newId, bodies) {
  /** @type {any[]} */
  const step = [];
  /** @type {Record<string, any>} */
  const result = { op: op.op };
  /** @type {{ parentId: string, position: any } | null} 並び順を決め直す親と位置 */
  let place = null;
  switch (op.op) {
    case "add": {
      const parentId =
        op.to === undefined ? current.inboxId || current.rootId : ref(op.to, "置き場所");
      const id = newId();
      const node = withoutEmpty(fieldsOf({ ...op, name: op.name ?? "" }, current));
      step.push({ type: "create-node", id, parentId, node });
      if (op.as) aliases.set(String(op.as).replace(/^\$/, ""), id);
      Object.assign(result, { id, parent: parentId });
      place = { parentId, position: positionOf(op, ref) };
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
              path: joinPath(namePath(current, parentId)),
            })),
          }
        );
      step.push({ type: "move", childId: id, fromParentId, toParentId });
      Object.assign(result, { id, from: fromParentId, to: toParentId });
      place = { parentId: toParentId, position: positionOf(op, ref) };
      break;
    }
    case "link": {
      const id = ref(op.node, "ノード");
      const parentId = ref(op.to, "親");
      step.push({ type: "link", childId: id, parentId });
      Object.assign(result, { id, to: parentId });
      place = { parentId, position: positionOf(op, ref) };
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
    case "order": {
      const id = ref(op.node, "ノード");
      const parentId =
        op.in !== undefined ? ref(op.in, "親") : onlyParent(current, id, "in（--in）");
      const link = (current.nodes[id].parents ?? []).find((parent) => parent.id === parentId);
      if (!link) throw new QueryError("NOT_FOUND", "その親の下にはありません");
      if (link.archived)
        throw new QueryError("CONFLICT", "その親の下ではアーカイブされています（先に restore）");
      const position = positionOf(op, ref);
      if (!position)
        throw new QueryError("USAGE", "並び順を指定してください（before・after・first・last）");
      Object.assign(result, { id, in: parentId });
      place = { parentId, position };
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
      const changes = fieldsOf(op, current, id, bodies);
      if (!Object.keys(changes).length)
        throw new QueryError(
          "USAGE",
          "変える項目がありません（name・status・start・due・tags・today・body・bodyAppend）"
        );
      step.push({ type: "update-node", nodeId: id, changes });
      // 指定に使う名前で返す（startDate → start など）。
      const names = { startDate: "start", dueDate: "due" };
      Object.assign(result, { id, changes: Object.keys(changes).map((key) => names[key] ?? key) });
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
    case "restore": {
      const id = ref(op.node, "ノード");
      const node = current.nodes[id];
      if (op.from !== undefined) {
        // その親の下でだけアーカイブしたものを戻す。
        const parentId = ref(op.from, "親");
        const link = (node.parents ?? []).find((parent) => parent.id === parentId);
        if (!link) throw new QueryError("NOT_FOUND", "その親の下にはありません");
        if (!link.archived)
          throw new QueryError("CONFLICT", "その親の下ではアーカイブされていません");
        step.push({ type: "archive-edge", childId: id, parentId, archived: false });
        Object.assign(result, { id, from: parentId });
        // アーカイブしていたあいだに兄弟の順番が振り直されていると、同じ order が重なる。
        // アーカイブ前の前後関係の位置に戻して、振り直す。
        const index = childrenOf(current, parentId, { archived: true }).filter(
          ({ node: sibling, link: edge }) =>
            sibling.id !== id && !edge.archived && (edge.order ?? 0) <= (link.order ?? 0)
        ).length;
        place = { parentId, position: { kind: "index", index } };
      } else {
        if (!node.archived) {
          const archivedEdges = (node.parents ?? []).filter((parent) => parent.archived);
          throw new QueryError(
            archivedEdges.length ? "AMBIGUOUS" : "CONFLICT",
            archivedEdges.length
              ? "ノードはアーカイブされていません。親の下だけのアーカイブは from（--from）で戻します"
              : "アーカイブされていません",
            archivedEdges.length
              ? {
                  candidates: archivedEdges.map((parent) => ({
                    id: parent.id,
                    path: joinPath(namePath(current, parent.id)),
                  })),
                }
              : {}
          );
        }
        step.push({
          type: "update-node",
          nodeId: id,
          changes: { archived: false, archivedAt: null },
        });
        Object.assign(result, { id });
      }
      break;
    }
    case "attach": {
      // ファイルは呼ぶ側（CLI）がノードのフォルダーへ置いてから渡す（files の relativePath）。
      // ここでは、添付の一覧か本文に、その参照を足すだけ。
      const id = ref(op.node, "ノード");
      const files = Array.isArray(op.files) ? op.files : [];
      if (!files.length || files.some((file) => typeof file?.relativePath !== "string"))
        throw new QueryError("USAGE", "添付するファイルがありません");
      if (op.image) {
        const markdown = files.map(imageMarkdown);
        Object.assign(result, { id, markdown });
        if (op.append) {
          if (current.nodes[id].format === "quill")
            throw new QueryError("USAGE", "リッチテキストの本文には CLI で画像を足せません");
          const body = appendText(currentBody(current, id, bodies), markdown.join("\n\n"));
          step.push({ type: "update-node", nodeId: id, changes: { body } });
        }
      } else {
        const attachments = [
          ...(current.nodes[id].attachments ?? []),
          ...files.map((file) => ({
            id: newId(),
            name: file.name,
            relativePath: file.relativePath,
            size: file.size ?? 0,
          })),
        ];
        step.push({ type: "update-node", nodeId: id, changes: { attachments } });
        Object.assign(result, { id });
      }
      result.files = files.map((file) => file.relativePath);
      break;
    }
    case "rename":
      return restructure.rename(op, current, ref, bodies);
    case "merge":
      return restructure.merge(op, current, ref, bodies, newId);
    case "split":
      return restructure.split(op, current, ref, bodies, newId, { onlyParent, reorderCommands });
    case "move-attachment":
      return restructure.moveAttachment(op, current, ref, newId);
    default:
      throw new QueryError("USAGE", `知らない操作です: ${op.op}（${OPS.join("・")}）`);
  }
  return { step, result, place };
}

/**
 * 操作の列を、グラフのコマンドにする。
 *
 * @param {any} graph 今のグラフ
 * @param {any[]} ops 操作の列（`docs/cli.md` の「書く」）
 * @param {{ newId?: () => string, bodies?: Record<string, string> }} [options] `bodies` は
 *   本文を読んでいないノードのいまの本文（追記するとき）
 * @returns {{ command: any, graph: any, results: any[] }} `command` はまとめた 1 回のコマンド、
 *   `graph` は当てたあとのグラフ（書いてはいない）、`results` は操作ごとの結果
 */
function planOps(graph, ops, { newId = () => crypto.randomUUID(), bodies } = {}) {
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
        // { path: [名前…] } で指したもの（名前の中の / を気にしなくてよい）。
        if (typeof value === "object") return resolveRef(current, value);
        const text = String(value);
        if (text.startsWith("$")) {
          const id = aliases.get(text.slice(1));
          if (!id) throw new QueryError("NOT_FOUND", `別名 ${text} はまだありません`);
          return id;
        }
        return resolveRef(current, text);
      };
      const planned = commandsOf(op, current, ref, aliases, newId, bodies);
      const { step, result, place } = planned;
      // 組み替えの操作は、当てたあとのグラフも返す（同じコマンドを当て直さない）。
      if (planned.graph) current = planned.graph;
      else
        for (const command of step) current = executeGraphCommand(current, command, ORIGIN).graph;
      commands.push(...step);
      if (place?.position) {
        const reorder = reorderCommands(current, place.parentId, result.id, place.position);
        for (const command of reorder)
          current = executeGraphCommand(current, command, ORIGIN).graph;
        commands.push(...reorder);
      }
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
