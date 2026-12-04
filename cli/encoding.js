/**
 * CLI の入出力の文字コード。
 *
 * 出力は既定で UTF-8。ただし Windows のコマンドプロンプト・PowerShell（日本語版の既定の
 * コードページ 932）から `tm.cmd` で呼ばれたときは、コンソールのコードページで書く
 * （UTF-8 のままだと化ける）。`tm.cmd` がそのときのコードページを `TM_CODEPAGE` で渡す。
 *
 * - `--encoding utf8|cp932` か環境変数 `TM_ENCODING` で決められる（いちばん強い）
 * - Git Bash など（`MSYSTEM` がある）は UTF-8 で読むので、UTF-8 のまま
 * - 標準入力（`tm apply` の JSON など）は、UTF-8 として読めればそのまま、読めなければ
 *   CP932 として読む
 *
 * CP932 の表は、実行環境の Shift_JIS の読み取り（`TextDecoder("shift_jis")`）から逆に
 * 作る（ライブラリを足さない）。
 */

const ALIASES = {
  utf8: "utf8",
  "utf-8": "utf8",
  65001: "utf8",
  cp932: "cp932",
  932: "cp932",
  sjis: "cp932",
  shift_jis: "cp932",
  "shift-jis": "cp932",
  "windows-31j": "cp932",
};

/**
 * 使う文字コード（`utf8` か `cp932`）。知らない名前は `null`。
 *
 * @param {{ option?: unknown, env?: NodeJS.ProcessEnv, platform?: string }} input
 */
function resolveEncoding({ option, env = {}, platform = process.platform } = {}) {
  const asked = String(option ?? env.TM_ENCODING ?? "")
    .trim()
    .toLowerCase();
  if (asked) return ALIASES[asked] ?? null;
  if (platform === "win32" && !env.MSYSTEM && String(env.TM_CODEPAGE ?? "").trim() === "932")
    return "cp932";
  return "utf8";
}

/** CP932 の表（文字 → バイト）。初めて使うときに作る。 */
let table = null;
function cp932Table() {
  if (table) return table;
  const decoder = new TextDecoder("shift_jis");
  const map = new Map();
  const put = (char, bytes) => {
    if (char.length >= 1 && char !== "�" && !map.has(char)) map.set(char, bytes);
  };
  for (let byte = 0; byte <= 0x7f; byte += 1) put(String.fromCharCode(byte), [byte]);
  for (let byte = 0xa1; byte <= 0xdf; byte += 1) put(decoder.decode(Uint8Array.of(byte)), [byte]);
  // Windows は、NEC 選定 IBM 拡張（0xED・0xEE）と IBM 拡張（0xFA〜0xFC）の両方にある文字を
  // IBM 拡張で書く。先に IBM 拡張を見て、そちらを採る。
  const leads = [];
  for (let lead = 0x81; lead <= 0x9f; lead += 1) leads.push(lead);
  for (let lead = 0xe0; lead <= 0xfc; lead += 1)
    if (lead !== 0xed && lead !== 0xee) leads.push(lead);
  leads.push(0xed, 0xee);
  for (const lead of leads)
    for (let trail = 0x40; trail <= 0xfc; trail += 1) {
      if (trail === 0x7f) continue;
      const char = decoder.decode(Uint8Array.of(lead, trail));
      if (char.length === 1) put(char, [lead, trail]);
    }
  // Windows の CP932 と、Web の Shift_JIS の読み取りで文字が違うもの。どちらで来ても書ける
  // ようにする（－ ～ ∥ ￠ ￡ ￢）。全角のダッシュ（—）は、Windows と同じく水平線（―）で書く。
  const extra = {
    "\u2014": [0x81, 0x5c],
    "－": [0x81, 0x7c],
    "～": [0x81, 0x60],
    "∥": [0x81, 0x61],
    "￠": [0x81, 0x91],
    "￡": [0x81, 0x92],
    "￢": [0x81, 0xca],
  };
  for (const [char, bytes] of Object.entries(extra)) put(char, bytes);
  table = map;
  return table;
}

/** 文字列を CP932 のバイトにする。書けない文字（絵文字など）は `?`。 */
function encodeCp932(text) {
  const map = cp932Table();
  const bytes = [];
  for (const char of String(text)) {
    const value = map.get(char);
    if (value) bytes.push(...value);
    else bytes.push(0x3f);
  }
  return Buffer.from(bytes);
}

/** 出力する文字列を、決めた文字コードのバイトにする。 */
function encodeOutput(text, encoding) {
  return encoding === "cp932" ? encodeCp932(text) : Buffer.from(String(text), "utf8");
}

/** 標準入力のバイトを文字列にする（UTF-8 で読めればそのまま、読めなければ CP932）。 */
function decodeInput(buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("shift_jis").decode(buffer);
  }
}

/** この実行環境で CP932 を扱えるか（Shift_JIS の読み取りが無い環境では UTF-8 にする）。 */
function cp932Available() {
  try {
    new TextDecoder("shift_jis");
    return true;
  } catch {
    return false;
  }
}

module.exports = { resolveEncoding, encodeCp932, encodeOutput, decodeInput, cp932Available };
