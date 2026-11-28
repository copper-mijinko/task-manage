import { describe, expect, test } from "vitest";
import { comfortNameWidth, fitColumnWidths } from "@features/tasks/utils/column_fit";

/** 狭いときは、名前の列より先にほかの列を縮める（specification.md § 6.3）。 */
const mins = [180, 60, 80, 80];
const preferred = [0, 100, 120, 120];

describe("fitColumnWidths", () => {
  test("a wide pane gives the rest to the name column and keeps the other widths", () => {
    expect(fitColumnWidths({ available: 1000, preferred, mins })).toEqual([660, 100, 120, 120]);
  });

  test("a narrow pane takes width from the other columns before squeezing the name", () => {
    const available = 520;
    const widths = fitColumnWidths({ available, preferred, mins });
    expect(widths[0]).toBeCloseTo(comfortNameWidth(available, 180));
    // ほかの列は、余りの割合で縮み、最小幅は割らない。
    widths
      .slice(1)
      .forEach((width, index) => expect(width).toBeGreaterThanOrEqual(mins[index + 1]));
    expect(widths.slice(1).every((width, index) => width < preferred[index + 1])).toBe(true);
    expect(widths.reduce((total, width) => total + width, 0)).toBeCloseTo(available);
  });

  test("past every minimum, the name stops at its minimum (the body scrolls)", () => {
    expect(fitColumnWidths({ available: 300, preferred, mins })).toEqual([180, 60, 80, 80]);
  });

  test("the preferred widths are not lost, so widening restores them", () => {
    fitColumnWidths({ available: 400, preferred, mins });
    expect(fitColumnWidths({ available: 1000, preferred, mins }).slice(1)).toEqual([100, 120, 120]);
  });

  test("only the name column", () => {
    expect(fitColumnWidths({ available: 500, preferred: [0], mins: [180] })).toEqual([500]);
  });
});
