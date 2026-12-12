# テストガイド

← [outline.md](outline.md)

## 1. テストの種類

### 1.1 Unit テスト

main プロセスのモジュール（グラフエンジン・Markdown の読み書き・履歴・IPC の検証）と、renderer の純粋関数・ストアを対象にする。
`Vitest` で実行する。

### 1.2 Component テスト

`src/features/<domain>/components/` および `src/lib/primitives/` 配下の Svelte コンポーネントを対象にする。
`Vitest` と `@testing-library/svelte` を使い、入力、クリック、キー操作、イベント反映を確認する。

### 1.3 E2E テスト

Electron アプリ全体を起動して確認する。
`Playwright` を使い、一時ディレクトリに用意したワークスペース（Markdown ファイル）を開いて、起動、初期表示、保存済みデータの読み込み、画面操作の流れを確認する。

## 2. テストファイル一覧

個々のテストケースはファイルを見れば分かるので、ここではファイルと対象の対応だけを示す。

### 2.1 Unit テスト（`tests/unit/`）

| ファイル | 対象 |
| --- | --- |
| `core-boundary.test.js` | `core/`・`cli/` の依存の境界：Electron やアプリ側（`electron/`・`src/`）を読み込まず、Node の標準モジュールと許可したパッケージ（`marked`）と `core/`・`cli/` の中だけを使うこと |
| `cli.test.js` | `cli/tm.js`・`core/query/`・`core/paths.js`：読むコマンド（info・find・show・children・parents・tree・path・tags）の出力、find の場所（複数・除外）・項目（--match・"…"）・日付の範囲と空の項目・`active`、`--body` と打ち切りの warning、tree の `--depth all`・`--with`、ノードの指し方（id・別名・経路）と候補が複数のときの `AMBIGUOUS`、終了コード、`--ndjson`・`--pretty`、登録済みのワークスペースだけを扱うこと、読むだけでファイルを変えないこと、設定の置き場所の順 |
| `cli-write.test.js` | `core/ops/`・`cli/write.js`・`core/cli-endpoint.js`・`electron/cli-bridge.js`：書く操作のコマンドへの変換（既定の置き場所・別名・移動元が複数のときの候補・並び順の振り直しとアーカイブした兄弟を動かさないこと・アーカイブから戻す・添付（attach、画像として本文へ、名前の重なり、断られたら写したファイルを消す）・本文の追記・undo / redo（CLI の段だけ・--seq・画面の操作は戻さない・アプリへ頼む）・断るもの：循環・重複・最後の親・Inbox）、添付の一覧・子と親の並び順とアーカイブ・木のアーカイブの印、渡したグラフを変えないこと、エンジンの `cli` の扱い（id の指定・循環・`null` で外す）、直接書くときの履歴（誰が・なぜ）・`--dry-run`・`apply` の 1 回の元に戻す・途中で断られたら書かない・書き込み中の印、アプリが起動していればアプリへ渡すこと、通り道の合言葉・権限・起動していないときの扱い、アプリが受け取るコマンドの種類 |
| `overview.test.ts` | `@features/overview/utils/overview`：マップ（中心の 1 段だけ開く・子の数と子孫の状態の内訳・開いた枝だけ広げる・止まっている日数・多親の 2 か所目と循環は置いた場所を指す印・枝ごとの件数の絞り・開ける深さ・1 段開くの上限・状態で絞る（隠す・薄くする）・祖先か（輪になるか）・終わったものを隠す・任意の条件で絞る） |
| `help-content.test.ts` | `@features/help/content`：章の id は重ならない・どの項目にも操作と説明がある・「?」を置くペインに要点がある・ショートカットキーの章は各章のキーだけを集める |
| `daily.test.ts` | `@features/daily/utils/daily`：日ごとの一覧（新しい日付が上・予定・今日（期限切れ・今日に入れたもの・今日の期限・今日完了・今日入れた）・記録、理由をまとめる、出さないもの、範囲）、プロジェクトごとのまとめ |
| `recent_places.test.ts` | `@features/tasks/stores/recent_places`：最近の置き場所（新しい順・同じものは先頭へ・6 件まで・ワークスペースごと・設定から読む） |
| `saved_searches.test.ts` | `@features/search/stores/saved_searches`：保存した検索（同じ語は 1 つ・消す・ワークスペースごと・設定から読む・形の違う値は読まない） |
| `stats.test.js` | `core/query` の `statsOf`（`tm stats`）：件数・状態・多親・子・深さ・タグ・日付の数、循環とルートから辿れないノード、名前を出さないこと |
| `stale.test.ts` | `@features/tasks/utils/stale`：止まっている（進行中・保留のまま 14 日以上触れていない。更新の日時が無ければ作成の日時）、対象にしないもの |
| `time.test.js` | `core/time.js` と作成・完了の日時の記録: その場所の日付・ずれ付きの日時の書き読み、作成で日時・完了で完了の日時を入れ完了でなくなると外す、直接は変えられない、ファイルの `created`・`completed` の往復（日付だけの以前の作成日も読む）、「今日に入れる」（`today`）の書き読み、更新の日時（変えたノードにだけ入れる・作っただけでは入れない・座標だけでは変えない） |
| `workspace-graph-engine.test.js` | `core/workspace-graph-engine.js`：各コマンドの適用と逆パッチ、循環・保護ノードの拒否 |
| `markdown-format.test.js` | `core/store/frontmatter.js` / `node-file.js`：frontmatter とノードのファイルの往復（親の並び順・辺のアーカイブ・本文に水平線・未知のキーの保持・誤った値の扱い） |
| `markdown-loader.test.js` | `core/store/loader.js`：フォルダーからグラフの組み立てと読み込み時の修復（id の重複・親の欠落・到達不能・旧メモ・旧形式の各書き方） |
| `lazy-bodies.test.js` | 本文の遅延ロード: frontmatter だけの読み込み（長い frontmatter・CRLF・BOM・旧メモ）、本文を読んでいないノードの書き戻しで本文が残ること・空の本文で上書きしないこと、外からの変更の照合、本文を使うコマンド（本文の変更・コピー・削除と Undo）、本文の読み込み |
| `convert-legacy.test.js` | 旧形式の変換（一時機能）: 単一の `memo` を親の本文へ移すこと、複数メモ・名前付き・親に本文ありは移さないこと、元のフォルダーを変更しないこと、書き出し先の検証 |
| `self-write-detection.test.js` | 自分の書き込みを外での変更と取り違えないこと: 編集・本文の編集・元に戻す・やり直し・削除の取り消しを続けても止まらず、元に戻したあとに外で変えられたファイルは止まること |
| `early-read.test.js` | `electron/early-read.js`：起動の最初にワークスペースを読み始める |
| `workspace-graph-persistence.test.js` | `core/workspace-graph.js` と `core/store/`：ナレッジの置き場所（`kind: knowledge`）の書き込みと再起動・元に戻す・差分書き込み（変えたファイルだけ）・revision 照合・Undo/Redo と再起動後の履歴・削除のごみ箱と復元・外部変更の検出・失敗時の巻き戻し・読み直し・資産の保存と解決・添付のフォルダー・パスの脱出拒否 |
| `workspace-graph-migration.test.js` | `core/store/migrate-graph-json.js`：旧 `graph-v1.json` から Markdown への一度きりの変換（本文・画像・添付・旧フォルダーの退避・途中で止まった場合の再開） |
| `workspace-application.test.js` | `electron/workspace-application.js`：読込・コマンド実行・更新（差分）の通知（CLI からのときは誰が・なぜを添える）・読み直し・添付を開く / 添付のフォルダーを開く（認可のあとだけ） |
| `ipc-security.test.js` | `electron/ipc-security.js`：外部 URL とワークスペースパスの検証 |
| `window-state.test.js` | `electron/window-state.js`：ウィンドウ状態の正規化・保存・復元 |
| `performance-metrics.test.js` / `event-loop-probe.test.js` | 計測まわり |
| `agent-debug.test.js` / `agent-ui-launch.test.js` / `agent-ui-runtime.test.js` | 開発用 CDP と Agent UI の起動・診断（本番では無効であること。使える X ディスプレイ番号の選び方） |
| `workspace_graph_store.test.ts` | `@features/workspace/stores/graph`：読込・コマンド・差分の適用と取りこぼし時の読み直し・保存状態・CLI からの変更の通知と「元に戻す」 |
| `workspace_store.test.ts` | `@features/workspace/stores/workspace` |
| `graph_projection.test.ts` / `treegrid_projection.test.js` | グラフからツリー行への射影 |
| `tree_control.test.js` / `orphans.test.ts` / `archive.test.ts` / `settled.test.ts` / `no_status.test.ts` / `task_tags.test.js` | `tree_control.ts`：フィルタ・表示行・上の階層（パンくず・積む）・経路 API・アーカイブの表示・完了とキャンセルを隠す規則・ステータス「なし」・タグ |
| `tree_stack_limit.test.ts` | 積む段数の設定（範囲・制限なし・数でない値）|
| `virtual_rows.test.ts` | 仮想スクロールの行計算・行へスクロールする位置（上下の帯に隠れない・まん中に出す） |
| `column_settings.test.js` | 列の幅・順序・可視性（作成日の列は既定で非表示） |
| `column_fit.test.ts` | 狭いときは名前の列より先に他の列を縮める（最小幅まで、広げれば戻る） |
| `font-size-minimum.test.js` | 文字の大きさの下限（11px）を、部品のスタイルの直書きで割らない |
| `navigation_history.test.ts` | 戻る・進む（マップの中心の移動を含む） |
| `tags.test.js` | タグ索引ストア |
| `memo_conversion.test.ts` | Markdown ⇄ Quill 変換 |
| `node_schedule.test.ts` | ガントの日程計算 |
| `page_search_highlighter.test.js` | 画面内検索 |
| `datetime_shortcuts.test.ts` / `date_urgency.test.ts` / `theme_contrast.test.ts` | 日時ショートカットと日付の表示の書式（`formatDateValue`）・期限の緊急度・テーマのコントラスト（文字色、ヘッダー上の選択の枠、ホバーの面とその上のアイコン・文字） |
| `state-colors.test.js` | 操作の状態の色：`:focus` の枠が `--focus-ring-color` を使うこと、アイコンボタンのホバー色に `Primary-main` を渡さないこと、部品に色の値を直書きしないこと（マップの枝の色だけ例外）（[specification.md](specification.md) § 6.10） |
| `globalDismiss.test.js` / `tooltip.test.js` / `sidebarCollapsed.test.js` | action とサイドバー |
| `app-paths.test.js` | 設定・データの置き場所の解決（`resolveAppDataPath`） |
| `error_messages.test.ts` | エラーメッセージの日本語化 |
| `graph_change.test.ts` | グラフの変更の取り込みと通知（`notice`） |
| `node_search.test.js` | ノードの検索 |
| `find_nodes.test.ts` | 「探す」ビューの検索（名前・タグ・本文、すべての語、所属・一致箇所、並び）・索引で探す・探す語の候補と置き換え |
| `search_text.test.ts` | 探すための本文の文字（一覧の絞り込み・探す・マップで共有）：本文が同じあいだは使い回し、変わったら作り直す |
| `cli-encoding.test.js` | CLI の文字コード：Windows のコンソール（932）から CP932、Git Bash・指定は UTF-8 など、CP932 で書く（半角カナ・－～・書けない文字は ?）、標準入力は UTF-8・CP932 のどちらでも読む、知らない指定は誤り |
| `memo_links.test.ts` | 本文の `[[…]]` リンクの候補（全体から・所属・同名は `親/名前`）と行き先の決め方、リンク元（このノードを指している本文の行） |
| `platform.test.ts` | レンダラーの IPC 境界（`platform.ts`） |
| `status_labels.test.ts` | ステータスの選択肢と並べ替え |
| `text_context_menu.test.js` | テキストの右クリックメニュー |

