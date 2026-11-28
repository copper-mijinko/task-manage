import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";

/**
 * `core/` は Electron に依存しない共通コア。アプリの main プロセスと、今後の CLI の
 * 両方が使うので、Electron やアプリ側（`electron/`・`src/`）を読み込むと CLI で
 * 動かなくなる。ここでは、`core/` の各ファイルが読み込んでいるものが、
 * Node の標準モジュール・許可したパッケージ・`core/` の中のファイルだけであることを確かめる。
 */
const ROOT = path.resolve(__dirname, "../..");
const CORE = path.join(ROOT, "core");
/** CLI（`cli/`）も同じ境界に置く。読み込めるのは `core/` と `cli/` の中だけ。 */
const CLI = path.join(ROOT, "cli");
const INSIDE = [CORE, CLI];

/** `core/` から読み込んでよい外部パッケージ。増やすときは CLI でも使えるか確かめる。 */
const ALLOWED_PACKAGES = new Set(["marked"]);
const BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

function listJsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listJsFiles(full);
    return entry.name.endsWith(".js") ? [full] : [];
  });
}

/** `require("…")`・`import … from "…"`・`import("…")`（JSDoc の型注釈も含む）の指定先を取り出す。 */
function specifiersOf(source) {
  const patterns = [
    /\brequire\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s[^"';]*?\sfrom\s*["']([^"']+)["']/g,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
  ];
  return patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1]));
}

const files = [...listJsFiles(CORE), ...listJsFiles(CLI)];

describe("core/・cli/ の依存の境界", () => {
  it("core/ にファイルがある", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files.map((file) => [path.relative(ROOT, file), file]))(
    "%s は Electron とアプリ側を読み込まない",
    (_name, file) => {
      const offending = specifiersOf(fs.readFileSync(file, "utf8")).filter((specifier) => {
        if (specifier.startsWith(".")) {
          const resolved = path.resolve(path.dirname(file), specifier);
          return !INSIDE.some((dir) => resolved.startsWith(dir + path.sep));
        }
        const packageName = specifier.startsWith("@")
          ? specifier.split("/").slice(0, 2).join("/")
          : specifier.split("/")[0];
        return !BUILTINS.has(specifier) && !ALLOWED_PACKAGES.has(packageName);
      });
      expect(offending).toEqual([]);
    }
  );
});
