#!/usr/bin/env node
/**
 * task-manage の CLI（`tm`）。人や生成 AI が、ファイルを直接書き換えずにワークスペースを
 * 読む・整理するための入口。
 *
 * - 開発中: `node cli/tm.js <command> ...`
 * - 配布版: `task-manage.exe --cli <command> ...`（Windows は同梱の `tm.cmd`）
 *
 * 出力は既定で JSON（1 つの値）。`--ndjson` で 1 行 1 件、`--pretty` で人が読む形。
 * 使い方は `docs/cli.md`。
 */
const fs = require("fs");
const path = require("path");
const { appDataDirectory } = require("../core/paths");
const { loadWorkspace, WORKSPACE_FILE } = require("../core/store/loader");
const { parseNodeFile } = require("../core/store/node-file");
const { readBody, absoluteDir, plainText } = require("../core/store/body");
const { setIndexRoot } = require("../core/store/file-index");
const { searchNodes, searchText } = require("../core/store/search");
const { READ_CONCURRENCY, mapLimit } = require("../core/concurrency");
const query = require("../core/query");
const linkQuery = require("../core/query/links");
const { applyOps, changeHistory, syncHistory, changeRevision, WriteError } = require("./write");
const { createGitCommand, splitGlobalOptions, GitCliError, historyRootOf } = require("./git");
const { openRepo } = require("../core/history/repo");
const { cp932Available, decodeInput, encodeOutput, resolveEncoding } = require("./encoding");
const { readRecentSteps } = require("../core/store/history");
const { planCommand } = require("./plan");

const EXIT = { OK: 0, ERROR: 1, USAGE: 2, NOT_FOUND: 3, AMBIGUOUS: 4, CONFLICT: 5 };

