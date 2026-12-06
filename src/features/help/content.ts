/**
 * アプリの使い方（ヘルプ）の中身。操作の説明は、ここ 1 か所に書く。
 *
 * - ヘルプ（サイドバーの「ヘルプ」・F1）は、ここの章をそのまま出す
 * - 各ペインのタイトルの横の「?」の吹き出しは、ここの章の一部（`brief`）を出し、
 *   「ヘルプで詳しく」でその章を開く
 * - 「ショートカットキー」の章は、各章のキーのある項目を集めて作る（別に書かない）
 *
 * 画面の動きを変えたら、ここも直す（`docs/specification.md` は作る側の仕様、ここは使う人向け）。
 */

/** 1 つの操作。キー（`keys`）かマウスなどの操作（`how`）の少なくとも一方を持つ。 */
export interface HelpItem {
  /** キーの組み合わせ。いくつかあれば別の押し方（例: `[["Ctrl", "Y"], ["Ctrl", "Shift", "Z"]]`）。 */
  keys?: string[][];
  /** マウスなど、キー以外の操作（例: 「ダブルクリック」）。 */
  how?: string;
  /** 何が起きるか。 */
  does: string;
  /** 「?」の吹き出しにも出す（章の要点）。 */
  brief?: true;
  /** ボタン 1 つの横の「?」から、この項目だけを出すときの名前（`helpItem(section, key)`）。 */
  key?: string;
}

export interface HelpGroup {
  title?: string;
  items: HelpItem[];
}

export interface HelpSection {
  id: HelpSectionId;
  title: string;
  /** 章の頭の短い説明（段落ごと）。 */
  intro?: string[];
  groups: HelpGroup[];
  /** ショートカットキーの章で使う見出し（無ければ `title`）。 */
  shortcutTitle?: string;
}

export type HelpSectionId =
  | "start"
  | "tree"
  | "map"
  | "daily"
  | "search"
  | "capture"
  | "detail"
  | "window"
  | "workspace"
  | "shortcuts"
  | "cli";

