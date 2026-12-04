import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  resolveEncoding,
  encodeCp932,
  decodeInput,
  encodeOutput,
} = require("../../cli/encoding.js");
const { run } = require("../../cli/tm.js");

const sjis = (buffer) => new TextDecoder("shift_jis").decode(buffer);

describe("CLI の文字コード", () => {
  it("Windows のコンソール（コードページ 932）からは CP932、Git Bash と指定があればそれに従う", () => {
    expect(resolveEncoding({ env: { TM_CODEPAGE: " 932" }, platform: "win32" })).toBe("cp932");
    expect(resolveEncoding({ env: { TM_CODEPAGE: "65001" }, platform: "win32" })).toBe("utf8");
    expect(
      resolveEncoding({ env: { TM_CODEPAGE: "932", MSYSTEM: "MINGW64" }, platform: "win32" })
    ).toBe("utf8");
    // Windows 以外はコードページを見ない。
    expect(resolveEncoding({ env: { TM_CODEPAGE: "932" }, platform: "linux" })).toBe("utf8");
    expect(
      resolveEncoding({ option: "utf8", env: { TM_CODEPAGE: "932" }, platform: "win32" })
    ).toBe("utf8");
    expect(resolveEncoding({ env: { TM_ENCODING: "Shift_JIS" }, platform: "linux" })).toBe("cp932");
    expect(resolveEncoding({ option: "latin1" })).toBeNull();
  });

  it("CP932 で書く（半角カナ・Windows の －～・全角ダッシュ。書けない文字は ?）", () => {
    const bytes = encodeCp932("見積書 ｶﾅ －～ —😀");
    expect(sjis(bytes)).toBe("見積書 ｶﾅ －～ ―?");
    expect([...encodeCp932("見")]).toEqual([0x8c, 0xa9]);
    expect(encodeOutput("見", "utf8").toString("utf8")).toBe("見");
  });

  it("標準入力は UTF-8 でも CP932 でも読む", () => {
    expect(decodeInput(Buffer.from('{"name":"見積"}', "utf8"))).toBe('{"name":"見積"}');
    expect(decodeInput(encodeCp932('{"name":"見積"}'))).toBe('{"name":"見積"}');
  });

  it("知らない --encoding は使い方の誤り", async () => {
    let err = "";
    const code = await run(["help", "--encoding", "latin1"], {
      stdout: () => {},
      stderr: (text) => (err += text),
    });
    expect(code).not.toBe(0);
    expect(err).toContain("--encoding は utf8 か cp932");
  });
});
