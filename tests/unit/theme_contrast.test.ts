import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { THEME_DARK, THEME_LIGHT } from "../../src/lib/utils/theme";

/**
 * 配色のコントラスト回帰テスト。
 *
 * 「文字に載せる色」と「アクセント色」を混同すると、12px の文字が読めなく
 * なる。実際、ステータスラベル・期限日・予定ビューの期限切れ表示はいずれも
 * アクセント色をそのまま文字色に使っていて、ライトテーマでは 2.96:1 まで
 * 落ちていた（WCAG AA は 4.5:1）。
 *
 * `*-text` トークンはその修正で足したもので、見た目の微調整のつもりで
 * `main` に戻されると同じ問題が再発する。ここで下限を固定しておく。
 */

const WCAG_AA_NORMAL_TEXT = 4.5;

function toRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const full =
    value.length === 3
      ? value
          .split("")
          .map((c) => c + c)
          .join("")
      : value;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const channel = (raw: number) => {
    const v = raw / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = toRgb(hex).map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [lighter, darker] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

/** 前景を背景に `ratio` の割合で重ねた結果（color-mix 相当）。 */
function blend(foreground: string, background: string, ratio: number): string {
  const fg = toRgb(foreground);
  const bg = toRgb(background);
  const channel = (i: number) => Math.round(fg[i] * ratio + bg[i] * (1 - ratio));
  return `#${[0, 1, 2].map((i) => channel(i).toString(16).padStart(2, "0")).join("")}`;
}

describe("focus ring on the theme band (header)", () => {
  // ヘッダーの中では、選択の枠を --on-theme-text で描く(Header.svelte で
  // --focus-ring-color を差し替える)。強調色(accent-fg)のままだと、ライトでは
  // 1.85:1 で見えなかった。
  const css = fs.readFileSync(path.resolve(__dirname, "../../public/global.css"), "utf8");
  const token = (name: string) =>
    css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1] ?? "";
  const onThemeText = token("on-theme-text");
  // 帯の上に載る文字。帯の色(Theme.main)はテーマごとに違うが、
  // 文字の色はテーマに関係なく同じなので、両方の帯で AA を満たすこと。
  const textsOnBand = {
    "on-theme-text": onThemeText,
    "on-theme-text-muted": token("on-theme-text-muted"),
    "on-theme-primary-light": token("on-theme-primary-light"),
  };

  it("--on-theme-* text colors are defined", () => {
    for (const color of Object.values(textsOnBand)) expect(color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  for (const [themeName, theme] of [
    ["dark", THEME_DARK],
    ["light", THEME_LIGHT],
  ] as const) {
    const band = theme.color.Theme.main;
    it(`${themeName}: the focus ring color on the header meets 3:1`, () => {
      expect(contrastRatio(onThemeText, band)).toBeGreaterThanOrEqual(3);
    });
    for (const [name, color] of Object.entries(textsOnBand)) {
      it(`${themeName}: ${name} meets AA on the header band`, () => {
        expect(contrastRatio(color, band)).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
      });
    }
    it(`${themeName}: header text stays readable on the hovered chip`, () => {
      // --on-theme-surface-hover は白の 24%。
      expect(contrastRatio(onThemeText, blend("#ffffff", band, 0.24))).toBeGreaterThanOrEqual(
        WCAG_AA_NORMAL_TEXT
      );
    });
  }

  it("dark: the header band is darker than the light theme's", () => {
    // ダークでは帯だけが目立たないよう、ライトより暗くしてある。
    expect(contrastRatio(onThemeText, THEME_DARK.color.Theme.main)).toBeGreaterThan(
      contrastRatio(onThemeText, THEME_LIGHT.color.Theme.main)
    );
  });
});

describe("theme contrast", () => {
  for (const [themeName, theme] of [
    ["dark", THEME_DARK],
    ["light", THEME_LIGHT],
  ] as const) {
    describe(themeName, () => {
      const c = theme.color;
      const semantic = theme.semantic;
      it("keeps semantic foregrounds and focus visible on their surfaces", () => {
        for (const background of [
          semantic["canvas-default"],
          semantic["canvas-subtle"],
          semantic["canvas-overlay"],
        ]) {
          for (const foreground of [
            semantic["fg-default"],
            semantic["fg-muted"],
            semantic["fg-subtle"],
            semantic["accent-fg"],
            semantic["danger-fg"],
            semantic["attention-fg"],
          ]) {
            expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(4.5);
          }
          expect(contrastRatio(semantic["accent-fg"], background)).toBeGreaterThanOrEqual(3);
        }
        expect(
          contrastRatio(semantic["accent-on-emphasis"], semantic["accent-emphasis"])
        ).toBeGreaterThanOrEqual(4.5);
      });
      // トークンごとに「実際に載る背景」だけを見る。総当たりにすると
      // Primary の文字が期限切れバッジに載る、といった存在しない組み合わせ
      // まで縛ってしまう。行の淡い着色（アクセント 10%）と予定ビューの
      // バッジ（22%）は、素の背景と同じだけ厳しいので含める。
      const row = c.Main.light;
      const panel = c.Main.main;
      const overdueTint = blend(c.Error.main, row, 0.1);
      const dueSoonTint = blend(c.Warning.main, row, 0.1);
      const overdueBadge = blend(c.Error.main, panel, 0.22);

      const usage: Record<string, { color: string; backgrounds: Record<string, string> }> = {
        // 期限切れ: ツリーの行（淡い着色込み）、詳細ペイン、予定ビューのバッジ
        "Error.text": {
          color: c.Error.text,
          backgrounds: { row, panel, overdueTint, dueSoonTint, overdueBadge },
        },
        // 期限間近 / 当日: ツリーの行と詳細ペイン
        "Warning.text": {
          color: c.Warning.text,
          backgrounds: { row, panel, overdueTint, dueSoonTint },
        },
        // リンク風ボタンなど、淡い背景の上のプライマリ文字
        "Primary.text": {
          color: c.Primary.text,
          backgrounds: { row, panel },
        },
      };

      for (const [name, { color, backgrounds }] of Object.entries(usage)) {
        it(`${name} is defined`, () => {
          expect(color).toMatch(/^#[0-9a-f]{6}$/i);
        });

        for (const [bgName, bg] of Object.entries(backgrounds)) {
          it(`${name} meets AA on ${bgName}`, () => {
            expect(contrastRatio(color, bg)).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
          });
        }
      }

      // 塗らない色の文字の印（マップの「未仕分け N」「N日」「一致 N 件」、日ごとの
      // 「期限切れ」「今日」）。塗りを外したので、文字の色だけで地の上で読めること。
      it("unfilled colored labels stay readable on the canvas (map, daily)", () => {
        for (const bg of [
          semantic["canvas-default"],
          semantic["canvas-subtle"],
          c.Main.main,
          c.Main.light,
        ]) {
          for (const fg of [c.Warning.text, c.Primary.text, c.Error.text, semantic["fg-muted"]]) {
            expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
          }
        }
      });

      // 主の操作（.ui-action.primary）は Primary.text の塗りに Main.main の文字、元に戻せない
      // 操作の確定（.ui-action.danger）は Error.text の塗りに Main.main の文字（塗りの決まり）。
      it("Primary.text carries Main-main text when used as a fill (primary button)", () => {
        expect(contrastRatio(c.Primary.text, c.Main.main)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_TEXT
        );
      });
      it("Warning.text carries Main-main text when used as a fill (caution button)", () => {
        expect(contrastRatio(c.Warning.text, c.Main.main)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_TEXT
        );
      });
      it("Error.text carries Main-main text when used as a fill (danger button)", () => {
        expect(contrastRatio(c.Error.text, c.Main.main)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_TEXT
        );
      });

      // 「画面を検索」のいまの一致は Warning.main の塗りに黒の文字。
      it("the current page-search match keeps black text readable on Warning.main", () => {
        expect(contrastRatio(c.Black.main, c.Warning.main)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_TEXT
        );
      });

      it("Primary.text also carries Main-light text when used as a fill", () => {
        // SegmentedControl の選択中セグメントは Primary.text の塗りの上に
        // Main.light の文字を置く。
        expect(contrastRatio(c.Primary.text, c.Main.light)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_TEXT
        );
      });

      it("body text meets AA on the row and panel backgrounds", () => {
        expect(contrastRatio(c.Sub.main, c.Main.light)).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
        expect(contrastRatio(c.Sub.main, c.Main.main)).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
      });

      // 操作の状態の色。ホバーで色が変わるアイコン(IconButton の text 変種)は、
      // ホバーの面(Shadow.sub を 10% 重ねた面)の上に Primary.text で描く。
      // 以前は Primary.main で、ライトでは 3.7:1 程度まで落ちていた。
      // アイコンは図形なので WCAG の下限は 3:1(1.4.11)だが、元の色に戻されたら
      // 気づけるよう 4:1 を下限にする(いまは両テーマとも約 4.3:1)。
      const HOVER_ICON_MINIMUM = 4;
      const shadowSub = themeName === "light" ? "#000000" : "#ffffff";
      const iconHoverSurface = blend(shadowSub, row, 0.1);

      it("hover icon color (Primary.text) stays visible on the hover surface", () => {
        expect(contrastRatio(c.Primary.text, iconHoverSurface)).toBeGreaterThanOrEqual(
          HOVER_ICON_MINIMUM
        );
      });

      it("hover-bg is distinguishable from the canvas and keeps text readable", () => {
        // ホバーの面が地と見分けられること。ライトは 1.2:1、ダークは 1.35:1 以上。
        const minimum = themeName === "light" ? 1.2 : 1.35;
        expect(
          contrastRatio(semantic["hover-bg"], semantic["canvas-default"])
        ).toBeGreaterThanOrEqual(minimum);
        for (const foreground of [semantic["fg-default"], semantic["fg-muted"]]) {
          expect(contrastRatio(foreground, semantic["hover-bg"])).toBeGreaterThanOrEqual(
            WCAG_AA_NORMAL_TEXT
          );
        }
      });
    });
  }
});
