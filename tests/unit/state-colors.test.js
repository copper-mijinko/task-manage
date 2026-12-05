import fs from "node:fs";
import path from "node:path";

/**
 * 操作の状態(選択の枠・ホバー)の色の約束を、部品の側で守っているかを確かめる。
 *
 * - 選択の枠は `--focus-ring-color` で描く。濃い面(ヘッダー)の中では面の側が
 *   この値を明るい色に差し替えるので、部品が色を直書きすると、その面の上で
 *   枠が見えなくなる(以前は強調色の直書きで、ヘッダーの上では 1.85:1 だった)。
 * - アイコンボタンのホバーの色(activeColor)に Primary-main を渡さない。
 *   ホバーの面の上ではライトで 3.7:1 程度まで落ちる。文字・線用の Primary-text を使う。
 *
 * 色の値そのもののコントラストは theme_contrast.test.ts で確かめる。
 */
const ROOT = path.resolve(__dirname, "../..");

function listFiles(dir, extension) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full, extension);
    return entry.name.endsWith(extension) ? [full] : [];
  });
}

const svelteFiles = listFiles(path.join(ROOT, "src"), ".svelte");

/** `<style>` の中身(global.css はファイル全体)から、セレクターと宣言の組を取り出す。 */
function cssRules(css) {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].trim(),
    body: match[2],
  }));
}

function styleOf(file) {
  const source = fs.readFileSync(file, "utf8");
  if (file.endsWith(".css")) return source;
  return [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
}

/** 選択の枠を直書きしてよい箇所。理由はそれぞれのコメントに書く。 */
const FOCUS_COLOR_EXCEPTIONS = [
  // 青い帯の上のボタン。明るい色で描く。
  { file: "src/features/gantt/components/GanttPanel.svelte", selector: ".ScaleBtn:focus-visible" },
];

describe("操作の状態の色", () => {
  const targets = [...svelteFiles, path.join(ROOT, "public/global.css")];

  it.each(targets.map((file) => [path.relative(ROOT, file), file]))(
    "%s: 選択の枠は --focus-ring-color で描く",
    (name, file) => {
      const offending = cssRules(styleOf(file))
        .filter(({ selector }) => selector.includes(":focus"))
        .filter(({ body }) => /outline(-color)?\s*:[^;]*var\(--/.test(body))
        .filter(({ body }) => !/outline(-color)?\s*:[^;]*var\(--focus-ring-color\)/.test(body))
        .filter(
          ({ selector }) =>
            !FOCUS_COLOR_EXCEPTIONS.some((ex) => ex.file === name && selector.endsWith(ex.selector))
        )
        .map(({ selector }) => selector);
      expect(offending).toEqual([]);
    }
  );

  it("アイコンボタンのホバーの色に Primary-main を渡さない", () => {
    const offending = svelteFiles
      .filter((file) =>
        /activeColor=\{?\s*["']var\(--theme-color-Primary-main\)["']\s*\}?/.test(
          fs.readFileSync(file, "utf8")
        )
      )
      .map((file) => path.relative(ROOT, file));
    expect(offending).toEqual([]);
  });
});

describe("色はパレットのトークンから取る", () => {
  // 部品は色の値を直書きせず、theme.ts のパレット(--theme-color-*・意味のトークン)
  // か、public/global.css のトークン(--on-theme-*・--shadow-*・--scrim)を参照する。
  // 例外はマップの枝の色(色相を回して作る 36 色。データの区別用でテーマの色ではない)。
  const COLOR_LITERAL =
    /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(|(?<![\w-])(?:black|white)(?![\w-])/;
  const ALLOWED = [
    { file: "src/features/overview/components/OverviewMap.svelte", text: "hsl(${step * 10}" },
  ];
  const files = [...svelteFiles, ...listFiles(path.join(ROOT, "src"), ".ts")].filter(
    (file) => !file.endsWith(path.join("utils", "theme.ts"))
  );

  it("src の部品に色の値の直書きがない", () => {
    const offenders = files.flatMap((file) => {
      const rel = path.relative(ROOT, file).split(path.sep).join("/");
      const code = fs
        .readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/<!--[\s\S]*?-->/g, "");
      return code
        .split("\n")
        .map((line, index) => ({ line: line.replace(/\/\/.*$/, ""), index }))
        .filter(({ line }) => COLOR_LITERAL.test(line))
        .filter(({ line }) => !ALLOWED.some((a) => a.file === rel && line.includes(a.text)))
        .map(({ line, index }) => `${rel}:${index + 1}: ${line.trim()}`);
    });
    expect(offenders).toEqual([]);
  });

  // global.css も同じ。色の値を書いてよいのは、トークンの定義（`--名前: 値;`）だけ。
  // 「画面を検索」のハイライトが直書きのまま残っていたので対象に入れた。
  it("global.css はトークンの定義の外で色の値を直書きしない", () => {
    const css = fs
      .readFileSync(path.join(ROOT, "public/global.css"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const offenders = css
      .split("\n")
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => COLOR_LITERAL.test(line))
      .filter(({ line }) => !/^\s*--[\w-]+\s*:/.test(line))
      .map(({ line, index }) => `public/global.css:${index + 1}: ${line.trim()}`);
    expect(offenders).toEqual([]);
  });
});