export const HELP_SECTIONS: HelpSection[] = [
  {
    id: "start",
    title: "はじめに",
    intro: [
      "ワークスペースはフォルダー 1 つ。その中のノード（1 つが Markdown のファイル 1 つ）を、親子の木として扱います。ワークスペースのすぐ下のノードがプロジェクトです。",
      "ノードは親を複数持てます（たとえば、仕事のノードを「ナレッジ」にも置く）。一覧では親ごとに行が出て、マップでは 1 回だけ置いてほかの場所へ点線を引きます。",
      "思いついたことはまず Inbox へ入れ（クイック追加）、あとで置き場所へ移します。",
      "消すとまずアーカイブになり、元に戻せます。ほとんどの変更は「元に戻す」で戻せ、アプリを起動し直しても履歴は残ります。",
    ],
    groups: [
      {
        items: [
          { how: "サイドバー", does: "ワークスペース・Inbox・保存した検索・プロジェクトを選ぶ" },
          {
            how: "サイドバーのワークスペース名（▾）",
            does: "登録したワークスペースから選んで切り替える。末尾の「追加・管理…」でフォルダーの追加や読み込み直し",
          },
          {
            how: "一覧のタイトル（パンくず）",
            does: "いまの範囲。先祖を押すとその範囲を開く。「一覧／マップ／日ごと」で見方を切り替える",
          },
          {
            how: "ヘッダーの「探す」",
            does: "名前・タグ・本文から探して開く（Ctrl+K。どこからでも開く小さな窓）",
          },
          {
            how: "ヘッダーの「Inbox」",
            does: "Inbox を開く（もう一度押すと前の範囲に戻る）",
          },
          {
            how: "一覧の上の「一覧／マップ／日ごと」",
            does: "一覧のペインの見方を切り替える（ツリー・俯瞰マップ・日付ごと）",
          },
          { how: "ヘッダーの「＋ 追加」", does: "Inbox に足す（Ctrl+N）" },
        ],
      },
    ],
  },
  {
    id: "tree",
    title: "一覧（ツリー）",
    groups: [
      {
        title: "選ぶ・動く",
        items: [
          { how: "行を押す", does: "そのノードを選び、詳細を出す" },
          { keys: [["↑"], ["↓"]], does: "前・次の行へ" },
          { keys: [["→"]], does: "閉じている行を開く（開いていれば最初の子へ）" },
          { keys: [["←"]], does: "開いている行を閉じる（閉じていればその行の親へ）" },
          { keys: [["Home"], ["End"]], does: "先頭・末尾の行へ" },
          {
            keys: [
              ["Shift", "↑"],
              ["Shift", "↓"],
            ],
            does: "選ぶ範囲を伸ばす",
          },
          { keys: [["Space"]], does: "その行を選ぶ" },
          { keys: [["Ctrl", "A"]], does: "表示中のノードをすべて選ぶ" },
          { keys: [["Esc"]], does: "選択を外す" },
          { keys: [["F6"]], does: "一覧と詳細を行き来する" },
          {
            how: "一覧の中にフォーカスがあるとき",
            does: "Delete・Ctrl+X/C/V・Ctrl+A・Esc は一覧に効く（詳細やマップのボタン、入力欄では効かない）",
          },
          {
            how: "ツールバーの「⋯」→「選んだ行へ」",
            does: "選んでいる行を一覧のまん中に出す（絞り込みを外したときも、選んだ行へ戻る）",
          },
          {
            how: "上に積んだ親の段（パンくず）を押す",
            does: "その親の行へ移る（積むかパンくずか、積む段数は設定の「外観」で選ぶ）",
          },
          {
            how: "設定の「外観」→「一覧の行番号」",
            does: "一覧の左端に行番号を出す（既定は出さない。ホバー・選んだ行ではチェックボックスになる）",
          },
        ],
      },
      {
        title: "足す・直す",
        items: [
          {
            keys: [["Enter"]],
            does: "下にノードを足す（名前を入れて Enter のあと、もう一度 Enter で続けて足す）",
          },
          { keys: [["Ctrl", "Enter"]], does: "子ノードを足す" },
          { keys: [["F2"]], does: "名前を変える" },
          { keys: [["Tab"], ["Shift", "Tab"]], does: "一段下げる・上げる" },
          {
            keys: [
              ["Alt", "↑"],
              ["Alt", "↓"],
            ],
            does: "兄弟の中で上・下へ",
          },
          { keys: [["Delete"]], does: "アーカイブする（アーカイブ済みは完全に消す。確かめる）" },
          {
            how: "行の「…」→「完全に削除」",
            does: "アーカイブせずに消す（確かめる。元に戻すで戻せる。複数選んでいれば、まとめて消す）",
          },
          {
            how: "一覧の下の「完了・キャンセル N 件」",
            does: "隠している・表示している終わったものの数。「表示する」「隠す」で切り替える",
          },
        ],
      },
      {
        title: "移す・写す",
        items: [
          { keys: [["Ctrl", "X"]], does: "切り取る（続けて Ctrl+V で、選んだ行の子へ移す）" },
          { keys: [["Ctrl", "C"]], does: "写す" },
          { keys: [["Ctrl", "V"]], does: "選んだ行の子として貼り付ける" },
          {
            how: "行をドラッグ",
            does: "落とした行の上 1/3 で前、真ん中で子、下 1/3 で後ろへ移す（いま表示している親から）",
          },
          {
            how: "行の「…」→「移動…」",
            does: "移す先を名前や経路で選ぶ。複数選んでいればまとめて移す",
          },
          {
            how: "行の「…」→「別のウィンドウで開く」・行を中ボタン（ホイール）で押す",
            does: "その行のノードの詳細を新しいウィンドウで開く（並べて見比べるとき）",
          },
          {
            how: "行の「…」→「ナレッジにも置く」",
            does: "いまの場所はそのままに、ナレッジにも置く",
          },
          {
            how: "2 件以上を選ぶ",
            does: "下に出るバーで、状態・日付・タグ・置き場所をまとめて変える",
          },
          {
            how: "ファイルを一覧へ落とす",
            does: "1 ファイル 1 ノードを作り、そのファイルを添付する",
          },
        ],
      },
      {
        title: "元に戻す",
        items: [
          { keys: [["Ctrl", "Z"]], does: "元に戻す" },
          {
            keys: [
              ["Ctrl", "Y"],
              ["Ctrl", "Shift", "Z"],
            ],
            does: "やり直す",
          },
        ],
      },
    ],
  },
  {
    id: "map",
    title: "マップ",
    intro: [
      "一覧のタイトルの右の「一覧／マップ／日ごと」で「マップ」を選びます。いまの範囲を真ん中に置き、枝を左右に広げます（ツールバーで右だけにもできます）。枝の色は 1 段目ごと（ノードごとに決まった色で、ノードを足しても変わらない）、畳んだ枝の細い帯は子孫の状態の内訳、点線はほかの場所に置いたノードや循環へのつながりです。",
      "一覧でノードを選んだまま切り替えると、マップでもそのノードを見えるところに出します。",
    ],
    groups: [
      {
        title: "見る",
        items: [
          { how: "押す", does: "開く（詳細を出す）", brief: true },
          {
            how: "ダブルクリック",
            does: "そのノードを中心に描き直す（上にたどった道が出る）",
            brief: true,
          },
          { how: "「+N」「−」", does: "枝を開く・畳む" },
          { how: "バーの「すべて開く」「1 段開く」「すべて畳む」", does: "まとめて開く・畳む" },
          {
            how: "バーの「絞る」欄",
            does: "名前・タグ・本文に語を含むものに絞る（状態の絞り込みと重ねて効く）",
          },
          {
            how: "バーの「完了・キャンセルを表示」",
            does: "終わったものを出す・隠す（一覧と同じ設定。既定は隠す）",
          },
          {
            how: "バーの色の点（緑 完了・青 進行中・橙 保留・灰 未着手）を押す",
            does: "状態で絞る。一致しない枝は「隠す／薄くする」を選べる",
          },
          { how: "印「⤳」「↻」を押す", does: "点線の先（実際に置いた場所・戻り先の祖先）へ移る" },
        ],
      },
      {
        title: "視野",
        items: [
          {
            how: "何も無い所をドラッグ（中ボタンはどこでも）",
            does: "視野を動かす（全体が収まっていても動かせる）",
            brief: true,
          },
          {
            keys: [
              ["Alt", "←"],
              ["Alt", "→"],
            ],
            does: "中心の移動も含めて、戻る・進む",
          },
          {
            how: "ホイール／Shift＋ホイール",
            does: "上下・左右に動かす（スクロールバーは出さない。まとめて開閉すると中心へ戻る）",
          },
          { how: "Ctrl（⌘）＋ホイール・ピンチ", does: "指している所を中心に拡大縮小", brief: true },
          { keys: [["+"], ["-"], ["0"]], does: "拡大・縮小・100%（マップの中で）", brief: true },
          { how: "何も無い所をダブルクリック", does: "全体を収める ⇄ 100%", brief: true },
        ],
      },
      {
        title: "直す・足す",
        items: [
          {
            how: "ラベルの「…」",
            does: "名前を変更・下に／子にノードを追加・中心にする・今日に入れる・ナレッジにも置く・この親から外す・アーカイブ・完全に削除",
            brief: true,
          },
          {
            how: "足したノード",
            does: "その場で名前を入れる（Enter で決める・Esc で足すのをやめる）",
          },
        ],
      },
      {
        title: "つなぐ",
        items: [
          {
            how: "ラベルの外側の端の丸をドラッグ",
            does: "落とした先を、そのノードの子にもする（親が増える）",
            brief: true,
          },
          {
            how: "ラベルの内側の端の丸をドラッグ",
            does: "親を付け替える。何も無い所に落とすと、確かめてからその親から外す",
            brief: true,
          },
        ],
      },
    ],
  },
  {
    id: "daily",
    title: "日ごと",
    intro: [
      "一覧の上の「一覧／マップ／日ごと」で「日ごと」を選ぶと、ノードを日付ごとに出します。上がこれから（明日〜1 週間）の予定、「今日」の欄より下がこれまでの記録（完了した・入れた）です。",
    ],
    groups: [
      {
        items: [
          {
            how: "押す",
            does: "そのノードを開く（日ごとはそのまま。今日のものを順に片付けられる）",
            brief: true,
          },
          { how: "まとめ方", does: "そのまま並べるか、プロジェクトごとにまとめるか", brief: true },
          {
            how: "行の「…」→「今日に入れる」",
            does: "今日やるものに選ぶ（日ごとの「今日」に出る）",
            brief: true,
          },
          { how: "「さらに前の 7 日」", does: "記録をさかのぼる" },
        ],
      },
    ],
  },
  {
    id: "search",
    title: "探す・画面内を検索",
    groups: [
      {
        title: "探す（小さな窓で探して開く）",
        items: [
          {
            keys: [["Ctrl", "K"]],
            does: "名前・タグ・本文から探す窓を開く（どこからでも。本文の編集中も）",
          },
          { how: '空白で区切る／"…"', does: "すべての語を含むもの／空白を含む語" },
          { how: "候補（タグ・名前・最近探した語）", does: "押すか Tab で、入力中の語に入れる" },
          { keys: [["↑"], ["↓"]], does: "結果を選ぶ（下まで見ると続きを出す）" },
          {
            keys: [["Enter"]],
            does: "選んだ結果を開いて閉じる（一覧で選んで詳細に出す。マップでは親を中心にして見せる）",
          },
          { keys: [["Esc"]], does: "閉じる" },
          { how: "「この検索を保存」", does: "いまの語をサイドバーの「保存した検索」に残す" },
        ],
      },
      {
        title: "画面内を検索（目印を付ける）",
        items: [
          {
            keys: [["Ctrl", "F"]],
            does: "検索の欄を出し、画面の文字に目印を付ける（Esc で消す。本文の編集中は本文を探す）",
          },
          { keys: [["F3"], ["Ctrl", "G"]], does: "次の一致へ（Shift+F3 で前へ）" },
        ],
      },
      {
        title: "一覧を絞る",
        items: [
          {
            how: "一覧の上の絞り込み欄・列の見出し",
            does: "名前・状態・日付・件数などで、一覧の行を絞る",
          },
        ],
      },
    ],
  },
  {
    id: "capture",
    title: "クイック追加",
    intro: [
      "どの画面からでも、思いついたことを Inbox へ入れます。あとで一覧やマップで置き場所へ移します。",
    ],
    groups: [
      {
        items: [
          { keys: [["Ctrl", "N"]], does: "クイック追加を開く（どこからでも。編集中も）" },
          { how: "名前に #タグ", does: "タグになる", brief: true },
          {
            how: "「今日に入れる」をオンにしておく",
            does: "足したものを今日に入れる（日ごとの「今日」に出る）",
            brief: true,
          },
          { keys: [["Enter"]], does: "追加して、続けて入力", brief: true },
          { keys: [["Shift", "Enter"]], does: "追加して閉じる", brief: true },
          { keys: [["Esc"]], does: "閉じる", brief: true },
        ],
      },
    ],
  },
  {
    id: "detail",
    title: "詳細・本文",
    groups: [
      {
        title: "詳細",
        items: [
          { how: "題名を押す", does: "名前をその場で直す" },
          {
            how: "「属性の欄」",
            does: "右の欄を出す・しまう（状態・日付・タグ・記録・添付・所属する場所・リンク元）。詳細が狭いときは本文に重ねて出す（Esc でしまう）",
          },
          { how: "右の欄の値を押す", does: "その欄だけその場で直す。鉛筆で全部の欄を一度に" },
          { how: "所属する場所", does: "親を足す・外す（唯一の親は外せない）" },
          { how: "リンク元", does: "このノードを本文で指しているノード" },
          { how: "詳細のどこかへファイルを落とす", does: "添付する（欄をしまっていても）" },
          {
            how: "「⋯」の「添付のフォルダを開く」",
            does: "添付のフォルダーを開く（無ければ作る）。行とマップの「…」にもある",
          },
          {
            how: "本文へファイルを落とす",
            does: "添付して、本文にリンク（画像は画像）を書く。リンクを押すとそのファイルを開く",
          },
          {
            how: "一覧と詳細の区切り線を左端まで寄せる（区切り線で Home）",
            does: "一覧をたたんで本文を広く使う（区切り線のダブルクリック・Enter で戻る）",
          },
          { how: "「アーカイブ済み」の印", does: "読むだけ。直すには「⋯」の「復元」" },
        ],
      },
      {
        title: "本文（Markdown）",
        items: [
          { how: "ダブルクリック／Enter", does: "プレビューから編集に入る" },
          { keys: [["Ctrl", "Enter"], ["Esc"]], does: "編集を終える" },
          { keys: [["Ctrl", "S"]], does: "すぐ保存する（ふだんは自動で保存）" },
          { keys: [["Ctrl", "B"]], does: "太字" },
          { keys: [["Ctrl", "I"]], does: "斜体" },
          { keys: [["Ctrl", "Shift", "K"]], does: "ほかのノードへのリンク（[[名前]]）を入れる" },
          { how: "画像を貼り付ける", does: "ノードのフォルダーに保存して、本文に画像として入れる" },
          { how: "プレビューの画像を押す", does: "OS の既定のプログラムで開く" },
        ],
      },
      {
        title: "テキストの入力中",
        items: [
          { keys: [["Ctrl", ";"]], does: "今日の日付を入れる（書式は設定で選ぶ）" },
          { keys: [["Ctrl", ":"]], does: "いまの時刻を入れる" },
        ],
      },
    ],
  },
  {
    id: "window",
    title: "画面・ウィンドウ",
    groups: [
      {
        items: [
          { keys: [["Alt", "←"]], does: "前のページへ戻る" },
          { keys: [["Alt", "→"]], does: "次のページへ進む" },
          {
            keys: [["Ctrl", "+"]],
            does: "画面全体を拡大（Ctrl＋ホイールも。マップの上ではマップの拡大縮小）",
          },
          { keys: [["Ctrl", "-"]], does: "画面全体を縮小" },
          { keys: [["Ctrl", "0"]], does: "画面全体を 100% に戻す" },
          { keys: [["F1"]], does: "ヘルプを開く" },
          { how: "ペインの境目をドラッグ", does: "幅を変える（端まで寄せると畳む）" },
        ],
      },
    ],
  },
  {
    id: "workspace",
    title: "ワークスペースの管理",
    intro: ["サイドバーのワークスペース名の欄の「追加・管理…」で開きます。"],
    groups: [
      {
        items: [
          {
            how: "フォルダーを追加…",
            does: "フォルダーを選んで名前を付け、ワークスペースとして登録する",
          },
          { how: "切り替え", does: "そのワークスペースを開く" },
          { how: "↻", does: "アプリの外で書き換えたファイルを読み込み直す" },
          { how: "ごみ箱", does: "登録から外す（フォルダーは消さない）" },
          {
            how: "旧形式のフォルダーを変換…",
            does: "メモを別ファイルで持つ古い形式のフォルダーを、今の形式にして別の空のフォルダーへ書き出す（元のフォルダーは変えない）",
            key: "convert",
          },
        ],
      },
    ],
  },
  {
    id: "shortcuts",
    title: "ショートカットキー",
    intro: ["テキストの入力中は、入力欄向けのキー以外は入力が優先されます。"],
    groups: [],
  },
  {
    id: "cli",
    title: "CLI（tm）",
    intro: [
      "生成 AI などから、同じワークスペースを読み書きするためのコマンドです。アプリの実行ファイルに --cli を付けて使います（Windows では tm.cmd）。アプリが起動していれば、変更はアプリに渡り、画面にもすぐ出て「元に戻す」で戻せます。",
      "使い方の全体は tm help で出ます。",
      "Windows のコマンドプロンプト・PowerShell では、そのときのコードページ（日本語版の既定は CP932）で書きます。生成 AI などから UTF-8 で読むときは --encoding utf8 を付けます（Git Bash からは UTF-8）。",
    ],
    groups: [
      {
        items: [
          { how: "tm find／tm show／tm tree", does: "探す・ノードの中身を見る・木を見る" },
          {
            how: "tm add／tm move／tm link／tm tag／tm done",
            does: "足す・移す・親を足す・タグ・完了",
          },
          { how: "tm apply", does: "いくつかの変更をまとめて行う（1 回の「元に戻す」で戻る）" },
          { how: "tm undo／tm redo", does: "CLI で行った変更を戻す・やり直す" },
          { how: "tm stats", does: "ワークスペースの形を数える（名前は出さない）" },
        ],
      },
    ],
  },
];