class CliError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const HELP = `tm — task-manage のワークスペースを読む・整理する CLI

ファイルを直接書き換えず、必ずこの CLI を通す。書く操作はアプリと同じ規則で確かめ、
1 回の実行がアプリの「元に戻す」1 回になる。アプリが起動していれば変更はアプリに渡り、
画面に「（--actor）が N 件を整理しました（--reason）」と出る。

■ 生成 AI から使うときの手順（推奨）
  共通: 最初に tm info（Inbox・ナレッジの置き場所）。ノードは名前ではなく id で指す
        （名前は重なることがある。id は名前を変えても変わらない）。名前で指すときは、
        名前の中の / を \\/ と書く（'営業/12\\/10 定例'。出力の path と同じ書き方）。
        JSON では {"path":["営業","12/10 定例"]} でも指せる。
        書くときは操作の列をファイル（plan.json）に書き、まず --dry-run で確かめてから実行する。
        plan.json には actor（AI の名前）と reason（なぜ）を書く（アプリの通知と履歴に出る）
          tm apply plan.json --dry-run
          tm apply plan.json
  A. 新しく足す（会議のメモ・依頼から）
     tm tree --depth 2                    置き場所の候補
     tm find <語> --match name            同じものが既にないか
     tm tags                              使われているタグ（表記をそろえる）
     → add（親子は "as" と "$別名" で一度に。本文・期限・タグも付けられる）
  B. Inbox を整理する
     tm children inbox --body --body-max 400   対象を本文つきで 1 回で読む
     tm tree --depth 2 / tm tags          置き場所とタグの候補
     → move（置き場所へ）・link（ほかの親やナレッジにも）・tag・set・done・archive（不要なもの）
  C. 全体を整理する（重複・置き場所の誤り・終わったものの片付け。詳しくは下の「片付け」）
     tm git tag 整理の前                    まず、いまの時点に名前を付けておく
     tm tree --depth all --with tags,due,parents,body --body-max 200
                                          全体を 1 回で読む（大きいときは <ノード> か --depth で分ける）
     tm find --status active --due-before today    期限切れ など、条件で拾う
     tm find --stale                      止まっているもの（進め方を決める・終える・片付ける）
     tm links --broken                    行き先の無いリンク
     → move・link・unlink・order・set・tag・archive・restore
       重複は merge（1 つにまとめ、元は消える）、大きすぎる本文は split（見出しで分ける）、
       名前を変えるときは rename（リンクも直す）
     統合・分割・本文の書き換えのように情報が減りうる整理は、apply ではなく計画で行う
     （下の「計画」。欠落を機械と別の AI で確かめてから、1 回で書く）
     tm git commit -m "全体を整理"          終わったら、作業を 1 件の記録にする（区切り）
  添付（attach）は、利用者がファイルの添付や画像の貼り付けを明示的に頼んだときだけ使う。
  ファイルの中身を本文に書き写したほうがよいときも、勝手に添付しない。
  間違えたら tm log でその変更の seq を確かめ、tm undo --seq <seq> で戻す
  （戻せるのは、それより後に変更が無い CLI の変更だけ。無理に戻さず利用者に伝える）。
  失敗したら標準エラーの JSON を読み、id で指し直す（下の「エラー」）。
  1 回の apply は全部が通るか、何も書かないか。直したら同じファイルでもう一度実行してよい

■ 読む
  info                      概要（ワークスペース・Inbox・ナレッジ・件数・読み込み時の警告）
  find [語...]              探す。既定はアーカイブ済みを除き、名前順・50 件まで
      語                    名前・タグ・本文・添付ファイル名のどれかに、すべての語を含むもの
                            （全文検索）。
                            "…" で空白を含む語（シェルでは '"A B"' のように渡す）
      --match name,tags,body,attachments
                              語を探す項目を選ぶ（例: --match name で名前だけ）
      --name <語>           名前に含む（語とは別の条件。両方なら両方を満たす）
      --tag <タグ>          タグを持つ（複数はすべて）
      --status <状態>       いずれかの状態（複数可）。active は終わっていないもの全部
                            （未着手・保留・進行中。状態なしは含めない）
      --in <ノード>         そのノードの下（複数指定はどれかの下）。--depth <n> で深さまで
      --not-in <ノード>     そのノードと、その下を除く（ほかの親の下にもあっても除く）
      --due-after / --due-before / --start-after / --start-before /
      --created-after / --created-before / --completed-after / --completed-before /
      --updated-after / --updated-before <日付>
                            日付の範囲（両端を含む。その日付が無いものは除く。作成・完了は
                            日時で記録していて、日付の部分で比べる）
      --without due,start,status,tags  その項目が空のものだけ
      --today               「今日に入れる」で入れたものだけ
      --stale               止まっているもの（進行中・保留のまま 14 日以上触れていない）
      --archived            アーカイブ済みも含める
      --sort name|created|completed|updated|due  名前順（既定）・作成／完了／更新の新しい順・
                            期限の近い順
      --limit <n>           件数（既定 50。打ち切ったときは標準エラーに warning）
      --body [--body-max <文字数>]  本文も返す
  show <ノード> [--body]    1 件。添付の一覧（attachments）つき
  children <ノード> [--body] [--archived]
                            子（並び順）。order（その親の下の順番）・edgeArchived つき
  parents <ノード>          親（多親はすべて）。order・edgeArchived つき
  tree [<ノード>] [--depth <n> | all] [--archived]
                            階層（既定はルートから深さ 3）。id・name・status だけ。
                            more は畳んだ子の数、cycle は循環、repeat は多親で 2 か所目（中身は最初の所）
      --with tags,due,start,created,completed,updated,parents,attachments,path,body,links
                            各ノードに項目を足す（links は本文のリンクの行き先の id）
      --body-max <文字数>   本文を切る
  path <ノード>             ルートからの名前の経路
  links <ノード>            本文のリンク: out（このノードから。行き先が無いものは id が null）・
                            in（このノードへのリンクを持つノードと行）・broken（行き先が無いもの）
  links --broken [<ノード>]  行き先の無いリンクを、全体から（ノードを挙げればその本文だけ）
  attachments <ノード>      添付（name・size・path（絶対パス）・exists）
  tags                      使われているタグと件数
  stats                     ワークスペースの形の数（名前は出さない）: 件数・状態の内訳・多親・
                            子の数・深さ・循環・タグ・日付。共有して相談するとき用
  log [--limit <n>]         最近の変更（新しい順。seq・いつ・誰が（origin が cli 以外は画面の操作）・
                            なぜ・何件）。いちばん上が、次に undo で戻る変更

■ 書く（どれも --dry-run・--reason <理由>・--actor <名前> を取る）
  add <名前> [--to <親>]    足す（既定は Inbox）。--status --start --due --tag（複数可）
                            --body <本文> / --body-file <ファイル | ->
  move <ノード> --to <親> [--from <親>]  移す（親が複数のノードは --from で移動元）
  link <ノード> --to <親>   親を追加する（ほかの親の下にも置く。knowledge でナレッジにも置く）
  unlink <ノード> --from <親>  その親から外す（親が 1 つのときは外せない。移すなら move）
  order <ノード> [--in <親>]   その親の下の並び順を変える
  並び順（add・move・link・order）: --before <兄弟> / --after <兄弟> / --first / --last
                            （既定は末尾）
  tag <ノード> +<タグ> -<タグ>  タグを足す・外す
  done <ノード>...          完了にする
  set <ノード>              項目を変える: --name（名前だけ。リンクも直すなら rename）--status --start --due --tags a,b（置き換え）
                            --body / --body-file（本文の置き換え）
                            --append / --append-file（本文の末尾に段落として足す）。none で値を外す
                            --today / --no-today（「今日に入れる」・外す。外すまで次の日にも残る）
                            （複数行の本文は --body-file・--append-file か apply の JSON で渡す。
                            シェルの引数の \\n は改行にならない）
  attach <ノード> <ファイル>...  ファイルを添付する（ノードの添付の一覧に足す）。
                            利用者が明示的に頼んだときだけ使う
      --image               添付ではなく本文の画像として置く（assets/ へ。本文の参照を返す）
      --append              --image と一緒に。本文の末尾に画像を足す
  rename <ノード> <新しい名前>  名前を変え、そのノードを指す [[…]] リンクを新しい名前に書き換える
                            （名前が重なるときは [[親/名前]]。ほかのリンクの行き先も変えない）
  merge <ノード>... --into <行き先>  統合する。行き先の本文の後に「## 元の名前」と元の本文を足し、
                            タグは合わせ、状態・日付は行き先に無いものだけ移す。添付と本文の画像は
                            行き先にコピーし、子は行き先の下へ。元へのリンクは行き先へ付け替え、
                            元のノードは消す（ファイルはごみ箱へ。元に戻すで戻る）。移らなかった値
                            （違う状態・日付・置き場所・作成日など）は「> 統合前: …」の 1 行に残す
      --keep-places         元の置き場所（親）にも行き先を置く（既定は置かない）
                            断る: 元がいちばん上・Inbox・ナレッジ、行き先が元の下、リッチテキストの本文
  split <ノード> [--level <n>] [--as children|siblings] [--in <親>]
                            本文を見出しで分ける。見出しごとに、見出しを名前・その下を本文にした
                            ノードを作り（タグは写す）、元の本文のその部分を - [[新しいノード]] にする。
                            既定は、いちばん浅い見出しで、子として作る（siblings は同じ親の下、元の直後）
                            断る: 見出しが無い、分ける部分に画像・添付の参照がある、リッチテキストの本文
  move-attachment <ノード> <添付の名前>... --to <ノード>  添付を別のノードへ移す（--all で全部）。
                            ファイルは移動先にコピーし、移動元のファイルは消さない（元に戻せるように）
  archive <ノード> [--from <親>]  アーカイブ（--from はその親の下だけ）
  restore <ノード> [--from <親>]  アーカイブから戻す
  undo [--seq <n>]          CLI の変更を元に戻す（アプリの「元に戻す」と同じ履歴の、いちばん上の段）。
                            いちばん上が画面での操作なら断る（人の操作は戻さない）。
                            --seq は tm log の番号。その変更がいちばん上のときだけ戻す（推奨）
  redo [--seq <n>]          undo で戻した CLI の変更をやり直す
  apply <ファイル | - | JSON>  操作の列（JSON）を 1 回で実行する。途中で 1 つでも断られたら
                            何も書かない（- は標準入力。'[...]' のように JSON をそのまま渡してもよい）
  完全な削除・複製は CLI ではできない（人がアプリで行う。merge で統合した元だけは消える）
  書く操作（undo・redo も）は、変更の記録（tm git）に残る。同じ --actor の続きの操作は
  1 件にまとまり、切れ目（書く人が変わる・5 分止まる・30 分たつ・tm git commit）で記録される

■ 計画（tm plan。情報が減りうる整理は、これで行う）
  役割: 計画を書く AI（あなた）／意味を確かめる別の AI（別の会話・できれば別のモデル）／
        了承する人。人には計画の全件ではなく、説明（捨てるもの・食い違い・書き換え）を見せる
  1. tm plan init plan.json     雛形を作る（base にいまの時点が入る。これより後に人が変えた
                                ノードに計画が触れると止まる）
  2. plan.json を書く:
     { "version":1, "id":…, "base":…, "actor":"Claude", "reason":"この整理を一言で",
       "groups":[ { "intent":"このまとまりで何をしたいか（人が読む）",
                    "ops":[ apply と同じ操作 ],
                    "map":[ {"from":<元>, "to":[<行き先>…]} ],
                    "drop":[ {"from":<元>, "fact"|"point":"…" か "all":true, "why":"なぜ捨ててよいか"} ] } ] }
     - 意図ごとにまとまりを分ける。$別名 はまとまりをまたいで使える。全部を順に当てて 1 回で書く
     - map: 元の情報をほかのノードへ移したとき、その行き先。merge・split・move-attachment の
       行き先と、自分の本文に残した分は書かなくてよい（tm が埋める）
     - drop: 捨てると決めたもの。理由（why）は必須。人がいちばん先に読む
  3. tm plan check plan.json    書かずに当ててみて確かめる（--pretty で人が読む形）。断る理由:
     STALE（base のあとに人が変えた）・UNMAPPED（消えるのに行き先が無い）・
     LOST（URL・数値・日付・コード・タグ・添付・リンク・置き場所が、行き先にも drop にも無い）・
     NEEDS_REVIEW（本文を書き換えた元がある。意味の確認が要る）・SEMANTIC（確認で挙がった問題）
     各問題の fix に直し方、next に次にすることが書いてある。直すのは計画ファイル
  4. 本文を書き換えた元があれば（NEEDS_REVIEW）、意味の確認:
     tm plan review plan.json --prompt   の出力を、そのまま別の会話の AI に渡す（意図は渡さない）
     返った JSON を answer.json に保存し、tm plan review plan.json --answer answer.json
     （引用が後の本文に無いなど答えの誤りは断る。確認した AI に返して答え直してもらう）。
     確認で挙がった問題（意味が変わった・無くなった・食い違い・指す先が切れた）は、本文を
     直す（確認をやり直す）か、捨ててよいものを drop に {"from","point","why"} で書く
  5. check が通ったら、人に説明する（explain の drops → conflicts → rewritten → carried の順。
     groups の intent と一緒に）。了承を得てから:
  6. tm plan apply plan.json    check をもう一度通してから 1 回の操作で書く（1 回の「元に戻す」）。
     記録の見出しは「計画: <reason>」、本文に意図・捨てたもの・確認した AI、計画ファイル全体を
     記録に添える。tm plan show <時点> で読める
  小さな変更（数件の move・tag・add など、情報が減らないもの）は apply のままでよい

■ 片付け（散らかったワークスペースを整える手順。上の C の詳しい版）
  0. 前に: tm info で置き場所を知る。tm git tag 整理の前 で、いまの時点に名前を付ける
  1. 読む: tm tree --depth all --with tags,due,parents,body,links --body-max 200
     （大きいときは tm tree <ノード> で枝ごとに。Inbox は tm children inbox --body）
  2. 探す（何を）:
     重複      名前が似ている・同じ URL や日付・同じ会議の議事録。tm find <語> --match name、
               本文の語で tm find <URL や固有の語>。どちらを残すかは tm links <ノード> の in
               （リンク元が多い方）と本文の長さで決める
     陳腐化    tm find --status active --due-before today（期限切れで進んでいない）・
               tm find --stale（止まっている）・完了したのに残っている作業
     誤配置    親の主題と合わない・ナレッジに作業が混ざる・作業にナレッジが埋もれている
     Inbox     tm children inbox。既にある置き場所へ
     切れた所  tm links --broken
  3. 決める（どうする）:
     重複 → merge（元の本文は「## 元の名前」で残る）。中身が違えば統合せず link でつなぐ
     陳腐化 → done か archive（消さない）。要るか要らないかを決められないものは、聞く一覧へ
     誤配置 → move（ほかの親の下にも要るなら link）
     Inbox → 合う置き場所へ move。合う所が無いものは、勝手に親を作らず聞く一覧へ
     切れたリンク → 行き先が分かれば本文のリンクを直す（set の body）。分からなければ聞く一覧へ
  4. 書く: 情報が減らない操作（move・link・tag・done・archive）は apply。統合・分割・本文の
     書き換えは計画（上の「計画」）。意図ごとにまとまりを分ける（例: 重複の統合／古い作業の
     片付け／Inbox の仕分け）。1 回の計画は人が読める大きさに（目安 30 ノードまで。多ければ分ける）
  5. 伝える: 何をしたか（意図ごと）・捨てたもの・聞く一覧を、利用者に短く伝える。
     画面の「変更の履歴」（Ctrl+H）にも、計画ごとに意図が出て、捨てたもの（確認で挙がった
     要点には印）を開いて読め、そこからノードを開ける。戻すのも、その行の「この変更の前に戻す」で 1 回
  しないこと:
     - 頼まれずに本文を要約・言い換えしない（統合でも、元の文はそのまま運ぶ）
     - どちらが正しいか・要るか要らないかの判断を、勝手に決めない（聞く一覧にする）
     - 完全には消さない（CLI ではできない。archive か merge）
     - 新しい置き場所（親）を、利用者に聞かずに作らない
     - 頼まれずに添付しない

■ 変更の記録（tm git。git と同じ書き方。くわしくは tm git help）
  ワークスペースの変更は、画面の操作も CLI の操作も外での変更も、内部の git リポジトリに
  記録される（利用者の .git には触れない。消さない）。同じ人の続きの変更は 1 件にまとまり、
  書く人が変わる・外の変更・5 分止まる・30 分たつ・commit・tag・restore・revert で切れる
  git tree [-n <数>] [--under=<ノード>]   記録の流れ（見出し・誰が・どこから・何ノード）
  git log [--oneline] [-n <数>] [--since=…] [--author=…] [--grep=…] [-S<文字>]
          [--under=<ノード>] [-- <ノード>]
  git show <時点> [-p]       記録 1 件（変わったノード）。<時点>:<ノード> でその時点のファイル
  git diff [<時点> [<時点>]] [--nodes | --stat | --name-status] [-- <ノード>]
  git grep [-F] [-i] <文字> [<時点>]   その時点の中を探す
  git status                 まだ記録していない変更（記録を待っている変更も）
  git commit [-m <見出し>]   記録を待っている変更を、いま 1 件の記録にする（作業の区切りに）
  git tag <名前> [<時点>]    時点に名前を付ける（大きな整理の前に）。git tag -l で一覧
  git restore --source=<時点> [--under=<ノード>] [--dry-run] [-- <ノード>...]
                            その時点の姿へ戻す（--under はそのノードの配下だけ、ノードを
                            挙げればそれだけ）。1 件の記録として足すので前の記録は残り、
                            アプリの「元に戻す」でも戻せる
  git revert <時点> [--under=<ノード>] [--dry-run]
                            その記録の変更だけを取り消す（その後に変わっていれば断る）
  時点: ハッシュ・HEAD・HEAD~3・タグの名前・@{2026-12-01 09:00}・latest
  出力は既定で git と同じ形の文字。--json で JSON

■ apply の JSON
  { "actor": "Claude", "reason": "Inbox を整理", "ops": [ {op}, ... ] }   （配列だけでも可）
  {"op":"add", "name":…, "to"?:…, "status"?, "start"?, "due"?, "tags"?:[…], "body"?, "as"?:"別名",
               "before"?|"after"?:<兄弟> | "first"?:true | "last"?:true}
  {"op":"move", "node":…, "to":…, "from"?:…, 並び順?}
  {"op":"link", "node":…, "to":…, 並び順?}
  {"op":"unlink", "node":…, "from":…}
  {"op":"order", "node":…, "in"?:…, 並び順}
  {"op":"tag", "node":…, "add"?:[…], "remove"?:[…]}
  {"op":"done", "node":…}
  {"op":"set", "node":…, "name"?, "status"?, "start"?, "due"?, "tags"?:[…], "today"?:true|false,
               "body"?}
  {"op":"rename", "node":…, "name":…}
  {"op":"merge", "nodes":[…], "into":…, "keepPlaces"?:true}
  {"op":"split", "node":…, "level"?:2, "as"?:"children"|"siblings", "in"?:…}
  {"op":"move-attachment", "node":…, "files"?:[名前…], "all"?:true, "to":…}
  rename・merge・split の結果には、書き換えたリンク（relinked: [{id,count}]）と、書き換えても
  行き先を保てなかったリンク（unresolved: [{id,text}]）が付く
  {"op":"archive", "node":…, "from"?:…}
  {"op":"restore", "node":…, "from"?:…}
  {"op":"set", …, "bodyAppend":"本文の末尾に足す文"}            （body と一緒には使えない）
  {"op":"attach", "node":…, "files":["ファイルのパス", …], "image"?:true, "append"?:true}
                            （同じ実行で add するノードには添付できない。先に add を実行する）
  "as" で付けた別名は、後の操作で "$別名" と指せる（足したノードの下に足す など）。
  操作は順に当てる。後の操作は前の操作の結果を見る

■ 本文
  Markdown で書く（見出し・箇条書き・チェックリスト - [ ]・表・コードなど）。
  画像: 先に tm attach <ノード> <画像> --image で置き、返る参照 ![説明](./assets/名前) を書く
        （--append なら本文の末尾に足すところまで行う）。外部の URL の画像も ![](https://…) で書ける
  ほかのノードへのリンク: [[名前]]、名前が重なるときは [[親の名前/名前]]
  リッチテキスト（format: quill）のノードの本文は、CLI では読めるが変えられない

■ 値
  ノード    id（推奨）・root・inbox・knowledge・名前・「親/子」の経路（上の方は省ける）
  状態      open（未着手）・pending（保留）・in progress（進行中）・completed（完了）・
            canceled（キャンセル）・none（なし）。日本語の名前も可。
            find だけ active（未完了: 終わっていないもの全部）
  日付      YYYY-MM-DD（YYYY/MM/DD も可）。読むときは today・yesterday・tomorrow・+7d・-3d も可

■ 出力
  標準出力に JSON（既定）。--ndjson は 1 行 1 件、--pretty は人が読む形。
  文字コードは UTF-8。Windows のコマンドプロンプト・PowerShell から tm で呼ぶと、そのときの
  コードページ（日本語版の既定は CP932）で書く。--encoding utf8|cp932（環境変数 TM_ENCODING）で
  決められる。生成 AI などから出力を UTF-8 で読むときは --encoding utf8 を付ける
  （Git Bash からは既定で UTF-8）。標準入力は UTF-8・CP932 のどちらでも読む。
  --fields id,name,… で項目を絞る（find・children）
  要約の項目: id・name・path・file・parents[{id,name,order}]・children（子の数）・attachments（数）・
  status・tags・start・due・created（作成の日時）・completed（完了にした日時）・
  updated（最後に変えた日時）・
  today（「今日に入れる」で入れた日）・archived・
  kind（inbox / knowledge）
  書く操作: {"mode": "app" | "direct" | "dry-run" | "files", "results": [{"op","id","name",…}]}
            （attach --image は results に markdown（本文に書く参照）。files は画像を置いただけ）

■ エラー（標準エラーに 1 行の JSON）
  {"error": {"code", "message", "candidates"?: [{"id","path"}], "index"?: 何件目（0 から）}}
  終了コード 0 成功 / 1 失敗 / 2 使い方の誤り（USAGE）/ 3 見つからない（NOT_FOUND）/
  4 候補が複数（AMBIGUOUS: candidates の id で指し直す）/
  5 競合（CONFLICT: 循環・重複・最後の親・ほかの tm が書き込み中・アプリが断った）

■ 共通
  --ws <登録名 | フォルダー>   対象のワークスペース（既定は TM_WORKSPACE、なければアプリで
                              開いているもの）。アプリに登録されたものだけを扱う
  TM_ACTOR                    --actor の既定（無ければ CLI）
  tm help                     この説明`;

