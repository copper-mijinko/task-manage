/**
 * 計画（`tm plan`）の形を読み、欠落を検査する。グラフとファイルには触れない（純粋）。
 *
 * 計画を書かずに当ててみた前後（`before`・`after`）を比べて、次を確かめる。
 *
 * - 前提: 計画が触れるノードが、計画を作った時点（`base`）のあとに変わっていない
 * - 対応表: 情報が減るノード（元）が、`map`（どこへ行ったか）か `drop`（ノードごと捨てる）に載っている
 * - 硬い事実: 元にあった URL・数値・日付・コード・タグ・添付・リンク・置き場所が、後の元か
 *   `map` の行き先にあるか、`drop` に書いてある
 * - 逐語: 元の本文の行が、後の元か行き先にそのまま残っている。残っていない（書き換えた）元は、
 *   別の AI の意味の確認（`review`）が要る。確認の答えの引用を照合し、答えが挙げた問題が
 *   `drop` に無ければ断る
 *
 * 結果には、人へ説明するための材料（捨てるもの → 食い違い → 書き換えた本文 → 逐語で運んだもの）と、
 * AI が次にすること（`next`）を入れる。
 */
const { resolveRef } = require("../query");
const { linksIn, resolveLinkTarget, candidates } = require("../query/links");
const { factsOf, factIndex, dropKeys, linesOf, squash } = require("./facts");
const { packOf, digestOf, checkAnswer } = require("./review");

