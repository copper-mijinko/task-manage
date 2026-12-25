/**
 * 変更の履歴（段階 20）。main の `core/history/feed.js`・`listWorkspaceHistory` が返す形。
 * 文にするのは `src/features/history/utils/describe.ts`。
 */
import type { WorkspaceGraphDelta } from "./workspace_graph";

export interface HistoryNodeRef {
  id: string;
  name: string | null;
}

export type HistoryField =
  | {
      field: "name" | "status" | "startDate" | "dueDate" | "today" | "archived" | "format";
      before: unknown;
      after: unknown;
    }
  | { field: "tags" | "attachments"; added: string[]; removed: string[] }
  | { field: "parents"; from: HistoryNodeRef[]; to: HistoryNodeRef[] }
  | { field: "order" }
  | { field: "body"; added: number; removed: number };

export interface HistoryChange {
  id: string;
  name: string;
  kind: "added" | "removed" | "changed";
  /** 追加・削除のときの親。 */
  parents?: HistoryNodeRef[];
  fields: HistoryField[];
  /** 画像・添付のファイルが変わった数。 */
  files: number;
}

/** 計画のノード（いまも有れば exists。押して開ける）。 */
export interface HistoryPlanNode {
  id: string;
  name: string;
  exists: boolean;
}

/**
 * AI の整理（`tm plan apply`）の 1 回。記録に添えた計画から作る（`core/plan/summary.js`）。
 * 計画が読めなければ missing と、記録の本文（text）だけ。
 */
export type HistoryPlan =
  | { id: string; missing: true; text: string }
  | {
      id: string;
      missing?: undefined;
      reason: string;
      counts: { changed: number; added: number; removed: number; rewritten: number };
      /** 意図ごとのまとまり。 */
      groups: { intent: string; ops: number; nodes: HistoryPlanNode[] }[];
      /** 捨てたもの（what が null ならノードごと）。flagged: 意味の確認で挙がった要点。 */
      drops: {
        node: HistoryPlanNode;
        what: string | null;
        why: string;
        flagged?: { type: string; note?: string };
      }[];
      /** 意味の確認で挙がったことの数（捨てたものに印を付けたものも含む）。 */
      issues: number;
      /** 意味の確認で挙がり、捨てたものに入らなかったこと。 */
      flagged: {
        node: HistoryPlanNode;
        type: string;
        text: string;
        note?: string;
        why?: string;
      }[];
      review: { status: string; by: string | null; points: number };
      warnings: string[];
    };

export interface HistoryEntry {
  /** まだ記録していない変更（記録を待っている変更）。 */
  pending?: boolean;
  hash: string | null;
  /** この変更の前と後（本文を見る・この変更の前に戻す）。 */
  from: string;
  to: string;
  at: string;
  origin: "gui" | "cli" | "external" | "start";
  actor: string | null;
  subject: string;
  tags: string[];
  /** 最初の記録（その前は無い）。 */
  first?: boolean;
  restoreOf?: string;
  revertOf?: string;
  scope?: HistoryNodeRef;
  /** AI の整理（計画）の実行なら、その計画。 */
  plan?: HistoryPlan;
  changes: HistoryChange[];
  total: number;
}

export interface HistoryPage {
  entries: HistoryEntry[];
  more: boolean;
  cursor?: string;
}

export interface HistoryQuery {
  cursor?: string;
  limit?: number;
  query?: string;
  who?: { origin: "gui" | "cli" | "external"; actor?: string };
  nodeId?: string;
  descendants?: boolean;
  /** 頼まれずに出す一覧（詳細の右の欄）。外の変更を探しに全体を調べ直さない。 */
  passive?: boolean;
}

export interface HistoryBodyChange {
  name: string;
  lines: { type: "same" | "add" | "del"; text: string }[];
}

export interface HistoryRevisionRequest {
  action: "restore" | "revert";
  rev: string;
  under?: string;
  dryRun?: boolean;
  reason?: string;
}

export interface HistoryRevisionChange {
  id: string;
  name: string;
  change: "added" | "removed" | "changed";
  fields: string[];
}

export interface HistoryRevisionResult {
  dryRun?: boolean;
  changed: boolean;
  commit: string;
  source: string;
  scope?: { id: string; name: string };
  changes: HistoryRevisionChange[];
  conflicts: { id: string; name: string; fields: string[] }[];
  outside: {
    id: string;
    name: string;
    leaves: HistoryNodeRef[];
    joins: HistoryNodeRef[];
  }[];
  problems: string[];
  delta?: WorkspaceGraphDelta;
}
