# ドキュメント一覧

このディレクトリにはプロジェクトの技術文書を置く。
通常の仕様・構成文書は現在の実装を説明する。実装に先行する合意と受け入れ条件は、対象を明記した設計文書に分けて記録する。

## ドキュメント

| ファイル | 内容 |
| -------- | ---- |
| [specification.md](specification.md) | 機能仕様・画面構成・実装上の挙動・状態管理 |
| [data.md](data.md) | データ保存先・構造（meta.json / ワークスペースのノードごとの Markdown ファイル）・画像と添付・旧形式との関係 |
| [architecture.md](architecture.md) | ソースコード階層・レイヤー責務・import 規約・ストア構成・主要パターン |
| [performance.md](performance.md) | 起動時の遅延読み込み境界・グラフの読み込みと保存・性能計測 |
| [cli.md](cli.md) | CLI（`tm`）: 起動・対象のワークスペース・コマンド・ノードの指し方・出力と終了コード |
| [testing.md](testing.md) | テスト種別・テストファイル一覧・実行コマンド |
| [ui-review-checklist.md](ui-review-checklist.md) | 画面の見直しの決まり（A〜H）と、ボタン・閉じ方などの決まった作り |
| [how-to-contribute.md](how-to-contribute.md) | 開発フロー・CI/リリース手順・認証認可・ドキュメント記載方針 |
| [agent-ui-development.md](agent-ui-development.md) | Codex / Claude から実 Electron GUI を操作する開発モード |
| [ai-cleanup.md](ai-cleanup.md) | 生成 AI による整理: 目的・方針・段階ごとの受け入れ条件（変更の記録・`tm` の操作・計画ファイル・欠落の検査） |
| [history.md](history.md) | 変更の記録（内部の git）: 置き場所・記録の時機・1 件の形・戻す・取り消す・git との切り離し・同梱の MinGit |
| [node-graph-design.md](node-graph-design.md) | 共通ノード・循環・ルート・4ビュー・コピー3種・操作履歴の設計と受け入れ条件 |

## 読み方のガイド

- 機能を把握したい → `specification.md`
- データ形式を調べたい → `data.md`
- ソースコードの構造を把握したい → `architecture.md`
- 起動や読み込みの性能設計を確認したい → `performance.md`
- CLI でワークスペースを読みたい → `cli.md`
- テストを追加・実行したい → `testing.md`
- 画面を足す・変える → `ui-review-checklist.md`
- PR やリリースの手順を確認したい → `how-to-contribute.md`
- ドキュメントを編集したい → `how-to-contribute.md` § ドキュメントの記載方針
