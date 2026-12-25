/**
 * 変更の履歴を文にする（段階 20）。git の言葉（記録・時点・ハッシュ）は使わない。
 *
 * 1 行は「ノード ＋ 何をしたか」。ノードの部分は押せる（いま無いノードは押せない）ので、
 * 文は文字の部分とノードの部分の並び（Segment）で返す。
 */
import type { HistoryChange, HistoryEntry, HistoryField, HistoryNodeRef } from "@app-types/history";
import type { HistoryRevisionChange } from "@app-types/history";
import { statusLabel } from "@lib/utils/status_labels";

export type Segment = { text: string } | { node: { id: string; name: string } };

export interface ChangeLine {
  segments: Segment[];
  /** 本文の変更なら、そのノード（「本文を見る」）。 */
  bodyOf?: string;
}

/** 日付の出し方（設定に合わせる）。省けば値のまま。 */
export type DateFormatter = (value: string) => string;

const text = (value: string): Segment => ({ text: value });
const quote = (value: unknown) => `「${String(value ?? "")}」`;
const names = (refs: HistoryNodeRef[]) =>
  refs.map((ref) => ref.name || "（名前のないノード）").join("・");

function nodeSegment(change: HistoryChange): Segment {
  // 消えたノードは押しても開けないので、文字で出す。
  return change.kind === "removed"
    ? text(quote(change.name || "（名前のないノード）"))
    : { node: { id: change.id, name: change.name || "（名前のないノード）" } };
}

const DATE_LABEL: Record<string, string> = { startDate: "開始日", dueDate: "期限日" };
const FORMAT_LABEL: Record<string, string> = { markdown: "Markdown", quill: "Quill" };

function fieldText(field: HistoryField, formatDate: DateFormatter): string {
  switch (field.field) {
    case "name":
      return `の名前を${quote(field.before)}から${quote(field.after)}に変えた`;
    case "status":
      return `のステータスを ${statusLabel(String(field.before ?? ""))} → ${statusLabel(String(field.after ?? ""))} に`;
    case "startDate":
    case "dueDate": {
      const show = (value: unknown) => (value ? formatDate(String(value)) : "なし");
      return `の${DATE_LABEL[field.field]}を ${show(field.before)} → ${show(field.after)} に`;
    }
    case "today":
      return field.after ? "を今日に入れた" : "を今日から外した";
    case "archived":
      return field.after ? "をアーカイブした" : "をアーカイブから戻した";
    case "format":
      return `の本文の形式を ${FORMAT_LABEL[String(field.before)] ?? field.before} → ${FORMAT_LABEL[String(field.after)] ?? field.after} に`;
    case "tags": {
      const parts = [];
      if (field.added.length) parts.push(`タグ${field.added.map(quote).join("")}を付けた`);
      if (field.removed.length) parts.push(`タグ${field.removed.map(quote).join("")}を外した`);
      return `に${parts.join("・")}`;
    }
    case "attachments": {
      const parts = [];
      if (field.added.length) parts.push(`添付${field.added.map(quote).join("")}を足した`);
      if (field.removed.length) parts.push(`添付${field.removed.map(quote).join("")}を外した`);
      return `に${parts.join("・")}`;
    }
    case "parents":
      if (field.from.length && field.to.length)
        return `を ${names(field.from)} → ${names(field.to)} へ移した`;
      if (field.to.length) return `を ${names(field.to)} にも置いた`;
      return `を ${names(field.from)} から外した`;
    case "order":
      return "の並び順を変えた";
    case "body":
      if (field.added && field.removed)
        return `の本文を変えた（${field.added} 行足し、${field.removed} 行消した）`;
      if (field.added) return `の本文に ${field.added} 行足した`;
      if (field.removed) return `の本文から ${field.removed} 行消した`;
      return "の本文を変えた";
  }
  return "を変えた";
}

/** ノード 1 つの変更を、何行かの文にする（変わった欄ごとに 1 行）。 */
export function changeLines(
  change: HistoryChange,
  formatDate: DateFormatter = (value) => value
): ChangeLine[] {
  const node = nodeSegment(change);
  if (change.kind === "added")
    return [
      {
        segments: [
          node,
          text(change.parents?.length ? `を ${names(change.parents)} に追加した` : "を追加した"),
        ],
      },
    ];
  if (change.kind === "removed")
    return [
      {
        segments: [
          node,
          text(change.parents?.length ? `を ${names(change.parents)} から削除した` : "を削除した"),
        ],
      },
    ];
  const lines: ChangeLine[] = change.fields.map((field) => ({
    segments: [node, text(fieldText(field, formatDate))],
    ...(field.field === "body" ? { bodyOf: change.id } : {}),
  }));
  if (change.files && !change.fields.some((field) => field.field === "attachments"))
    lines.push({ segments: [node, text("の画像・添付のファイルを変えた")] });
  if (!lines.length) lines.push({ segments: [node, text("を変えた")] });
  return lines;
}