/** `--key value`・`--key=value`・`--flag` を読む。値を取らない名前は `flags`。 */
function parseArgs(argv, flags) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const key = arg.slice(2, eq === -1 ? undefined : eq);
    let value;
    if (eq !== -1) value = arg.slice(eq + 1);
    else if (flags.has(key)) value = true;
    else {
      value = argv[index + 1];
      if (value === undefined) throw new CliError("USAGE", `--${key} に値がありません`);
      index += 1;
    }
    if (key in options) options[key] = [].concat(options[key], value);
    else options[key] = value;
  }
  return { positional, options };
}

const FLAGS = new Set([
  "ndjson",
  "pretty",
  "help",
  "archived",
  "dry-run",
  "first",
  "last",
  "today",
  "no-today",
  "stale",
]);
/** `show --body` は値を取らない（ほかのコマンドの `--body` は本文の値）。 */
const COMMAND_FLAGS = {
  show: ["body"],
  find: ["body"],
  children: ["body"],
  attach: ["image", "append"],
  merge: ["keep-places"],
  "move-attachment": ["all"],
  links: ["broken"],
  plan: ["prompt"],
};
const list = (value) =>
  value === undefined
    ? []
    : []
        .concat(value)
        .flatMap((item) => String(item).split(","))
        .map((item) => item.trim())
        .filter(Boolean);