### 2.2 Component テスト（`tests/component/`）

コンポーネントはツリーグリッドのアプリケーションをコンテキストから受け取るので、テストは次のヘルパで包んで描画する。

- `tests/helpers/graph_backend.js`：本物のグラフエンジンで動く偽の `window.electronAPI`（`installGraphBackend` / `graphFromTree`）
- `tests/helpers/render_with_graph.js` + `GraphApplicationHarness.svelte`：グラフを読み込んだアプリケーションをコンテキストに置いて描画する
- `tests/helpers/application_stub.js` + `ApplicationStubHarness.svelte`：アプリケーションを差し替えて単体で描画する

| ファイル | 対象 |
| --- | --- |
| `OverviewMap.test.js` | マップ：中心の 1 段・畳んだ枝を開く・すべて畳む・状態の内訳の帯・ラベルを押すとノードを開く・選んだノードとダブルクリックで中心にする・たどった道から戻る・凡例で状態を絞る・一致しない枝の出し方・拡大縮小（ボタン・＋ − 0）・終わったものを隠す・文字で絞る・「…」から子を足してその場で名前を入れる・一覧で選んでいたノードを切り替えたときに出す |
| `SearchPalette.test.js` | 探す（モーダル）：打つと探す・語の候補・↑↓ と Enter で開いて閉じる・Tab で候補を入れる・Esc・マップでは開いたノードの親を中心にする |
| `HelpMark.test.js` | ペインのタイトルの横の「?」：章の要点を出し、Esc・外を押すと閉じ、「ヘルプで詳しく」でその章を開く |
| `HelpModal.test.js` | ヘルプ：指定の章で開く・章を切り替える・ショートカットキーの章は各章のキーを集める・閉じる |
| `DailyView.test.js` | 日ごとの一覧：今日に入れたものを出し、押すと開いて一覧は開いたまま、空のときの案内、「探す」と同時に開かない、まとめ方の切り替えと設定に覚えること・探す（モーダル）を開いても日ごとはそのまま |
| `App.test.js` / `AppWorkspaceProject.test.js` | ルート（保存エラーのバナー、ワークスペースを開く流れ） |
| `ProjectPage.test.js` / `TreeTable.test.js` / `TreeTableRow.test.js` / `TaskName.test.js` / `TaskMenu.test.js` / `BulkActionBar.test.js` | ツリーグリッド（`TreeTable.test.js` は完了を隠す表示と、アーカイブ・削除のあとの選択と通知、ナレッジにも置く・今日に入れる・一括でタグを足す外す・一括で置き場所を決める（循環は飛ばす）・ファイルから添付つきのノードを作る・「選んだ行へ」で選んだ行に移ることも見る。`TreeTableRow.test.js` は止まっている印、`BulkActionBar.test.js` はタグと置き場所） |
| `TaskDetail.test.js` / `TaskAttachments.test.js` / `ParentField.test.js` / `StatusSelect.test.js` / `TagField.test.js` | ノード詳細（既定のタブは本文、概要のその場編集、本文のリンク、ペインのどこに落としても添付、添付のフォルダを開く） |
| `Memo.test.js` | 本文エディタ（Markdown / Quill、画像の貼り付け、リンク、空の本文は編集で開く、プレビューのダブルクリック・Enter で編集） |
| `GanttPanel.test.js` / `NodeGanttPanel.test.js` | ガント |
| `MenuList.test.js` / `Header.test.js` / `PageSearchBox.test.js` / `SearchBox.test.js` / `WorkspaceSetup.test.js` | ナビゲーションと検索（ワークスペースの一覧から選んで切り替える・開いたワークスペースの全体を出す、ワークスペース名・アプリ名から全体へ戻る、`ProjectPage.test.js` は一覧の見出しのパンくず） |
| `WorkspaceGraphViews.test.js` | グラフ／Finder ビュー（開発中） |
| `SplitPanes.test.js` / `Card.test.js` / `Modal.test.js` / `ButtonState.test.js` | プリミティブ |

