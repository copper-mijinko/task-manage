/**
 * 記録に添えた計画（`tm plan apply` が git notes に残したもの）を、画面の「変更の履歴」で
 * 読む形にする（段階 23）。
 *
 * 人は計画の全文ではなく、意図と例外（捨てたもの・確認で挙がったこと・注意）だけを読む。
 * ノードは id と名前で返し、いまも有るノードは画面で押して開ける。
 */

const { squash } = require("./facts");

/** 文字列にする（無ければ空）。 */
const text = (value) => (typeof value === "string" ? value : value == null ? "" : String(value));

/** 1 つの欄に出す数の上限（多すぎる計画でも画面を重くしない）。 */
const LIMIT = 50;

/**
 * @param {any} note 記録に添えた計画（JSON を読んだもの）
 * @param {(id: string) => string | null} nameNow いまのノードの名前（無ければ null）
 */
function planSummary(note, nameNow) {
  const report = note?.report ?? {};
  const explain = report.explain ?? {};
  const ref = (id, name) => {
    const current = id ? nameNow(String(id)) : null;
    return { id: text(id), name: current ?? text(name), exists: current !== null };
  };
  const groups = (report.groups ?? []).slice(0, LIMIT).map((group) => ({
    intent: text(group.intent),
    ops: Number(group.ops) || 0,
    nodes: (group.nodes ?? []).slice(0, LIMIT).map((node) => ref(node.id, node.name)),
  }));
  // 確認で挙がったこと。古い記録（issues が無い）は食い違いだけ残っている。
  const raw =
    explain.issues ?? (explain.conflicts ?? []).map((item) => ({ ...item, type: "conflict" }));
  const issues = raw.map((issue) => ({
    from: text(issue.from),
    type: text(issue.type),
    text: text(issue.text),
    ...(issue.note ? { note: text(issue.note) } : {}),
    why: issue.why ? text(issue.why) : null,
    name: issue.name,
  }));
  // 捨てた要点のうち、確認で挙がったもの（同じノード・同じ文）には、その印を付ける。
  const used = new Set();
  const drops = (explain.drops ?? []).slice(0, LIMIT).map((drop) => {
    const what = drop.all ? null : text(drop.fact ?? drop.point);
    const index =
      drop.point === undefined
        ? -1
        : issues.findIndex(
            (issue, i) =>
              !used.has(i) && issue.from === text(drop.from) && squash(issue.text) === squash(what)
          );
    if (index >= 0) used.add(index);
    const issue = index >= 0 ? issues[index] : null;
    return {
      node: ref(drop.from, drop.name),
      what,
      why: text(drop.why),
      ...(issue
        ? { flagged: { type: issue.type, ...(issue.note ? { note: issue.note } : {}) } }
        : {}),
    };
  });
  // 捨てたものに入らなかった、確認で挙がったこと。
  const flagged = issues
    .filter((_issue, i) => !used.has(i))
    .slice(0, LIMIT)
    .map((issue) => ({
      node: ref(issue.from, issue.name),
      type: issue.type,
      text: issue.text,
      ...(issue.note ? { note: issue.note } : {}),
      ...(issue.why ? { why: issue.why } : {}),
    }));
  const counts = report.counts ?? {};
  const review = report.review ?? {};
  return {
    id: note?.id ? text(note.id) : null,
    reason: text(note?.reason),
    counts: {
      changed: Number(counts.changed) || 0,
      added: Number(counts.added) || 0,
      removed: Number(counts.removed) || 0,
      rewritten: Number(counts.rewritten) || 0,
    },
    groups,
    drops,
    flagged,
    /** 確認で挙がったことの数（捨てたものに印を付けたものも含む）。 */
    issues: issues.length,
    review: {
      status: text(review.status) || "none",
      by: review.by ? text(review.by) : null,
      points: Number(review.points) || 0,
    },
    warnings: (report.warnings ?? []).slice(0, LIMIT).map((warning) => text(warning.message)),
  };
}

module.exports = { planSummary };
