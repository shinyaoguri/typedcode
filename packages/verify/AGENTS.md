# packages/verify — AGENTS.md

`@typedcode/verify` は **エクスポート ZIP を独立に検証する Web アプリ**。エディタとは別ドメインでも動くべきで、検証はクライアント側で完結する。

このファイルには、毎回読む責務・不変条件・罠だけを置く。理由・例外・表・一覧は [docs/](docs/) にあるので、下の「触る前に読む」で当たる文書を、コードを触る前に読む (置き場の規則は root の [AGENTS.md](../../AGENTS.md)「ドキュメント階層」)。

## 責務と境界

- **持つ**: ファイル投入 (drag&drop / FSA API)、Worker 経由のチェーン検証、PoSW 検証、署名済み cp の検証、UI 表示 (タイムライン、チャート、信頼スコア)、差分表示
- **持たない**: イベント生成、proof の改変。**読み取り専用**。About の骨組み・タブの並べ替え・beta の印・アイコンと、画面の基本の色・ステータスバーの CSS は `@typedcode/app-ui` の部品を使う (Monaco と markdown の入口は使わない。#1339 / #1432)

## 触る前に読む

| 触るもの | 先に読む |
|---|---|
| 下の不変条件に関わるコード (検証の合成・スクリーンショット・ZIP の読み出し・提出物の照合・フォルダ監視) | [docs/invariants.md](docs/invariants.md) の同じ番号 |
| どこに何があるか、投入から結果の表示までの流れ | [docs/architecture.md](docs/architecture.md) (ディレクトリ一覧・データフロー) |
| `data-*` 属性と、それを読む E2E | [docs/state-contract.md](docs/state-contract.md) |
| `state/VerificationQueue`、`TrustCalculator`、タブの status の決め方 | [docs/verification.md](docs/verification.md) |
| 色・枠・寸法 | [packages/app-ui/docs/workbench-look.md](../app-ui/docs/workbench-look.md) |
| 提出物の一覧、1 件の画面の枠 (コード・下のパネル・左右のサイドバー)、カード、シークバー、チャート | [docs/result-ui.md](docs/result-ui.md) |
| 開発者向けの状況ページ (`/status/`。staging のビルドだけ)、`version.json` | [docs/status-page.md](docs/status-page.md) |

## 重要な不変条件

長い項目は見出しと最初の文だけを置いてある。全文 (理由・例外・回帰テスト) の正本は [docs/invariants.md](docs/invariants.md) の同じ番号で、関わるコードを触る前に読む。番号は変えない (コード・テスト・他の文書が番号で参照する)。足す・変えるときは、全文を docs/invariants.md に書き、ここには見出しを 1 行だけ置く。

1. **検証は cp の間隔を仮定しない** ([docs/adr/0004-verifier-checkpoint-stance.md](../../docs/adr/0004-verifier-checkpoint-stance.md)): 33 イベントごとでも 100 イベントごとでも 1 cp しかなくても動かなくてはいけない。`shared` 側の `CHECKPOINT_INTERVAL` の値を hard-code しない
2. **未署名 cp の sampling を信頼しない**: 検証成功条件として「サンプリングで OK だった」だけでは不可。フルチェーン検証または署名済み cp の連結検証が前提 (PR #60 のハードニング)
3. **検証 (Web Worker) は決定的**: `workers/verificationWorker.ts` (中身は `workers/verificationWorkerCore.ts`) は同じ proof に対して常に同じ結果を返す。乱数 / 時刻 / ネットワーク状態に依存しない。verify は Workers の `/api` を一切呼ばない (署名済み cp の公開鍵は shared の `checkpointKeys` レジストリに同梱。検証側で attestation の署名は照合しない)
4. **マルチタブ proof はタブ毎に独立した `<name>_proof.json` を N 個**として扱い、各タブを個別に検証する (verify-cli は全件検証、verify(web) はタブごと)
5. **i18n キーは型と同期**: `src/i18n/types.ts` の `VerifyTranslationKeys` に新規キーを追加しないと TS2353 が出る
6. **スクリーンショット判定は全軸を `shared` に委譲する** (#212 / #213): per-image は `checkScreenshotImage`、剥ぎ取り (`chainOnly`) は `countChainOnlyImageHashes`、チェーン側ハッシュ集合は `collectChainImageHashes`。web に判定式を書くと verify-cli と結論が食い違う (実際に `chainOnly` が web だけ欠落し、剥ぎ取りが沈黙していた)
7. **画像の照合に使うチェーン側の `imageHash` の集合を、Web が渡さない** (#212 / #1281): 画像と proof をまとめて verifier に渡し、返った照合だけを使う (渡し忘れが fail-open になり、画像と manifest をセットで差し替えた改竄を見逃した)
8. **入力の種類で「0 枚」と「未検査」を区別する**: ZIP とフォルダは**コンテナ**なので `screenshots/` が無ければ 0 枚 = 剥ぎ取り疑いを見る。proof.json 単体は検査対象が無いので `undefined` = 未検査として issue を上げない (verify-cli の `Screenshots: not checked` と同じ意味論)。両者を混同すると overclaim または誤検知になる
9. **JSZip の `.async(...)` を直接呼ばない** (#234): ZIP (フォルダの中の ZIP も。#1399)・JSON 単体は検証 Worker が verifier の `readSubmissionWithDetail` で 1 回だけ読み、proof・同梱ソース・画像・表示だけのファイルを 1 つの予算に載せる (#1264)。Web は自分で ZIP を開かない。`.async(...)` は申告サイズを無視して最後まで展開するので、サイズを詐称した ZIP で採点者のブラウザが OOM する。`services/__tests__/zipReadPolicy.test.ts` が、直接呼び出しと JSZip の読み込みを機械的に禁止する (文書ルールだけだった #149 では 6 箇所まで再発した)
10. **拡張子 → 言語の表は shared の `LANGUAGE_MAP` が正本** (#278): `KNOWN_LANGUAGES` (= proof の `language` の allowlist の導出元。#248) もここから導出される。verify に表を書き起こさない。`services/fileUtils.ts` は shared の `getLanguageFromExtension` / `getFileType` / `isProofFilename` を再エクスポートするだけで、`isBinaryFile` だけ「画像は別経路で扱う」ため `isImageFile` 除外を重ねる。`services/__tests__/fileUtilsPolicy.test.ts` が表の再出現を機械的に禁止する
11. **proof の名前 (`*_proof.json` / `*_proof_N.json`, shared の `isProofExportFilename`) なのに読めないファイルは、plaintext / success として並べず error として残す** (#292)

12. **同梱ソースと `proof.content` の照合は shared の `matchSubmissionSources` に委譲する** (#293): どの入口でも (フォルダは 16)、verifier が提出物の単位で照合した結果 (`checkSubmissionWithDetail` の `report`) を `FileController.applySubmissionReport` がタブに付ける (#1264)
13. **外部更新 (FSA フォルダ監視) は同じタブ ID での取り込み直し** (#695)。表示状態 (proofData・language・startTimestamp)・提出物の材料 (`FolderSubmission`)・検証結果を新しい内容の同じスナップショットに揃え、更新経路で状態を部分的に組み立てない (旧実装は status と結果だけを初期化して新しい rawData を検証に回し、古い本文と新しい検証結果を合成して表示していた)
14. **フォルダ監視の読み取り失敗は削除ではない** (#699)。`FolderSyncManager.traverseForComparison` は読み取りの失敗 (ディレクトリの `values()`・個別の `getFile()`) を握り潰さずに投げ、`checkForChanges` はその回の追加・変更・削除を一切確定せず前回のスナップショットを保って `onSyncError` を呼ぶ (読めなかったエントリを「消えた」と見ると、読み込み済みのタブ・検証結果が一覧から消える)
15. **すべての proof を `@typedcode/verifier` (`legacy-view`。Worker が持つ提出物の proof は `verifySubmissionFileWithDetail`、それ以外と、Worker を作り直して提出物を失った proof は `verifyProofWithDetail`。中身はどちらも shared の `verifyProofBySpec`) に渡し、結果の写し方を verify-cli と同じ判定にそろえる** (#934 / #995 / #1123 / #1264)。仕様を自分で見分けず、問題パッケージも検証せずに渡す。写しは verify-cli と同じ shared の `projectSpecResult` を呼び (#942)、`services/specResult.ts` は試験束縛を Web の形に組み立てるだけ (`webCliParity.test.ts` / `specWebCliParity.test.ts` が一致を固定)。対応していない版・構造不正は検査していない (`support`・`data-integrity="not-evaluated"`) として error にし、改ざんとは書かない。表示・統計が events と本文を読むときは `services/proofEvents.ts` の `readableEvents` / `readableContent` を通す。時刻アンカー層は shared が返す post-hoc の照合で決め、照合の無い結果だけ `partial` で止める (`deriveAssuranceForResult`。#939)。テスト鍵の注入口は UI・URL・環境変数に出さない
16. **フォルダ (FSA) に直接あるファイルは、開いたフォルダで 1 つの提出物として verifier に読ませる** (#1281): ファイルが揃ってから `FileController.settleSubmission` が ZIP と同じ `readSubmission` に渡す。読めていない画像・proof がある間は画像の結論を付けない (欠損と見ない。#773)

## データフロー

流れの図と各段の注記は [docs/architecture.md](docs/architecture.md)。**Worker 内で検証を再合成しないこと** (#211): 検証の合成は `@typedcode/verifier` 経由の shared の `verifyProofBySpec` (不変条件 15) に一本化してあり、web と CLI の結論の一致は `services/__tests__/webCliParity.test.ts` (#216) が固定している。ZIP・JSON 単体の読み込みと提出物の単位の照合も Worker の中で verifier が行い (#1264)、ZIP を開いたときの一覧・結論・検査の項目が `verifySubmission` と verify-cli に一致することは `ui/__tests__/submissionWorkerParity.test.ts` が固定する。

## 状態契約 (data-* 属性)

E2E (`packages/e2e`) は判定を翻訳テキストや色クラスではなく、[docs/state-contract.md](docs/state-contract.md) の表に挙げる **data-\* 属性** で読む ([ADR-0034](../../docs/adr/0034-replace-manual-verification-with-automated-tests.md))。値はすべて生の enum (shared / TrustCalculator / VerificationController の値そのもの) で、翻訳しない。

- 全表と、属性を付ける・外す規則 (判定を表示していない間は付けない、`data-status` の出所、active の 4 か所の同期) は docs/state-contract.md にある。属性を足す・変えるときは表を同じ PR で直す
- **この契約 (要素・属性名・値域・「無い」の意味) を変えるときは、`packages/e2e` の E2E と同じ PR で変える**。片方だけ変えると E2E が赤になるか、もっと悪いと別の要素を読んで黙って通る。

## 信頼スコア (`TrustCalculator`)

`TrustCalculator` は加減点ではなく issue リストを組み立てる。タブとサイドバーの status もこの結果から決まる (`services/tabTrust.ts`)。重さの条件を他に書かない。`note` は確かめていないこと・入力の仕方の事実で、緑にも警告の色にもしない (#214 / #1441)。error 条件を増やすときは CLI 側も同時に見ること。issue の区分と全文は [docs/verification.md](docs/verification.md) (検証キューも同じ文書)。

## よくある罠

- **`finalChainHash` の検証は 2 段**: `proof.finalHash` が記録値、`verifyFinalChainHash` が再計算値。両者一致を確認する
- **本番は自分の origin と CSP で動く (#857 / ADR-0052)**: verify は専用の Pages プロジェクトに base `/` で出る (production は `https://verify.typedcode.dev`、beta は `https://verify-beta.typedcode.dev`、staging は `staging.<verify のプロジェクト>.pages.dev`、PR の preview は `pr-<N>.<verify のプロジェクト>.pages.dev`)。配信ヘッダ (COOP / COEP / CSP) はビルドが dist の直下に生成する `_headers` で、規則は `src/config/deliveryHeaders.ts`。外部の配信元を足すときはそこを直す (`public/_headers` は置かない。editor の CSP はもう掛からない)。editor の origin の `/verify` は editor の `_redirects` が転送する
- **editor の URL はビルド時の `VITE_EDITOR_URL` で決まる** (#857): editor へのリンクは相対パス (`/`) にしない (別 origin なので verify 自身の `/` に戻る)。localStorage (テーマ・言語の設定) は editor と origin が分かれていて共有しない
- **一括の読み込み (ZIP・フォルダ・フォルダ内の ZIP・複数のファイルの投入) の間はサイドバーを描き直さない** (#1079 / #1089): `Sidebar.beginBatch` / `batch` で溜め、終わりに 1 回描く。状態はその場で登録し、描く材料を終わりにまとめて渡さない。await をまたぐ一括は finally で閉じる。詳細は [docs/architecture.md](docs/architecture.md)「サイドバーの描き直し」
- **検証の状態の更新はサイドバーの行の状態の部分だけを書き換える** (#1090): 一覧全体は作り直さない。状態で変わる行の表示は `Sidebar.paintFileStatus` に書く (`createFileItem` に書くと状態の更新で古いまま残る)。フォルダの行に子の状態から決まる表示を足すなら祖先も追従させる。詳細は [docs/architecture.md](docs/architecture.md)「サイドバーの描き直し」
- **File System Access API はブラウザ依存**: Chrome/Edge のみ。フォールバック (`<input type="file">`) を維持
- **枠・節目・画像の一覧は、答案を切り替えるときに `ResultPanel.clearAnswerViews` で片付ける** (#1442): 前の答案の節目や画像が残ると、別の人の記録に見える
- **提出物の一覧は、検査していないものを「改変なし」に数えない** (#1443): 対応していない版・読めないファイル・取り消し・検証中は別の種類にする。一覧を出している間は 1 件の画面を片付け、一括の読み込み中は次の検証を始めない (`VerificationQueue.setHeld`)。[docs/result-ui.md](docs/result-ui.md)「提出物の一覧」
- **チャートのズーム / パン状態は `ChartPreferencesService` で永続化**: 検証結果のリセット時にクリアするか、ユーザー設定として残すかの線引きに注意
- **`tab-switches.json` はチェーン外の平文サイドファイル**: 各タブの proof とは独立で、ハッシュ連鎖に入らず verify / verify-cli も読まない。順序や内容を変えても検証結果は変わらない (監査用の人間向け情報)
- **試験束縛カード (ADR-0006)**: `proof.exam` がある proof は root 束縛を worker が runtime で検証済み (`verifyInitialHashRoot` の exam 分岐。worker は proofData 全体を受け取るか、自分が読んだ提出物の proof を使う)。完全束縛 (署名/復号/内容) は **`.tcexam` / `exam-package@2` を「問題パッケージを読み込む」で取り込んだとき** (形式は中身で分ける。#941。`exam-package@2` は typing-proof@2 の proof だけに効き、`verifyProofBySpec` が束縛を検証する。不変条件 15) `verifyExamBinding` で検証 → `VerificationQueue.reverifyWithManifest` で当該タブのみ再検証 (proof はタブの `proofData` を渡す。キューは完了した proof を持っていない)。result-card は**折りたたみ式** (`.result-card-content` は既定 `display:none`、ヘッダクリックで展開) なので、ボタンは展開後に現れる。なお package 未提供 (root 束縛のみ) のカードは **warning (緑にしない) + 既定展開** にしてある (`examBindingCardStatus`。導線を畳みの中に隠さない。#281)
