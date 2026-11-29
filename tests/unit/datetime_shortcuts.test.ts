import { describe, expect, it } from "vitest";
import {
  formatDate,
  formatDateTimeValue,
  formatDateValue,
  formatTime,
} from "../../src/lib/utils/datetime_shortcuts";

describe("datetime shortcut formatters", () => {
  const sample = new Date(2026, 4, 6, 9, 4); // 2026-05-06 09:04 (local)

  describe("formatDate", () => {
    it("zero-pads month and day for slash format", () => {
      expect(formatDate(sample, "slash")).toBe("2026/05/06");
    });

    it("uses hyphens for iso format", () => {
      expect(formatDate(sample, "iso")).toBe("2026-05-06");
    });

    it("omits leading zeros on month/day for japanese format", () => {
      expect(formatDate(sample, "japanese")).toBe("2026年5月6日");
    });
  });

  describe("formatTime", () => {
    it("zero-pads hour and minute for slash format", () => {
      expect(formatTime(sample, "slash")).toBe("09:04");
    });

    it("uses HH:MM for iso format too", () => {
      expect(formatTime(sample, "iso")).toBe("09:04");
    });

    it("omits leading hour zero but keeps minute padding for japanese format", () => {
      expect(formatTime(sample, "japanese")).toBe("9時04分");
    });
  });

  // 保存している日付（YYYY-MM-DD）を、一覧と詳細で同じ設定の書式で出す。
  describe("formatDateTimeValue", () => {
    it("shows a recorded date and time (as written) in the chosen format", () => {
      expect(formatDateTimeValue("2026-11-29T08:05:00+09:00", "slash")).toBe("2026/11/29 08:05");
      expect(formatDateTimeValue("2026-11-29T08:05:00+09:00", "japanese")).toBe(
        "2026年11月29日 8時05分"
      );
      // 以前の版の作成日（日付だけ）は日付だけ。
      expect(formatDateTimeValue("2026-11-29", "slash")).toBe("2026/11/29");
      expect(formatDateTimeValue("", "slash")).toBe("");
    });

    it("formatDateValue shows only the date part of a recorded date and time", () => {
      expect(formatDateValue("2026-11-29T08:05:00+09:00", "iso")).toBe("2026-11-29");
    });
  });

  describe("formatDateValue", () => {
    it("shows a stored date in the chosen format", () => {
      expect(formatDateValue("2026-11-24", "slash")).toBe("2026/11/24");
      expect(formatDateValue("2026-11-24", "iso")).toBe("2026-11-24");
      expect(formatDateValue("2026-11-24", "japanese")).toBe("2026年11月24日");
    });

    it("leaves empty and unexpected values as they are", () => {
      expect(formatDateValue("", "slash")).toBe("");
      expect(formatDateValue(undefined, "slash")).toBe("");
      expect(formatDateValue("next week", "slash")).toBe("next week");
    });
  });
});
