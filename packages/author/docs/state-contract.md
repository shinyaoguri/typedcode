# packages/author — 状態契約 (data-* 属性) の全表

[AGENTS.md](../AGENTS.md)「状態契約 (data-* 属性)」の表と本文。E2E が読む `/author` の要素・属性・値域・dev フックはここが正本で、変えるときは `packages/e2e` の E2E と同じ PR で変える。editor の表 ([packages/editor/docs/state-contract.md](../../editor/docs/state-contract.md)) とは別で、`/author` が使う実行まわりのコンテナ (`#author-terminal` の `data-exec-*` / `data-stdin-state`) の値域は editor の表の「ターミナルのコンテナ」の行と同じ (部品は `@typedcode/code-runtime`)。

値は生の値 (id・enum・パス) で、翻訳しない。表示テキストや CSS クラスではなく、ここに挙げる **data-\* 属性** と dev 限定フックを E2E が読む ([ADR-0034](../../../docs/adr/0034-replace-manual-verification-with-automated-tests.md))。

## 作問画面 (`/author`)

| 要素 | 属性 | 取りうる値 | 意味 |
|---|---|---|---|
| `/author` の `.titlebar > .beta-notice` | `data-release-channel` | `beta` | beta のビルドの「BETA」の印・注意書き・安定版へのリンク (#1103。`ui/betaNotice.ts`)。beta でないビルドでは要素が無い |
| 〃 のリンク (`a`) | `data-action` | `open-stable` | 安定版の作問画面を新しいタブで開く |
| `/author` の `#author-root` | `data-workspace-state` | `welcome` / `opening` / `open` | 作問画面の段階 (#796)。`welcome` = 起動画面、`opening` = フォルダを読み込み中 (ページを開いた直後の前回のフォルダの再開確認を含む)、`open` = 作業画面 |
| 〃 | `data-folder-name` | フォルダ名 | 開いている教材フォルダ。最初に開くまでは属性なし |
| 〃 | `data-dirty-count` | 整数 | 未保存の文書の数。作業画面の部品が最初に状態を出すまでは属性なし |
| `/author` のエクスプローラーの項目 (`#author-explorer` 内の button) | `data-explorer-path` / `data-role` | 根からの相対パス / `problem` / `statement` / `starter` / `hint` / `solution` / `cases` / `material` / `exam` / `invalid` | 1 項目 (#796)。`material` = 教材ファイル (#1256)。`problem` = 問題定義、`invalid` = 読めない問題定義 (テキストとして開ける)。参照が解決できないときの `data-explorer-path` は参照の綴りそのもの |
| 〃 | `data-missing` | `true` (欠損のときだけ) | 参照先のファイルが無い。`aria-disabled="true"` も付き、押しても開かない |
| 〃 (問題定義の行。`problem` / `invalid`) | `data-check-state` / `data-gaps` | `unchecked` / `running` / `match` / `mismatch` / `blocked` / `aborted` / `stale` ・ 指摘の種類を空白で並べたもの (無ければ空文字) | 解答例の確認の状態と、足りないもの・読めないもの (#1444)。値の意味は下の「解答例の確認の状態」。行の右に出す短い語 (「ケースなし」など) は、行の名前 (読み上げ) に入る。フォルダを開いただけで付く (何も実行しない) |
| `/author` の問題ごとの操作 (`#author-explorer` 内) | `data-action` / `data-problem-path` | `add-part` / `assign-part` / `copy-problem` / `verify` ・ 問題定義のパス | 要素を新しいファイルで足す / 既存のファイルを割り当てる / 別の教材フォルダへコピーする (#800) / 解答例を確かめる (#799)。読めない定義には出さない。行にポインタかフォーカスがある間だけ見える (#1444。`hover` の無い端末ではいつも見える)。エクスプローラー上部の操作は `data-action` = `new-problem` / `refresh` / `open-other` |
| `/author` の左端のバーのビューのボタン (`.activitybar`) | `data-action` / `aria-pressed` | `view-explorer` / `view-checks` ・ `true` `false` | サイドバーに出すビュー (#1444)。出しているビューのボタンをもう一度押すと閉じる。教材フォルダを開くまで `disabled` |
| `/author` の `#author-workspace` | `data-side-view` | `explorer` / `checks` / 空文字 | サイドバーに出しているビュー。空文字 = 閉じている (#1444) |
| `/author` の確認のビュー (`#author-checks`) | `data-run-state` / `data-run-done` / `data-run-total` / `data-run-reason` | `idle` / `running` / `done` / `aborted` / `blocked` ・ 整数 ・ 整数 ・ `terminal-busy` / `runtime-load-failed` | 確かめる進み (#1444)。1 問だけでも、すべてでも同じ。`data-run-done` は終わった問題の数 (確かめられなかった問題を含む)。`data-run-reason` は `blocked` のときだけ。操作は `data-action` = `check-all` (実行中と問題の無いときは `disabled`) / `check-stop` (実行中だけ押せる)、問題の行の `check-problem` (その問題だけ。実行中は無い) |
| 確認のビューのまとめ (`[data-check-summary]`) と、ステータスバーの `#author-sb-checks` | `data-matches` / `data-failures` / `data-unchecked` / `data-stale` / `data-blocked` | 整数 | まとめ (#1444)。一致・不一致 (実行時エラー・時間切れを含む) は **ケースの件数**、未確認・古い・確かめられないは **問題の数**。ステータスバーは押すと確認のビューを出す |
| 確認のビューの木の行 (`[data-check-item]`) | `data-check-item` / `data-problem-path` / `data-solution-index` / `data-case-index` / `data-check-state` / `data-verdict` / `data-stale` | `problem` / `solution` / `case` ・ 問題定義のパス ・ 整数 ・ 整数 ・ (問題の行だけ。上と同じ値) ・ (解答例とケースの行だけ。結果表のセルと同じ値) ・ `true` (結果が古いときだけ) | 問題 → 解答例 → ケース (#1444。`@typedcode/app-ui/file-tree`)。合わないものを含む枝だけが始めから開いている。選んだ行が `aria-selected="true"` |
| `/author` のエディタ群 (`#author-groups [data-editor-group]`) | `data-editor-group` / `data-active-path` / `data-view` | `0` / `1` ・ パス / 空文字 ・ 表示の名前 (種類ごと。`edit` / `preview` / `form`) | 左右の群 (#796)。`1` は分割しているときだけ表示 (分割していなければ `hidden`)。`data-active-path` の空文字 = 何も開いていない。`data-view` は文書の表示で、種類ごとの表示と既定は `authoring/ui/documentViews.ts` (試験定義 = `form` (既定) / `edit` / `preview`、ケースファイル = `form` (既定) / `edit`、Markdown = `edit` (既定) / `preview`、それ以外 = `edit` だけ。#797)。群のツールは `data-action` = `view-<名前>` (表示が 2 つ以上ある種類のときだけ) / `close-group` (2 群のときだけ) |
| `/author` のタブ (`#author-groups .editor-tab`) | `data-path` / `data-dirty` / `data-active` / `data-group` | パス / `true` `false` / `true` `false` / `0` `1` | タブ 1 つ。未保存の印は `data-dirty` |
| `/author` のツールバーのボタン | `data-action` | `save` (`#author-save-btn`) / `save-all` (`#author-save-all-btn`) / `split` (`#author-split-btn`) / `run` (`#author-run-btn`) / `stop` (`#author-stop-btn`) / `toggle-terminal` (`#author-term-toggle`) | 保存 / すべて保存 / 右に分割 / 実行 / 停止 / ターミナル。`#author-run-btn` は検証の実行中は `disabled` (#799)。`#author-stop-btn` はターミナルの実行中だけ押せ、それ以外は `disabled` (#820) |
| `/author` の `#author-notice` | `data-notice` | `saved` / `save-failed` / `reload-failed` / `op-failed` / `run-blocked` / `run-load-failed` / 空文字 | ツールバーの最後の知らせの種類。`run-blocked` = 検証の実行中なので「実行」を断った (#799)。`run-load-failed` = 実行系を読み込めなかった (#1381) |
| `/author` の下のパネル (`#author-bottom`) | `hidden` / `data-bottom-view` | `issues` / `terminal` / `verify` | 指摘・ターミナル・テスト結果のどれを出しているか (#799 / #1444。最後に出したもの。閉じても値は残す)。タブは `data-action` = `bottom-issues` / `bottom-terminal` / `bottom-verify` (`aria-selected`。左右の矢印・Home・End で移ると中身も切り替わる)、閉じるは `close-bottom`。`bottom-issues` は指摘の件数を `data-count` に持つ |
| `/author` の `#author-issues-panel` とステータスバーの `#author-sb-findings` | `data-finding-count` / `data-count` | 整数 | 指摘の件数 (#1444)。`#author-sb-findings` は押すと「指摘」を出す |
| 指摘の項目 (`#author-issues-panel button[data-finding]`) | `data-finding` / `data-severity` / `data-problem` / `data-open-path` | `WorkspaceIssue` の kind か `no-solutions` / `no-cases` / `empty-cases` ・ `error` / `warning` ・ 問題定義のパス ・ 押すと開くファイル | 教材に足りないもの・読めないもの 1 件 (#1444。`ui/IssuesPanel.ts`)。`error` = このままでは配布できない、`warning` = 配布はできるが解答例を確かめられない。`data-problem` は試験定義そのものの理由では無い |
| `/author` の `#author-verify-panel` | `data-verify-state` / `data-problem-path` / `data-verify-reason` / `data-stale` | `idle` / `running` / `done` / `aborted` / `blocked` ・ 問題定義のパス ・ `problem-invalid` / `no-solutions` / `no-cases` / `missing-file` / `read-failed` / `cases-invalid` / `empty-cases` / `terminal-busy` / `material-invalid` / `runtime-load-failed` ・ `true` | テスト結果 (#799 / #1444)。選んだ問題の最後の結果を出す。`data-stale="true"` = 確かめた後に内容が変わった結果 (違わなければ属性なし)。`idle` = 問題を選ぶ前か、まだ確かめていない問題を選んだとき。`material-invalid` = 教材が配布物の規則に合わない (#1256。教材の欠損・読めないは `missing-file` / `read-failed`)。`aborted` = 中止 (残りのセルは `pending`)、`blocked` = 走らせずに理由を出した。`runtime-load-failed` = 実行系を読み込めなかった (#1381)。`data-problem-path` は問題を選ぶまで属性なし、`data-verify-reason` は `blocked` のときだけ。開始 / 中止は `data-action` = `verify-start` (どれかの問題の実行中と問題を選ぶ前は `disabled`) / `verify-abort` (実行中だけ押せる) |
| `/author` の結果表のセル (`#author-verify-panel button[data-verify-cell]`) | `data-solution-index` / `data-case-index` / `data-verdict` / `aria-pressed` | 整数 ・ 整数 ・ `pending` / `running` / `match` / `mismatch` / `runtime-error` / `timeout` / `unsupported` ・ `true` `false` | 1 セル (行 = 解答例、列 = ケース。#799)。選んだセルが `aria-pressed="true"` |
| `/author` の `#author-verify-detail` | `data-solution-index` / `data-case-index` | 整数 | 選んだセルの詳細 (#799。選ぶまで属性なし)。差分の行は `[data-diff-line]` (行番号、0 始まり) に `data-diff` = `same` / `different`、期待と実際の列は `[data-diff-side="expected"]` / `[data-diff-side="actual"]`。stderr は `[data-detail="stderr"]` (空なら無い)、終了コードは `[data-detail="exit-code"]` |
| `/author` の起動画面 (`#author-welcome`) のボタン | `data-action` | `open-folder` / `create-folder` / `resume-folder` | `resume-folder` は前回のフォルダの権限を求める必要があるときだけ表示 (クリックの中で `grant()` を呼ぶ) |
| `/author` の `#author-welcome-message` | `data-reason` | `unsupported` / `denied` / `missing` / `error` / `open-failed` | 起動画面の知らせの理由。知らせが無いときは属性なし |
| `/author` のダイアログのボタン・入力欄 | `data-action` / `data-field` | `ok` / `cancel` (`conflict` は `reload` / `overwrite` / `cancel`、`unsaved` は `discard` / `cancel`) ・ `name` / `role` / `path` | `ui/authorDialogs.ts` が `showModal` の `ModalButton.action` で付ける。入力欄は `[data-field="name"]`・`select[data-field="role"]`・`select[data-field="path"]` |
| `/author` のエクスプローラーの「試験」の節の操作 | `data-action` | `new-exam` | 試験定義を作る (#797。名前は `new-exam` のダイアログで入れる) |
| `/author` の試験定義のフォーム (`[data-exam-form]`) | `data-state` | `ok` / `invalid` | 群の表示 `form` (#797。`ui/ExamFormView.ts`)。`invalid` = YAML が読めない (`data-action="view-edit"` のボタンでテキストの表示に切り替える)。入力欄は `[data-field="exam-id"]`・`select[data-field="kind"]`・`[data-field="languages"]` |
| フォームの採用した行 (`[data-exam-problem]`) | `data-exam-problem` / `data-index` / `data-state` / `data-missing` | 問題定義のパス (参照が解決できなければ参照の綴り) / 0 始まりの整数 / `ok` `missing` `invalid` / `true` (`ok` 以外のときだけ) | 採用した問題 1 つ (出題順)。行の操作は `data-action` = `move-up` / `move-down` / `remove`。欠損の行も消さずに残す |
| フォームの未採用の行 (`[data-available-problem]`) | `data-available-problem` / `data-action` | 問題定義のパス / `adopt` | 採用できる問題 (読める問題定義のうち未採用のもの) と、採用のボタン |
| `/author` のケースファイルのフォーム (`[data-cases-form]`) | `data-state` / `data-case-count` | `ok` / `invalid` ・ 整数 | 群の表示 `form` (#798。`ui/CasesFormView.ts`)。`invalid` = YAML が読めない (`data-case-count` は付かず、`data-action="view-edit"` のボタンでテキストの表示に切り替える)。操作は `data-action` = `add-case` / `duplicate-case` / `delete-case` (複製・削除は選んだケースに効き、ケースが 0 件なら disabled)。欄は `[data-field="case-name"]`・`[data-field="case-public"]` (checkbox)・`select[data-field="case-match"]`・`textarea[data-field="case-stdin" \| "case-stdout"]` |
| フォームのケースの行 (`[data-case-index]`) | `data-case-index` / `data-case-name` / `data-selected` / `data-public` / `data-match` | 0 始まりの整数 / 名前そのもの / `true` `false` / `true` `false` / `trim` `exact` | ケース 1 件。行の選択は中の `data-action="select-case"` |
| フォームの欄の表示 | `[data-trailing-newlines="stdin" \| "stdout"]` の `data-count` / `[data-crlf-note="stdin" \| "stdout"]` / `[data-field-error="case-name"]` の `data-reason` / `[data-field-error="op"]` | 整数 / 値が `\r` を含むときだけ表示 / `empty-name` `duplicate-name` / 名前以外の理由で操作を当てられなかったときだけ表示 | 末尾の改行の個数 (`\r\n` も 1 個)、CRLF の注記、名前の誤り、操作の失敗 |
| `/author` の学生プレビュー (`[data-exam-preview]`) | `data-preview-state` | `loading` / `ok` / `empty` / `issues` | 群の表示 `preview` (#797。`ui/ExamPreviewView.ts`)。開いている文書の未保存の内容を重ねて変換する |
| プレビューの問題 (`[data-preview-problem]`) | `data-preview-problem` / `data-index` | problemId / 0 始まりの整数 | 出題順の 1 問。中に初期コード `[data-role="starter"]` (`data-filename`) と入出力例 (`[data-example-count]`・`[data-example-index]`・`[data-role="name" \| "stdin" \| "stdout" \| "no-input"]`。問題パネルと同じ形) |
| 欠損の一覧の項目 (`ul[data-issues] > li`。学生プレビューと `#author-build-error` の中) | `data-issue-kind` / `data-problem` / `data-path` | `WorkspaceIssue` の kind / 問題定義のパス / ファイルのパス | 書き出し・プレビューを止めた理由 1 件 (`ui/issueList.ts`)。`data-problem` と `data-path` は値があるときだけ。教材 (#1256) の kind は `materials-in-exam` (試験に教材のある問題)・`materials-language` (C / C++ でない問題に教材)・`invalid-material` (配布物の規則に合わない。`data-path` は教材のファイル) |
| `/author` の書き出しのパネル | `select#author-export-target` の値 / `#author-build-btn` の `data-kind` | 試験定義のパス / `exam` / `class` | 書き出す試験定義 (開いている試験定義が既定) と、その種類 (#797)。対象が無いか読めないときは `data-kind` なしでボタンは disabled |
| 〃 | `#author-build-btn` の `data-package-format` | `legacy` / `exam-package@2` | 書き出す試験パッケージの形式 (#936)。既定は `exam-package@2` (#1402)。`exam-package@2` では公開鍵の同梱の選択肢 (`#author-embed-pubkey-field`) は `hidden` (新仕様は公開鍵を同梱しない。#916 決定 6)。`legacy` は dev ビルドの上書き (URL `?tcProofSpec=legacy` / localStorage `typedcode.dev.proofSpec`) のときだけで、そのとき同梱の選択肢が出る。授業 (`class`) の配布物には効かない |
| `/author` の `#author-export-input` | (表示 / 非表示) | — | 「入力の条件」(#1321 / ADR-1017、#1315 / ADR-1315)。`data-package-format` が `exam-package@2` の試験と、授業 (`class`) のときに出る。授業では補助だけを選べ、貼り付けと区分の欄は出ない。選択は `input[name="author-external-text"]` (`unspecified` / `allow` / `deny`)・`input[name="author-assist"]` (`unspecified` / `specified`)・`specified` のときに出る `input[data-assist]` (`completion` / `brackets` / `indent`。チェックを外すと切る)。既定はどちらも `unspecified`。配布物の区分は `#author-variant` |
| 〃 | `data-note` | `accommodation` / `accommodation-class` / `seb-separate` | 案内。`accommodation` は貼り付けを禁止するか補助を切ったとき、`accommodation-class` は授業で補助を切ったとき、`seb-separate` は貼り付けの条件を指定していない間に出る (SEB を指定したかをこの画面が知れるのは #1051 から) |
| `/author` の `#author-build-error` | `data-reason` | `no-target` / `unknown-exam` / `dirty` / `invalid` / `empty` / `no-languages` / `no-key` / `no-policy` / `invalid-variant` / `failed` | 書き出しを止めた理由 (#797)。`no-policy` = 種類が class なのに「実施のしかた」(`#author-export-class-policy` の `input[name="author-class-policy"]`。値は `classroom` / `take-home`) を選んでいない (#645。既定は当てない)。`invalid-variant` = 配布物の区分 (`#author-variant`) に使えない文字がある (#1321)。`invalid` のときだけ中に `[data-issues]` を持つ |

## 解答例の確認の状態 (`data-check-state`)

エクスプローラーの問題の行と、確認のビューの問題の行が同じ値を持つ (#1444。`verification/workspaceChecks.ts` の `CheckState`)。

| 値 | 意味 |
|---|---|
| `unchecked` | まだ確かめていない |
| `running` | 確かめている |
| `match` | すべてのケースが一致した |
| `mismatch` | 合わないケースがある (実行時エラー・時間切れを含む) |
| `blocked` | 確かめられない (解答例・ケースが無い、ファイルが無い、定義を読めない、実行に対応しない言語など)。確かめる前でも、足りないものがあればこの値になる |
| `aborted` | 途中で止めた (残りのケースは実行していない) |
| `stale` | 確かめた後に、問題定義・解答例・ケース・教材のどれかの内容 (未保存を含む) が変わった。元に戻すと、元の値に戻る |

## dev フックと E2E の読み手

- **dev フック `window.__tcTestAuthorWorkspace`** (`/author` の dev ビルドのみ。`main.ts` の `import.meta.env.DEV` ガードの中から `workspace/devWorkspaceHook.ts` を dynamic import するので、mount の後に非同期で現れる。E2E は `waitForFunction` で待つ): `openInPage(handle)` (実際の画面にフォルダを開かせ、作業画面になるまで待ってフォルダ名を返す。#796) / `document(path)` (画面が開いている文書の `{ path, savedText, text, dirty }`。開いていなければ null。#796) / `open(handle)` / `resume()` / `list()` / `read(path)` / `write(path, text, overwrite?)` (画面を通さずにフォルダを読み書きして再開を試す。#795) / `setNextPickedDirectory(handle | null)` (画面が次に開くフォルダのピッカーを 1 回だけ差し替える。コピー先の選択・フォルダを開く・新しいフォルダの親を選ぶ、の 3 か所に効く。#800) / `setFakeVerification(entries | null)` (検証の実行の入口を、対応表どおりに結果を返す偽物 `verification/fakeRunner.ts` に差し替える。null で実物に戻す。#799。`stdoutFromInputFile` の行は、渡された入力ファイル = 教材のその名前の中身を stdout にし、渡されていなければ `runtime-error`。#1256) / `fakeVerificationCalls()` (偽物が呼ばれた順の `{ filename, stdin, inputFiles? }`。`inputFiles` は入力ファイルを渡された呼び出しだけが持つ名前の並び。#799 / #1256)。E2E 側の足場は [`packages/e2e/tests/helpers/author.ts`](../../e2e/tests/helpers/author.ts)。ネイティブのフォルダのピッカーは Playwright で操作できないので、テストは OPFS (`navigator.storage.getDirectory()`) のハンドルを教材フォルダとして渡す。OPFS は権限が常に `granted` なので、`prompt` の経路はユニットテストが担う。本番ビルドに残らないことは `production-build.spec.ts` が見張る (#795)
- E2E 側の読み手は [`packages/e2e/tests/helpers/author.ts`](../../e2e/tests/helpers/author.ts) (`authorUrl()` で author の dev サーバを直接開き、`openAuthorFolder` などで操作する)。

## 契約を変えるとき

- **この契約を変えるときは、`packages/e2e` の E2E (`tests/author-*.spec.ts` と `helpers/author.ts`) と同じ PR で変える**。片方だけ変えると E2E が赤になるか、もっと悪いと別の要素を読んで黙って通る。