### 2.3 E2E テスト（`tests/e2e/`）

| ファイル | 内容 |
| --- | --- |
| `app.smoke.spec.js` | 起動と表示、未登録ワークスペースの拒否、分割ペイン、絞り込み、画面内検索、ノード追加の保存、テーマの保存、詳細ウィンドウの同期 |
| `tags.spec.js` | タグの入力・絞り込みと再起動後の保持 |
| `workspace-treegrid.spec.js` | revision の食い違い、ガント、本文形式の変換、終了時の保存、多親・循環・添付、ドロップ、Inbox の保護、アーカイブ、詳細ウィンドウとの履歴共有、再起動をまたぐ保存 |
| `editing.spec.js` | よく使う編集の組み合わせ: 行メニュー（追加・移動・インデント・アウトデント・名前変更・別のウィンドウで開く）と中ボタンで別のウィンドウに開くことと元に戻す／やり直し、キーボード操作（矢印・Home/End・Ctrl+C/V・Ctrl+A・Delete）、詳細ペインの編集と再起動をまたぐ元に戻す |
| `selection.spec.js` | 全選択・範囲選択と一括操作（状態・日付・移動・コピー）、1 回の元に戻すで 1 操作ぶん戻ること、アーカイブ済みを含む選択の削除と復元 |
| `filters.spec.js` | 全文・状態・タグの絞り込みの重ね掛けと個別解除、入力直後の別操作、編集やスコープ切替との組み合わせ、本文検索、並べ替え（保存順は変えない）、完了したノードを通知のあとに隠すことと表示の切り替え（プロジェクトごと）、絞り込み中に追加したノードを解除まで残すこと、見出しの右端から作成日の列を出して並べ替えること、「探す」ビューで本文から探して開くこと、探す（モーダル・語の候補・Enter・Esc）、完了の表示中のフッター |
| `cli.spec.js` | CLI（`tm`）: アプリが起動しているあいだの書く操作がアプリに渡って画面にすぐ出ること、通知の「元に戻す」で戻ること、循環を断ること |
| `workflows.spec.js` | 複数選んで「完全に削除」（確かめ・元に戻す）、Inbox・日ごとの押し直し、マップの「…」から子を足してその場で名前を入れる、ヘルプ（サイドバー・F1・ペインの「?」・設定から開く、Esc で 1 枚ずつ閉じる）、マップ（切り替え・枝を開く・ラベルから開く・一覧に戻る、線の出口と入口のドラッグでつなぐ・元に戻す・付け替える）、今日に入れたものが日ごとの一覧の「今日」に出て開けること、Inbox の仕分け（クイック追加の #タグ と今日・行の「移動…」アイコン・最近の置き場所）、クイック追加と Inbox のバッジ、表示密度と列の設定の再起動後の保持、大きいワークスペースでの検索・末尾移動・編集、旧 Markdown フォルダーをそのまま開いて編集がファイルに戻ること、外から置いたフォルダーを「読み込み直す」で取り込むこと、外で書き換えたファイルを上書きしないこと |
| `consistency.spec.js` | 表示の整合性: 行・詳細ペイン・ガント・サイドバー・ファイルが編集／元に戻す／再起動のあとも同じ値を出すこと、状態の名前がどこでも同じこと、ツリーとガントの行の並びと高さ、多親ノードの両方の行・Inbox のバッジ・別ウィンドウの詳細 |
| `layout.spec.js` | 見た目の整合性: 主な画面と状態（メニュー・ダイアログ・詳細の各タブ・一括操作・絞り込み・ガント・設定・ヘルプの各章・別ウィンドウ・アーカイブ・保存失敗・経路表示・Inbox）を、既定／コンパクト・ライト／幅 900・700／拡大で開き、崩れが無いこと。検出器そのものが崩れを拾えることも確かめる |

