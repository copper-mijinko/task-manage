# task-manage

`task-manage` は Electron と Svelte で作られた、ローカル保存型のワークスペース管理アプリです。

ワークスペース内のプロジェクト、タスク、メモはすべて同じ Node モデルで扱います。保護されたワークスペース root が1つあり、各 Node は複数の順序付き parent を持てます。これによりプロジェクトをまたぐリンクや共有された子孫を表現できます。グラフの cycle は保存できますが、自分自身への edge と重複 edge は作れません。

## Views and operations

- メイン画面は、左のサイドバー（ワークスペース・Inbox・ナレッジ・プロジェクト）、中央の一覧、右の詳細で構成されます。サイドバーと詳細の属性の欄は、端の区切り線をドラッグして幅を変えられます（ダブルクリックで元の幅）。
- 一覧は「一覧／マップ／カラム／日ごと」で見方を切り替えます。
  - 一覧は root からの階層をツリーの表で表示します。ガントチャートを並べて、start/due date を bar や point で表示できます。
  - マップは範囲のノードをマインドマップの形で表示します。左へ伸びる枝の展開ボタンは名前の左、右へ伸びる枝は右に置きます。右クリックのメニューとキー（矢印・F2・Delete・Ctrl+C/X/V・Ctrl+Enter）は一覧と同じで、Ctrl／Shift を押しながら押すと複数を選べます。
  - カラムは Mac の Finder のカラム表示のように、選んだノードの中身を右の列に出してたどります。開いて見せるのは 3 列で、上の親は名前を縦に出した細い帯に畳みます。右クリックのメニュー・キー・ドラッグは一覧と同じです（Ctrl を押しながら落とすと、そこにも置きます）。絞り込みは一覧と同じ木のまま列に効きます。
  - 一覧・マップ・カラムは同じ絞り込みを使います（語・タグ・状態・期限日など）。合わないものは「隠す」か「薄くする」を選べます（この設定も 3 つで共通。日ごとにも同じ条件が効きます）。複数の親を持つノード・Inbox・ナレッジの印も 3 つで同じ形です。一覧では、選んだ行（複数選べばそのすべて）までの木の線を少し濃くして、どこにぶら下がっているかを追えるようにしています。
  - 日ごとは、これからの予定（期限・開始）、今日やるもの、これまでに完了したものを日付ごとに表示します（「プロジェクトごと」にすると、1 日の中をプロジェクトでまとめます）。
- 詳細は題名・本文・右側の属性の欄（ステータス、日付、タグ、添付、所属する場所、リンク元）で構成されます。本文は Markdown で、読み取り表示では文章を読みやすい行長に収め、コードブロックは表示領域いっぱいまで使います。コードブロックには行番号が付き（コピーには入りません）、行番号のドラッグで行をまるごと選べます。編集では `Ctrl`／`Alt`＋ドラッグで矩形に選べ、矩形でコピーしたものは秀丸のように四角いまま貼り付けられます（全角は半角 2 つ分の幅で数えます）。
- cycle はツリーで terminal reference として表示され、無限展開しません。
- edge には detach、move、link があります。root 以外の Node は Node 本体とその edge を削除できます。

Node には本文、画像・添付ファイル、タグを保存できます。Inbox は素早い入力を受け付けます。

## Storage and migration

ワークスペースは、ノード 1 つにつき Markdown ファイル 1 つで保存されます（人も生成 AI もそのまま読み書きできます）。

```text
<workspace>/_workspace.md                 ワークスペースのルート
<workspace>/<project>/_project.md         プロジェクトのルート
<workspace>/<project>/<node-id>/_index.md ノード（本文 + frontmatter）
<workspace>/<project>/<node-id>/assets/       本文に貼った画像
<workspace>/<project>/<node-id>/attachments/  添付ファイル
<workspace>/.task-manage/                 元に戻す履歴・ごみ箱・グラフビューの座標（アプリの作業用）
```

親子関係（複数の親・親ごとの並び順・アーカイブ）は各ファイルの frontmatter の `parents:` に入っているので、グラフの機能（複数の親、循環、リンク、コピーの 3 モード、Undo/Redo）は従来どおり使えます。編集のたびに書き換わるのは、変えたノードのファイルだけです。

旧 Markdown 形式のワークスペースは、そのまま開けます。旧メモを整理したいときは、ワークスペース管理ダイアログの「旧形式のフォルダーを変換...」で、別の空のフォルダーへ変換して書き出せます（移行のための一時的な機能。詳細は [docs/data.md](docs/data.md) § 7.3）。以前の版の単一 JSON（`.task-manage/graph-v1.json`）は、開いたときに一度だけ Markdown へ変換します（元のファイルは消さず、`graph-v1.json.migrated` として残します）。

