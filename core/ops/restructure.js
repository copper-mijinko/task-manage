/**
 * 構造を組み替える CLI の操作（段階 21）: 名前を変える（rename）・統合する（merge）・
 * 分ける（split）・添付を移す（move-attachment）。
 *
 * どれも本文の `[[…]]` リンクの行き先を保つ。操作の前に指していたノードを、操作の後も
 * 指すように書き換える（統合では、元のノードへのリンクを行き先へ付け替える）。
 * 行き先の決め方は `core/query/links.js`（画面と同じ）。
 *
 * ファイル（画像・添付）のコピーは呼ぶ側（CLI の前処理）が行い、置いた場所を操作に入れて
 * 渡す（`op.staged`）。ここではグラフのコマンドを作るだけ。
 */
const { executeGraphCommand } = require("../workspace-graph-engine");
const { QueryError, namePath, childrenOf, descendantsOf } = require("../query");
const { resolveLinkTarget, linkTextFor, candidates, LINK } = require("../query/links");

const ORIGIN = "cli";
const STATUS_LABEL = {
  Open: "未着手",
  Pending: "保留",
  "In Progress": "進行中",
  Completed: "完了",
  Canceled: "キャンセル",
};

/** コマンドを当てていく（作ったコマンドと、当てたあとのグラフ）。 */
function runner(graph) {
  const state = { graph, step: [] };
  state.run = (command) => {
    state.graph = executeGraphCommand(state.graph, command, ORIGIN).graph;
    state.step.push(command);
  };
  return state;
}

/** 本文（リッチテキストは `null`）。読んでいない本文は `bodies` から。 */
function plainBody(graph, id, bodies) {
  const node = graph.nodes[id];
  if (!node || node.format === "quill") return null;
  if (node.bodyLoaded !== false) return typeof node.body === "string" ? node.body : "";
  if (bodies && Object.hasOwn(bodies, id)) return bodies[id];
  throw new QueryError("USAGE", `本文を読めていません: ${node.name ?? id}`);
}

/**
 * リンクの行き先を保つ。`before` で決まっていた行き先（`remap` で付け替え）を、`after` でも
 * 指すように、本文を書き換えるコマンドを返す。
 *
 * @param {any} before 操作の前のグラフ
 * @param {any} after 操作の後のグラフ
 * @param {Record<string, string> | undefined} bodies 読んでいない本文
 * @param {{ remap?: Map<string, string>, segments?: Map<string, { start: number, end: number, self: string | null }[]> }} [options]
 *   segments: その本文のどの範囲が、操作の前にどのノードの本文だったか（`self: null` は
 *   操作で足したリンクで、直さない）。無ければ全体がそのノードの本文
 * @returns {{ commands: any[], relinked: { id: string, count: number }[], unresolved: { id: string, text: string }[] }}
 */
function preserveLinks(before, after, bodies, { remap = new Map(), segments = new Map() } = {}) {
  const poolBefore = candidates(before);
  const poolAfter = candidates(after);
  const commands = [];
  const relinked = [];
  const unresolved = [];
  for (const node of Object.values(after.nodes)) {
    if (node.id === after.rootId || node.format === "quill") continue;
    const own = segments.get(node.id);
    // 前に無かったノードで、範囲の指定も無いもの（直すリンクが無い）。
    if (!own && !before.nodes[node.id]) continue;
    let body;
    try {
      body = plainBody(after, node.id, bodies);
    } catch {
      continue; // 読んでいない本文（リンクを含むかは呼ぶ側が bodies で渡す）
    }
    if (!body || !body.includes("[[")) continue;
    let count = 0;
    const next = body.replace(LINK, (raw, text, display, index) => {
      const self = own
        ? (own.find((part) => index >= part.start && index < part.end)?.self ?? null)
        : node.id;
      if (!self) return raw;
      const was = resolveLinkTarget(before, text, self, poolBefore);
      if (!was) return raw;
      const wanted = remap.get(was) ?? was;
      const target = after.nodes[wanted];
      if (!target || target.archived) return raw;
      if (resolveLinkTarget(after, text, node.id, poolAfter) === wanted) return raw;
      const fixed = linkTextFor(after, wanted, node.id);
      if (fixed === text || resolveLinkTarget(after, fixed, node.id, poolAfter) !== wanted) {
        unresolved.push({ id: node.id, text });
        return raw;
      }
      count += 1;
      return `[[${fixed}${display ?? ""}]]`;
    });
    if (count) {
      commands.push({ type: "update-node", nodeId: node.id, changes: { body: next } });
      relinked.push({ id: node.id, count });
    }
  }
  return { commands, relinked, unresolved };
}

