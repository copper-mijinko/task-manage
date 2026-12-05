import { writable, type Writable } from "svelte/store";
import * as platform from "@lib/ipc/platform";

export type DateFormat = "iso" | "slash" | "japanese";

const DATE_FORMAT_KEY = "preferences.date_time_format";
const DATE_FORMAT_DEFAULT: DateFormat = "slash";

function isDateFormat(value: unknown): value is DateFormat {
  return value === "iso" || value === "slash" || value === "japanese";
}

export interface DateFormatStore extends Writable<DateFormat> {
  init: () => void;
}

function createDateFormatStore(): DateFormatStore {
  const { subscribe, set, update } = writable<DateFormat>(DATE_FORMAT_DEFAULT);

  return {
    subscribe,
    set: (value: DateFormat) => {
      set(value);
      platform.setMetaData(DATE_FORMAT_KEY, value);
    },
    update,
    init: () => {
      platform.getMetaData(DATE_FORMAT_KEY).then((result) => {
        if (isDateFormat(result)) {
          set(result);
        }
      });
    },
  };
}

// eslint-disable-next-line prefer-const
export let date_time_format: DateFormatStore = createDateFormatStore();

// UI density — "comfortable" (default, card-based with elevation) or
// "compact" (VSCode-like flat layout: tighter spacing, no shadows, sharper
// corners, hairline borders for zoning).
export type UiDensity = "comfortable" | "compact";

const UI_DENSITY_KEY = "preferences.ui_density";
const UI_DENSITY_DEFAULT: UiDensity = "comfortable";

function isUiDensity(value: unknown): value is UiDensity {
  return value === "comfortable" || value === "compact";
}

export interface UiDensityStore extends Writable<UiDensity> {
  init: () => void;
}

function applyUiDensityClass(value: UiDensity) {
  if (typeof document === "undefined") return;
  const el = document.documentElement;
  el.classList.toggle("density-compact", value === "compact");
}

function createUiDensityStore(): UiDensityStore {
  const { subscribe, set, update } = writable<UiDensity>(UI_DENSITY_DEFAULT);

  // Cross-window live sync. BroadcastChannel works between BrowserWindow
  // renderers within the same Electron app (same origin), so a density
  // change in the main window propagates to any open Task Detail windows
  // (and vice versa) without needing the main process to broker an event.
  const channel: BroadcastChannel | null =
    typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("preferences") : null;
  const BROADCAST_TYPE = "ui_density";

  // Apply a value locally without re-broadcasting. Used for incoming
  // BroadcastChannel messages and the initial getMetaData hydration —
  // both already know the canonical value, so re-emitting would just
  // bounce the message back and (for setMetaData) cause a redundant disk
  // write in every window.
  function setLocal(value: UiDensity) {
    set(value);
    applyUiDensityClass(value);
  }

  return {
    subscribe,
    set: (value: UiDensity) => {
      setLocal(value);
      platform.setMetaData(UI_DENSITY_KEY, value);
      channel?.postMessage({ type: BROADCAST_TYPE, value });
    },
    update,
    init: () => {
      channel?.addEventListener("message", (event: MessageEvent) => {
        const data = event.data;
        if (
          data &&
          typeof data === "object" &&
          (data as { type?: unknown }).type === BROADCAST_TYPE &&
          isUiDensity((data as { value?: unknown }).value)
        ) {
          setLocal((data as { value: UiDensity }).value);
        }
      });
      platform.getMetaData(UI_DENSITY_KEY).then((result) => {
        if (isUiDensity(result)) {
          setLocal(result);
        }
      });
    },
  };
}

// eslint-disable-next-line prefer-const
export let ui_density: UiDensityStore = createUiDensityStore();

/**
 * 一覧をスクロールしたとき、いま見ている行の祖先をどう残すか。
 * - `stack`（既定）: 祖先の行を、行と同じ形のまま見出しの下に 1 段ずつ積む
 * - `trail`: 祖先の名前を 1 行のパンくずにまとめる
 */
export type TreeAncestors = "stack" | "trail";
const TREE_ANCESTORS_KEY = "preferences.tree_ancestors";

function createTreeAncestorsStore() {
  const { subscribe, set } = writable<TreeAncestors>("stack");
  return {
    subscribe,
    set: (value: TreeAncestors) => {
      set(value);
      platform.setMetaData(TREE_ANCESTORS_KEY, value);
    },
    init: () => {
      platform.getMetaData(TREE_ANCESTORS_KEY).then((result) => {
        if (result === "stack" || result === "trail") set(result);
      });
    },
  };
}

export const tree_ancestors = createTreeAncestorsStore();

/** 積むときの段数の上限（1〜99）。0 は制限なし。 */
export const TREE_STACK_UNLIMITED = 0;
export const TREE_STACK_LIMIT_MIN = 1;
export const TREE_STACK_LIMIT_MAX = 99;
export const TREE_STACK_LIMIT_DEFAULT = 5;
const TREE_STACK_LIMIT_KEY = "preferences.tree_stack_limit";

/** 数でないものは使わず、0 は制限なしのまま、範囲の外は端に寄せ、小数は切り捨てる。 */
export function normalizeTreeStackLimit(value: unknown): number | undefined {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) return undefined;
  if (number === TREE_STACK_UNLIMITED) return TREE_STACK_UNLIMITED;
  return Math.min(TREE_STACK_LIMIT_MAX, Math.max(TREE_STACK_LIMIT_MIN, Math.floor(number)));
}

function createTreeStackLimitStore() {
  const { subscribe, set } = writable<number>(TREE_STACK_LIMIT_DEFAULT);
  return {
    subscribe,
    set: (value: number) => {
      const next = normalizeTreeStackLimit(value);
      if (next === undefined) return;
      set(next);
      platform.setMetaData(TREE_STACK_LIMIT_KEY, next);
    },
    init: () => {
      platform.getMetaData(TREE_STACK_LIMIT_KEY).then((result) => {
        const next = normalizeTreeStackLimit(result);
        if (next !== undefined) set(next);
      });
    },
  };
}

export const tree_stack_limit = createTreeStackLimitStore();

/**
 * 一覧の左端に行番号を出すか（既定は出さない）。
 * 出すときも、ホバー・選択した行ではその欄がチェックボックスになる。
 */
const TREE_ROW_NUMBERS_KEY = "preferences.tree_row_numbers";

function createTreeRowNumbersStore() {
  const { subscribe, set } = writable<boolean>(false);
  return {
    subscribe,
    set: (value: boolean) => {
      set(value);
      platform.setMetaData(TREE_ROW_NUMBERS_KEY, value);
    },
    init: () => {
      platform.getMetaData(TREE_ROW_NUMBERS_KEY).then((result) => {
        if (typeof result === "boolean") set(result);
      });
    },
  };
}

export const tree_row_numbers = createTreeRowNumbersStore();