const integer = (value, name) => {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0)
    throw new CliError("USAGE", `--${name} には 0 以上の整数を指定してください`);
  return number;
};

/** 登録済みのワークスペースの一覧と、開いているもの（アプリの `meta.json`）。 */
function readAppSettings(env, runtime) {
  const { directory } = appDataDirectory({ env, ...runtime });
  try {
    const data = JSON.parse(fs.readFileSync(path.join(directory, "meta.json"), "utf8"));
    return {
      directory,
      workspaces: Array.isArray(data.workspaces) ? data.workspaces : [],
      active: data.activeWorkspace ?? null,
    };
  } catch {
    return { directory, workspaces: [], active: null };
  }
}

/**
 * 対象のワークスペースを決める。`--ws` は登録名（label）かフォルダー。
 * アプリに登録されたワークスペースだけを扱う（思わぬフォルダーを読まないため）。
 */
function resolveWorkspace(options, env, runtime) {
  const settings = readAppSettings(env, runtime);
  const wanted = options.ws ?? env.TM_WORKSPACE ?? settings.active;
  if (!wanted)
    throw new CliError(
      "USAGE",
      "ワークスペースが決まりません。--ws で指定するか、アプリでワークスペースを開いてください"
    );
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const byLabel = settings.workspaces.find((item) => item.label && item.label === wanted);
  const registered = byLabel ?? settings.workspaces.find((item) => same(item.path, wanted));
  if (!registered && !(settings.active && same(settings.active, wanted)))
    throw new CliError("NOT_FOUND", `アプリに登録されていないワークスペースです: ${wanted}`, {
      registered: settings.workspaces.map((item) => ({
        label: item.label ?? null,
        path: item.path,
      })),
    });
  const workspacePath = path.resolve(registered?.path ?? wanted);
  if (!fs.existsSync(path.join(workspacePath, "_workspace.md")))
    throw new CliError("NOT_FOUND", `ワークスペースのフォルダーが見つかりません: ${workspacePath}`);
  return {
    path: workspacePath,
    label: registered?.label ?? null,
    dataDirectory: settings.directory,
    registered: settings.workspaces.map((item) => ({
      label: item.label ?? null,
      path: item.path,
      active: Boolean(settings.active && same(item.path, settings.active)),
    })),
  };
}

/**
 * ノードの本文のリンク（行き先の id。無ければ null）。行き先の決め方は画面と同じ。
 * @returns {Promise<{ text: string, id: string | null, line: number }[]>}
 */
async function outLinks(ctx, id) {
  if (id === ctx.graph.rootId && !ctx.loaded.locations.get(id)) return [];
  const body = await ctx.bodyOf(id);
  if (!body.includes("[[")) return [];
  ctx.linkPool ??= linkQuery.candidates(ctx.graph);
  return linkQuery.linksIn(body).map((link) => ({
    text: link.text,
    id: linkQuery.resolveLinkTarget(ctx.graph, link.text, id, ctx.linkPool) ?? null,
    line: body.slice(0, link.index).split("\n").length,
  }));
}

/** 対象のワークスペースを決めて、索引の置き場所を決める。 */
function locateWorkspace(options, env, runtime) {
  const workspace = resolveWorkspace(options, env, runtime);
  setIndexRoot(
    env.TASK_MANAGE_INDEX === "off" ? null : path.join(workspace.dataDirectory, "index")
  );
  return workspace;
}

async function openContext(workspace, env) {
  // 読むだけ。アプリの読み込み（openWorkspace）と違い、修復を書き戻さない。
  const loaded = await loadWorkspace(workspace.path, { lazy: true });
  const { graph, locations } = loaded;
  const relFile = (id) => {
    const location = locations.get(id);
    return location ? [location.dir, location.file].filter(Boolean).join("/") : undefined;
  };
  /** 先に読んでおいた本文（`preload`）。 */
  const loadedBodies = new Map();
  const bodyOf = async (id) => {
    if (loadedBodies.has(id)) return loadedBodies.get(id);
    const node = graph.nodes[id];
    const location = locations.get(id);
    if (!location) return "";
    if (node.bodyLoaded !== false) return plainText(node.body);
    return plainText((await readBody(workspace.path, node, location)).body);
  };
  /** いくつもの本文を使う前に、並べて読んでおく（1 件ずつ待たない）。 */
  const preload = (ids) =>
    mapLimit([...new Set(ids)], READ_CONCURRENCY, async (id) => {
      if (graph.nodes[id] && !loadedBodies.has(id)) loadedBodies.set(id, await bodyOf(id));
    });
  /** 索引で探す（語 → ノード）。使えなければ null。 */
  const search = (words, columns) =>
    searchNodes({ ...loaded, workspacePath: workspace.path }, words, { columns });
  /** 本文に `[[` を含むノード（索引を使えなければ全部）。本文も読んでおく。 */
  const linkSources = async () => {
    const hits = await search(["[["], ["body"]);
    const ids = Object.keys(graph.nodes).filter((id) => !hits || hits.get("[[").has(id));
    await preload(ids);
    return ids;
  };
  const ref = (text) => {
    try {
      return query.resolveRef(graph, text);
    } catch (error) {
      if (error instanceof query.QueryError)
        throw new CliError(error.code, error.message, error.detail);
      throw error;
    }
  };
  /** 添付の一覧。`path` は絶対パス（ノードのフォルダーの外を指すものは出さない）。 */
  const attachmentsOf = (id) => {
    const location = locations.get(id);
    if (!location || location.memo) return [];
    const dir = absoluteDir(workspace.path, location);
    return (graph.nodes[id].attachments ?? [])
      .map((item) => {
        const file = path.resolve(dir, item.relativePath ?? "");
        if (!file.startsWith(dir + path.sep)) return null;
        return {
          name: item.name,
          size: item.size ?? null,
          modified: item.modifiedAt ?? null,
          relativePath: item.relativePath,
          path: file,
          exists: fs.existsSync(file),
        };
      })
      .filter(Boolean);
  };
  return {
    workspace,
    graph,
    loaded,
    relFile,
    bodyOf,
    preload,
    search,
    linkSources,
    ref,
    env,
    attachmentsOf,
  };
}

