# packages/editor — AGENTS.md

`@typedcode/editor` は **キーストロークを記録して証明 ZIP を作る Monaco エディタアプリ**。

このファイルには、毎回読む責務・不変条件・罠の見出しだけを置く。理由・例外・表・一覧は [docs/](docs/) にあるので、下の「触る前に読む」で当たる文書を、コードを触る前に読む (置き場の規則は root の [AGENTS.md](../../AGENTS.md)「ドキュメント階層」)。

## 責務と境界

- **持つ**: Monaco との統合、イベント検出 (paste/drop/keyboard/mouse/focus/visibility)、PoSW 用 Web Worker のホスト、IndexedDB 永続化、ZIP エクスポート、Turnstile クライアント、署名済み cp の発行依頼
- **持たない**: 検証ロジック (verify 側) や暗号証明エンジン本体 (shared 側)。`TypingProof` のファサードを使うだけで、ハッシュ計算アルゴリズム自体には触らない
- **内部ライブラリへ出したもの**: コード実行 (実行器・ターミナル・`CodeExecutionController`) は `@typedcode/code-runtime`、共有 UI (`showModal`・`dialogA11y`・markdown・`MonacoConfig`・About の骨組み・タブの並べ替え・共通 CSS) は `@typedcode/app-ui`。`/author` と editor 本体の共有部分。**作問画面 (`/author`) は `packages/author` (`@typedcode/author`) に移った** ([AGENTS.md](../author/AGENTS.md)。#807)。editor は author を import せず、author は editor の `src` を import しない (ADR-0052)

## 触る前に読む

| 触るもの | 先に読む |
|---|---|
| 下の不変条件に関わるコード (記録・署名・保存・export・救出・復元・起動時の容量の試験) | [docs/invariants.md](docs/invariants.md) の同じ番号 |
| どこに何があるか、記録と export の流れ | [docs/architecture.md](docs/architecture.md) (ディレクトリ一覧・データフロー) |
| `data-*` 属性・ダイアログ・dev フックと、それを読む E2E | [docs/state-contract.md](docs/state-contract.md) |
| 実行器・`CodeExecutionController`・ターミナル・`@wasmer/sdk`・Pyodide の更新 (`@typedcode/code-runtime`) | [packages/code-runtime/AGENTS.md](../code-runtime/AGENTS.md) と [その罠](../code-runtime/docs/pitfalls/code-execution.md) |
| 実行の記録・マーカー・`RuntimeManager` (`execution/`) | [docs/pitfalls/code-execution.md](docs/pitfalls/code-execution.md) |
| `showModal`・`dialogA11y`・markdown・`MonacoConfig`・共通 CSS (`@typedcode/app-ui`) | [packages/app-ui/AGENTS.md](../app-ui/AGENTS.md) |
| モードの判定・試験の開始と解錠・授業 / 課題・`.tcexam` / `.tcclass`・問題パネル | [docs/pitfalls/modes.md](docs/pitfalls/modes.md) |
| `/author` (作問画面) | [packages/author/AGENTS.md](../author/AGENTS.md) (editor には無い) |
| タブを閉じる・消す経路、IndexedDB のスキーマと接続、二重起動、離脱、スクリーンショット | [docs/pitfalls/storage-and-lifecycle.md](docs/pitfalls/storage-and-lifecycle.md) |
| IME・Monaco のイベント、ダイアログ、起動時の処理、対応ブラウザ、Vite の設定 | [docs/pitfalls/recording-ui-build.md](docs/pitfalls/recording-ui-build.md) |
| Safe Exam Browser の調査ページ (`/seb-probe.html`・`src/dev/`。dev サーバだけ) | [docs/seb-probe.md](docs/seb-probe.md) |

## 重要な不変条件

ここは見出しで、全文 (理由・例外・回帰テスト) の正本は [docs/invariants.md](docs/invariants.md) の同じ番号。関わるコードを触る前に全文を読む。番号は変えない (コード・テスト・他の文書が番号で参照する)。足す・変えるときは、全文を docs/invariants.md に書き、ここには見出しを 1 行だけ置く。

1. **Event #0 は `humanAttestation`**: ファイル作成時の Turnstile 認証をチェーンの根として固定する。**他のイベントを #0 にしてはいけない**。casual/class は Turnstile を `/api/session/start` に統合し、initialize より先に実行して root をサーバアンカーする (ADR-0017)。新しいタブの記録の仕様は `config/proofSpec.ts` が決め、既定は typing-proof@2 (#1386)、試験は問題パッケージの版で決まる (`exam-package@2` は typing-proof@2。`@1` と legacy の `.tcexam` は開かない)。作成時の認証全体は `TAB_CREATE_VERIFICATION_BUDGET_MS` で打ち切る (#375)
2. **`EventRecorder` は fire-and-forget**: PoSW 待ちで UI をブロックしない。代わりに `queuedEventCount` を露出して UI が表示する
3. **`SignedCheckpointService` は単一フライト**: 並列 `flush()` を許すと同一 cp の二重署名で `previousSignedCheckpointHash` チェーンが破綻する (ADR-0003)。**署名は `sessionStartToken` 前提** (ADR-0027) で、署名専用に取った token は root に焼かない。`TOKEN_EXPIRED` は恒久失敗にせず取り直す (#682。ただし editor は legacy の token を取らない = #937 / #963)。export・保存・救出は token の取り直しの成否を待たない。`contentHash` が空の cp は enqueue しない (#571)。checkpoint の作成と署名の付与は永続化を要求する (#654)
4. **`InputDetector` の paste 検出**: `SessionContentRegistry` と照合して `insertFromPaste` (禁止) と `insertFromInternalPaste` (許可) を分ける。この判定がピュアタイピング判定の入口。**検出の範囲はイベントで分ける** (#697): paste と copy / cut は Monaco のコンテナ、drop はエディタ領域のドロップゾーン (`.workbench`) で拾い、drop を聞く検出器は 1 つだけにする。コードに重なって出る部品 (コマンドパレット・ツールチップなど) の上へ落とした文字列は、コードに入れず、拾わない (#1244)。メニューとコマンドからの貼り付けも、`tracking/pasteCommand.ts` が同じ paste イベントに乗せる (#1219)。コンテナの中でも、検索・置換ウィジェットの検索欄への paste / drop と、コマンドパレットへの paste と、重なって出る部品 (ウィジェットの入力欄・中に開いた別のエディタなど) からの copy / cut は拾わず、置換欄への paste / drop は、legacy のタブでは拾い、typing-proof@2 のタブでは拾わない (検索の窓を読めないときは拾う。#732 / #1143 / #1217)。コピーと切り取りは、クリップボードに入った文字列を `copyOperation` に残し、切り取りは本文から消す編集より先に記録する (#1210)
5. **IndexedDB の書き込みは逐次**: イベント記録順序が崩れると復元時のチェーンが壊れる。同じ `(tabId, eventIndex)` への `appendEvent` は同じ hash の再 append だけを冪等な成功とし、hash が違えば `EventChainConflictError` で reject する (#484 / #237)。append は全文入りの tabs 行を書き直さない (#627)。所有権を失ったと分かったらラッチして書き込みを止める (#237)。チェーンに載るイベントは、確定の通知 (`setOnEventCommitted`) を `TabManager` が全タブに配線した受け手で、記録の入口によらず確定順に `appendEvent` する (#471 / #873 / #877)。書き込みは transaction の `oncomplete` で成功とする (#543)。保存状態 (`#sync-status-item`) は永続化の成否を表し、export は保存の失敗で止めない
6. **エクスポート前 attestation**: `ProofExporter` の export (`exportAllTabsAsZip`) は Turnstile 検証を通す。ただし **exam / class は `preExportBestEffort=true`** で、Turnstile 不達/失敗でも失敗 attestation を記録して提出 ZIP を出す (ADR-0006/0011)。casual はブロックする。assignment は casual と同じ `false` で、`.tcclass` の方針が上書きする (#645)
7. **救出は Turnstile・PoSW・IndexedDB・ネットワークの成功に依存しない。救出ファイルは proof を含まない** (ADR-0042、#544): `RescueExporter` は待機・Turnstile・`flushToIndexedDB`・`waitForQueueDrain`・署名の `waitForFlush`・スクリーンショット・`exportProof()` を呼ばない。1 タブの読み出しの失敗で他のタブを止めない
8. **復元時に証明と食い違った元のコードを上書き・削除しない** (ADR-0042 段階 2、#413): 復元はバッファを replay 版にして proof を valid に保ち、元の content は `unprovenContents` ストアに追記のみで残す。このストアに put・delete の経路を作らない。元のコードをバッファへ自動で戻さない
9. **起動時の空き容量の試験は、セッション DB とは別の DB に書いて消し、容量不足でも起動を止めない** (#626): 警告であってゲートではない。容量切れは `QuotaExceededError` の名前だけで判定しない。結果はハッシュチェーンに記録しない

## 状態契約 (data-* 属性)

E2E (`packages/e2e`) は editor の UI 状態を、翻訳テキストや CSS クラスではなく [docs/state-contract.md](docs/state-contract.md) の表に挙げる **data-\* 属性** と dev 限定フック `__tcTestSnapshot` で読む ([ADR-0034](../../docs/adr/0034-replace-manual-verification-with-automated-tests.md)、#433)。値は生の値 (id・言語 id・enum) で、翻訳しない。既存の class (`active` / `synced` など) や表示テキストはそのまま残してあり、契約はそれに**足した**もの。

- 全表のほか、`data-dialog` の名前、dev フック (`__tcTestSnapshot` など)、E2E 側の読み手も docs/state-contract.md にある。属性を足す・変えるときは表を同じ PR で直す
- **この契約 (要素・属性名・値域・「無い」の意味・snapshot の形) を変えるときは、`packages/e2e` の E2E と同じ PR で変える**。片方だけ変えると E2E が赤になるか、もっと悪いと別の要素を読んで黙って通る。契約を固定しているユニットテストの一覧も docs/state-contract.md にある

## よくある罠

見出しだけを場面別に並べる。本文 (理由・経緯・回帰テスト) は各ファイルにあり、同じ見出しで始まる。その場面のコードを触る前に本文を読む。罠を足すときは、本文を場面のファイルに書き、ここには見出しを 1 行足す。

### コード実行 — [docs/pitfalls/code-execution.md](docs/pitfalls/code-execution.md)

- C の複数ソースの実行 (#713) の start / result は入口のタブにだけ記録し、集合はタブの ID で持つ
- 授業の教材 (ADR-0715 / #1257) はタブの ID から問題を引き、実行のたびに IndexedDB から読んで SHA-256 を確かめる
- p5.js のスケッチは自分では終わらないので、画面から消える操作のすべてで止める (#1295 / ADR-0706)

実行器・コントローラ・ターミナルの罠は `@typedcode/code-runtime` にある ([AGENTS.md](../code-runtime/AGENTS.md) にある見出しの本文は [その罠](../code-runtime/docs/pitfalls/code-execution.md))。HTML プレビューの罠は #953 で撤去とともに外した。

### 入口とモード — [docs/pitfalls/modes.md](docs/pitfalls/modes.md)

- 問題の入出力例は表示するだけで、判定も記録もしない (#648 / ADR-0048)
- 入口は学生にモードを選ばせない (ADR-0046、#644。ADR-0015 のランディングを置き換え)
- 試験モードはパスで入る (ADR-0011, ADR-0010 の sticky を置換)
- 試験モードの暗号コア解錠 (ADR-0006)
- 試験の許可言語は境界ごとに判定する (#727)
- 授業/課題モードの平文問題配布 (ADR-0014/0015)
- `.tcclass` の方針 (`policy`) は入口の能力より優先する (#645)
- 配布物は classId と方針の組ごとの作業スペースで開く (#646 / ADR-0062)
- 試験は examId と variant の組ごとの作業スペースで開き、封印はそのゲートで解く (#889 / ADR-0063)
- 試験を開くリンクの検査 (#1603)
- 新仕様の問題パッケージは版で読み手を 1 つ選び、開かない版を「壊れたファイル」と言わない (#1144)
- SEB モードは起動時に 1 回決め、能力・導線・SEB の記録を決める。記録は計算し直した値だけ送る (#1054 / #1052)
- 試験の入力条件は試験のタブを開くときに 1 回決め、禁止した貼り付けとドロップは、記録より先に止める (#1322 / ADR-1017)
- 解錠の前の入力環境の確認は、知らせるだけで、解錠を待たせず、記録もしない (#1325 / ADR-1024)
- 試験中の「相談」の帯は、編集を止めず、回数も文字列も記録しない (#1326 / ADR-1027)
- 補完・括弧・字下げの設定は `editor/typingAssist.ts` だけに書き、切るときは候補の提供元も塞ぐ (#1323 / ADR-1017)
- 入場時の初期状態 (ADR-0015)

作問画面 (`/author`) の罠は `packages/author` に移った ([AGENTS.md](../author/AGENTS.md)。#807)。

### 保存・タブ・インスタンスのライフサイクル — [docs/pitfalls/storage-and-lifecycle.md](docs/pitfalls/storage-and-lifecycle.md)

- beforeunload は「確認」と「状態保存」を別のフラグで分ける (#445)
- 作業スペースへ移る前に、記録の計算を待ち、IndexedDB と sessionStorage の両方の保存を確かめる (#646 / ADR-0062)
- 授業の教材は、作業スペースへ移る前に移動先の IndexedDB へ書き終え、sessionStorage には対応だけを渡す (#1257 / ADR-0715)
- p5.js は自由利用だけの言語で、能力 `ModeCapabilities.sketch` で決める (#1295 / ADR-0706)
- `SingleInstanceGuard` の判定は Web Locks で、時間に依存させない (#494)
- `SingleInstanceGuard` はページを離れるとき (`pagehide`) にだけ破棄する (#483)
- スクリーンショットは「チェーンに記録できるときだけ」保存し (#503)、ZIP には書き出した証明が記録した画像だけを入れる (#1181)
- タブを閉じる後始末は順序が要る (#342)
- exam を除き、利用者の明示の操作なしに、コードとイベントを IndexedDB から削除しない (#317 / ADR-0057。例外は、復元で見つけたイベント列の飛びより後の行を `unprovenContents` へ写してから消すことだけ = #878 / ADR-0058)
- タブの復元は作成時の fingerprint を使う (#944)
- 記録を切り詰めたタブは、以後のチェックポイントを署名に送らない (#900)
- 署名 cp の受領は、署名を付けた状態の保存が済んでから記録する (#1147)
- 復元の途中に求められた保存は、全タブを一覧に入れ終えてから 1 回だけ書く (#1263)
- sessionStorage の控えに無い開いているタブは、IndexedDB の行から末尾に足す (#1270)
- IndexedDB のバージョンマイグレーション
- IndexedDB の接続のライフサイクル (#325)

### 入力の記録・ダイアログ・起動・ビルド — [docs/pitfalls/recording-ui-build.md](docs/pitfalls/recording-ui-build.md)

- `vite-plugin-top-level-await` を再導入しない (#255)
- ダイアログは `@typedcode/app-ui/dialog-a11y` (`packages/app-ui/src/dialogA11y.ts`) の `attachDialogA11y` を使う (#305)
- 起動時ワンショットは「セッションのスナップショット型」に登録する (#405)
- IME の composition は Monaco の `onDidCompositionStart` / `onDidCompositionEnd` で取る (#720)
- `editor.inComposition` で確定の編集を判定しない (#720)
- Monaco の `onDidChangeModelContent` イベントは ICustomEvent ではない
- Monaco の公開の型に無いものを読むのは `tracking/editReason.ts` と `tracking/findController.ts` だけにする (#1143)
- 記録の仕様ごとの分岐は `default` の無い `switch` で書き、`edit.kind` を決める場所は 1 つにする (#1175)
- Monaco の標準のドロップ (`dropIntoEditor`) を有効に戻さない (#1167)
- 配信ヘッダ (COOP / COEP / CSP) は `config/deliveryHeaders.ts` から作り、`public/_headers` に書かない (#411)
- COEP / CORP を差し替える規則は、文書と部品で分ける (SEB 用の入口 `/seb/…` だけ `require-corp`。#1049)
- ビルド時に注入される `__GIT_COMMIT__` 等
- 記録させるのは Chromium 系と、SEB の中の WebKit だけ (#596 / #1048 / ADR-0033 / ADR-0064)

## i18n

- `src/i18n/translations/{ja,en}.ts` に翻訳を追加
- `src/i18n/types.ts` の `TranslationKeys` に **必ず** 同じキーを追加 (宣言済みセクション内のキーは型エラーで漏れを検出。ただし index signature があるため**新規トップレベルセクション**の追加漏れは型では拾えない点に注意)
- ロケール検出: localStorage → ブラウザ言語 → `ja`