/** 本文の書き換えを当て、結果に添える。 */
function relink(state, before, bodies, result, options) {
  const { commands, relinked, unresolved } = preserveLinks(before, state.graph, bodies, options);
  for (const command of commands) state.run(command);
  result.relinked = relinked;
  if (unresolved.length) result.unresolved = unresolved;
}

function rename(op, current, ref, bodies) {
  const id = ref(op.node, "ノード");
  const name = String(op.name ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) throw new QueryError("USAGE", "新しい名前を指定してください");
  if (id === current.rootId)
    throw new QueryError("CONFLICT", "ワークスペースのいちばん上は変えられません");
  const state = runner(current);
  state.run({ type: "update-node", nodeId: id, changes: { name } });
  const result = { op: "rename", id, from: current.nodes[id].name ?? "" };
  relink(state, current, bodies, result);
  return { step: state.step, result, graph: state.graph };
}

const day = (value) => (value ? String(value).slice(0, 10) : "");

/** 統合で行き先に移らなかった値の 1 行（無ければ空）。 */
function leftover(graph, source, target, { keepPlaces, missing }) {
  const parts = [];
  if (source.status && target.status && source.status !== target.status)
    parts.push(
      `状態 ${STATUS_LABEL[source.status] ?? source.status}（行き先は ${STATUS_LABEL[target.status] ?? target.status}）`
    );
  for (const [key, label] of [
    ["startDate", "開始"],
    ["dueDate", "期限"],
  ])
    if (source[key] && target[key] && source[key] !== target[key])
      parts.push(`${label} ${source[key]}`);
  if (source.today) parts.push(`今日に入れた日 ${source.today}`);
  if (!keepPlaces) {
    const places = (source.parents ?? [])
      // 行き先も置かれている所は、移らなかった値ではない。
      .filter(
        (parent) =>
          parent.id !== target.id &&
          graph.nodes[parent.id] &&
          !(target.parents ?? []).some((edge) => edge.id === parent.id)
      )
      .map((parent) =>
        parent.id === graph.rootId ? "（いちばん上）" : namePath(graph, parent.id).join(" / ")
      );
    if (places.length) parts.push(`置き場所 ${places.join("、")}`);
  }
  if (source.createdAt) parts.push(`作成 ${day(source.createdAt)}`);
  if (source.completedAt) parts.push(`完了 ${day(source.completedAt)}`);
  if (source.archived) parts.push("アーカイブ済み");
  if (missing?.length) parts.push(`見つからなかったファイル ${missing.join("、")}`);
  return parts.length ? `> 統合前: ${parts.join("・")}` : "";
}

/** 本文の画像・添付の参照を、行き先へコピーした名前に直す。 */
function rewritePaths(body, paths) {
  let text = body;
  for (const [from, to] of Object.entries(paths ?? {}))
    if (from !== to) text = text.split(from).join(to);
  return text;
}

const LOCAL_FILE = /\.\/(?:assets|attachments)\/[^\s)"'<>\]]+/g;

