import { writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";

/**
 * カラム表示の列の幅。アプリの設定に覚える（Finder と同じく、列ごとに変えた幅と、
 * まとめて変えたときの全体の幅）。
 * - `base`: 幅を変えていない列の幅（px）
 * - `each`: 列の番号（左から 0）→ その列だけ変えた幅（px）
 */
export interface ColumnWidths {
  base: number;
  each: Record<number, number>;
}
export const COLUMN_WIDTH_DEFAULT = 220;
export const COLUMN_WIDTH_MIN = 120;
export const COLUMN_WIDTH_MAX = 640;
const KEY = "columns.widths";

export const clampColumnWidth = (value: number) =>
  Math.round(Math.min(COLUMN_WIDTH_MAX, Math.max(COLUMN_WIDTH_MIN, value)));

function sanitize(value: unknown): ColumnWidths | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { base?: unknown; each?: unknown };
  const base = typeof raw.base === "number" ? clampColumnWidth(raw.base) : COLUMN_WIDTH_DEFAULT;
  const each: Record<number, number> = {};
  if (raw.each && typeof raw.each === "object")
    for (const [key, width] of Object.entries(raw.each as Record<string, unknown>))
      if (/^\d+$/.test(key) && typeof width === "number")
        each[Number(key)] = clampColumnWidth(width);
  return { base, each };
}

function createColumnWidthsStore() {
  const { subscribe, set, update } = writable<ColumnWidths>({
    base: COLUMN_WIDTH_DEFAULT,
    each: {},
  });
  let loaded = false;
  let current: ColumnWidths = { base: COLUMN_WIDTH_DEFAULT, each: {} };
  subscribe((value) => (current = value));
  const save = () => platform.setMetaData(KEY, current);
  return {
    subscribe,
    /** 列の幅（変えていなければ全体の幅）。 */
    widthOf: (widths: ColumnWidths, index: number) => widths.each[index] ?? widths.base,
    /** その列だけの幅を変える。`persist` が false なら覚えない（ドラッグの途中）。 */
    setOne(index: number, width: number, persist = true) {
      update((value) => ({ ...value, each: { ...value.each, [index]: clampColumnWidth(width) } }));
      if (persist) save();
    },
    /** すべての列を同じ幅にする（Finder で Option を押しながら変えたとき）。 */
    setAll(width: number, persist = true) {
      set({ base: clampColumnWidth(width), each: {} });
      if (persist) save();
    },
    /** 列ごとに幅を決める（すべての列を中身に合わせたとき）。 */
    setMany(widths: Record<number, number>, persist = true) {
      update((value) => {
        const each = { ...value.each };
        for (const [key, width] of Object.entries(widths))
          each[Number(key)] = clampColumnWidth(width);
        return { ...value, each };
      });
      if (persist) save();
    },
    save,
    load() {
      if (loaded) return;
      loaded = true;
      void platform.getMetaData(KEY).then((value) => {
        const widths = sanitize(value);
        if (widths) set(widths);
      });
    },
  };
}

export const column_widths = createColumnWidthsStore();
