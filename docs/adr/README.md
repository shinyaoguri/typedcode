# Architecture Decision Records (ADR)

このディレクトリは、本プロジェクトで下された設計判断とその根拠を **append-only** で蓄積する場所です。コードは「どうなっているか」を語りますが、ADR は「**なぜそうなっているか**」を語ります。

## なぜ ADR を書くか

- AI エージェントが過去の議論をやり直さなくて済む (settled な判断を context として与えられる)
- 半年後の自分 / 新しい貢献者が経緯を辿れる
- 「コードを読めば分かる "What"」ではなく「コードを読んでも分からない "Why"」を記録する

## 何を書くべきか

- **新規追加で書く**: 複数の選択肢があり、片方を選んだ重要な判断 (アルゴリズム選択、互換性方針、フォーマット決定、責務分担)
- **書かなくてよい**: 自明なリファクタ、命名変更、軽微なバグ修正
- **判断基準**: 「6 ヶ月後にこの判断を覆そうとした人が、当時の議論を見ずに同じ結論に達するか?」が NO なら ADR にする

## 書き方

1. [`template.md`](template.md) をコピーして `NNNN-kebab-case-title.md` で保存
2. NNNN は連番 (4 桁 zero-padded)。既存最大 + 1
3. 1 ADR = 1 判断。複数の判断を 1 ファイルにまとめない
4. **コードと同じ PR で commit**。ADR と実装がアトミックに進む

## 改廃

- ADR は **append-only**。既存 ADR の Decision 以下の本文は編集しない (誤字脱字を除く)
- 例外として、**Status 行には後続の ADR・Issue・実装状況への参照注記を足してよい** (本文は不変。読み手が旧 Decision をそのまま信じる事故を防ぐため)。先例: ADR-0007 (追補 = ADR-0018)、ADR-0010 (入場機構は ADR-0011 で置換)、ADR-0020 (integrity の値域は ADR-0031)。注記を足したら、下の索引表の Status 列も同じ注記に揃える
- 判断を覆すときは **新しい ADR を追加し、旧 ADR の Status を `Superseded by ADR-NNNN` にする**
- 「やめた」場合は `Status: Deprecated` で残す

## 既存 ADR

