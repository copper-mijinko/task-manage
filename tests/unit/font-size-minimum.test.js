import fs from "node:fs";
import path from "node:path";

/**
 * 文字の大きさの下限（11px）を守る。行番号などに 8.4px（0.525rem）の文字が
 * 使われていて読めなかった。いちばん小さいトークンは --font-label-sm（0.6875rem = 11px）。
 *
 * rem と px の直書きだけを見る（em は親に対する比率なので、ここでは見ない）。
 */
const ROOT = path.resolve(__dirname, "../..");
const MIN_PX = 11;
const ROOT_PX = 16;

function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full);
    return entry.name.endsWith(".svelte") || entry.name.endsWith(".css") ? [full] : [];
  });
}

const files = [...listFiles(path.join(ROOT, "src")), path.join(ROOT, "public/global.css")];

describe("文字の大きさの下限", () => {
  it.each(files.map((file) => [path.relative(ROOT, file), file]))(
    "%s: font-size は 11px 以上",
    (_name, file) => {
      const source = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      const small = [...source.matchAll(/font-size:\s*([0-9.]+)(rem|px)\b/g)]
        .map((match) => ({
          text: match[0],
          px: match[2] === "rem" ? Number(match[1]) * ROOT_PX : Number(match[1]),
        }))
        .filter(({ px }) => px < MIN_PX)
        .map(({ text }) => text);
      expect(small).toEqual([]);
    }
  );
});
