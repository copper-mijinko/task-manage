/**
 * 日時の記録（作成・完了）の書き方。
 *
 * ファイルには、その場所の時刻とずれ（+09:00 など）を書く（`2026-11-29T10:42:05+09:00`）。
 * 日付だけを見るときは先頭の 10 文字（YYYY-MM-DD）がそのまま使える。以前の版は作成日を
 * 日付だけ（`2026-11-29`）で書いていたので、そちらもそのまま読める。
 */

const pad = (value) => String(value).padStart(2, "0");

/** その場所の日付（YYYY-MM-DD）。UTC の日付にすると、日本では朝 9 時まで前の日になる。 */
function localDate(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** その場所の日時（秒まで）と、UTC からのずれ。 */
function localTimestamp(date = new Date()) {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const zone = `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  return `${localDate(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${zone}`;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** 暦にある日付か。 */
function validCalendarDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * 作成・完了の日時を読む。日付だけ（YYYY-MM-DD）と、ずれ付きの日時を受け付ける。
 * 読めないものは `undefined`。
 *
 * @param {unknown} value
 * @returns {string | undefined}
 */
function normalizeTimestamp(value) {
  if (value == null) return undefined;
  const text = value instanceof Date ? localTimestamp(value) : String(value).trim();
  const date = DATE.exec(text);
  if (date) return validCalendarDate(+date[1], +date[2], +date[3]) ? text : undefined;
  const stamp = TIMESTAMP.exec(text);
  if (!stamp || !validCalendarDate(+stamp[1], +stamp[2], +stamp[3])) return undefined;
  if (+stamp[4] > 23 || +stamp[5] > 59 || (stamp[6] !== undefined && +stamp[6] > 59))
    return undefined;
  return text;
}

module.exports = { localDate, localTimestamp, normalizeTimestamp };