/** 書く操作の共通（`--dry-run`・`--reason`・`--actor`）。 */
async function write(ctx, options, ops) {
  const actor = options.actor ?? ctx.env.TM_ACTOR;
  return applyOps(ctx, ops, {
    dryRun: Boolean(options["dry-run"]),
    actor: actor === undefined ? undefined : String(actor),
    reason: options.reason === undefined ? undefined : String(options.reason),
    dataDirectory: ctx.workspace.dataDirectory,
  });
}

/** `--body`・`--body-file`（`-` で標準入力）。 */
function bodyOption(options, io) {
  if (options["body-file"] !== undefined) {
    const file = String(options["body-file"]);
    return file === "-" ? io.readStdin() : fs.readFileSync(path.resolve(file), "utf8");
  }
  return options.body === undefined ? undefined : String(options.body);
}

/** `add`・`set` の項目のオプション。 */
function fieldOptions(options, io) {
  /** @type {Record<string, any>} */
  const fields = {};
  for (const key of ["name", "status", "start", "due"])
    if (options[key] !== undefined) fields[key] = String([].concat(options[key]).at(-1));
  if (options.today) fields.today = true;
  if (options["no-today"]) fields.today = false;
  const tags = options.tags ?? options.tag;
  if (tags !== undefined) fields.tags = list(tags);
  const body = bodyOption(options, io);
  if (body !== undefined) fields.body = body;
  if (options["append-file"] !== undefined) {
    const file = String(options["append-file"]);
    fields.bodyAppend = file === "-" ? io.readStdin() : fs.readFileSync(path.resolve(file), "utf8");
  } else if (options.append !== undefined) fields.bodyAppend = String(options.append);
  return fields;
}

/** `--before`・`--after`・`--first`・`--last`（並び順）。 */
function positionOptions(options) {
  /** @type {Record<string, any>} */
  const position = {};
  for (const key of ["before", "after"])
    if (options[key] !== undefined) position[key] = String([].concat(options[key]).at(-1));
  for (const key of ["first", "last"]) if (options[key]) position[key] = true;
  return position;
}

/**
 * 日付の指定を YYYY-MM-DD にする。`today`・`yesterday`・`tomorrow`・`+7d`・`-3d`
 * （今日からの日数）も使える。
 */
function dayOf(value, now = new Date()) {
  const text = String(value).trim().toLowerCase();
  const relative = { today: 0, yesterday: -1, tomorrow: 1 }[text];
  const offset = relative ?? (/^[+-]\d+d$/.test(text) ? Number(text.slice(0, -1)) : undefined);
  if (offset !== undefined) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const pad = (n) => String(n).padStart(2, "0");
    return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  }
  const date = text.replaceAll("/", "-");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)))
    throw new CliError(
      "USAGE",
      `日付は YYYY-MM-DD・today・yesterday・tomorrow・+7d などで指定してください: ${value}`
    );
  return date;
}

const single = (value, name) => {
  if (value === undefined) throw new CliError("USAGE", `--${name} を指定してください`);
  return String([].concat(value).at(-1));
};

/** undo・redo の共通。 */
function historyCommand(ctx, direction, options) {
  const actor = options.actor ?? ctx.env.TM_ACTOR;
  return changeHistory(ctx, direction, {
    seq: integer(options.seq, "seq"),
    dryRun: Boolean(options["dry-run"]),
    actor: actor === undefined ? undefined : String(actor),
    reason: options.reason === undefined ? undefined : String(options.reason),
    dataDirectory: ctx.workspace.dataDirectory,
  });
}

/** `--body` なら本文を添える。`--body-max <文字数>` で長い本文を切る。 */
async function withBody(ctx, options, id, item) {
  if (!options.body) return item;
  const max = integer(options["body-max"], "body-max");
  const body = await ctx.bodyOf(id);
  return {
    ...item,
    body: max !== undefined && body.length > max ? `${body.slice(0, max)}…` : body,
  };
}

/** `--fields a,b` で要約を絞る。 */
function pick(item, fields) {
  if (!fields.length) return item;
  return Object.fromEntries(
    fields.filter((field) => field in item).map((field) => [field, item[field]])
  );
}