/** 履歴のすべての変更を、文の行にする。 */
export function entryLines(entry: HistoryEntry, formatDate?: DateFormatter): ChangeLine[] {
  return entry.changes.flatMap((change) => changeLines(change, formatDate));
}

/** 文の行を、ノード名も含めた 1 つの文字列にする。 */
export function lineText(line: ChangeLine): string {
  return line.segments
    .map((segment) => ("node" in segment ? segment.node.name : segment.text))
    .join("");
}

/** 誰が（札に出す名前）。 */
export function whoLabel(entry: Pick<HistoryEntry, "origin" | "actor">): string {
  if (entry.origin === "gui") return "画面";
  if (entry.origin === "external") return "アプリの外";
  if (entry.origin === "start") return "";
  return entry.actor || "CLI";
}

/**
 * 見出しの文。画面・アプリの外は何か所変えたか、AI や CLI は付けた件名。
 * 札（誰が）と並べて読む: 「[画面] で 3 か所を変えた」「[Claude] 営業と開発を整理」。
 */
export function entryHeadline(entry: HistoryEntry): string {
  const places = `${entry.total} か所を変えた`;
  // 添付・画像は、あとから裏で記録する（docs/history.md § 2.5）
  if (entry.origin === "start")
    return entry.subject.startsWith("添付と画像")
      ? "添付と画像の履歴をとり始めた"
      : "履歴をとり始めた";
  if (entry.subject === "添付と画像の変更")
    return `${entry.origin === "gui" ? "で" : "が"} 添付と画像を変えた`;
  if (entry.origin === "external") return `で ${places}`;
  if (entry.origin === "gui") {
    if (entry.restoreOf || entry.revertOf) return entry.subject;
    if (entry.subject.startsWith("画面で元に戻す")) return "で元に戻した";
    if (entry.subject.startsWith("画面でやり直す")) return "でやり直した";
    return `で ${places}`;
  }
  if (!entry.subject || entry.subject.startsWith("CLI での変更")) return `が ${places}`;
  return entry.subject;
}

/** 確認や知らせに使う 1 行の名前（「画面: 会議室の名前を…に変えた」「Claude: 件名」）。 */
export function entryTitle(entry: HistoryEntry): string {
  const who = whoLabel(entry);
  const headline = entryHeadline(entry);
  // 戻した・取り消した記録は件名がもう文になっている（「取り消し: 「…」」）
  if (!who || entry.restoreOf || entry.revertOf) return headline;
  if (/^[でが] \d+ か所を変えた$/.test(headline)) {
    // 「画面 で 1 か所を変えた」では何の変更か分からないので、1 行ならその文を名前にする
    const lines = entryLines(entry);
    if (lines.length === 1) return `${who}: ${lineText(lines[0])}`;
  }
  if (/^[でが] /.test(headline)) return `${who} ${headline}`;
  return `${who}: ${headline}`;
}

const REVISION_FIELD: Record<string, string> = {
  name: "名前",
  status: "ステータス",
  startDate: "開始日",
  dueDate: "期限日",
  today: "今日",
  archived: "アーカイブ",
  format: "本文の形式",
  tags: "タグ",
  parents: "置き場所",
  attachments: "添付",
  body: "本文",
};

/** 戻す確認の 1 行（いまから何が変わるか）。 */
export function revisionLine(change: HistoryRevisionChange): Segment[] {
  const name = change.name || "（名前のないノード）";
  if (change.change === "added")
    return [{ node: { id: change.id, name } }, text("が戻る（いまは無いノード）")];
  if (change.change === "removed")
    return [text(quote(name)), text("が無くなる（その前には無かった）")];
  const fields = change.fields.map((field) => REVISION_FIELD[field] ?? field);
  return [
    { node: { id: change.id, name } },
    text(fields.length ? `の${fields.join("・")}が戻る` : "が戻る"),
  ];
}
