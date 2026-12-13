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
