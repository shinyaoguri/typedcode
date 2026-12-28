# @typedcode/e2e

実物のエディタをブラウザで動かし、証明 (.tcproof / ZIP) を出力し、それを
`verify-cli` で検証する **round-trip テスト**。UI の見た目ではなく、暗号的に
検証可能な成果物をオラクルにするので flaky になりにくく、editor の記録系・
shared の検証系・CLI を 1 本で同時に検証できる。

## 仕組み

```
Playwright (Chromium) でシナリオ実行 → export → verify-cli で検証
  ① チェーン検証が pass / fail すること (exit 0 / 1)
  ② 記録イベント列がシナリオ台本と一致すること (--analysis-json で機械判定)
```

各 spec の成功が何を保証し、何を観測しないか (fast / full の別、model-based E2E の探索範囲と既知の未観測の経路) は [docs/assurance-map.md](../../docs/assurance-map.md) にまとめている。

Playwright の `webServer` が 4 つのローカルサーバを自動起動する:

- **workers** (`wrangler dev` :8787) — `/api/session/start`・`/api/verify-captcha`・署名 CP
- **editor** (`vite dev` :5173) — テスト対象アプリ
- **verify** (`vite dev` :5174) — 検証 Web。export した ZIP を入れて、判定を data-* の状態契約で読む
- **author** (`vite dev` :5175) — 作問画面 (`/author`)。`helpers/author.ts` の `authorUrl()` で直接開く (editor の `/author` はここへ 302)

`editor/.env` は Cloudflare の Turnstile **テストキー** (`1x00000000000000000000AA` =
常に pass) と `VITE_API_URL=http://localhost:8787` を指すので、追加設定なしで
Turnstile → workers 検証 → attestation 記録までフルスタックが回る。

## 実行

```bash
# 全シナリオ実行 (サーバは Playwright が自動起動)。
# pretest が `npm run setup` (テストキー + 署名鍵) と `npm run install-browsers` (Chromium) を先に走らせるので、
# npm ci 直後の新しい環境でもこれだけで通る。どちらも繰り返して安全 (既存の .dev.vars は上書きせず、導入済みなら何もしない)
npm run test -w @typedcode/e2e

# 本番ビルド (dist) のスモークだけを実行 (editor を build → vite preview)
npm run test:build -w @typedcode/e2e

# Safe Exam Browser (SEB) の UA を名乗る WebKit だけを実行 (#1048。WebKit は pretest:webkit が入れる。毎晩の CI でも回す。C の実行も含めるなら NIGHTLY=1 を付ける)
npm run test:webkit -w @typedcode/e2e

# 失敗調査
npm run test:headed -w @typedcode/e2e   # ブラウザを表示
npm run report -w @typedcode/e2e        # 直近の HTML レポート (trace 付き)
```