| # | Status | Title |
|---|---|---|
| [0001](0001-hybrid-checkpoint-trigger.md) | Accepted | チェックポイントトリガをハイブリッド (events OR elapsed time) にする |
| [0002](0002-signed-checkpoints-with-ecdsa-p256.md) | Accepted (鍵の環境を追補 #321) | 署名済みチェックポイントは ECDSA-P256 + append-only 鍵レジストリ |
| [0003](0003-idempotent-signing-retry.md) | Accepted | 署名 API は内容ベースの冪等性で再送を吸収する |
| [0004](0004-verifier-checkpoint-stance.md) | Accepted | 検証側は未署名 cp の sampling を成功条件にしない |
| [0005](0005-input-type-policy.md) | Accepted | 許可/禁止 InputType の方針 |
| [0006](0006-exam-mode-sealed-problem-binding.md) | Accepted | 試験モードは封印問題パッケージで proof を試験にバインドする |
| [0007](0007-maximal-signal-capture.md) | Accepted (実装済み。捕捉信号に合成打鍵の `isTrusted` を追補 = ADR-0018。`beforeinput` / `input` の `inputType` を Monaco の隠し入力要素から捕捉する計画は採らなかった: Monaco 0.57 は Chromium で native EditContext を使い、IME の間は DOM に `beforeinput` が届かない。現行の inputType は Monaco の変更の形と長さからの推定、composition 系は Monaco の composition との対応付けで決める = #720 / #754、system-spec §4.1。#789) | 記録/試験モードで捕捉する生信号を最大化し確定する |
| [0008](0008-exam-fullscreen-request-not-enforce.md) | Accepted | 試験モードはフルスクリーンを要求するが強制せず状態を記録する |
| [0009](0009-pluggable-analysis-layer.md) | Accepted | 改ざん検証と直交する pluggable な分析層フレームワークを定義する |
| [0010](0010-exam-session-model.md) | Accepted (sticky 部分は ADR-0011 で置換) | 試験モードのセッション構造 (1問1タブ・固定・リロード復帰可能) |
| [0011](0011-course-modes-and-path-routing.md) | Accepted (実装済み。§6 前半は未実装・後半は ADR-0020 で実現。§3 の授業と課題の能力の違いは ADR-0046 段階 2 (#645) で `.tcclass` の方針へ移した (入口のパスと `proof.mode` は残る)。author/verify 配信は ADR-0052 で分離予定、学生モードのパスは維持。§1 のモード別の保存領域は、授業・課題の配布物について ADR-0062 (#646)、試験の問題パッケージについて ADR-0063 (#889) が作業スペースに置き換え (入口のパスの名前空間は従来のまま)) | 授業・課題・試験を1ドメインのパスで分岐し能力プリセットでモデル化する |
| [0012](0012-sealed-starter-template-in-exam-payload.md) | Accepted | 封印問題の平文を構造化し N問バンドル＋問題ごとのスターターコードを同梱する |
| [0013](0013-exam-schedule-advisory-keep-manifest-format.md) | Accepted | 試験スケジュールを advisory とし manifest フォーマットは据え置く |
| [0014](0014-class-mode-unsealed-problem-distribution.md) | Accepted | 授業モードは平文 `.tcclass` で問題を配布し受動 fullscreen を記録する (tier ①) |
| [0015](0015-root-landing-and-casual-friction-reduction.md) | Accepted (ランディングとモード切替は ADR-0046 が置き換え) | ルート `/` をモード選択ランディングにし、通常モードの起動摩擦を下げる |
| [0016](0016-anchoring-density-signal.md) | Accepted | 署名 cp の「アンカー密度」をシグナル化し任意で gate する (末尾 1 点アンカー検出) |
| [0017](0017-server-anchored-chain-root.md) | Accepted (手順 5 は未実装) | セッション開始 ECDSA トークンで casual/class の root をサーバアンカーする (format 1.2.0) |
| [0018](0018-istrusted-capture.md) | Accepted | 合成打鍵を `isTrusted` で捕捉し advisory シグナル化する (keystroke data に hashed・加算的) |
| [0019](0019-editor-assist-declaration.md) | Accepted | エディタ支援機能 (補完等) の実効状態を `environmentProbe` に宣言として焼く (記録のみ・ポリシーは別 ADR) |
| [0020](0020-three-layer-assurance-vocabulary.md) | Accepted (integrity の値域は ADR-0031 で拡張・Decision 4 の exam-t0 は #131 で束縛検証済みに限定) | 保証を三層語彙 (整合性 × 時刻アンカー × 著述性[advisory]) で実証拠から機械導出し表示する |
| [0021](0021-code-execution-result-capture.md) | Accepted | コード実行の結果 (成功/失敗/exit code) を start/result の 2 イベントで加算的に捕捉する |
| [0022](0022-pre-export-self-review.md) | Accepted | 提出前セルフレビュー: 自分の過程要約を確認し任意の振り返り `reflectionNote` をチェーンへ記録する (exam は off) |
| [0023](0023-analysis-platform-not-judge.md) | Accepted | 分析を判定器ではなく多様な分析手法の差込み基盤として位置づける (verify-cli `--analyzer` 外部分析器・既定は advisory 据え置き) |
| [0024](0024-data-minimization-tiers.md) | Accepted (fingerprint の収集範囲の宿題は ADR-0044 で閉じた) | 目的別データ最小化ティア: 整合性は全イベント (Tier F)・分析/共有は content-free 派生物 (Tier A/S)。proof は redact しない |
| [0025](0025-grader-cohort-baseline.md) | Accepted | 採点者向けコホート基準を content-free な分布として定義 (外れ値は triage であって違反ではない・norms は配らない) |
| [0026](0026-lightweight-git-flow-branching.md) | Superseded by 0028 | ブランチ運用を軽量 Git Flow にする (release/* を省き develop→main は merge commit・feature→develop は squash) |
| [0027](0027-checkpoint-sign-requires-session-token.md) | Accepted | /api/checkpoint/sign を sessionStartToken 前提にする (DO 化は据え置き・無認証リクエストに KV コストを払わない) |
| [0028](0028-tag-based-github-flow.md) | Accepted (production へ出す契機・緊急修正の経路・`release/*` の扱い・タグの打ち方は ADR-0055 が置換する。実装は #842〜#845 で、それまでは 0028 の手順が現行。アプリ一括公開は ADR-0052 がアプリ別の公開へ置換する予定で、実装は #808) | ブランチ運用をタグ式 GitHub Flow にする (main 1 本 + v* タグで production リリース・0026 を supersede) |
| [0029](0029-merge-cleanup-script.md) | Accepted | マージ後の掃除はバージョン管理されたスクリプト (git sweep) に集約する |
| [0030](0030-dev-port-autoswitch.md) | Accepted | dev サーバのポートはランチャーがセット単位で自動割当し、配線 (プロキシ / VITE_API_URL) を環境変数で追従させる |
| [0031](0031-integrity-partial-when-posw-skipped.md) | Accepted | 検証モードで省略した検査を整合性層に反映する (integrity に `partial` を追加・ADR-0020 の値域を拡張) |
| [0032](0032-biome-as-single-lint-format-toolchain.md) | Accepted | lint / format を Biome 1 つに集約し品質ゲートを typecheck 以外へ広げる (`.editorconfig` は置かない) |
| [0033](0033-e2e-round-trip-harness-as-deploy-gate.md) | Accepted | E2E は暗号成果物をオラクルにした round-trip に限定し、全 deploy の必須ゲートにする (full は 1 本・他は fast) |
| [0034](0034-replace-manual-verification-with-automated-tests.md) | Accepted (決定 5 の範囲を ADR-0037 で追補、決定 4 のラチェットの運用を ADR-0039 で改訂、決定 4 の免除の扱いを改訂し決定 6 = 必須チェックの最新化を追加 #592) | 機能追加時の手動動作確認を自動テストで置き換える (オラクルは暗号成果物・UI は data-* 状態契約・画素比較はしない・テスト必須ゲートとカバレッジのラチェット) |
| [0035](0035-triage-gate-for-issues.md) | Accepted | 着手できる Issue を、メンテナが `verify: triaged` を付けたものに限る (エージェントが印を付けてよいのは自分で踏んで起票し受け入れ条件を書いたものだけ・着手時に受け入れ条件の現況を確かめる) |
| [0036](0036-visual-evidence-on-prs.md) | Accepted | UI を変えた PR は本文に before/after の画像を載せ、素材は撮影専用の @shots spec で撮る (人が見る証跡でありオラクルではない・画素比較しない・画像は Gyazo でコミットしない・動きは可逆アニメーション WebP) |
| [0037](0037-see-red-before-trusting-new-tests.md) | Accepted (Option C の変異検査は ADR-0040 で、shared の検証系に対する手元のコマンドとして採った) | 新しいテスト・検査は、検証対象を壊して赤くなるのを見てから仕上げる (バグ修正に限らない・何を壊したかを PR の対応表に書く・変異検査の道具は実害を測ってから) |
| [0038](0038-every-pr-closes-an-issue.md) | Accepted | PR は必ず Issue を閉じる (GitHub の紐づけ closingIssuesReferences を読む require-issue ゲート・例外は no-issue ラベルだけ・段階 PR は sub-issue を閉じる) |
| [0039](0039-raise-coverage-floors-in-dedicated-prs.md) | Accepted | カバレッジの床は機能 PR で動かさず、週 1 回の定期ジョブの知らせを受けた専用の PR で上げる (ADR-0034 決定 4 の運用を改訂・PR は自動で開かない) |
| [0040](0040-mutation-testing-with-stryker-locally.md) | Accepted | 変異検査の道具 (StrykerJS) を shared の検証系に対する手元のコマンドとして常設する (ADR-0037 の Option C・判定は shared のテストだけ・inPlace・CI にも check にも載せない・生き残りは殺すか同値と書く) |
| [0041](0041-sandboxed-code-execution.md) | Accepted (runner の配信は ADR-0060 で改訂) | ユーザーの JS / TS は opaque origin の sandbox iframe (allow-scripts だけ) の中の Blob Worker で実行し、停止・タイムアウト・出力予算の超過は iframe ごと除去して終わらせる (同 realm / 同 origin Worker を却下・CSP は connect-src 'none'・完了の定義は Node と同じ・outcome に timeout) |
| [0042](0042-rescue-code-before-proof.md) | Accepted | コードの保全を証明の正しさより優先し、証明ではない救出ファイル (`typedcode-rescue/2`) で持ち出させる (何も待たない・proof.json を入れない・`notAProof: true`・ZIP が駄目なら単一 JSON・保存状態の区分は #543。段階 2 = 復元時に証明と食い違った元のコードを `unprovenContents` に追記で残して知らせる #413) |
| [0043](0043-acceptance-policy-separated-from-integrity.md) | Accepted | 受理ポリシー (root / 密度 / 署名 cp の存在 / 最終署名の 4 つの opt-in 要件) を検証の結論から分け、`integrityValid` と `policy.violations` (列挙型の code) で返す (密度 gate を signedCheckpoints から外す・整合性が落ちたら評価しない・Web は適用しない・time-box は入れない) |
| [0044](0044-fingerprint-collection-scope.md) | Accepted | fingerprint の収集を用途のあるコンポーネントに絞る (canvas・fonts を集めず、WebGL は `unmaskedVendor` / `unmaskedRenderer` の 2 値だけ。残す 13 キーごとに理由を書き、新しいキーは読むコードか理由を書いてから集める。旧 proof は受け付け続ける) |
| [0045](0045-lower-posw-iterations-for-recording-throughput.md) | Accepted (実装は #611) | PoSW の反復数を 10,000 から 1,000 に下げる (CPU 4 倍相当で記録が入力に追いつかない実測が根拠・偽造側の下限は 10,000 でも分単位で防御にならない・記録側の await / 同期は形式と安全性に影響しない実装詳細・root アンカーで変える案と同期化だけの案は不採用) |
| [0046](0046-entry-without-mode-choice.md) | Accepted (段階 1 = #644・段階 2 = #645 (PR #865) を実装。段階 3 は授業・課題 = #646 を ADR-0062、試験 = #889 を ADR-0063 で実装) | 学生にモードを選ばせず、`/` で練習のエディタを直接開く (モードは配布物と教員のリンクが決める・未知パスは not-found・titlebar はモード表示だけ・練習の規約は受動通知で同意を記録・段階 2 で授業と課題を `.tcclass` の方針に統合・段階 3 で保存領域を配布物単位に) |
| [0047](0047-python-in-dedicated-worker-with-terminal-stdin.md) | Accepted (Worker の置き場所を ADR-0056 で改訂) | Python (Pyodide) を専用の module Worker で動かし、ターミナルの入力を SharedArrayBuffer の行チャネルで stdin に渡す (`prompt()` のまま・JSPI でメインスレッドのままを却下・行の編集はメイン側・stdout は write ハンドラで逐次・停止とタイムアウトは terminate・タイムアウトは入力待ちを数えない・opaque origin への隔離は #650) |
| [0048](0048-problem-io-examples-shown-not-judged.md) | Accepted (段階 1 = #648) | 問題に入出力例 (`examples: { name, stdin, stdout }[]`) を持たせ、受講者には判定せず問題パネルに見せるだけにする (自動判定・テストボタンを却下・「テスト」の語を UI に出さない・入力のコピーボタン・proof に記録しない・1 件以上のときだけ正準形に含めハッシュ不変・入出力例付きの `.tcexam` は新しい editor が前提・非公開テストと比較規則は段階 2) |
| [0049](0049-staging-turnstile-testing-keys.md) | Accepted (Worker = #660、E2E = #655) | staging と PR プレビューは Turnstile の公開テストキーで動かし、main push ごとに staging の実 URL をブラウザ E2E で通す (Worker は testing key の結果を staging でだけ通し、production・未知の環境では拒否・E2E 用の迂回ヘッダと best-effort 経路だけの案を却下・production には当てない・本物の Turnstile を通すのは production だけになる) |
| [0050](0050-pull-request-event-for-pr-checks.md) | Accepted (#685) | PR の検査 (pr-title・pr-checks) は `pull_request` で走らせ、`pull_request_target` は書き込みの要る labeler だけにポリシーで許可する (GitHub が 2026-12-02 に公開リポジトリの `pull_request_target` を既定で止めるため・3 本とも許可する案と labeler を `workflow_run` に分ける案を却下・PR が自分のゲートを書き換えられる点は差分に出るので受け入れる) |
| [0051](0051-authoring-from-local-material-folder.md) | Accepted (実装は #794〜#800) | 作問の正本を手元の教材フォルダに置き、問題・ケース・試験を YAML の定義ファイル (`tc-problem/1` / `tc-cases/1` / `tc-exam/1`) で表す (本文・コードは通常のファイルを相対パスで参照・ケースは `{ name, stdin, stdout, public?, match? }` で `public` を入出力例に流す・教員用検証の比較は既定 trim で `exact` を選べる・ヒントはまだ配らない・共有は別フォルダへのコピー・フォルダ無しの作問をやめる・鍵と監督コードをフォルダに書かない・配布物の形とハッシュは不変) |
| [0052](0052-independent-app-packages-and-deployments.md) | Accepted (実装は #807・#808。#808 は #857〜#859 に分割) | author・editor・verify を同じモノレポの独立パッケージ・origin・成果物として公開し、対象別に復旧する |
| [0053](0053-versioned-verification-contracts.md) | Accepted (実装は #809・#810。legacy は proof 1.2.0 だけ・#611 は #810 に含める) | 仕様別の検証器を維持し、新仕様の識別子を暗号的に束縛する。legacy の保証限界と現在の信頼・受理を分ける |
| [0054](0054-public-verification-and-replay-sdk.md) | Accepted (実装は #811・#812。§5 の配布 = #813 は保留) | 検証とログ再生を公開 SDK にし、公式 Web・CLI と外部アプリが同じ API を使う |
| [0055](0055-release-channels-and-calendar-versioning.md) | Accepted (実装は #842〜#845。決定 1・2・5・6 のリリース月の扱いは ADR-0065 が改めた) | リリースを main → beta → 正式版 (年 2 回) の 3 チャンネルにし、版を暦の形でタグから自動採番する (正式版は 2 月・8 月に beta を昇格・beta は日次で専用環境へ・版は `vYYYY.M.0-beta.N` → `vYYYY.M.0` → `vYYYY.M.P`・正本はタグと GitHub Releases でリリースはファイルを変えない・変更履歴は `changelog.d/` の断片・学期中の patch は `release/A.B` へ cherry-pick・bump の PR と 7 日の規則と停滞検知をやめる・ADR-0028 の一部を置換) |
| [0056](0056-python-in-opaque-origin-runner.md) | Accepted (runner の配信は ADR-0060 で改訂) | Python (Pyodide) を opaque origin の sandbox iframe (`allow-scripts` + `allow="cross-origin-isolated"`) の中の classic Worker で実行し、proof の保存領域から隔離する (SAB は runner が作り、親は行を渡す・fail closed・通信は取得元と PyPI だけ。ADR-0047 の Worker の置き場所を改訂) |
| [0057](0057-keep-closed-tabs-as-archive.md) | Accepted (決定 1 の例外 = 復元で見つけたイベント列の飛びより後を保全に写して events から外す、を ADR-0058 で追補 #878) | 閉じたタブ・取り込みで置き換えたタブ・前のセッションを、消さずに「閉じたタブ」として残す (exam を除く。削除は利用者の明示の操作だけ・1 transaction で書き失敗は削除へ倒さない・`DB_VERSION` は上げない・開き直したタブは元のセッションで署名を続ける) |
| [0058](0058-truncate-record-at-sequence-gap.md) | Accepted (「署名」節の「409 で再送して諦める」は #900 で改訂: 切り詰めたタブは以後の cp を署名に送らない。再開はしない = 2026-12-10 の決定) | 復元で見つけたイベント列の飛びは、手前で記録を切り詰め、飛びより後を保全に写してから events から外す (#413 と同じ `unprovenContents` と通知・写すのと外すのは 1 つの transaction・証明に戻さない・ADR-0057 の決定 1 への唯一の例外・切り詰めたタブの以後は署名されないことを受け入れる) |
| [0059](0059-clang-in-dedicated-worker-terminated-on-stop.md) | Accepted (コンパイラは ADR-0067 で clang 22 の bundle に替えた。Worker と持ち越しの決定は変わらない) | C / C++ の実行系 (Wasmer + clang) を同じ origin の専用の module Worker で動かし、停止では Worker を terminate して次の run で作り直す (`Process.kill()` は協調的で wasm を止めない・SDK の内部の worker の強制終了と現状維持を却下・opaque origin の箱は C / C++ に要らない・webc はメイン側で持ち越す・本番は `worker.plugins`) |
| [0060](0060-runner-pages-with-own-csp.md) | Accepted | JS / Python の runner を同じ origin の専用ページ (`src` + `sandbox`、opaque origin のまま) で配信し、`_headers` の規則ごとに CSP を分ける (親の `script-src` から `'unsafe-inline'`・`'unsafe-eval'` を外す・runner と Wasmer の Worker だけに要る許可・広い規則の CSP は `!` で外す・runner は meta にも CSP・実 Pages は staging の deployed spec で確かめる・srcdoc + nonce / hash と別 origin を却下) |
| [0061](0061-monitoring-evidence-as-opt-in-acceptance-requirements.md) | Accepted | 監視証拠の不足 (撮影画像の欠け・改ざん・画面共有の記録なし) を verify-cli の opt-in の受理要件 (`--require-screenshots` / `--require-screen-share`) にし、違反を ADR-0043 の `policy.violations` に合流させる (画像は proof ごとにチェーンへ帰属・JSON 単体は検査できない・共有の空白は報告だけで閾値は #724 の後・既定は warning のまま・Web は表示だけ・問題パッケージには載せない) |
| [0062](0062-workspace-per-distributed-package.md) | Accepted (授業・課題の `.tcclass` に適用。試験の `.tcexam` は ADR-0063) | 授業・課題の保存領域を、配布物 (classId) と方針の組ごとの作業スペースに分ける (URL `/w/class/<classId>/<方針>` から mode・能力・名前空間を同期的に決める・`proof.mode` は方針から・保存してからページごと移る・改訂版は問題文だけ差し替え・壊れた URL は not-found・以前からあるモード別の領域はコピーも削除もしない) |
| [0063](0063-exam-workspace-unlocks-in-its-own-gate.md) | Accepted | 試験も問題パッケージ (examId と variant) ごとの作業スペース `/w/exam/<examId>[/<variant>]` で開き、封印はその作業スペースのゲートで解く (`/exam` は空き容量の試験と画面共有より前にファイルを選ばせて署名だけを確かめ、封印されたまま渡す・監督コードと復号した問題は渡さない・解錠のときに署名をもう一度確かめる・以前からある `/exam` の領域は従来どおり復旧できる・入口で解錠する案と検査せずに渡す案を却下) |
| [0064](0064-seb-mode-with-config-key-attestation.md) | Accepted (実装は #1048〜#1055) | macOS の Safe Exam Browser で受験する SEB モードを設ける (SEB の中なら WebKit を許す・SEB の中で受験したことを JS API の Config Key のハッシュと Workers の署名付き nonce で記録し、採点側が .seb から計算した Config Key で照合する・SEB 指定の配布物を SEB の外で開いたら警告して記録し Chrome の扱いに戻す・SEB の中でも Turnstile を通す・ヘッダ方式と Browser Exam Key を主にする案と Turnstile の迂回経路を却下・SEB 用の入口の下だけ COEP を require-corp にし editor の応答に CORP を付ける) |
| [0065](0065-maintenance-month-releases.md) | Accepted (実装は #1106) | 2 月・8 月をメンテナンス期間 (その月の 1 日から月末まで。JST) にし、期間中は main の beta を何回でも正式版へ昇格する (版は `vYYYY.M.0` → `vYYYY.M.1` → …・期間中の beta は今のサイクルに留める・`.0` の後の版の昇格は期間の外で拒否する・`verify-tag` は `.0` の後の版を main か `release/A.B` の祖先で受け入れる・期間外は今どおり `release/A.B` の patch だけで、中身の 3 種類の制限は期間外にだけかける・`release/A.B` はそのサイクルの最後の版から切る。ADR-0055 の決定 1・2・5・6 を改める・期間中も patch で出す案と期間を設けない案は採らなかった) |
| [0066](0066-c-program-sources-chosen-by-entry-tab.md) | Accepted (実装は #713) | C の複数ソースは、自由利用で入口の C のタブ (`.c`) が選んだほかの C のタブ (`.c` / `.h`) の集合を 1 つのプログラムにする (集合はタブの ID でモード別の localStorage に持つ・選んだ実行は全部を自分の名前で `/workspace/` に置いて `.c` を 1 回でコンパイル・リンクし、選ばない実行は `main.c` のまま変えない・診断は開始時に固定した「ファイル名 → タブ」の表でそのタブのマーカーにする・start / result は入口のタブの proof にだけ記録し start に `sources` を載せる・ヘッダは言語 `c` のまま `.h` で終わる名前のタブで、表示と ZIP の名前をそのままにする。全タブのリンク・`#include` の自動解決・新しい言語 ID・全タブへの記録は採らなかった) |
| [0067](0067-yowasp-clang-for-c-and-cpp.md) | Accepted | C / C++ のコンパイラを npm の `@yowasp/clang` (clang 22 + libc++ 22。版が揃う) に替え、ドライバの子プロセスを実行器が代わりに起こす (`llvm.core.wasm` を素の WASI として Wasmer で動かす・npm の公開物を 1 つの tar にまとめて R2 に置き、ビルドはしない・`clang -###` の出力から cc1 と wasm-ld を順に起こす・C も同じコンパイラへ移す・例外は非対応・YoWASP の `runClang` を使う案と C++ だけ替える案と自前ビルドを却下) |
| [0068](0068-threat-model-and-drop-posw.md) | Accepted (実装は ADR-0069 の sub-issue) | 脅威モデルを SEB と Chrome の経路ごとに表にし (相手の行為 10 行・実時間の自動入力と事後生成を別のシナリオにする・#726 の残りの流れの評価基準)、次の仕様 `typing-proof@2` では PoSW を外す (今のまま残す案・署名の届かない区間だけ課す案・時間に見合う逐次計算の案は採らない。legacy 1.2.0 の検証は変えない) |
| [0069](0069-typing-proof-v2-contents-and-rollout.md) | Accepted (実装は Follow-ups の sub-issue) | `typing-proof@2` の中身と公開の順序 (`contentChange` に編集の原因 `edit` を足し、貼った置換文字列がコードに入ったら外部入力と同じに扱う・検索語と置換の文字列は検索だけのときも記録する・SEB の記録をイベントとしてチェーンに入れる・撮影の失敗と環境の再確認・`exam-package@2` に SEB の指定・token と署名 cp も `@2`・2027-01-31 までに揃えば `v2027.2.0` を `@2` で出し `typing-proof@1` は正式版に出さない・入力条件 #1017 と時刻受領証の最小の形は、期限に間に合えば入れる) |

## 参考

- [ADR の元になった Michael Nygard の記事](https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions)
- [docs/system-spec.md](../system-spec.md) — コード挙動の仕様 (What)
- 各 `packages/*/AGENTS.md` — サブシステムの責務と不変条件
