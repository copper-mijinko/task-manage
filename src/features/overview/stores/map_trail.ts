import { writable } from "svelte/store";

/**
 * マップの中心までにたどった道（範囲の根の次から、最後が中心）。範囲（`scope`）ごとに持ち、
 * ほかの範囲のものは使わない。ページの履歴（戻る・進む）にも積むので、マップで中心を
 * 移すのも戻る・進むで行き来できる（`stores/navigation_history.ts`）。
 */
export const map_trail = writable<{ scope: string | undefined; trail: string[] }>({
  scope: undefined,
  trail: [],
});
