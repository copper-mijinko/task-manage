export const THEME_DARK = {
  semantic: {
    "fg-default": "#e8edf0",
    "fg-muted": "#b9c3cc",
    "fg-subtle": "#aebac4",
    "canvas-default": "#262d32",
    "canvas-subtle": "#20262b",
    "canvas-overlay": "#30383f",
    "border-default": "#73818c",
    "border-muted": "#424d56",
    "accent-fg": "#90caf9",
    "accent-emphasis": "#90caf9",
    "accent-on-emphasis": "#101315",
    "accent-subtle": "#293e50",
    "success-fg": "#81c784",
    "attention-fg": "#ffb74d",
    "danger-fg": "#ffb4ab",
    /** ホバーの面。地と見分けられるよう、ライトは 1.2:1、ダークは 1.35:1 以上にする(theme_contrast.test.ts)。 */
    "hover-bg": "#39434b",
  },
  color: {
    Shadow: {
      main: "rgba(0,0,0,0.1)",
      sub: "rgba(255,255,255,0.1)",
      "main-translucent": "rgba(0,0,0,0.2)",
      "sub-translucent": "rgba(255,255,255,0.2)",
    },
    Primary: {
      light: "#e3f2fd",
      main: "#90caf9",
      dark: "#42a5f5",
      /**
       * 文字に載せる用、および「その上に文字を載せる塗り」用。ダークテーマ
       * では `main` がそのまま AA を満たすので同値。ライトテーマ側の同名
       * トークンと組で使うことで、テーマを跨いで 4.5:1 を確保する。
       */
      text: "#90caf9",
    },
    Secondary: {
      light: "#f3e5f5",
      main: "#ce93d8",
      dark: "#ab47bc",
    },
    Error: {
      light: "#e57373",
      main: "#f44336",
      dark: "#d32f2f",
      /**
       * 文字に載せる用。`main` は 8px のドットや 1px の枠線としては十分でも、
       * 12px の文字にすると行背景に対して 2.8:1 前後しか出ず WCAG AA
       * (4.5:1) を満たせない。枠線やドットは `main` のまま、文字だけ
       * この値にする。
       */
      text: "#ffb4ab",
    },
    Warning: {
      light: "#ffb74d",
      main: "#ffa726",
      dark: "#f57c00",
      /** 文字に載せる用。理由は Error.text と同じ。 */
      text: "#ffb74d",
    },
    Info: {
      light: "#4fc3f7",
      main: "#29b6f6",
      dark: "#0288d1",
    },
    Success: {
      light: "#81c784",
      main: "#66bb6a",
      dark: "#388e3c",
    },
    Main: {
      light: "#394249",
      main: "#262D32",
      dark: "#101315",
    },
    Sub: {
      light: "#F9F9F9",
      main: "#E8EDF0",
      dark: "#D9DEE1",
    },
    Accent: {
      light: "#FBA9C7",
      main: "#FF2E63",
      dark: "#DA1E4E",
      /**
       * 文字に載せる用。理由は Primary.text / Error.text と同じ。メモ
       * エディタ (CodeMirror) の背景は `Main-light` で、ダークテーマでは
       * #394249。`main` (#FF2E63) はその上で 3.87:1 しかなく、強調や
       * インラインコードの文字として AA (4.5:1) を満たせない。
       * `light` (#FBA9C7) はこの背景なら 5.66:1 で足りる。
       */
      text: "#FBA9C7",
    },
    /**
     * ヘッダーの帯の色。ライトと同じ鮮やかな青では暗い画面の中で帯だけが
     * 目立つので、彩度と明るさを落とす。帯の上の文字(--on-theme-*)は
     * テーマに関係なく同じ色なので、その下限を theme_contrast.test.ts で守る。
     */
    /**
     * 黒と白。テーマに依らず同じ値。影・幕（黒）や、濃紺の帯の上の明るい面（白）
     * のように「テーマを問わず黒・白」でよい所で使う。文字や地の色はテーマで
     * 入れ替わる Main / Sub を使う。
     */
    Black: {
      main: "#000000",
    },
    White: {
      main: "#ffffff",
    },
    Theme: {
      light: "#2C4377",
      main: "#1F3160",
      dark: "#15234A",
    },
  },
};

export const THEME_LIGHT = {
  semantic: {
    "fg-default": "#262d32",
    "fg-muted": "#52606b",
    "fg-subtle": "#596670",
    "canvas-default": "#ffffff",
    "canvas-subtle": "#f6f8fa",
    "canvas-overlay": "#ffffff",
    "border-default": "#7d8993",
    "border-muted": "#d8dee4",
    "accent-fg": "#1565c0",
    "accent-emphasis": "#1565c0",
    "accent-on-emphasis": "#ffffff",
    "accent-subtle": "#e5effb",
    "success-fg": "#216e39",
    "attention-fg": "#8a4000",
    "danger-fg": "#a31515",
    /** ホバーの面。地と見分けられるよう、ライトは 1.2:1、ダークは 1.35:1 以上にする(theme_contrast.test.ts)。 */
    "hover-bg": "#e5e9ee",
  },
  color: {
    Shadow: {
      main: "rgba(255,255,255,0.1)",
      sub: "rgba(0,0,0,0.1)",
      "main-translucent": "rgba(255,255,255,0.2)",
      "sub-translucent": "rgba(0,0,0,0.2)",
    },
    Primary: {
      main: "#1976d2",
      light: "#42a5f5",
      dark: "#1565c0",
      /**
       * 文字に載せる用、および「その上に文字を載せる塗り」用。`main`
       * (#1976d2) は淡い背景の上で 3.9〜4.4:1 にとどまり AA に僅かに届か
       * ない。塗りとして使う場合も、白文字との比が 4.37:1 で足りない。
       */
      text: "#1565c0",
    },
    Secondary: {
      light: "#ba68c8",
      main: "#9c27b0",
      dark: "#7b1fa2",
    },
    Error: {
      light: "#ef5350",
      main: "#d32f2f",
      dark: "#c62828",
      /** 文字に載せる用。理由は THEME_DARK の Error.text と同じ。 */
      text: "#a31515",
    },
    Warning: {
      light: "#ff9800",
      main: "#ed6c02",
      dark: "#e65100",
      /**
       * 文字に載せる用。ライトテーマの `main` (#ed6c02) は行背景に対して
       * 2.96:1 しかなく、色付き文字の中でいちばん読みにくかった。
       */
      text: "#8a4000",
    },
    Info: {
      light: "#03a9f4",
      main: "#0288d1",
      dark: "#01579b",
    },
    Success: {
      light: "#4caf50",
      main: "#2e7d32",
      dark: "#1b5e20",
    },
    Main: {
      light: "#F9F9F9",
      main: "#EFF2F3",
      dark: "#D9DEE1",
    },
    Sub: {
      light: "#394249",
      main: "#262D32",
      dark: "#101315",
    },
    Accent: {
      light: "#FBA9C7",
      main: "#FF2E63",
      dark: "#DA1E4E",
      /**
       * 文字に載せる用。ライトテーマのメモエディタ背景 (`Main-light` =
       * #F9F9F9) に対して `light` は 1.72:1、`main` は 3.43:1 しかなく、
       * 強調した文字がいちばん読みにくいという逆転が起きていた。
       * この値なら 5.66:1 で AA を満たす。
       */
      text: "#C2184A",
    },
    /** 黒と白。THEME_DARK と同じ値。 */
    Black: {
      main: "#000000",
    },
    White: {
      main: "#ffffff",
    },
    Theme: {
      light: "#2B52BC",
      main: "#143693",
      dark: "#082062",
    },
  },
};
