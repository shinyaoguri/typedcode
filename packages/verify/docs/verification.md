# packages/verify — 検証キューと信頼スコア

`state/VerificationQueue` (Worker の待ち行列・キャンセル・障害) と `TrustCalculator` (issue リストとタブ status の軸) を触るときに読む。[AGENTS.md](../AGENTS.md) から移した節。

## 検証キュー (`state/VerificationQueue`)

- Worker は 1 本で、1 件ずつ処理する。待ち行列は **proof のイベント数の少ない順** (同数は到着順。処理中の 1 件は動かさない)。重い proof の後ろで軽い proof の結果が待たされないため (#331)
- **一括の読み込みの間は次の検証を始めない** (`setHeld` に `Sidebar.isBatching` を渡し、終わったら `resume`。#1443): 読み込みも同じ 1 本の Worker が行う。間に検証を挟むと、40 件の投入の読み込みがほとんどの検証の後まで終わらず、その間サイドバーにも提出物の一覧にも何も出ない。並列数 (1 本) と検証する量は変わらない。代わりに Worker は、読み終えた提出物をその検証が済むまで全部持つ (開いたフォルダを 1 つの提出物として持つのと同じ)
- `cancel(id)`: 待ち行列から外すか、処理中なら Worker を terminate して作り直して次へ進め、`onCancelled` を呼ぶ (→ `VerificationController.handleCancelled` が `cancelled` を流す)。`remove(id)` は同じ外し方でコールバックを呼ばず、その id のモード・問題パッケージも消す (ファイルを消したとき。`TabController.forgetFile` が呼ぶので、ファイル単体の削除もフォルダごとの削除も通る)
- **パース済みの proof は完了 (result / error / cancel / remove) で手放す**。再検証 (`reverifyWithManifest(id, manifest, proofData)` / キャンセル後の `requeue(id, proofData)`) は**呼び出し側がタブの `proofData` を渡す** (キューに写しを残さない)。`requeue` はいまの既定モードで並べ直す (重い full を止め、fast に切り替えてから再検証する逃げ道)
- **検証モードは並べた時点で項目ごとに決まる** (`modeMap`)。既定モード (`setMode`) は設定メニューの切り替え (`ActivityBar` → `AppController.onVerifyModeChange`) が変え、次に並べる項目から効く。完了した結果も並べ済みの項目も、切り替えで検証し直さない。画面から切り替えたモードが検証まで届くことは e2e の `verify-web-mode.spec.ts` が見る (#1074)
- 作り直す前の Worker や、処理中でない id から遅れて届いたメッセージは捨てる。`state/__tests__/VerificationQueue.test.ts` が Worker のモックで固定する
- **提出物 (ZIP・JSON 単体) は Worker に読ませる** (`readSubmission`。#1264): 読めた提出物の container は Worker が持ち、その proof の項目 (`QueueItem.submission`) は proof を送らずに提出物の中の位置で指す (Worker の中で verifier の `verifySubmissionFileWithDetail` が検証する)。Worker を作り直したら (キャンセル・削除・障害) 新しい Worker は container を持たないので、proof を送って proof 1 件の入口で検証する (結論は同じ。同梱ソースと画像の照合はメインスレッドのタブが持ち、`VerificationController.deriveStatus` が合流させる)。読み込みの途中で作り直したら、新しい Worker に読ませ直す。提出物の proof をすべて渡し終え (`FileController` が `endSubmission` を呼ぶ)、その項目がすべて済んだら (結果・エラー・キャンセル・削除・`clear`)、Worker に手放させる (`forget`)。再検証 (問題パッケージ・`requeue`) は、Worker がまだ持っていればその提出物で、手放していれば proof を送って検証する。`state/__tests__/VerificationQueue.submission.test.ts` が Worker のモックで固定する
- **Worker 自体の障害 (`onerror`・`new Worker` の失敗) では、その個体を terminate して捨てる** (読み込みに失敗した Worker は後続の要求にも応答しない)。処理中の項目を 1 度だけエラーにし、次の項目は新しい Worker で処理する。応答 (result / error) を返せないままの障害が `MAX_CONSECUTIVE_WORKER_FAILURES` 回続いたら、処理中と待ち行列の項目をすべてエラーで終える (#700)。proof 単位の `error` メッセージは Worker の障害ではないので、同じ Worker のまま次へ進む。障害が続いて Worker を作れなくなったら、途中の読み込みも reject する (`FileController.processFile` は読み込みの失敗として表示する)

## 信頼スコア (`TrustCalculator`)

`TrustCalculator.calculate` は加減点スコアではなく **issue リスト** を組み立て、`determineLevel` で `failed`(error あり) / `partial`(warning あり) / `noted`(note だけ) / `verified`(issue なし) に落とす。一覧は重い順に並べる。重さの分け方 (#1441):

- `error` は検査が落ちた (または検査できなかった)
- `warning` は証拠があるのに合わない・足りない
- `note` は証拠が無い・確かめていない・入力の仕方の事実。**普通に書いた記録でも出るので、警告の色も三角の印も使わない**。それでも issue には残す: 0 件にすると緑になり、確かめていないことまで確かめたと読まれる (#214)

issue を上げる要素:

- **error**: **対応していない版・仕様、版が読めない、構造が合わない proof (`version` / `metadata` component。#995。検査していないので理由を 1 件だけ出し、proof の検査ごとの issue は積まない。スクショと提出物の issue は積む)**、metadata 不正、ハッシュチェーン不正、スクショの不一致、**提出物の不整合 (同梱ソースが `proof.content` と不一致・対応が曖昧。`source` component。#293)**、署名 cp が anchored だが invalid、**セッション開始トークンと署名 cp の sessionId 不一致 (spec §6.3。整合性ではなく `anchoring` 層に上げる)**、**token はあるが検証できない (`rootAnchorFailure`、#329。未登録 keyId / 署名不正 / 端末束縛の不一致。`anchoring` 層に上げ、そのときは root 未アンカーの note を重ねない。文言は `trust.issueSessionTokenUntrusted.*` で、未登録 keyId のときだけ keyId と「registry が古い可能性」を出す)**、exam 束縛失敗 (package 提供時)。総合判定 (`isOverallValid`) が不合格なのにどれにも当たらなければ、理由を特定できない error を 1 件積む (合格側に倒さない)
- **warning**: 署名 cp なし (`mode` が `class` / `assignment` / `exam` か、読めないとき)、post-hoc (署名の時刻が短い間に集まっている)、**アンカー密度が疎 (ADR-0016, `signedCheckpointDensity.sparse`)**、**同梱ソースの欠落 (`source` component)**、スクショ欠損、チェーンに記録があるのに manifest に無いスクショ (`chainOnly`。#213)
- **note**: 署名 cp なし (`mode` が `casual` のとき)、**root 未サーバアンカー (ADR-0017, `!rootAnchored` かつ非 exam)**、信頼しない環境の鍵で署名された token・署名 cp (#321 / #845)、PoSW の再計算の省略 (fast。#214)、非ピュアタイピング (ペースト/バルク挿入)、`screenShareOptOut`、exam だが問題パッケージ未読込

**`mode` を見るのは、署名 cp が 1 つも無いことの重さだけ** (練習は署名を取らずに書くのが普通で、授業・課題・試験では付くはず)。値は `normalizeProofMode` を通し、読めなければ重い側に倒す。`mode` は自己申告で、legacy 1.2.0 ではハッシュの対象外なので書き換えられるが、変わるのはこの重さだけで、合否・三層保証・「時刻の裏付けはありません」の文は変わらない。

タブとサイドバーの status は、この結果から決まる (`services/tabTrust.ts` の `calculateTabTrust` と `statusOfTrust`。`TabController.renderResult` と `VerificationController.deriveStatus` の両方が通る)。**条件を 2 か所に書かない** (一覧が緑なのに開いた結果が警告、のような食い違いになる。#146 / #214)。error 側は `proofVerification.isOverallValid` (= verify-cli の `valid` と同じ合成: shared の `verifyProofBySpec` の結果 × exam 束縛 × スクショ改竄) と一致させてあるので、error 条件を増やすときは CLI 側も同時に見ること。`component` を増やしたら `ResultPanel.getComponentLabel` にラベルも追加する。attestation の署名は検証しないので status 軸にも信頼バッジにも入れない (#340)。

chain issue の `message` は常に翻訳済み文言 (`trust.issueChainInvalid`)。worker の英文 (`verificationResult.message`) は信頼バッジの issue には出さず、技術的な詳細は chain カード (`chainErrorDetails`) に出す (#281)。

スクショの per-image 判定 (ハッシュ突合 + チェーン裏付け) の実体は **shared の `checkScreenshotImage`** (#147)。verify 側で再実装しない — verify-cli と結論が食い違うため。
