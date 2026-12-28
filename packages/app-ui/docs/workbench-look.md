# packages/app-ui — 画面の見た目の決まり (VS Code に合わせる)

作問画面 (`/author`) と検証 Web の見た目を、**拡張機能を入れた VS Code for the Web** にそろえるための決まり (#1432)。色・枠・寸法を変えるとき、画面に部品を足すときに読む。独自の飾りを足さず、VS Code に同じ役の部品があれば、その場所・色・寸法に合わせる。

## 枠の並び

| 枠 | 位置・大きさ | 地の色 |
|---|---|---|
| タイトルバー (作問画面・エディタ) | 上端、35px | `--titlebar-bg` |
| アクティビティバー | 左端、48px。右に 1px の境界線 | `--activitybar-bg` |
| サイドバー | アクティビティバーの右。右に 1px の境界線 | `--sidebar-bg` |
| タブの列 | エディタの上、35px。下端の線は選ばれたタブの所だけ切れる | `--tab-bg` |
| エディタ | 中央 | `--bg-primary` |
| パネル | エディタの下・右 | `--panel-bg` |
| ステータスバー | 下端、22px。上に 1px の境界線 | `--statusbar-bg` |

どのアプリかは、ステータスバーの左端の青い項目 (`.status-remote`) が示す。VS Code がリモートの接続先を出す所で、文言は「TypedCode 作問」「TypedCode 検証」。押せる部品ではない。

VS Code の「問題」パネルに当たる一覧 (教材の誤り・警告) を作問画面に置くときは、**「指摘」と呼ぶ**。作問画面で「問題」は試験の問題を指すので、同じ言葉を使わない。

## 色

正本は [`styles/variables/_colors.css`](../styles/variables/_colors.css) で、3 つのアプリが先に読む。値は VS Code の標準テーマ **Dark Modern / Light Modern** (出典は [microsoft/vscode](https://github.com/microsoft/vscode) の `extensions/theme-defaults/themes/`。MIT License)。アプリの CSS に同じ名前の変数を書き直さない。検証 Web だけの色 (結果の区画・投入欄など) は `packages/verify/src/styles/variables/_colors.css` に置く。

| 変数 | VS Code の色の名前 | 暗い | 明るい |
|---|---|---|---|
| `--bg-primary`・`--tab-bg-active` | `editor.background`・`tab.activeBackground` | `#1f1f1f` | `#ffffff` |
| `--bg-secondary`・`--sidebar-bg`・`--panel-bg`・`--titlebar-bg`・`--activitybar-bg`・`--tab-bg`・`--statusbar-bg` | `sideBar.background` ほか | `#181818` | `#f8f8f8` |
| `--border-color`・`--statusbar-border` | `sideBar.border` ほか | `#2b2b2b` | `#e5e5e5` |
| `--text-primary` | `foreground` | `#cccccc` | `#3b3b3b` |
| `--text-secondary`・`--tab-fg` | `tab.inactiveForeground` | `#9d9d9d` | `#616161` |
| `--accent-primary`・`--focus-border`・`--tab-active-indicator`・`--statusbar-remote-bg` | `button.background`・`focusBorder`・`tab.activeBorderTop`・`statusBarItem.remoteBackground` | `#0078d4` | `#005fb8` |
| `--accent-secondary` | `button.hoverBackground` | `#026ec1` | `#0258a8` |
| `--link-text` | `textLink.foreground` | `#4daafc` | `#005fb8` |
| `--list-active-bg` / `--list-active-fg` | `list.activeSelectionBackground` / `…Foreground` | `#04395e` / `#ffffff` | `#e8e8e8` / `#000000` |
| `--bg-hover` | `list.hoverBackground` | `#2a2d2e` | `#f2f2f2` |
| `--bg-input` / `--border-input` | `input.background` / `input.border` | `#313131` / `#3c3c3c` | `#ffffff` / `#cecece` |
| `--badge-bg` / `--badge-fg` | `badge.background` / `badge.foreground` | `#616161` / `#f8f8f8` | `#cccccc` / `#3b3b3b` |

標準のテーマから変えた所:

- **文字は 4.5:1 を満たす値にする** (WCAG 1.4.3。`a11y-axe.spec.ts` が見る): 成功・警告・危険の色 (`--accent-success` など) は、文字や印に使うので明暗ごとに読める値を選んだ。暗いテーマの行番号は、標準の `#6E7681` も組み込みの `vs-dark` の `#858585` も届かないので `#8B8B8B` にする (#1489)。エディタと作問画面は `src/monacoThemes.ts`、検証 Web のコードの表示は `--line-number-fg` に同じ値を置く (C のターミナルは行番号を出さない)。コメントの色も明るくしてある (`src/monacoThemes.ts`)
- **暗いテーマの副のボタンは地を塗る** (`#313131`): 標準は地が透明で、枠が薄い
- **Monaco の明るいテーマ `vs` は地だけを `#FFFFFF` に定義し直す**: 組み込みの地は `#FFFFFE` で、タブ・パネルの白とそろわない

## 寸法

| 部品 | 値 |
|---|---|
| 本文 | 13px。書体は `--font-ui` (OS の標準の書体) |
| タブ | 高さ 35px。選ばれたタブの上端に 1px の線 |
| サイドバーの見出し | 高さ 35px、11px、通常の太さ |
| サイドバーの区画の見出し | 高さ 22px、11px、太字 |
| 一覧の行 | 高さ 22px。選ばれた行は地の色だけで示す (左の色の線は付けない) |
| ステータスバー | 高さ 22px、12px |
| ボタン・入力欄 | 高さ 26px 前後、角丸 4px |
| 右クリックのメニュー | 項目の高さ 24px。選んでいる項目は `--accent-primary` の地に白い文字 |

## アイコン

作問画面と検証 Web は、VS Code と同じ [Codicons](https://github.com/microsoft/vscode-codicons) を使う (#1446)。CSS は [`styles/icons/_codicons.css`](../styles/icons/_codicons.css)、一覧は [Codicons の一覧](https://microsoft.github.io/vscode-codicons/dist/codicon.html)。エディタは Font Awesome のまま。

- **大きさは 16px、アクティビティバーとダイアログの見出しは 24px**。違う大きさにする所は、親に `--codicon-size` を付ける (`.親 i { font-size }` は Codicons の指定に負けて効かない)
- **名前は `codicon codicon-save` のように完全な文字列で書く**。分けて組み立てると、`src/__tests__/codicons.test.ts` が実物の一覧と照合できない
- 飾りなので `aria-hidden="true"` を付け、意味は文言か `aria-label` で伝える
- 共有する部品 (`src/modal.ts`・`aboutDialog.ts`・`fileTree.ts`) が自分で出すアイコンは `src/icons.ts` から取る。既定は Font Awesome で、作問画面と検証 Web が起動時に `useCodicons()` を呼んで替える

同じ意味には同じアイコンを使う。

| 意味 | 名前 |
|---|---|
| エクスプローラー / 確認・テスト結果 / 書き出し・配布物 | `files` / `beaker` / `package` |
| アプリの設定 / 試験の設定を開く | `settings-gear` / `settings` |
| 作問のアプリの印 / 検証のアプリの印・証明のファイル | `edit` / `shield` |
| 保存 / すべて保存 / 分割 / ターミナル | `save` / `save-all` / `split-horizontal` / `terminal` |
| 実行・再生 / 一時停止 / 停止 | `play` / `debug-pause` / `debug-stop` |
| 足す / 消す / 閉じる・外す / やり直す・再検証 / 元に戻す | `add` / `trash` / `close` / `refresh` / `discard` |
| フォルダ / 開いたフォルダ・フォルダを開く | `folder` / `folder-opened` |
| 新しいファイル / 新しいフォルダ / ファイルを開く / 投入欄 | `new-file` / `new-folder` / `go-to-file` / `inbox` |
| 問題 / 本文 / コード / ヒント / 解答例 / テストケース | `notebook` / `file-text` / `file-code` / `lightbulb` / `check` / `checklist` |
| 試験 / 授業 / 持ち込み資料 / 提出物の一覧 | `mortar-board` / `book` / `attach` / `table` |
| 表示言語 / テーマ / ライセンス / 鍵 / 外へのリンク | `globe` / `color-mode` / `law` / `key` / `link-external` |

状態:

| 状態 | 名前 |
|---|---|
| 合格・一致 / 不一致・誤り | `pass` / `error` |
| 注意・指摘 / 情報 | `warning` / `info` |
| まだ確かめていない / 判断できない | `circle-large-outline` / `question` |
| 確かめている | `loading` と `codicon-modifier-spin` (動きを減らす設定では回さない) |
| 取り消した・確かめられない / 止めた | `circle-slash` / `stop-circle` |
| 前回の結果 (今の内容ではない) | `history` |
| 時間切れ / 実行時エラー | `watch` / `bug` |

`verified` (チェックの付いた印) は使わない。証明のファイルやアプリの印に付けると、検証に通ったように見える。

## 使わないもの

- **アプリごとの色の帯** (画面の上端の線、色を塗ったステータスバー): 作問 = 紫・検証 = 緑の塗り分けは #1432 でやめた
- **色の札** (アプリの名前を書いた色付きの丸い札)
- **独自のカード** (影・大きな角丸・色の付いた枠で囲んだ箱): 区切りは 1px の線と地の色で付ける。検証 Web の結果も、下のパネルと右のサイドバーの区画に並べる (#1442)

## 例外: エディタのモードの色

エディタ (受ける側) は、モードの色 (`data-mode` と `--feature-accent`) を上端の線とステータスバーに残す。モードの名前の札は試験だけに出す (#1548)。練習・授業・課題・試験を取り違えると、記録や提出の扱いが変わる。受ける人にも、離れて見る監督者にも、今のモードがひと目で分かる必要がある。モードの色を作問画面と検証 Web に持ち込まない。

## 確かめ方

色・タブの線・左端の項目・アイコンの大きさは `packages/e2e/tests/workbench-look.spec.ts` が明暗の両方で見る (値はテストに書き写してある)。アイコンの名前は `src/__tests__/codicons.test.ts` が見る。見た目は `npm run shots -w @typedcode/e2e` で撮って目で見る。