ローカルで既に `npm run dev` を回している場合は `reuseExistingServer` でその
サーバを再利用する (CI では毎回新規起動)。ただし再利用するのは**この作業ツリーのサーバだけ**で、
テストより前に globalSetup (`global-setup.ts`) が各サーバの名乗る作業ツリーの識別子を照合する (#552)。
別の worktree のサーバや識別子を名乗らないサーバ (照合が入る前の版で動くもの・TypedCode 以外のプロセス) が
ポートを握っていると、テストを 1 本も走らせずに「ポート N は別の作業ツリーのサーバが使用中 (相手: <パス>)」の
形で落ちるので、そのサーバを止めるか `E2E_EDITOR_PORT` / `E2E_WORKERS_PORT` / `E2E_VERIFY_PORT` / `E2E_AUTHOR_PORT` で
空きポートを指定する。本番ビルドのスモーク (`npm run test:build`) も、再利用しうる workers を
`global-setup.build.ts` で同じく照合する (#560。`E2E_WORKERS_PORT` で空きポートへ逃がせる)。**exam の spec は editor と verify を E2E 用の設定 (出題者鍵を差し替える `vite.editor.config.mjs` /
`vite.verify.config.mjs`) で起こすサーバが前提**なので、同じ作業ツリーの通常の `npm run dev` が 5173 / 5174 を握っていると、照合は通っても
「出題者の署名を検証できない」で落ちる。その場合も同じく空きポートを指定する。

### exam の fixture (#229)

`npm run setup` が `scripts/setup-exam-fixture.mjs` で `packages/e2e/fixtures/exam/` (gitignore 済み) に、
使い捨ての出題者鍵で署名・封印した問題パッケージ (v2 バンドル 1 問) を作る。封印は本物の出題者ツール
`packages/workers/scripts/make-exam-package.mjs` を spawn するので、shared との canonical serialization の
ドリフトも検出できる。出題者の**秘密鍵はディスクに残さない**。fixture は揃っていれば作り直さない
(作り直すなら `packages/e2e/fixtures` を消して `npm run setup -w @typedcode/e2e`)。

shared の `examAuthorityKeys/localKeys.ts` (開発者の鍵置き場。gitignore 済み) は**書き換えない** (書くと開発者の鍵を壊し、
e2e の後も手元の verifier が偽の出題者鍵を信頼し続ける。#229 / #338)。editor は `vite.editor.config.mjs`、verify Web は `vite.verify.config.mjs`、verify-cli は
`tests/helpers/verifyCli.ts` の `examAuthorityKeys: true` (`exam-keys/` の resolve フック) で、E2E の実行時だけ
`./localKeys` の import を fixture の公開鍵に差し替える。

### 本番ビルド向けの別設定 (#255)

上記の `npm run test` は **vite dev サーバ**に対して走るため、バンドル変換や
チャンク分割に起因する退行を原理的に検出できない。実際 #255 では
`vite-plugin-top-level-await` が monaco の関数巻き上げを壊し、**本番ビルドだけ
エディタが起動しない**状態で CI が緑のまま main に載った。

そのため [playwright.build.config.ts](playwright.build.config.ts) を別に持ち、
`vite build` → `vite preview` (editor :4173、verify :4174、author :4175 = それぞれ別 origin) に対して
[tests/production-build.spec.ts](tests/production-build.spec.ts) だけを走らせる
(`npm run test:build`)。verify と author も build し、本番と同じくそれぞれの dist をそれぞれの vite preview の `/` で開く
(重ね合わせない。#857 / #858)。editor の旧入口 `/verify`・`/author`・`/author.html` は、それぞれの preview へ 302 を返す。既定の `playwright.config.ts` は `testIgnore` でこの spec を
外しているので、dev 向けシナリオの挙動は変わらない。

## 見た目・動きの証跡 (`npm run shots`)

E2E は見た目を画素で比べないので、editor / verify の見た目・動きを変えた PR には本文に
before/after の証跡を示す ([ADR-0036](../../docs/adr/0036-visual-evidence-on-prs.md))。その素材を撮るのが
[tests/shots.spec.ts](tests/shots.spec.ts) (タイトルに `@shots`。何も assert しない) で、通常の
`npm run test` からは外してある。

```bash
npm run shots -w @typedcode/e2e   # packages/e2e/shots/ に PNG・アニメーション WebP・manifest.json を出す
```

- `manifest.json` は `[{file, caption}]` の配列で、何を撮ったかの正本
- 打鍵の様子はコマ撮りを `img2webp` (macOS: `brew install webp` / Debian: `apt-get install webp`) で
  可逆のアニメーション WebP に束ねる。`img2webp` が無ければ WebP だけ飛ばす
- `shots/` は gitignore 済み。手で載せる画像はコミットせず Gyazo に上げて PR 本文に貼る (repo-standards
  プラグインの gyazo-capture スキル)。before は main で同じコマンドを打って撮る
- UI に触れた PR には、CI ([visual-evidence.yml](../../.github/workflows/visual-evidence.yml)) が base と head で
  このコマンドを回して before/after の表をコメントする。変化が写っている画面を、本文の「見た目の証跡」に
  `自動撮影: 02-editor.png` のようにファイル名で名指しする
  ([ADR-1390](../../docs/adr/1390-count-ci-captures-named-in-the-body.md))。変えた画面が無ければ spec に足す

## 記録側 PoSW のベンチ (`npm run bench:posw`)

[tests/posw.bench.spec.ts](tests/posw.bench.spec.ts) (タイトルに `@bench`。何も assert しない) は、実エディタで打鍵と
マウス移動を一定のペースで流し、PoSW の処理待ち (backlog) が増え続けるかと、掃ける速さ (件/秒) を測る。
反復数の判断の根拠 ([ADR-0045](../../docs/adr/0045-lower-posw-iterations-for-recording-throughput.md)) を取った手順で、
通常の `npm run test` と CI からは外してある。

```bash
npm run bench:posw -w @typedcode/e2e                          # 1 倍と CPU 4 倍相当。packages/e2e/bench/ に JSON を出す
BENCH_PROOF_SPEC=typing-proof@2 npm run bench:posw -w @typedcode/e2e   # PoSW の無い仕様で測る (省略なら legacy)
BENCH_ITERATIONS=1000 npm run bench:posw -w @typedcode/e2e    # 反復数を変えたときの見積もり (できる proof は検証に通らない)
```

- 4 倍相当は、メインスレッドに CDP の `Emulation.setCPUThrottlingRate`、PoSW の Worker には処理時間を 4 倍に
  引き延ばす busy-wait を差し込んで模擬する (CDP のスロットルは dedicated Worker に効かない)
- 読み方: `paced[].pendingEvery2s` が単調に伸びていれば、処理が入力に追いついていない。目安は ADR-0045 の「目安」
- 掃ける速さ (`saturation.throughputEventsPerSec`) は、打ち終えた時点で処理待ちが残らなければ測れず null になる
  (`typing-proof@2`)。仕様を比べるのは、打ち始めから掃け終わるまでの `saturation.endToEndEventsPerSec` で、
  ほかの作業を止めて同じ機械で続けて測る (#1150)
- 1 回あたり 2 本 × 約 2〜5 分。`bench/` は gitignore 済み

## CI / 環境の用意

CI には `.dev.vars` も `editor/.env` も存在しない (gitignore)。`npm run setup`
([scripts/setup-env.mjs](scripts/setup-env.mjs)) が:

- shared の 2 つの `localKeys.ts` (checkpoint 鍵と出題者鍵。gitignore 済み) が無ければ `.example` から作る
  (`npm install` の postinstall と同じ処理。`npm install` を通らない worktree 向け。既存は上書きしない / #338)
- Turnstile の Cloudflare **公開テストキー** (常に pass) を `editor/.env` に配置
- checkpoint 署名鍵を**実行時に新規生成**し、秘密 JWK を `workers/.dev.vars`、
  公開鍵を `shared/.../checkpointKeys/localKeys.ts` に書く (verifier が keyId 解決)

書き込む先はどれも gitignore 済みなので、setup の後も `git status` は clean のまま (#338)。
秘密情報は一切コミットしない。**ローカルに既存の `.dev.vars` があれば生成しない**
ので、開発者の checkpoint 鍵 / Turnstile 設定を壊さない。ただし
`.dev.vars` の `CHECKPOINT_SIGNING_KEY_ID` が `registry.ts` にも `localKeys.ts` にも無いときは、
直し方を表示して非 0 で終わる (#388)。`.dev.vars` と `localKeys.ts` は別々に消えたり作り直されたりするので
(片方だけ別の worktree から持ってきた、`localKeys.ts` が `.example` から作り直された、など)、
食い違ったままだと workers が署名を拒否して e2e が「署名 0 件」で落ちるため。

CI ジョブは `.github/workflows/deploy.yml` の `e2e-shard` (Playwright の `--shard` と `--fully-parallel` で 16 分割した
matrix。`test:build` は shard 1 だけ) と、全 shard の成功を要求する集約 job `e2e`。
`build-preview` / `publish-dev-*` / `publish-beta-*` / `publish-production-*` は `[test, check, e2e]` でゲートされ、
main ruleset の required check も `e2e`。

## verify-cli の起動

E2E は `tsx` で `src/cli.ts` を直接実行する (verify-cli の build を待たずに回すため)。
配布物の `dist/cli.js` (esbuild の単一 bundle。#298) は素の node で動き、verify-cli の
`npm run test:dist` が確かめる ([packages/verify-cli/AGENTS.md](../verify-cli/AGENTS.md))。
ヘルパーは [tests/helpers/verifyCli.ts](tests/helpers/verifyCli.ts)。

## シナリオ (段階的に拡充)

**Phase A (基盤 + round-trip)**

| # | ファイル | 検証内容 |
|---|---|---|
| 1 | happy-path.spec.ts | /casual で入力 (括弧含む) → export → CLI 検証 pass、Pure Typing: YES |
| 1b | happy-path-ja.spec.ts | 同じ往復を ja-JP・Asia/Tokyo で (`<html lang="ja">` を確認、verify-cli は fast)。他の spec は config で en-US・UTC に固定 (#597) |
| 9 | multi-tab-export.spec.ts | 複数タブ ZIP export → CLI が全 proof を検証 (同名の 2 タブで番号付きの `_proof_1.json` も。#1091)。同名の 2 タブの ZIP を `writeZipVariant` で改名・改ざんすると番号を保って改名され、CLI が 2 件とも拒否する (#1108)。自動で付ける番号が別のタブの名前と重なる 3 タブ (`main.c` × 2 と `main_1.c`) でも、全タブのソースが内容ごと ZIP に残り、CLI と検証 Web が 3 件とも照合できる (#1180)。区切り文字や `..` を含む名前の 4 タブ (`a/main`・`../main`・`a\main`・`a_main`) も、パスにならない名前で残り、4 件とも照合できる (#1220) |
| 10 | tamper-detection.spec.ts | export 済み proof を改ざん → CLI が exit 1 (負のオラクル) |

**Phase B (入力完全性)**

| # | ファイル | 検証内容 |
|---|---|---|
| 2 | external-paste.spec.ts | 外部クリップボードを実ペースト → insertFromPaste 記録・Pure Typing: NO |
| - | menu-paste-recording.spec.ts | 右クリックのメニューとコマンドパレットからの貼り付けが、キーで貼ったときと同じに記録される (#1219) |
| 3 | internal-paste.spec.ts | 自分のコードを内部コピペ → insertFromInternalPaste (許可)・Pure Typing: YES |
| - | run-shortcut.spec.ts | Windows と macOS の UA で、Ctrl+Enter が本文と編集の記録を変えずに 1 回だけ実行し、打鍵は残る (#1309) |
| - | move-line-pure-typing.spec.ts | 手で打った行を Alt+↑ / Alt+↓ で動かす (1 行と 2 行の選択、先頭・最終行越え) → Pure Typing: YES・外部入力 0 件 (#1310) |
| 4 | tab-switch.spec.ts | フォーカス喪失→復帰 → focusChange 記録・focus loss 計上 |
| 7 | synthetic-keystroke.spec.ts | 合成打鍵に isTrusted=false が付く (ADR-0018)・信頼打鍵には付かない |

**Phase C (モード/復元/メディア)**

| ファイル | 検証内容 |
|---|---|
| mode-routing.spec.ts | `/` と `/casual` は練習のエディタを直接開く (打鍵 → export → verify-cli)、未知パスは not-found 画面 (エディタ非初期化・`/` へのリンクだけ) |
| reload-recovery.spec.ts | 編集→リロード→復元→追記→export、チェーンがリロードをまたいで検証 pass |
| screen-share.spec.ts | 画面共有有効化 → screenShareStart + スクショ記録 → ZIP に screenshots/ → 検証 pass |
| kept-files.spec.ts | タブを閉じてもファイルが残る (#1311)。閉じる → エクスプローラーから開く → 続きの記録 → 書き出し → verify-cli、救出、セルフレビューの一覧、全部閉じたときの表示と実行の断り、再読み込みと異常終了からの復元、削除と「閉じたタブ」 |
| screen-share-closed-tab.spec.ts | 画面共有中にファイルを削除した後の export (#1181)。A を残す・削除する・削除して開き直すの各条件で、ZIP の画像と manifest が ZIP の proof の記録とそろい、加工しない ZIP が verify-cli (`--require-screenshots` も) と検証 Web を通る。B だけを書き出した後でも A を開き直せて、A の撮影の記録と画像が残る |
| focus-capture.spec.ts | 離脱・復帰の撮影 (#724)。5 秒未満の往復で `focusLost` / `focusRegained` が残り、画像・manifest・チェーンの記録が 1 対 1。離脱中の共有停止・ページの凍結・撮影の失敗でも対が崩れず、編集と export が続く |
| exam-roundtrip.spec.ts | `/exam` で `.tcexam` を誤コードで拒否 (ゲートに留まる) → 正コードで解錠 → 打鍵 → export → `verify-cli --mode fast --exam-package` が exit 0 + Exam binding の PASS 行。別パッケージ・本物の registry では exit 1。署名 envelope ≥ 1 (#229) |

> reload-recovery は実装の **sessionStartToken 喪失バグ** (リロードで root アンカーが落ち
> proof が検証不能になる) を発見し、`editor` 側で修正した (editor↔shared をまたぐ統合バグ)。

**Phase D (敵対的パック)**

| ファイル | 検証内容 |
|---|---|
| ai-bulk-insert.spec.ts | Copilot/snippet 相当の単一編集での複数行コード投入 → Pure Typing: NO / 外部入力 / bulk として検出。打鍵は YES (区別)。行と改行を別々の編集で投入すると「対応が取れない編集量」と打鍵の試料不足が CLI と検証 Web に同じ値で出て、打鍵では 0 件 (#721) |
| replay-candidates.spec.ts | 打鍵 → 1 行の投入 → 打鍵の答案で、verify-cli の `coverageIntervals` が投入のイベントの番号を指し、同じ ZIP の検証 Web で候補を押すと再生がその挿入の直後へ移る。日本語と英語の表示の両方で見る (#1019) |
| proof-forgery.spec.ts | export 済み proof への 5 種の偽造 (nonce/fingerprint/複製/順序入替/切り詰め) を verify-cli が全て exit 1 で拒否 |

> ai-bulk-insert は実装の **検出漏れ** (executeEdits の複数行投入が insertParagraph で記録され
> bulk 検出を素通り) を発見し `shared` で修正した。内部ペースト (自分のコード) は監査マーカーと
> 同一内容を許可リスト化して誤検知を回避。AI 一括投入を実ブラウザで再現するため editor に
> dev 限定フック `__tcTestInsertBlock` (本番ビルドで除去) を追加。

**Phase E (検証 Web, #346)**

| ファイル | 検証内容 |
|---|---|
| verify-web-parity.spec.ts | export ZIP を検証 Web に入れ、data-* の状態契約 (status / integrity / temporal / pure-typing / 総合判定) が同じ ZIP に対する verify-cli の判定と一致する。改ざん ZIP は Web も CLI も拒否。検証規則を持たない version (1.0.0・1.1.0・2.0.0 など) は、Web も CLI も「対応していない版」として拒否し、整合性は `not-evaluated` (#995) |
| verify-web-verdict.spec.ts | 署名の無い練習の記録に警告の色と印を出さず、整合性の文と時刻の文を別々に出す。途中を書き換えた記録は、どのイベントから確かめられないかを出す。結果パネル・サイドバー・タブ・ステータスバーが食い違わず、合否は verify-cli と一致する (#1441) |
| verify-web-submission.spec.ts | 正常 + 改ざんを一度に入れて判定が混ざらない (#215)。壊れた `*_proof.json` 入りの ZIP は、Web が error として並べ、CLI が exit 1 にする (#292)。同梱ソースを差し替えた ZIP は Web が error、CLI が exit 1 (#293) |
| verify-web-offline.spec.ts | 配信元のほかへの通信をすべて拒否しても、検証 Web の判定が、通信のできるときと verify-cli と一致し、検証の間に外への要求を試みない (#1265) |
| verify-web-status.spec.ts | 開発者向けの状況ページ (`/status/`。#1506)。応答はすべてモックし、同じコミットの dev と beta に同じ印が付く、版を返さない production の v1.5.1 が配信の記録で出る、読めないアプリだけが「取得できない」になり読み込み直しで前の版が残らない。main の履歴での位置の図は、点の並びと間のコミット数、間を開いたときの種類別の一覧 (奥のページは開くまで読まない)、位置の分からない環境の表示、幅 390px で縦に並び横にはみ出さないこと |
| verify-web-ui.spec.ts | アクティブなタブ / 最後のタブを閉じたあとのタブ・サイドバー・結果パネルの active の一致 (#281 / #387)、結果表示後にチャートのタブが押せる (#395) |
| verify-web-submission-list.spec.ts | 提出物の一覧 (#1443)。ZIP・フォルダ・フォルダの中の ZIP がそれぞれ 1 件 1 行になり、README と同梱ソースを数えない。途切れた記録と、対応していない版・読めないファイルを、印の形と文で見分けられ、値が 1 件の画面と同じ。マウスでもキーボードだけでも行から開いて戻れる。開いている答案を一覧が奪わない。40 件の検証が続いている間も絞り込みと行の選択が利き、行の要素を 1 件 1 回しか作らない。提出物は凍結 proof から `helpers/submissionSet.ts` が作る |
| verify-web-workbench.spec.ts | 検証 1 件の画面の枠 (#1442)。1280×800 でコードと再生の操作がスクロールせずに両方見える、タイムライン・帯の図・画像の一覧から再生の位置が移る、下のパネルと右のサイドバーをキーボードで開閉でき再読み込みの後も同じ状態になる、答案を切り替えたときに前の答案のものが残らない |
| character-origins.spec.ts | `typing-proof@2` のタブで、外部から貼る・消す・元に戻す・内部でコピーして貼る・行を動かす・やり直すを行い、答案の文字の由来 (累計と残り) が検証 Web と verify-cli に同じ値で出る (#1146)。Monaco が undo と行の移動を書く形が変わると落ちる |
| verify-web-recorded-operations.spec.ts | 操作の記録カードが、中身がある (`typing-proof@2`)・この版では記録しない (legacy)・検査を通らなかった (チェーンの切れた `@2`) を分け、verify-cli の `--result-json` と同じ値を出す (#1145)。editor で外部の文字列にすべて置換したものは find-replace-recording.spec.ts が見る |
| verify-web-checkpoint-receipts.spec.ts | 署名 cp を受け取った記録が無い理由 (この版では記録しない (legacy)・記録なし・検査を通らなかった) を、検証 Web の時刻アンカーのカードと verify-cli の `--result-json` が同じ値で分ける (#1147)。editor が記録した受領の区間と、下界に数えない受領は checkpoint-receipt-recording.spec.ts が見る |
| production-build.spec.ts | 本番ビルドの verify (別 origin の vite preview の `/`。#857) が proof を読んで状態契約の属性を出す |

> Web↔CLI で比べられるのは合否 (`data-status` error ⇔ CLI の `valid=false`、総合判定 failed も同じ軸) と
> 三層保証 (`--analysis-bundle` の assurance)。success / noted / warning・verified / noted / partial の区別は Web だけの
> TrustCalculator の導出で、CLI に対応する出力が無いので比べていない。

**作問画面 (`/author`)**

| ファイル | 検証内容 |
|---|---|
| author-checks.spec.ts | 教材フォルダを開いただけで、ツリーの問題の行に足りないもの (ケースなし) が出る。すべての問題を 1 回の操作で確かめ、途中で止められる (止めた問題を一致と見せない)。不一致のケースを選ぶと期待と実際の違いが出る。直すと結果が「古い」になり、元に戻すと戻る。「指摘」とステータスバーのまとめ (#1444) |
| author-export.spec.ts | 試験の設定で決めた出題順・実施のしかた・補助が、保存して開き直しても残り、書き出した配布物に入る。配布のビューは、書き出せない理由を問題の名前つきで押す前から出し、直すと消える。監督コードと署名鍵の欄は試験を選んでいる間だけ出て、書き出した後の教材フォルダ・IndexedDB・localStorage・URL・属性・コンソールに残らない。キーボードだけで試験を選んで書き出せる (#1445) |

ほかの `author-*.spec.ts` は、各ファイルの先頭のコメントを読む。

**Phase F (a11y・i18n・レイアウト, #728)**

| ファイル | 検証内容 |
|---|---|
| a11y-axe.spec.ts | 明暗の両方のテーマで対象画面に axe をかけ、既知違反の基準 (`tests/helpers/a11yBaseline.ts`) に無い違反が出たら落ちる。負の対照: About の閉じるボタンの aria-label・ダイアログの role を外すと新しい違反として拾う。巡回が通らない状態 (モードごとのステータスバーの保存・実行環境の状態、検証 Web の結果カードと失敗した proof の進捗画面、操作ログ、規約の中のリンク、`/author` のコードのコメント、エディタ・`/author`・検証 Web のコードの行番号) は、文字のコントラストだけを測る (#971 / #1301 / #1489)。結果カードをすべて開いた状態の見出しの順 (heading-order) も見る |
| about-proof-format.spec.ts | About の「証明フォーマット」に、editor は新しいタブの既定の仕様、検証 Web は検証できる仕様がすべて出る (#1336) |
| verify-web-dialog-a11y.spec.ts | 検証 Web のスクリーンショットの拡大表示と About が、名前付きの modal dialog として開き、Tab が背後へ出ず、閉じると開いた所 (グラフ・設定ボタン) へフォーカスが戻る。拡大表示の ←・→・Home・End・Escape (#1340)。フォルダを開けないブラウザへの知らせと、リストから削除する確認 (#1563) |
| i18n-leak.spec.ts | 対象画面を ja / en で巡り、翻訳キーの名前 (`statusBar.events` など) が表示テキスト・aria-label・title に出ていない、I18nService の「翻訳が無い」警告が出ていない。負の対照: キーの形の文字列を拾い、ファイル名・URL は拾わない |
| layout-overflow.spec.ts | 768×1024 / 480×800 (viewport.spec.ts と同じ) で対象画面を巡り、文書の横スクロール・画面の左右で切られる要素・画面に収まらないダイアログが無い。負の対照: 画面より大きいダイアログと横長の要素を拾い、内部スクロールの箱の中身は拾わない |
| beta-notice.spec.ts | beta の版では editor (練習・各作業スペース・`/seb/`)・検証 Web・`/author` に印と注意書きと安定版へのリンク (`/seb/` ではリンクなし) が見えていて、1280 / 768 / 480 の幅ではみ出さず隠れず、明暗の両テーマで axe の違反が無い (#1103)。正式版と版の指定の無いビルドでは要素が無い。版は `tests/helpers/buildVersion.ts` がページの中で差し替える (版ごとの本番ビルドは作らない) |

## a11y・i18n・レイアウトの検査 (#728)

- **対象画面** (`tests/helpers/uiTour.ts` の `walkTour` が固定する): casual / class / assignment / exam の ready、About、
  セルフレビュー・画面共有の選択・ウェルカム・問題の読み込み・試験ゲートのダイアログ、検証 Web の初期表示と結果表示
  (verify-cli の fixture の `valid.json` を入れる)、授業の教材の照合のカード (同じ proof で組んだ授業の提出 ZIP と `.tcclass` を入れる)、提出物の一覧 (#1443。`helpers/submissionSet.ts` の印のそろった 10 件を入れる)、検証 Web の About とスクリーンショットの拡大表示 (#1340。撮影の入った ZIP を作って入れる)、作問画面の教材のツリー・解答例の確認とテスト結果・指摘 (#1444。OPFS の教材フォルダと、結果を対応表で返す偽の実行の入口を使う。
  作問画面は OS の配色を見ないので、流れの始めに同じ配色を保存しておく)。どれも export を伴わない。巡回の間は localhost 以外への通信を止め、
  Turnstile や Wasmer に届く CI と届かない手元とで画面を揃える
- **テーマと、巡回が通らない状態** (#971): axe は明暗の両方のテーマで巡る (OS の配色の設定で選ぶ)。ステータスバーの保存・実行環境の状態
  (`tests/helpers/statusbarStates.ts`。帯の色が変わるモードごと)、検証 Web の結果カードと失敗した proof の進捗画面、操作ログ、規約の中のリンク、`/author` のコメントは、文字のコントラスト (`scanContrast` / `expectReadable`) だけを別に測る。
  axe は、ほかの要素と重なる・箱の外に隠れた・1 文字だけの文字を違反にせず測らない (incomplete) ので、測れたことも確かめる (`expectReadable` は対象のセレクタを渡すと両方を見る)
- **axe の基準**: 違反は「rule id + 対象のセレクタ」と出てよい画面で記録し、直す Issue の番号を `issue` に書く。
  rule の無効化や impact の足切りで緑にしない。基準にあって出なくなった違反は落とさず、annotation `a11y-resolved` で知らせる
  (行を消す合図)。基準を作り直すときは `A11Y_DUMP=<ファイル> npx playwright test tests/a11y-axe.spec.ts` で
  観測した違反を JSON Lines で書き出し、差分を確かめてから `a11yBaseline.ts` に写す。失敗の出力にも、基準に貼れる形の行が出る
- **i18n**: ja / en のキー集合の一致と空文字は、editor / verify のユニットテスト (`src/i18n/__tests__/translationKeys.test.ts`) が見る
  (型の索引シグネチャのため、片方にだけある最上位の名前空間は typecheck を通る)。E2E は画面に出た文字列の形だけを見て、文言は比べない
- **限界**: axe が通ることは、機械で検出できる違反が基準から増えていないことだけを意味し、**スクリーンリーダーで実際に読み上げ・操作できることの確認ではない** (#305。人が確かめる範囲は [docs/accessibility-accommodation-policy.md](../../docs/accessibility-accommodation-policy.md) の 6 節)。
  レイアウトは画素を比べず、要素の矩形だけを見る (重なり・色・フォントの崩れは見ない)。巡回しない画面 (復旧・リセット・問題の読み込みの確認などのダイアログ、export の進捗) は対象外

残り (フルスクリーン / Turnstile 失敗分岐 / 開発版のカナリア /
ブラウザマトリクス) は今後。macOS ネイティブ全画面・実 Turnstile チャレンジ・実ディスプレイの
画面共有ピッカーは手動スモーク。