`layout_audit.js` は画面の崩れを DOM の実寸から拾う検出器。文字どうしの重なり
（上に不透明な要素が無いとき）、省略記号なしの見切れ、10 文字以下の短い名前の
省略、押せる部品が別の要素に隠れていること（メニュー・ダイアログ・固定見出し
などの浮いた層は除く）、画面外へのはみ出しを報告する。スクロールできる領域は
送りながら調べる。新しい画面や状態を足したら `layout.spec.js` の巡回に加える。

`support.js` は共通部品（一時ワークスペース、起動と後片付け、行や保存状態の操作）。詳細ペインの既定のタブは「本文」なので、概要の欄を操作するテストは先に `overview()` で「概要」タブを開く。ワークスペースは Markdown ファイルとして作り（`createWorkspace`）、`graphAt` / `graphOf` は、ディスクに書かれたファイルを読み直して確かめる。
`run()` を通したテストは、画面で捕捉されない例外（`pageerror`）が 1 件でもあれば
失敗する。操作が「何も起きない」だけで例外が出る不具合を見逃さないため。

## 3. 実行コマンド

- `npm run check`
  - 型と Svelte の基本チェック
- `npm run test:unit`
  - Unit テストの実行
- `npm run test:component`
  - Component テストの実行
- `npm run test:e2e`
  - E2E テストの実行（先に `npm run build`。Linux では `xvfb-run -a` を付ける）
- `npm run test:all`
  - Unit、Component、E2E を順に実行

## 4. 補足

- E2E のワークスペースと `meta.json` は各テストが一時ディレクトリに作り、`TASK_MANAGE_DATA_DIR` で渡す
- `xvfb-run` の下で走らせると、ワーカーごとに自分の `Xvfb` を起動して使う（`tests/e2e/support.js` の `useOwnDisplay`）。1 つの画面を全ワーカーで分けると、ウィンドウマネージャーのない画面にほかのワーカーのアプリの窓が開いたとき、ドラッグ中の窓が押した状態を失い、ドラッグやリサイズの E2E がたまに落ちていた
- マウスを座標で動かす E2E は、押す前に要素が止まったのを確かめる（保存の結果を描き直す前の位置を押さない）。ガントは端 56px で自動スクロールするので、端の外で操作する
- GitHub Actions
  - `.github/workflows/main.yml` で `check`、`unit`、`component`、`e2e` を実行する
  - `.github/workflows/lint.yml` で `lint`（ESLint と Stylelint）と `format:check` をすべての PR で実行する
- `Playwright` の E2E は、実行環境によっては Electron の起動制約を受けることがある
