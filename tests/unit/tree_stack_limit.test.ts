import { get } from "svelte/store";
import {
  normalizeTreeStackLimit,
  tree_row_numbers,
  tree_stack_limit,
  TREE_STACK_LIMIT_DEFAULT,
} from "@stores/preferences";

describe("normalizeTreeStackLimit", () => {
  test("keeps a whole number in range and 0 as no limit", () => {
    expect(normalizeTreeStackLimit(5)).toBe(5);
    expect(normalizeTreeStackLimit(0)).toBe(0);
    expect(normalizeTreeStackLimit("12")).toBe(12);
  });

  test("pulls numbers outside 1–99 to the nearest end and drops fractions", () => {
    expect(normalizeTreeStackLimit(-3)).toBe(1);
    expect(normalizeTreeStackLimit(150)).toBe(99);
    expect(normalizeTreeStackLimit(3.8)).toBe(3);
  });

  test("ignores what is not a number", () => {
    expect(normalizeTreeStackLimit("")).toBeUndefined();
    expect(normalizeTreeStackLimit("abc")).toBeUndefined();
    expect(normalizeTreeStackLimit(undefined)).toBeUndefined();
    expect(normalizeTreeStackLimit(Number.NaN)).toBeUndefined();
  });
});

describe("tree_stack_limit", () => {
  test("starts at 5 and stores a normalized value", () => {
    expect(get(tree_stack_limit)).toBe(TREE_STACK_LIMIT_DEFAULT);
    tree_stack_limit.set(200);
    expect(get(tree_stack_limit)).toBe(99);
    tree_stack_limit.set(0);
    expect(get(tree_stack_limit)).toBe(0);
    tree_stack_limit.set(Number.NaN);
    expect(get(tree_stack_limit)).toBe(0);
    tree_stack_limit.set(TREE_STACK_LIMIT_DEFAULT);
  });
});

describe("tree_row_numbers", () => {
  test("is off by default and can be turned on and off", () => {
    expect(get(tree_row_numbers)).toBe(false);
    tree_row_numbers.set(true);
    expect(get(tree_row_numbers)).toBe(true);
    tree_row_numbers.set(false);
    expect(get(tree_row_numbers)).toBe(false);
  });
});