/** 章を id で引く。 */
export function helpSection(id: HelpSectionId): HelpSection {
  const section = HELP_SECTIONS.find((candidate) => candidate.id === id);
  if (!section) throw new Error(`Unknown help section: ${id}`);
  return section;
}

/** 「?」の吹き出しに出す、章の要点。 */
/** 章の中の 1 項目（`key` で探す）。ボタン 1 つの横の「?」用。 */
export function helpItem(id: HelpSectionId, key: string): HelpItem {
  const item = helpSection(id)
    .groups.flatMap((group) => group.items)
    .find((candidate) => candidate.key === key);
  if (!item) throw new Error(`unknown help item: ${id}/${key}`);
  return item;
}

export function briefItems(id: HelpSectionId): HelpItem[] {
  return helpSection(id).groups.flatMap((group) => group.items.filter((item) => item.brief));
}

/** ショートカットキーの章: 各章のキーのある項目を、章ごとに集める。 */
export function shortcutGroups(): HelpGroup[] {
  return HELP_SECTIONS.filter((section) => section.id !== "shortcuts" && section.id !== "cli")
    .map((section) => ({
      title: section.shortcutTitle ?? section.title,
      items: section.groups.flatMap((group) => group.items.filter((item) => item.keys?.length)),
    }))
    .filter((group) => group.items.length > 0);
}