const commands = {
  async info(_args, options, ctx) {
    const { graph, workspace, loaded } = ctx;
    const nodes = Object.values(graph.nodes);
    const named = (id) => (id && graph.nodes[id] ? { id, name: graph.nodes[id].name } : null);
    return {
      workspace: { path: workspace.path, label: workspace.label },
      workspaces: workspace.registered,
      root: named(graph.rootId),
      inbox: named(graph.inboxId),
      knowledge: named(graph.knowledgeId),
      nodes: nodes.length - 1,
      archived: nodes.filter((node) => node.archived).length,
      warnings: loaded.warnings ?? [],
    };
  },

  async find(args, options, ctx) {
    const { graph } = ctx;
    const text = args.join(" ");
    const match = list(options.match);
    const unknownMatch = match.filter(
      (item) => !["name", "tags", "body", "attachments"].includes(item)
    );
    if (unknownMatch.length)
      throw new CliError("USAGE", "--match は name・tags・body・attachments の組み合わせです");
    const without = list(options.without);
    if (without.some((item) => !["due", "start", "status", "tags"].includes(item)))
      throw new CliError("USAGE", "--without は due・start・status・tags の組み合わせです");
    /** @type {Record<string, { after?: string, before?: string }>} */
    const dates = {};
    for (const field of ["due", "start", "created", "completed", "updated"])
      for (const side of ["after", "before"]) {
        const value = options[`${field}-${side}`];
        if (value === undefined) continue;
        dates[field] = { ...dates[field], [side]: dayOf(single(value, `${field}-${side}`)) };
      }
    /** @type {any} 値は findIds が確かめる（--sort は下で確かめる） */
    const filter = {
      text,
      match,
      name: options.name,
      tags: list(options.tag),
      status: list(options.status),
      in: list(options.in).map((item) => ctx.ref(item)),
      notIn: list(options["not-in"]).map((item) => ctx.ref(item)),
      dates,
      without,
      depth: integer(options.depth, "depth"),
      today: Boolean(options.today),
      stale: options.stale ? dayOf("today") : undefined,
      archived: Boolean(options.archived),
      sort: options.sort,
      limit: integer(options.limit, "limit") ?? 50,
    };
    if (filter.sort && !["name", "created", "completed", "updated", "due"].includes(filter.sort))
      throw new CliError("USAGE", "--sort は name・created・completed・updated・due のどれかです");
    let bodies;
    let hits = null;
    if (text.trim() && (!match.length || match.includes("body"))) {
      // 本文まで探す。索引で探せば、変わったノードのほかは本文を開かない。
      const columns = { name: "title", body: "body", attachments: "files" };
      hits = await ctx.search(
        query.tokenize(text).map(query.normalize).filter(Boolean),
        (match.length ? match : Object.keys(columns)).map((item) => columns[item]).filter(Boolean)
      );
    }
    if (!hits && text.trim() && (!match.length || match.includes("body"))) {
      bodies = {};
      const candidates = query.findIds(graph, { ...filter, text: "", limit: undefined });
      await ctx.preload(candidates);
      for (const id of candidates) bodies[id] = searchText(await ctx.bodyOf(id));
    }
    const fields = list(options.fields);
    const all = query.findIds(graph, { ...filter, limit: undefined }, bodies, hits);
    const ids = all.slice(0, filter.limit);
    if (ids.length < all.length)
      ctx.warn(
        `${all.length} 件のうち ${ids.length} 件で打ち切りました。--limit で増やすか、条件で絞ってください`
      );
    const items = [];
    if (options.body) await ctx.preload(ids);
    for (const id of ids)
      items.push(
        pick(
          await withBody(ctx, options, id, query.summarize(graph, id, { fileOf: ctx.relFile })),
          fields
        )
      );
    return items;
  },

  async show(args, options, ctx) {
    const id = ctx.ref(required(args, "ノード"));
    const item = {
      ...query.summarize(ctx.graph, id, { fileOf: ctx.relFile }),
      attachments: ctx.attachmentsOf(id),
    };
    return withBody(ctx, options, id, item);
  },

  async children(args, options, ctx) {
    const id = ctx.ref(required(args, "ノード"));
    // 並び順（order）と、この親の下だけのアーカイブ（edgeArchived）も添える。
    const items = [];
    const children = query.childrenOf(ctx.graph, id, { archived: Boolean(options.archived) });
    if (options.body) await ctx.preload(children.map(({ node }) => node.id));
    for (const { node, link } of children)
      items.push(
        pick(
          await withBody(ctx, options, node.id, {
            ...query.summarize(ctx.graph, node.id, { fileOf: ctx.relFile }),
            order: link.order ?? 0,
            edgeArchived: Boolean(link.archived),
          }),
          list(options.fields)
        )
      );
    return items;
  },

  async stats(_args, _options, ctx) {
    return query.statsOf(ctx.graph, dayOf("today"));
  },

  async tags(_args, options, ctx) {
    /** @type {Map<string, number>} */
    const counts = new Map();
    for (const node of Object.values(ctx.graph.nodes)) {
      if (!options.archived && node.archived) continue;
      for (const tag of node.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  },

  async parents(args, _options, ctx) {
    const id = ctx.ref(required(args, "ノード"));
    return (ctx.graph.nodes[id].parents ?? [])
      .filter((parent) => ctx.graph.nodes[parent.id])
      .map((parent) => ({
        ...query.summarize(ctx.graph, parent.id, { fileOf: ctx.relFile }),
        order: parent.order ?? 0,
        edgeArchived: Boolean(parent.archived),
      }));
  },

  async attachments(args, _options, ctx) {
    const id = ctx.ref(required(args, "ノード"));
    return ctx.attachmentsOf(id);
  },

  async tree(args, options, ctx) {
    const id = args.length ? ctx.ref(args[0]) : ctx.graph.rootId;
    const depth = options.depth === "all" ? Infinity : (integer(options.depth, "depth") ?? 3);
    const tree = query.treeOf(ctx.graph, id, { depth, archived: Boolean(options.archived) });
    // --with で、各ノードに要約の項目（と本文）を足す。全体を 1 回で読むため。
    const extra = list(options.with);
    const allowed = [
      "tags",
      "start",
      "due",
      "created",
      "completed",
      "updated",
      "parents",
      "attachments",
      "path",
      "body",
      "links",
    ];
    if (extra.some((key) => !allowed.includes(key)))
      throw new CliError("USAGE", `--with は ${allowed.join("・")} の組み合わせです`);
    if (!extra.length) return tree;
    const max = integer(options["body-max"], "body-max");
    if (extra.includes("body") || extra.includes("links")) {
      const ids = [];
      const collect = (item) => {
        ids.push(item.id);
        item.children.forEach(collect);
      };
      collect(tree);
      await ctx.preload(ids);
    }
    const fill = async (item) => {
      if (!item.repeat && !item.cycle) {
        const summary = query.summarize(ctx.graph, item.id, { fileOf: ctx.relFile });
        for (const key of extra) {
          if (key === "body") {
            const body = await ctx.bodyOf(item.id);
            item.body = max !== undefined && body.length > max ? `${body.slice(0, max)}…` : body;
          } else if (key === "links") {
            // 本文のリンクの行き先（行き先が無いものは null）。
            item.links = (await outLinks(ctx, item.id)).map((link) => link.id);
          } else item[key] = summary[key];
        }
      }
      for (const child of item.children) await fill(child);
      return item;
    };
    return fill(tree);
  },

  async links(args, options, ctx) {
    if (options.broken) {
      // 行き先の無いリンクを、ワークスペース全体から（ノードを挙げればその本文だけ）。
      const ids = args.length ? [ctx.ref(args[0])] : await ctx.linkSources();
      const broken = [];
      for (const id of ids)
        for (const link of await outLinks(ctx, id))
          if (!link.id)
            broken.push({
              id,
              name: ctx.graph.nodes[id].name ?? "",
              text: link.text,
              line: link.line,
            });
      return broken;
    }
    const id = ctx.ref(required(args, "ノード"));
    const out = await outLinks(ctx, id);
    const incoming = [];
    for (const other of await ctx.linkSources()) {
      if (other === id) continue;
      for (const link of await outLinks(ctx, other))
        if (link.id === id)
          incoming.push({
            id: other,
            name: ctx.graph.nodes[other].name ?? "",
            text: link.text,
            line: link.line,
          });
    }
    return {
      id,
      out: out.map(({ text, id: target, line }) => ({
        text,
        id: target,
        name: target ? (ctx.graph.nodes[target].name ?? "") : null,
        line,
      })),
      in: incoming,
      broken: out.filter((link) => !link.id).map((link) => link.text),
    };
  },

  async path(args, _options, ctx) {
    const id = ctx.ref(required(args, "ノード"));
    return { id, path: query.namePath(ctx.graph, id) };
  },

  async log(_args, options, ctx) {
    const steps = await readRecentSteps(ctx.workspace.path, integer(options.limit, "limit") ?? 20);
    return steps.map((step) => ({
      seq: step.seq,
      at: step.meta?.at ?? null,
      origin: step.meta?.origin ?? null,
      actor: step.meta?.actor ?? null,
      reason: step.meta?.reason ?? null,
      nodes: step.nodes.length,
    }));
  },

  add(args, options, ctx) {
    const name = args.join(" ");
    if (!name.trim()) throw new CliError("USAGE", "名前を指定してください");
    /** @type {Record<string, any>} */
    const op = { op: "add", ...fieldOptions(options, ctx.io), ...positionOptions(options), name };
    if (options.to !== undefined) op.to = single(options.to, "to");
    return write(ctx, options, [op]);
  },

  move(args, options, ctx) {
    /** @type {Record<string, any>} */
    const op = {
      op: "move",
      node: required(args, "ノード"),
      to: single(options.to, "to"),
      ...positionOptions(options),
    };
    if (options.from !== undefined) op.from = single(options.from, "from");
    return write(ctx, options, [op]);
  },

  link(args, options, ctx) {
    return write(ctx, options, [
      {
        op: "link",
        node: required(args, "ノード"),
        to: single(options.to, "to"),
        ...positionOptions(options),
      },
    ]);
  },

  unlink(args, options, ctx) {
    return write(ctx, options, [
      { op: "unlink", node: required(args, "ノード"), from: single(options.from, "from") },
    ]);
  },

  tag(args, options, ctx) {
    const [node, ...changes] = args;
    required([node], "ノード");
    const add = [...changes.filter((item) => !item.startsWith("-")), ...list(options.add)]
      .map((item) => item.replace(/^\+/, ""))
      .filter(Boolean);
    const remove = [
      ...changes.filter((item) => item.startsWith("-")).map((item) => item.slice(1)),
      ...list(options.remove),
    ].filter(Boolean);
    if (!add.length && !remove.length)
      throw new CliError("USAGE", "足すタグ（+タグ）か外すタグ（-タグ）を指定してください");
    return write(ctx, options, [{ op: "tag", node, add, remove }]);
  },

  done(args, options, ctx) {
    required(args, "ノード");
    return write(
      ctx,
      options,
      args.map((node) => ({ op: "done", node }))
    );
  },

  set(args, options, ctx) {
    return write(ctx, options, [
      { op: "set", node: required(args, "ノード"), ...fieldOptions(options, ctx.io) },
    ]);
  },

  order(args, options, ctx) {
    /** @type {Record<string, any>} */
    const op = { op: "order", node: required(args, "ノード"), ...positionOptions(options) };
    if (options.in !== undefined) op.in = single(options.in, "in");
    return write(ctx, options, [op]);
  },

  restore(args, options, ctx) {
    /** @type {Record<string, any>} */
    const op = { op: "restore", node: required(args, "ノード") };
    if (options.from !== undefined) op.from = single(options.from, "from");
    return write(ctx, options, [op]);
  },

  undo(_args, options, ctx) {
    return historyCommand(ctx, "undo", options);
  },

  redo(_args, options, ctx) {
    return historyCommand(ctx, "redo", options);
  },

  attach(args, options, ctx) {
    const [node, ...files] = args;
    required([node], "ノード");
    if (!files.length) throw new CliError("USAGE", "添付するファイルを指定してください");
    if (options.append && !options.image)
      throw new CliError("USAGE", "--append は --image と一緒に使います（本文の末尾に画像を足す）");
    return write(ctx, options, [
      { op: "attach", node, files, image: Boolean(options.image), append: Boolean(options.append) },
    ]);
  },

  archive(args, options, ctx) {
    /** @type {Record<string, any>} */
    const op = { op: "archive", node: required(args, "ノード") };
    if (options.from !== undefined) op.from = single(options.from, "from");
    return write(ctx, options, [op]);
  },

  rename(args, options, ctx) {
    const [node, ...rest] = args;
    required([node], "ノード");
    const name = rest.join(" ");
    if (!name.trim()) throw new CliError("USAGE", "新しい名前を指定してください");
    return write(ctx, options, [{ op: "rename", node, name }]);
  },

  merge(args, options, ctx) {
    required(args, "統合するノード");
    /** @type {Record<string, any>} */
    const op = { op: "merge", nodes: args, into: single(options.into, "into") };
    if (options["keep-places"]) op.keepPlaces = true;
    return write(ctx, options, [op]);
  },

  split(args, options, ctx) {
    /** @type {Record<string, any>} */
    const op = { op: "split", node: required(args, "ノード") };
    if (options.level !== undefined) op.level = integer(options.level, "level");
    if (options.as !== undefined) op.as = single(options.as, "as");
    if (options.in !== undefined) op.in = single(options.in, "in");
    return write(ctx, options, [op]);
  },

  "move-attachment"(args, options, ctx) {
    const [node, ...files] = args;
    required([node], "ノード");
    if (!files.length && !options.all)
      throw new CliError("USAGE", "移す添付の名前か --all を指定してください");
    /** @type {Record<string, any>} */
    const op = { op: "move-attachment", node, to: single(options.to, "to") };
    if (options.all) op.all = true;
    else op.files = files;
    return write(ctx, options, [op]);
  },

  plan(args, options, ctx) {
    return planCommand(args, options, ctx);
  },

  apply(args, options, ctx) {
    const source = required(args, "操作の列（ファイル・- で標準入力・JSON そのもの）");
    let data;
    try {
      // JSON をそのまま渡してもよい（[ か { で始まるもの）。
      const inline = /^\s*[[{]/.test(source);
      const text = inline
        ? source
        : source === "-"
          ? ctx.io.readStdin()
          : fs.readFileSync(path.resolve(source), "utf8");
      data = JSON.parse(text);
    } catch (error) {
      throw new CliError("USAGE", `操作の列を読めませんでした: ${error.message}`);
    }
    const ops = Array.isArray(data) ? data : data?.ops;
    const merged = {
      ...options,
      reason: options.reason ?? (Array.isArray(data) ? undefined : data?.reason),
      actor: options.actor ?? (Array.isArray(data) ? undefined : data?.actor),
    };
    return write(ctx, merged, ops);
  },
};

function required(args, label) {
  if (!args[0]) throw new CliError("USAGE", `${label}を指定してください`);
  return args[0];
}

/** 人が読む形。一覧は 1 行 1 件、木は字下げ。 */
function pretty(value) {
  if (Array.isArray(value)) return value.map((item) => prettyLine(item)).join("\n");
  if (value && typeof value.mode === "string" && value.history) {
    const verb = value.history === "undo" ? "元に戻" : "やり直";
    const head = {
      "dry-run": `${verb}す変更（--dry-run。まだ${verb}していません）`,
      app: `アプリで${verb}しました`,
      direct: `ワークスペースで${verb}しました`,
    }[value.mode];
    const step = value.step;
    return `${head}\n  ${step.seq} 番  ${[step.at, step.actor, step.reason, `${step.nodes} 件`].filter(Boolean).join("  ")}`;
  }
  if (value && typeof value.mode === "string" && Array.isArray(value.results)) {
    const head = {
      "dry-run": "書かずに確かめました（--dry-run）",
      app: "アプリに渡して実行しました",
      files: "ファイルを置きました（本文には書いていません。markdown を本文に書く）",
      direct: "ワークスペースに書きました",
    }[value.mode];
    const lines = value.results.flatMap((item) => [
      `  ${item.op}  ${item.name ?? ""}  ${item.id}`,
      ...(item.markdown ?? []).map((text) => `    ${text}`),
    ]);
    const recorded = value.recorded
      ? [`記録: ${value.recorded.short}（tm git show ${value.recorded.short}）`]
      : [];
    return [head, ...lines, ...(value.undo ? [value.undo] : []), ...recorded].join("\n");
  }
  if (value && Array.isArray(value.children) && "id" in value && !("path" in value)) {
    const lines = [];
    const walk = (node, depth) => {
      const mark = node.cycle
        ? " ↻"
        : node.repeat
          ? " （ほかの場所にもある。中身は先に出した所）"
          : node.more
            ? ` …(${node.more})`
            : "";
      const status = node.status ? ` [${node.status}]` : "";
      const archived = node.archived
        ? node.archived === "edge"
          ? " （この親の下ではアーカイブ）"
          : " （アーカイブ）"
        : "";
      lines.push(`${"  ".repeat(depth)}${node.name}${status}${archived}  ${node.id}${mark}`);
      node.children.forEach((child) => walk(child, depth + 1));
    };
    walk(value, 0);
    return lines.join("\n");
  }
  if (value && Array.isArray(value.path) && Object.keys(value).length === 2)
    return value.path.join(" / ");
  return Object.entries(value ?? {})
    .map(
      ([key, item]) =>
        `${key}: ${typeof item === "object" && item !== null ? JSON.stringify(item) : item}`
    )
    .join("\n");
}

function prettyLine(item) {
  if (!item || typeof item !== "object") return String(item);
  if ("seq" in item)
    return [
      `${item.seq} 番`,
      item.at,
      item.origin === "cli" ? (item.actor ?? "CLI") : "画面の操作",
      item.reason,
      `${item.nodes} 件`,
    ]
      .filter(Boolean)
      .join("  ");
  const parts = [item.path ?? item.name, item.status ? `[${item.status}]` : "", item.id]
    .filter(Boolean)
    .join("  ");
  return parts;
}

/** `_workspace.md` だけから分かるワークスペースの id。読めなければ null（全体を読んで決める）。 */
function workspaceIdOf(workspacePath) {
  try {
    const text = fs.readFileSync(path.join(workspacePath, WORKSPACE_FILE), "utf8");
    return parseNodeFile(text, { lazy: true })?.node.id.replace(/^workspace-/, "") || null;
  } catch {
    return null;
  }
}

/**
 * `tm git …`。tm 全体のオプション（--ws・--json・--encoding・--actor・--reason）だけを
 * 取り出し、残りは git の書き方として `cli/git.js` が読む。
 * @returns {Promise<string>} 標準出力に書く文字
 */
async function runGit(argv, env, runtime, io, setEncoding) {
  const { options, rest } = splitGlobalOptions(argv);
  if (options.encoding !== undefined) {
    const asked = resolveEncoding({ option: options.encoding, env });
    if (!asked)
      throw new CliError("USAGE", `--encoding は utf8 か cp932 です: ${options.encoding}`);
    setEncoding(asked);
  }
  if (["help", "--help", "-h", undefined].includes(rest[0])) {
    const { GIT_HELP } = require("./git");
    return GIT_HELP;
  }
  const workspace = locateWorkspace(options, env, runtime);
  /** @type {Promise<any> | undefined} */
  let loading;
  /** @type {any} */
  const ctx = {
    workspace,
    env,
    /** ノードの指定・配下を調べるときだけ、ワークスペースを読む。 */
    load: () =>
      (loading ??= openContext(workspace, env).then((opened) => Object.assign(ctx, opened))),
  };
  let workspaceId = workspaceIdOf(workspace.path);
  if (!workspaceId) {
    await ctx.load();
    workspaceId = ctx.graph.workspaceId;
  }
  const dataDirectory = ctx.workspace.dataDirectory;
  const actor = options.actor ?? env.TM_ACTOR;
  const repoOptions = {
    historyRoot: historyRootOf(dataDirectory),
    workspacePath: ctx.workspace.path,
    workspaceId,
    create: false,
  };
  const source = {
    actor: actor === undefined ? undefined : String(actor),
    reason: options.reason === undefined ? undefined : String(options.reason),
  };
  ctx.git = {
    source,
    /** 記録をいまのファイルにそろえてから読む。 */
    readable: async () => {
      await syncHistory(ctx, { dataDirectory });
      return openRepo(repoOptions);
    },
    /**
     * 記録を待っている変更を、いま記録する（tm git commit・tag）。
     * @param {{ cut?: boolean, subject?: string }} [options]
     */
    record: ({ cut = true, subject } = {}) => syncHistory(ctx, { dataDirectory, cut, subject }),
    /** そろえずに読む（status・時点を挙げない diff）。 */
    current: () => openRepo(repoOptions),
    change: (kind, request) => changeRevision(ctx, kind, request, { ...source, dataDirectory }),
  };
  const result = await createGitCommand(ctx)(rest);
  return options.json ? JSON.stringify(result.json, null, 2) : result.text;
}

/**
 * CLI を実行する。テストからも呼べるよう、入出力と終了コードを返す。
 *
 * @param {string[]} argv コマンド名からの引数
 * @param {{ env?: NodeJS.ProcessEnv, stdout?: (text: string) => void, stderr?: (text: string) => void,
 *   readStdin?: () => string, isPackaged?: boolean, execPath?: string }} [io]
 * @returns {Promise<number>} 終了コード
 */
async function run(argv, io = {}) {
  const env = io.env ?? process.env;
  // 出力の文字コード（Windows のコンソールから tm.cmd で呼ばれたら、そのコードページ）。
  // `--encoding` は引数を読んでから決め直す。
  let encoding = resolveEncoding({ env }) ?? "utf8";
  const writeTo = (stream) => (text) =>
    stream.write(encodeOutput(text, encoding === "cp932" && cp932Available() ? "cp932" : "utf8"));
  const stdout = io.stdout ?? writeTo(process.stdout);
  const stderr = io.stderr ?? writeTo(process.stderr);
  const runtime = { isPackaged: io.isPackaged, execPath: io.execPath };
  let format = "json";
  try {
    const [name, ...rest] = argv;
    if (name === "git") {
      format = rest.includes("--json") ? "json" : "pretty";
      const result = await runGit(rest, env, runtime, io, (asked) => (encoding = asked));
      stdout(result.endsWith("\n") || result === "" ? result : `${result}\n`);
      return EXIT.OK;
    }
    const { positional, options } = parseArgs(
      rest,
      new Set([...FLAGS, ...(COMMAND_FLAGS[name] ?? [])])
    );
    if (options.encoding !== undefined) {
      const asked = resolveEncoding({ option: options.encoding, env });
      if (!asked)
        throw new CliError("USAGE", `--encoding は utf8 か cp932 です: ${options.encoding}`);
      encoding = asked;
    }
    if (options.ndjson) format = "ndjson";
    if (options.pretty) format = "pretty";
    if (!name || name === "help" || name === "--help" || options.help) {
      stdout(`${HELP}\n`);
      return name || options.help ? EXIT.OK : EXIT.USAGE;
    }
    const command = Object.hasOwn(commands, name) ? commands[name] : null;
    if (!command) throw new CliError("USAGE", `知らないコマンドです: ${name}（tm help で一覧）`);
    /** @type {any} */
    const ctx = await openContext(locateWorkspace(options, env, runtime), env);
    ctx.io = { readStdin: io.readStdin ?? (() => decodeInput(fs.readFileSync(0))) };
    /** @type {string[]} */
    const warnings = [];
    ctx.warn = (message) => warnings.push(message);
    const result = await command(positional, options, ctx);
    // 注意は標準エラーへ（標準出力の JSON はそのまま読めるように）。
    for (const message of warnings)
      stderr(
        format === "pretty" ? `注意: ${message}\n` : `${JSON.stringify({ warning: message })}\n`
      );
    if (ctx.raw) {
      stdout(`${String(result)}\n`);
      return ctx.exitCode ?? EXIT.OK;
    }
    if (format === "ndjson")
      stdout(
        []
          .concat(result)
          .map((item) => `${JSON.stringify(item)}\n`)
          .join("")
      );
    else if (format === "pretty") stdout(`${pretty(result)}\n`);
    else stdout(`${JSON.stringify(result, null, 2)}\n`);
    return ctx.exitCode ?? EXIT.OK;
  } catch (error) {
    const code =
      error instanceof CliError || error instanceof WriteError || error instanceof GitCliError
        ? error.code
        : "ERROR";
    const payload = { error: { code, message: error.message, ...(error.detail ?? {}) } };
    if (format === "pretty") {
      const candidates =
        payload.error.candidates?.map((item) => `  ${item.path}  ${item.id}`) ?? [];
      stderr(`${[error.message, ...candidates].join("\n")}\n`);
    } else stderr(`${JSON.stringify(payload)}\n`);
    return EXIT[code] ?? EXIT.ERROR;
  }
}

module.exports = { run, parseArgs, EXIT };

if (require.main === module) {
  // 配布版（`tm.cmd`）は、画面の部分を起動せずに asar の中のこのファイルを直接動かす。
  run(process.argv.slice(2), {
    isPackaged: __dirname.split(path.sep).includes("app.asar"),
    execPath: process.execPath,
  }).then((code) => {
    process.exitCode = code;
  });
}