function merge(op, current, ref, bodies, newId) {
  const targetId = ref(op.into, "行き先（into）");
  const sourceIds = [
    ...new Set([].concat(op.nodes ?? []).map((value) => ref(value, "統合するノード"))),
  ];
  if (!sourceIds.length) throw new QueryError("USAGE", "統合するノードを指定してください");
  const target = current.nodes[targetId];
  if (targetId === current.rootId)
    throw new QueryError("CONFLICT", "ワークスペースのいちばん上には統合できません");
  if (target.format === "quill")
    throw new QueryError("USAGE", "行き先の本文がリッチテキストなので、CLI では統合できません");
  const protectedIds = new Set([current.rootId, current.inboxId, current.knowledgeId]);
  for (const id of sourceIds) {
    const node = current.nodes[id];
    const label = `「${node.name ?? id}」`;
    if (id === targetId) throw new QueryError("USAGE", `${label}は行き先と同じです`);
    if (protectedIds.has(id))
      throw new QueryError("CONFLICT", `${label}は統合できません（いちばん上・Inbox・ナレッジ）`);
    if (node.format === "quill")
      throw new QueryError("USAGE", `${label}の本文がリッチテキストなので、CLI では統合できません`);
    if (descendantsOf(current, id).has(targetId))
      throw new QueryError(
        "CONFLICT",
        `行き先が${label}の下にあります（下にあるものへは統合できません）`
      );
    const staged = op.staged?.[id];
    const body = plainBody(current, id, bodies) ?? "";
    const files = body.match(LOCAL_FILE) ?? [];
    if (!staged && (files.length || (node.attachments ?? []).length))
      throw new QueryError("USAGE", `${label}の画像・添付をコピーしていません（CLI から実行する）`);
  }

  const state = runner(current);
  const keepPlaces = Boolean(op.keepPlaces);
  const fields = { ...current.nodes[targetId] };
  let body = (plainBody(current, targetId, bodies) ?? "").replace(/\s+$/, "");
  /** @type {{ start: number, end: number, self: string | null }[]} */
  const segments = [{ start: 0, end: body.length, self: targetId }];
  const tags = [...(fields.tags ?? [])];
  const attachments = [...(fields.attachments ?? [])];
  const changes = {};
  const merged = [];

  for (const id of sourceIds) {
    const source = state.graph.nodes[id];
    const staged = op.staged?.[id] ?? {};
    // 値: 行き先に無いものだけ移す。重なって違うものは 1 行に残す。
    for (const key of ["status", "startDate", "dueDate"])
      if (source[key] && !fields[key]) fields[key] = changes[key] = source[key];
    for (const tag of source.tags ?? []) if (!tags.includes(tag)) tags.push(tag);
    for (const file of staged.attachments ?? [])
      attachments.push({
        id: newId(),
        name: file.name,
        relativePath: file.relativePath,
        size: file.size ?? 0,
        ...(file.modifiedAt ? { modifiedAt: file.modifiedAt } : {}),
      });
    const meta = leftover(state.graph, source, fields, {
      keepPlaces,
      missing: staged.missing,
    });
    const text = rewritePaths(plainBody(current, id, bodies) ?? "", staged.paths).trim();
    const heading = `## ${source.name || "（名前なし）"}`;
    const head = `${body ? `${body}\n\n` : ""}${heading}\n\n${meta ? `${meta}\n\n` : ""}`;
    segments.push({ start: body.length, end: head.length, self: null });
    segments.push({ start: head.length, end: head.length + text.length, self: id });
    body = `${head}${text}`.replace(/\s+$/, "");

    // 子は行き先の下へ（すでに行き先の子なら、元から外すだけ）。
    for (const { node: child } of childrenOf(state.graph, id, { archived: true })) {
      const underTarget = (child.parents ?? []).some((parent) => parent.id === targetId);
      state.run(
        underTarget
          ? { type: "detach", childId: child.id, parentId: id }
          : { type: "move", childId: child.id, fromParentId: id, toParentId: targetId }
      );
    }
    // 置き場所は、明示したときだけ行き先にも足す。
    if (keepPlaces)
      for (const parent of source.parents ?? []) {
        const placed = (state.graph.nodes[targetId].parents ?? []).some(
          (edge) => edge.id === parent.id
        );
        if (!placed && parent.id !== targetId)
          state.run({ type: "link", childId: targetId, parentId: parent.id });
      }
    // mergedInto: 統合の元を消す印（アプリは CLI からの削除をこれだけ受け取る）。
    state.run({ type: "delete-node", nodeId: id, mergedInto: targetId });
    merged.push({ id, name: source.name ?? "", ...(meta ? { leftover: meta.slice(2) } : {}) });
  }

  state.run({
    type: "update-node",
    nodeId: targetId,
    changes: { ...changes, tags, attachments, body: `${body}\n` },
  });
  const result = { op: "merge", id: targetId, merged };
  relink(state, current, bodies, result, {
    remap: new Map(sourceIds.map((id) => [id, targetId])),
    segments: new Map([[targetId, segments]]),
  });
  return { step: state.step, result, graph: state.graph };
}

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^\s*(```|~~~)/;

/** 本文の見出し（コードブロックの中は除く）。 */
function headingsOf(lines) {
  const found = [];
  let fence = null;
  lines.forEach((line, index) => {
    const mark = line.match(FENCE)?.[1];
    if (mark) fence = fence === mark ? null : (fence ?? mark);
    if (fence || mark) return;
    const match = line.match(HEADING);
    if (match) found.push({ index, level: match[1].length, text: match[2].trim() });
  });
  return found;
}

function split(op, current, ref, bodies, newId, helpers) {
  const id = ref(op.node, "ノード");
  const node = current.nodes[id];
  if (id === current.rootId)
    throw new QueryError("CONFLICT", "ワークスペースのいちばん上は分けられません");
  const body = plainBody(current, id, bodies);
  if (body === null)
    throw new QueryError("USAGE", "本文がリッチテキストなので、CLI では分けられません");
  const lines = body.split("\n");
  const headings = headingsOf(lines);
  if (!headings.length) throw new QueryError("USAGE", "本文に見出し（# …）がありません");
  const level =
    op.level === undefined ? Math.min(...headings.map((item) => item.level)) : Number(op.level);
  if (!Number.isInteger(level) || level < 1 || level > 6)
    throw new QueryError("USAGE", "level は 1〜6 です");
  const cuts = headings.filter((item) => item.level <= level);
  const sections = [];
  cuts.forEach((item, at) => {
    if (item.level !== level) return;
    const end = cuts[at + 1]?.index ?? lines.length;
    sections.push({
      ...item,
      end,
      body: lines
        .slice(item.index + 1, end)
        .join("\n")
        .trim(),
    });
  });
  if (!sections.length) throw new QueryError("USAGE", `本文に見出しのレベル ${level} がありません`);
  for (const section of sections)
    if (section.body.match(LOCAL_FILE))
      throw new QueryError(
        "USAGE",
        `「${section.text}」に画像・添付の参照があるので分けられません（先に本文から外すか、画面で移す）`
      );
  const as = op.as === undefined ? "children" : String(op.as);
  if (!["children", "siblings"].includes(as))
    throw new QueryError("USAGE", "as は children か siblings です");
  const parentId =
    as === "children"
      ? id
      : op.in !== undefined
        ? ref(op.in, "親")
        : helpers.onlyParent(current, id, "in（--in）");
  if (as === "siblings" && !(node.parents ?? []).some((parent) => parent.id === parentId))
    throw new QueryError("NOT_FOUND", "その親の下にはありません");

  // 名前は見出し。親の下で重なるなら「名前 (2)」。
  const taken = new Set(
    childrenOf(current, parentId, { archived: true }).map(({ node: child }) =>
      String(child.name ?? "").toLocaleLowerCase()
    )
  );
  const state = runner(current);
  const created = [];
  let previous = id;
  for (const section of sections) {
    const stem = section.text || "（名前なし）";
    let name = stem;
    for (let n = 2; taken.has(name.toLocaleLowerCase()); n += 1) name = `${stem} (${n})`;
    taken.add(name.toLocaleLowerCase());
    const childId = newId();
    state.run({
      type: "create-node",
      id: childId,
      parentId,
      node: {
        name,
        ...(section.body ? { body: `${section.body}\n` } : {}),
        ...(node.tags?.length ? { tags: [...node.tags] } : {}),
      },
    });
    if (as === "siblings")
      for (const command of helpers.reorderCommands(state.graph, parentId, childId, {
        kind: "after",
        siblingId: previous,
      }))
        state.run(command);
    previous = childId;
    created.push({ id: childId, name, section });
  }

  // 元の本文: 分けた部分を、新しいノードへのリンクの行にする。
  const out = [];
  /** @type {{ start: number, end: number, self: string | null }[]} */
  const segments = [];
  let length = 0;
  const push = (text, self) => {
    const piece = out.length ? `\n${text}` : text;
    segments.push({ start: length, end: length + piece.length, self });
    out.push(text);
    length += piece.length;
  };
  let line = 0;
  for (const item of created) {
    if (line < item.section.index) push(lines.slice(line, item.section.index).join("\n"), id);
    push(`- [[${linkTextFor(state.graph, item.id, id)}]]`, null);
    line = item.section.end;
  }
  if (line < lines.length) push(lines.slice(line).join("\n"), id);
  const nextBody = out.join("\n");
  state.run({ type: "update-node", nodeId: id, changes: { body: nextBody } });
  const result = {
    op: "split",
    id,
    level,
    as,
    created: created.map((item) => ({ id: item.id, name: item.name })),
  };
  const sectionSegments = new Map(
    created.map((item) => [item.id, [{ start: 0, end: Infinity, self: id }]])
  );
  sectionSegments.set(id, segments);
  relink(state, current, bodies, result, { segments: sectionSegments });
  return { step: state.step, result, graph: state.graph };
}

function moveAttachment(op, current, ref, newId) {
  const id = ref(op.node, "ノード");
  const toId = ref(op.to, "移動先（to）");
  if (id === toId) throw new QueryError("USAGE", "移動元と移動先が同じです");
  const staged = op.staged;
  if (!Array.isArray(staged) || !staged.length)
    throw new QueryError("USAGE", "移す添付をコピーしていません（CLI から実行する）");
  const moving = new Set(staged.map((file) => file.from));
  const source = current.nodes[id];
  const kept = (source.attachments ?? []).filter((item) => !moving.has(item.relativePath));
  const added = staged.map((file) => ({
    id: newId(),
    name: file.name,
    relativePath: file.relativePath,
    size: file.size ?? 0,
    ...(file.modifiedAt ? { modifiedAt: file.modifiedAt } : {}),
  }));
  const step = [
    { type: "update-node", nodeId: id, changes: { attachments: kept } },
    {
      type: "update-node",
      nodeId: toId,
      changes: { attachments: [...(current.nodes[toId].attachments ?? []), ...added] },
    },
  ];
  return {
    step,
    result: {
      op: "move-attachment",
      id,
      to: toId,
      files: staged.map((file) => ({ name: file.name, from: file.from, to: file.relativePath })),
    },
  };
}

module.exports = { rename, merge, split, moveAttachment, preserveLinks, headingsOf, LOCAL_FILE };