class PlanError extends Error {
  /** @param {string} code @param {string} message @param {Record<string, any>} [detail] */
  constructor(code, message, detail = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const isText = (value) => typeof value === "string" && value.trim() !== "";

/**
 * 計画の形を確かめ、操作を 1 列にする。
 *
 * @param {any} data 計画ファイルの JSON
 * @returns {{ plan: any, ops: any[], owners: { group: number, op: number }[] }}
 */
function readPlan(data) {
  const fail = (message) => {
    throw new PlanError("USAGE", `計画の形が違います: ${message}`);
  };
  if (!data || typeof data !== "object" || Array.isArray(data))
    fail(
      "計画は { version, base, reason, groups } のオブジェクトです（tm plan init で雛形を作る）"
    );
  if (data.version !== undefined && data.version !== 1) fail("version は 1 です");
  if (!isText(data.base)) fail("base がありません（tm plan init で入れる）");
  if (!isText(data.reason)) fail("reason（この整理を一言で）を書いてください");
  if (!Array.isArray(data.groups) || data.groups.length === 0)
    fail("groups（意図ごとのまとまり）を 1 つ以上書いてください");
  const ops = [];
  const owners = [];
  data.groups.forEach((group, g) => {
    const at = `groups[${g}]`;
    if (!group || typeof group !== "object") fail(`${at} はオブジェクトです`);
    if (!isText(group.intent)) fail(`${at}.intent（このまとまりで何をしたいか）を書いてください`);
    if (!Array.isArray(group.ops)) fail(`${at}.ops は操作の配列です（tm apply と同じ形）`);
    if (group.map !== undefined && !Array.isArray(group.map)) fail(`${at}.map は配列です`);
    if (group.drop !== undefined && !Array.isArray(group.drop)) fail(`${at}.drop は配列です`);
    for (const [i, entry] of (group.map ?? []).entries()) {
      if (!entry || entry.from === undefined) fail(`${at}.map[${i}] に from がありません`);
      const to = Array.isArray(entry.to) ? entry.to : entry.to === undefined ? [] : [entry.to];
      if (to.length === 0) fail(`${at}.map[${i}] に to（行き先のノード）がありません`);
    }
    for (const [i, entry] of (group.drop ?? []).entries()) {
      if (!entry || entry.from === undefined) fail(`${at}.drop[${i}] に from がありません`);
      const kinds = ["fact", "point", "all"].filter((key) =>
        key === "all" ? entry.all === true : isText(entry[key])
      );
      if (kinds.length !== 1)
        fail(
          `${at}.drop[${i}] には fact（事実 1 つ）・point（確認で挙がった要点）・all: true のどれか 1 つ`
        );
      if (!isText(entry.why)) fail(`${at}.drop[${i}] に why（なぜ捨ててよいか）を書いてください`);
    }
    group.ops.forEach((op, i) => {
      ops.push(op);
      owners.push({ group: g, op: i });
    });
  });
  if (ops.length === 0) fail("操作が 1 つもありません");
  return { plan: data, ops, owners };
}

/** 計画の操作の何件目か（人が読む形）。 */
function placeOf(owners, index) {
  const owner = owners[index];
  return owner ? `まとまり ${owner.group + 1} の ${owner.op + 1} 件目` : `${index + 1} 件目`;
}

const NODE_FIELDS = [
  "name",
  "status",
  "startDate",
  "dueDate",
  "today",
  "archived",
  "format",
  "tags",
  "parents",
  "attachments",
];

/** 添付の名前（統合で付く `-2` を外す）。 */
const attachmentKey = (name) =>
  String(name ?? "")
    .normalize("NFKC")
    .replace(/-\d+(?=\.[^.]+$|$)/, "");

/**
 * @param {{
 *   data: any, file?: string,
 *   before: any, after: any,
 *   bodyBefore: (id: string) => string | null, bodyAfter: (id: string) => string | null,
 *   results: any[], ops: any[], owners: { group: number, op: number }[],
 *   changedSinceBase: Map<string, { fields: string[] }>,
 * }} input
 */
function checkPlan(input) {
  const { data: plan, before, after, bodyBefore, bodyAfter, results, ops, owners } = input;
  const file = input.file ?? "plan.json";
  /** @type {any[]} */
  const problems = [];
  /** @type {any[]} */
  const warnings = [];
  const nameIn = (graph, id) => graph.nodes[id]?.name ?? id;
  const nameOf = (id) => before.nodes[id]?.name ?? after.nodes[id]?.name ?? id;
  const intentOf = (g) => (g === null || g === undefined ? null : (plan.groups[g]?.intent ?? null));

  // 別名（$名前）→ 計画が足したノード。
  const aliases = new Map();
  ops.forEach((op, index) => {
    if (op && typeof op.as === "string" && results[index]?.id)
      aliases.set(op.as, results[index].id);
  });
  const refIn = (graph, value) => {
    if (typeof value === "string" && value.startsWith("$")) {
      const id = aliases.get(value.slice(1));
      if (!id) throw new PlanError("NOT_FOUND", `別名 ${value} は計画の操作にありません`);
      return id;
    }
    return resolveRef(graph, value);
  };

  // 対応表と、捨てるもの。
  /** @type {Map<string, { to: Set<string>, groups: Set<number>, auto?: boolean }>} */
  const maps = new Map();
  /** @type {Map<string, any[]>} */
  const drops = new Map();
  plan.groups.forEach((group, g) => {
    for (const entry of group.map ?? []) {
      let from;
      try {
        from = refIn(before, entry.from);
      } catch (error) {
        // 計画が足したノードは元にならない（対応表は要らない）。
        if (
          typeof entry.from === "string" &&
          entry.from.startsWith("$") &&
          aliases.has(entry.from.slice(1))
        ) {
          warnings.push({
            code: "MAP_NEW",
            group: g,
            message: `map の from ${entry.from} は計画で足すノードです（元にならないので要りません）`,
          });
          continue;
        }
        problems.push({
          code: "MAP_REF",
          group: g,
          message: `まとまり ${g + 1} の map の from ${JSON.stringify(entry.from)}: ${error.message}`,
          fix: "from は計画の前からあるノード（id か経路）で書く",
        });
        continue;
      }
      const slot = maps.get(from) ?? { to: new Set(), groups: new Set() };
      slot.groups.add(g);
      for (const value of Array.isArray(entry.to) ? entry.to : [entry.to]) {
        try {
          slot.to.add(refIn(after, value));
        } catch (error) {
          problems.push({
            code: "MAP_REF",
            group: g,
            from,
            name: nameOf(from),
            message: `まとまり ${g + 1} の map の to ${JSON.stringify(value)}: ${error.message}`,
            fix: "to は計画を当てた後にあるノード（id・経路・計画で足したノードの $別名・分割でできた名前）で書く。統合で消える元は行き先にならない",
          });
        }
      }
      maps.set(from, slot);
    }
    for (const entry of group.drop ?? []) {
      let from;
      try {
        from = refIn(before, entry.from);
      } catch (error) {
        problems.push({
          code: "MAP_REF",
          group: g,
          message: `まとまり ${g + 1} の drop の from ${JSON.stringify(entry.from)}: ${error.message}`,
          fix: "from は計画の前からあるノードで書く",
        });
        continue;
      }
      const list = drops.get(from) ?? [];
      list.push({ ...entry, from, group: g });
      drops.set(from, list);
    }
  });

  // 統合・分割・添付の移動は、行き先が操作で決まる。対応表に自動で入れる（書かなくてよい）。
  results.forEach((result, index) => {
    const g = owners[index]?.group ?? null;
    const add = (from, targets) => {
      const slot = maps.get(from) ?? { to: new Set(), groups: new Set(), auto: true };
      if (g !== null) slot.groups.add(g);
      for (const target of targets) if (target) slot.to.add(target);
      maps.set(from, slot);
    };
    if (result?.op === "merge") for (const item of result.merged ?? []) add(item.id, [result.id]);
    if (result?.op === "split")
      add(
        result.id,
        (result.created ?? []).map((item) => item.id)
      );
    if (result?.op === "move-attachment") add(result.id, [result.to]);
  });

  // 変わったノード（前後でどこかが違う）。元はこの中にしかない。
  const bodyCache = { before: new Map(), after: new Map() };
  const bodyAt = (side, id) => {
    const cache = bodyCache[side];
    if (!cache.has(id)) cache.set(id, (side === "before" ? bodyBefore : bodyAfter)(id));
    return cache.get(id);
  };
  const fieldsKey = (node) => JSON.stringify(NODE_FIELDS.map((key) => node[key] ?? null));
  const changed = new Set();
  for (const id of new Set([...Object.keys(before.nodes), ...Object.keys(after.nodes)])) {
    const a = before.nodes[id];
    const b = after.nodes[id];
    if (!a || !b) {
      changed.add(id);
      continue;
    }
    if (fieldsKey(a) !== fieldsKey(b)) changed.add(id);
    else if (a.format !== "quill" && (b.bodyLoaded !== false || a.bodyLoaded !== false)) {
      if (bodyAt("before", id) !== bodyAt("after", id)) changed.add(id);
    }
  }
  const added = [...changed].filter((id) => !before.nodes[id]);
  const removed = [...changed].filter((id) => !after.nodes[id]);

  // ノードの一面（本文・事実・リンク）。
  const pools = { before: candidates(before), after: candidates(after) };
  const sideCache = { before: new Map(), after: new Map() };
  const sideOf = (side, id) => {
    const cache = sideCache[side];
    if (cache.has(id)) return cache.get(id);
    const graph = side === "before" ? before : after;
    const node = graph.nodes[id];
    let value = null;
    if (node) {
      const body = bodyAt(side, id);
      const text = body ?? "";
      const links = new Set();
      for (const link of linksIn(text)) {
        const target = resolveLinkTarget(graph, link.text, id, pools[side]);
        if (target) links.add(target);
      }
      value = {
        id,
        node,
        body,
        text,
        lines: body === null ? [] : linesOf(text),
        links,
        tags: new Set(node.tags ?? []),
        attachments: new Map(
          (node.attachments ?? []).map((item) => [attachmentKey(item.name), item.name])
        ),
        parents: new Set((node.parents ?? []).map((parent) => parent.id)),
      };
    }
    cache.set(id, value);
    return value;
  };

  const groupOfOp = new Map();
  results.forEach((result, index) => {
    if (result?.id && !groupOfOp.has(result.id)) groupOfOp.set(result.id, owners[index]?.group);
  });

  /** 元ごとの結果。 */
  const sources = [];
  /** 意味の確認が要る元。 */
  const reviewItems = [];
  for (const id of changed) {
    const was = sideOf("before", id);
    if (!was) continue; // 計画で足したノード
    const now = sideOf("after", id);
    const deleted = !now;
    const nowLines = new Set(now?.lines ?? []);
    const lostLines = was.lines.filter((line) => !nowLines.has(line));
    const selfIndex = factIndex(now ? [now.text, now.node.name] : []);
    /** @type {{ kind: string, value: string, shown: string, field?: string }[]} */
    const lostFacts = [];
    for (const fact of was.body === null ? [] : factsOf(was.text))
      if (!selfIndex.has(fact)) lostFacts.push(fact);
    for (const tag of was.tags)
      if (!now?.tags.has(tag)) lostFacts.push({ kind: "tag", value: tag, shown: tag });
    for (const [key, shown] of was.attachments)
      if (!now?.attachments.has(key)) lostFacts.push({ kind: "attachment", value: key, shown });
    for (const target of was.links)
      if (!now?.links.has(target))
        lostFacts.push({ kind: "link", value: target, shown: `[[${nameIn(before, target)}]]` });
    if (deleted) {
      for (const [field, label] of [
        ["startDate", "開始"],
        ["dueDate", "期限"],
      ])
        if (was.node[field])
          lostFacts.push({
            kind: "date",
            value: String(was.node[field]).slice(0, 10),
            shown: `${label} ${was.node[field]}`,
            field,
          });
      for (const parent of was.parents)
        lostFacts.push({ kind: "place", value: parent, shown: nameIn(before, parent) });
    }
    if (!deleted && lostLines.length === 0 && lostFacts.length === 0) continue;

    const mapped = maps.get(id);
    const dropped = drops.get(id) ?? [];
    const dropAll = dropped.find((entry) => entry.all === true);
    const group = [...(mapped?.groups ?? [])][0] ?? dropped[0]?.group ?? groupOfOp.get(id) ?? null;
    const to = [...(mapped?.to ?? [])].filter((target) => target !== id);
    const entry = {
      id,
      name: was.node.name ?? id,
      group,
      deleted,
      to: to.map((target) => ({ id: target, name: nameIn(after, target) })),
      dropAll: Boolean(dropAll),
      rewritten: false,
      lost: [],
    };
    sources.push(entry);
    if (dropAll) continue;
    // 消えるノードは、行き先が要る（統合は自動で入る）。消えないノードは、書かなければ
    // 行き先は自分だけ（ほかのノードへ移した情報は map に書く）。
    if (!mapped && deleted) {
      problems.push({
        code: "UNMAPPED",
        group,
        from: id,
        name: entry.name,
        message: `「${entry.name}」は消えますが、対応表（map）にありません`,
        fix: `map に {"from":"${id}","to":[行き先…]} を足す。ノードごと捨てるなら drop に {"from":"${id}","all":true,"why":"…"}`,
      });
    }
    const dests = to.map((target) => sideOf("after", target)).filter(Boolean);
    const sides = [...(now ? [now] : []), ...dests];
    const index = factIndex(sides.flatMap((side) => [side.text, side.node.name]));
    const available = new Set(sides.flatMap((side) => [...side.lines, squash(side.node.name)]));
    const carried = lostLines.filter((line) => !available.has(line));
    const links = new Set(sides.flatMap((side) => [...side.links]));
    const tags = new Set(sides.flatMap((side) => [...side.tags]));
    const files = new Set(sides.flatMap((side) => [...side.attachments.keys()]));
    const keys = new Set(
      dropped.filter((item) => isText(item.fact)).flatMap((item) => [...dropKeys(item.fact)])
    );
    const isDropped = (fact) =>
      keys.has(`${fact.kind}\u0000${fact.value}`) ||
      keys.has(`raw\u0000${squash(fact.shown)}`) ||
      keys.has(`raw\u0000${squash(fact.value)}`) ||
      (fact.kind === "date" && keys.has(`day\u0000${fact.value.slice(5)}`));
    const present = (fact) => {
      switch (fact.kind) {
        case "tag":
          return tags.has(fact.value);
        case "attachment":
          return files.has(fact.value);
        case "link": {
          if (links.has(fact.value)) return true;
          // 行き先が統合などで消えるなら、その行き先の行き先へのリンクでよい。
          if (!after.nodes[fact.value])
            return [...(maps.get(fact.value)?.to ?? [])].some((target) => links.has(target));
          return false;
        }
        case "place":
          return (
            !after.nodes[fact.value] ||
            dests.some((side) => side.parents.has(fact.value)) ||
            sides.some((side) => side.text.includes(nameIn(before, fact.value)))
          );
        case "date":
          if (
            fact.field &&
            dests.some((side) => String(side.node[fact.field] ?? "").slice(0, 10) === fact.value)
          )
            return true;
          return index.has(fact);
        default:
          return index.has(fact);
      }
    };
    for (const fact of lostFacts) {
      if (present(fact) || isDropped(fact)) continue;
      entry.lost.push({ kind: fact.kind, shown: fact.shown });
      problems.push({
        code: "LOST",
        group,
        from: id,
        name: entry.name,
        kind: fact.kind,
        value: fact.shown,
        message: `「${entry.name}」の ${KIND_LABEL[fact.kind] ?? fact.kind}「${fact.shown}」が、${to.length ? "行き先" : "後の本文"}にも drop にもありません`,
        fix: `行き先に残すか（ほかのノードへ移したなら map に {"from":"${id}","to":[そのノード]}）、捨てるなら drop に {"from":"${id}","fact":${JSON.stringify(fact.shown)},"why":"…"}`,
      });
    }
    if (carried.length > 0) {
      entry.rewritten = true;
      entry.lostLines = carried;
      reviewItems.push({
        from: id,
        name: entry.name,
        before: was.text,
        after: sides.map((side) => ({
          id: side.id,
          name: side.node.name ?? side.id,
          body: side.text,
        })),
      });
    }
  }

  // 前提: 計画が触れるノードが、base のあとに変わっていない。
  const touched = new Set([...changed, ...[...maps.values()].flatMap((slot) => [...slot.to])]);
  for (const id of touched) {
    const change = input.changedSinceBase.get(id);
    if (!change) continue;
    problems.push({
      code: "STALE",
      from: id,
      name: nameOf(id),
      message: `「${nameOf(id)}」は計画を作ったあと（base ${String(plan.base).slice(0, 7)}）に変わっています${change.fields?.length ? `（${change.fields.join("・")}）` : ""}`,
      fix: `tm git diff ${String(plan.base).slice(0, 7)} -- ${id} で何が変わったかを読み、計画を直してから tm plan init ${file}（base をいまにする）`,
    });
  }

  // 対応表の誤り（警告）。
  for (const [from, slot] of maps) {
    if (slot.auto) continue;
    if (!sources.some((entry) => entry.id === from))
      warnings.push({
        code: "MAP_UNUSED",
        from,
        name: nameOf(from),
        message: `「${nameOf(from)}」は計画で情報が減らないので、対応表は要りません`,
      });
    for (const target of slot.to)
      if (target !== from && !changed.has(target))
        warnings.push({
          code: "MAP_UNTOUCHED",
          from,
          name: nameOf(from),
          message: `「${nameOf(from)}」の行き先「${nameIn(after, target)}」を計画は変えていません（そこに情報は入っていません）`,
        });
  }

  // 意味の確認。
  const review = {
    required: reviewItems.map((item) => ({ id: item.from, name: item.name })),
    status: "none",
  };
  /** @type {any[]} */
  let issues = [];
  if (reviewItems.length > 0) {
    const digest = digestOf(reviewItems);
    const answer = plan.review;
    if (!answer) {
      review.status = "needed";
      problems.push({
        code: "NEEDS_REVIEW",
        message: `本文を書き換えた元が ${reviewItems.length} 件あります（${reviewItems.map((item) => `「${item.name}」`).join("・")}）。意味が保たれているかの確認が要ります`,
        fix: `別の会話（できれば別のモデル）に tm plan review ${file} --prompt の出力をそのまま渡し、返った JSON を answer.json に保存して tm plan review ${file} --answer answer.json`,
      });
    } else if (answer.digest !== digest) {
      review.status = "stale";
      problems.push({
        code: "REVIEW_STALE",
        message: "確認のあとに、書き換えた本文か行き先が変わりました。確認をやり直します",
        fix: `tm plan review ${file} --prompt からやり直す`,
      });
    } else {
      const checked = checkAnswer(answer, reviewItems);
      for (const error of checked.errors)
        problems.push({
          ...error,
          name: error.from ? nameOf(error.from) : undefined,
          fix: "確認した AI に、この誤りを伝えて答え直してもらう（quote は後の本文からそのまま写す）。答えを直したら tm plan review --answer で入れ直す",
        });
      issues = checked.issues.map((issue) => {
        const accepted = (drops.get(issue.from) ?? []).find(
          (item) => isText(item.point) && squash(item.point) === squash(issue.text)
        );
        return {
          ...issue,
          name: nameOf(issue.from),
          ...(accepted ? { dropped: accepted.why } : {}),
        };
      });
      for (const issue of issues.filter((item) => !item.dropped))
        problems.push({
          code: "SEMANTIC",
          from: issue.from,
          name: issue.name,
          kind: issue.type,
          value: issue.text,
          message: `「${issue.name}」: ${ISSUE_LABEL[issue.type]}「${issue.text}」${issue.note ? `（${issue.note}）` : ""}`,
          fix: `本文を直して意味を残す（そのあと確認をやり直す）か、捨ててよいなら drop に {"from":"${issue.from}","point":${JSON.stringify(issue.text)},"why":"…"}`,
        });
      review.status = checked.errors.length ? "invalid" : "ok";
      review.by = answer.by ?? null;
      review.points = checked.points;
    }
  }

  // 人へ説明する材料（読む順）。
  const excerpt = (text, max = 300) => {
    const value = String(text ?? "").trim();
    return value.length > max ? `${value.slice(0, max)}…` : value;
  };
  const explain = {
    drops: [...drops.values()].flat().map((item) => ({
      group: item.group,
      intent: intentOf(item.group),
      from: item.from,
      name: nameOf(item.from),
      ...(item.all
        ? { all: true }
        : isText(item.fact)
          ? { fact: item.fact }
          : { point: item.point }),
      why: item.why,
    })),
    /** 意味の確認で挙がったこと（すべて。捨てると書いたものは why 付き）。 */
    issues: issues.map(({ from, name, type, text, note, dropped }) => ({
      from,
      name,
      type,
      text,
      ...(note ? { note } : {}),
      ...(dropped ? { why: dropped } : {}),
    })),
    conflicts: issues
      .filter((issue) => issue.type === "conflict")
      .map(({ from, name, text, note, dropped }) => ({
        from,
        name,
        text,
        ...(note ? { note } : {}),
        ...(dropped ? { why: dropped } : {}),
      })),
    rewritten: sources
      .filter((entry) => entry.rewritten)
      .map((entry) => ({
        group: entry.group,
        intent: intentOf(entry.group),
        from: entry.id,
        name: entry.name,
        removedLines: entry.lostLines.slice(0, 8),
        before: excerpt(sideOf("before", entry.id)?.text),
        after: [entry.id, ...entry.to.map((item) => item.id)]
          .map((id) => sideOf("after", id))
          .filter(Boolean)
          .map((side) => ({ id: side.id, name: side.node.name, body: excerpt(side.text) })),
      })),
    carried: sources
      .filter((entry) => !entry.rewritten && !entry.dropAll)
      .map((entry) => ({
        from: entry.id,
        name: entry.name,
        deleted: entry.deleted,
        to: entry.to.map((item) => item.name),
      })),
  };

  const groups = plan.groups.map((group, g) => {
    const ids = new Set();
    results.forEach((result, index) => {
      if (owners[index]?.group === g && result?.id) ids.add(result.id);
    });
    return {
      intent: group.intent,
      ops: group.ops.length,
      nodes: [...ids].map((id) => ({ id, name: nameIn(after.nodes[id] ? after : before, id) })),
      sources: sources.filter((entry) => entry.group === g).length,
      drops: (group.drop ?? []).length,
    };
  });

  const ok = problems.length === 0;
  const next = ok
    ? [
        "人に説明する: explain の drops（捨てるもの）→ conflicts（食い違い）→ rewritten（書き換えた本文）→ carried（そのまま運んだもの）の順に、意図（groups の intent）と一緒に見せる",
        `了承を得たら tm plan apply ${file}`,
      ]
    : problems.some((problem) => problem.code === "NEEDS_REVIEW") &&
        problems.every((problem) => problem.code === "NEEDS_REVIEW")
      ? [
          `意味の確認: 別の会話（できれば別のモデル）に tm plan review ${file} --prompt の出力をそのまま渡す（計画の意図は渡さない）`,
          `返ってきた JSON を answer.json に保存し、tm plan review ${file} --answer answer.json`,
          `もう一度 tm plan check ${file}`,
        ]
      : [
          "problems の fix に従って計画を直す（ノードの内容を直すのではなく、計画ファイルを直す）",
          `もう一度 tm plan check ${file}`,
        ];

  return {
    ok,
    plan: plan.id ?? null,
    base: plan.base,
    reason: plan.reason,
    counts: {
      changed: changed.size - added.length - removed.length,
      added: added.length,
      removed: removed.length,
      sources: sources.length,
      rewritten: reviewItems.length,
    },
    problems,
    warnings,
    groups,
    explain,
    review,
    next,
    /** 意味の確認に渡すもの（`tm plan review`）。 */
    reviewPack: reviewItems.length ? packOf(reviewItems) : null,
  };
}

const KIND_LABEL = {
  url: "URL",
  number: "数値",
  date: "日付",
  day: "日付",
  code: "コード",
  tag: "タグ",
  attachment: "添付",
  link: "リンク",
  place: "置き場所",
};

const ISSUE_LABEL = {
  changed: "意味が変わった要点",
  missing: "無くなった要点",
  conflict: "食い違い",
  dangling: "指す先が分からなくなった言い回し",
};

module.exports = { readPlan, checkPlan, placeOf, PlanError };