アプリの外でファイルを編集したときは、ワークスペース管理ダイアログの「ディスクから読み込み直す」で反映します。アプリが最後に読み書きした内容と違うファイルは、上書きせずにエラーにします。

CLI（`tm`）では、名前の変更（`tm rename`。ほかの本文の `[[リンク]]` も直す）・重複の統合（`tm merge`。元の本文・タグ・添付・子を寄せ、元へのリンクを付け替えて元を消す。移らなかった値は本文に 1 行で残す）・見出しでの分割（`tm split`）・添付の移動（`tm move-attachment`）もできます（[docs/cli.md](docs/cli.md) § 3.4）。

生成 AI が大きく整理するときは、計画（`tm plan`）を使います。意図ごとの操作・元の情報の行き先・捨てるもの（理由つき）を計画ファイルに書き、`tm plan check` で、計画のあとに人が変えたノードに触れていないか、URL・数値・日付・タグ・添付・リンクなどが黙って消えていないかを機械で確かめます。本文を書き換えたときは、意味が保たれているかを別の AI に確かめさせ（`tm plan review`。答えの引用は機械が照合）、確認が無ければ実行を断ります。`tm plan apply` は 1 回の操作で書き、意図・捨てたもの・確認した AI を変更の記録に残し、計画ファイル全体を記録に添えます（`tm plan show`。[docs/cli.md](docs/cli.md) § 3.5）。画面の「変更の履歴」では、計画の 1 回ごとに意図が出て、捨てたもの（確認で挙がった要点には印）を開いて読めます。片付けの手順は `tm help` の「片付け」にあります。

ワークスペースの変更（画面の操作・CLI の操作・アプリの外での変更）は、アプリのデータの置き場所の内部の git リポジトリに記録します（ワークスペースの `.git` には触れません）。同じ人の続きの変更は 1 件にまとまり、書く人が変わったとき・外の変更があったとき・5 分止まったとき・30 分たったときに記録されます。`tm git`（log・tree・show・diff・status・commit・tag・restore・revert）で、git と同じ書き方で読み、どの時点へも戻せます。戻すのも 1 件の記録として足すので、記録は消えません。画面ではヘッダーの「履歴」（Ctrl+H）で、いつ・誰が・何を変えたかを文で読み、ある変更の前に戻したり、その変更だけを取り消したりできます（[docs/history.md](docs/history.md)）。

詳細は [node graph design](docs/node-graph-design.md) と [node graph verification](docs/node-graph-verification.md) を参照してください。

## Setup and scripts

Node.js 22.12 以上 23 未満を用意し、再現可能な依存関係をインストールします。

```bash
npm ci
```

主なコマンド:

- `npm run dev` — Vite の開発サーバーと開発用 Electron を起動します。
- `npm run dev:agent` — Electron Agent UI と Vite HMR を起動します。
- `npm run verify:agent-ui` — Agent UI の Vite、CDP、Electron、preload の準備状態を確認します。
- `npm run build` — renderer の production build を作成します。
- `npm run start` — build 済みアプリを Electron で起動します。
- `npm run lint` — ESLint を実行します。
- `npm run check` — 型検査を実行します（TS は strict、JS と Electron の main プロセスは checkJs）。
- `npm run format:check` — Prettier の整形状態を確認します。
- `npm run test` — Vitest の全テストを実行します。
- `npm run test:e2e` — build 後に Playwright E2E を実行します。
- `npm run test:all` — unit、component、E2E テストを順に実行します。

## Documentation

- [docs/specification.md](docs/specification.md) — 機能仕様
- [docs/data.md](docs/data.md) — データ形式と移行
- [docs/architecture.md](docs/architecture.md) — ソース構成
- [docs/performance.md](docs/performance.md) — 起動・読み込み・保存の性能
- [docs/cli.md](docs/cli.md) — CLI（`tm`）
- [docs/testing.md](docs/testing.md) — テスト方針
- [docs/ui-review-checklist.md](docs/ui-review-checklist.md) — 画面の見直しの決まり
- [docs/features.md](docs/features.md) — 機能一覧（ID 付き）。見た目を直すときに損なってはいけない機能の基準
- [docs/design.md](docs/design.md) — 画面の設計方針（利用条件・3 つの領域・詳細の構成）
- [docs/how-to-contribute.md](docs/how-to-contribute.md) — 開発と貢献の手順（リリースの手順は [Release](docs/how-to-contribute.md#release) 節）
- [docs/agent-ui-development.md](docs/agent-ui-development.md) — Agent UI の開発手順
