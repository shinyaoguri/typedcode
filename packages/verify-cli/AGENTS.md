# packages/verify-cli — AGENTS.md

`@typedcode/verify-cli` は **Node.js から proof ZIP / JSON を検証する CLI**。CI / バッチ / 自動化用途。

このファイルには、毎回読む責務・不変条件・罠だけを置く。理由・例外・表・一覧は [docs/](docs/) にあるので、下の「触る前に読む」で当たる文書を、コードを触る前に読む (置き場の規則は root の [AGENTS.md](../../AGENTS.md)「ドキュメント階層」)。

## 責務と境界

- **持つ**: 入力の拡張子の扱いと読めない入力の文言、チェーン検証 (読み込み・照合・検証は `@typedcode/verifier` の提出物の入口を通す。不変条件 9)、PoSW 検証、署名済み cp 検証、結果の整形と終了コード
- **持たない**: 独自の暗号ロジック (すべて `shared` に委譲)、UI (verify 側)、proof 生成 (editor 側)

## 触る前に読む

| 触るもの | 先に読む |
|---|---|
| `--exam-package` / `--submitted-at` (試験の束縛)、スクリーンショットの検証、`--require-root-anchor` などの受理ポリシーとアンカーの gate | [docs/gates.md](docs/gates.md) |
| 検証の入口 (`verify.ts` が `@typedcode/verifier` 経由で呼ぶ shared の `verifyProofBySpec`)・結果の写し方 (shared の `projectSpecResult` と、試験束縛の表示の形だけを作る `specResult.ts`)・対応していない版の出し方・鍵の渡し方・`--result-json` の `spec` / `support` / `languageHistory` | [docs/spec-dispatch.md](docs/spec-dispatch.md) |
| 分析層の出力 (`--analysis-json` / `--result-json` / `--analysis-bundle` / `--aggregate-bundle` / `--analyzer`)、三層保証サマリ、プロセス要約 | [docs/analysis-output.md](docs/analysis-output.md) |

## 動作要件

- **Node.js ≥24** (`engines` で強制)
- ルート `package.json` engines `>=24` と同じ。`.node-version` は `24.22.2`、GitHub Actions も `node-version: '24'`

## 重要な不変条件

1. **`shared` の検証ロジックを再実装しない**: バグや暗号アルゴリズムの修正は shared 側で行う。CLI 側で差分があると 「Web で OK / CLI で NG」 のような不整合事故が起きる
2. **終了コード**: 0 = 成功、1 = 失敗 / エラー。これが CI で利用されるので変えない。**立て方は `process.exitCode` で、`process.exit()` は使わない** (#283): stdout がパイプのとき Node の書き込みは非同期なので、`process.exit()` は未 flush の出力を捨ててプロセスを落とす。60 proof の ZIP を遅い読み手 (`| tee` / `| less`) へ流すと **ちょうど 65536 バイト (パイプバッファ 1 個分) で行の途中から切れ、`=== Summary: N/M proofs passed ===` ごと消える**ことを実測済み。TTY 実行とファイル redirect では再現しないので、気付かずに再導入しやすい (`exitCode.test.ts` が `process.exit(` の再導入を落とす)。副作用として `--analyzer` の外部モジュールがハンドルを残すと自然終了できなくなるので、README に明記してある。**`exitCode` の既定は 1 (fail-closed, #315)**: `main()` の先頭で `process.exitCode = 1` を立て、0 に下ろすのは成功の集計 (`summary.every(...)`) と `--help` だけ。自然終了が正規経路なので、集計にも catch にも届かずに終わったプロセスは既定値で終わる — 既定 0 だと、解決しない Promise を返す analyzer (悪意でもバグでも) 1 つで改ざん proof が `Loading proof file...` のまま exit 0 になる (再現済み)。新しい早期 return を足すときも 0 を立てない限り失敗のままになる向きを保つ (`exitCode.test.ts` が位置を、`cliExitProcess.test.ts` が実プロセスの終了コードを固定)
3. **ZIP 内の proof は全件検証する**: exam/class はタブ毎に独立した `<name>_proof.json` を N 個出力するので、`@typedcode/verifier` の `readSubmission` (中身は shared の `readSubmissionProofs`) で全件を取り出し、**1 件でも fail なら exit 1**。最初の 1 件だけ見ると未検証タブが exit 0 で通る (proof 判定は構造 `isProofFile` で、ファイル名順や `screenshots/manifest.json` に依存しない)。**ただし proof の命名 `*_proof.json` / `*_proof_N.json` (`isProofExportFilename`) に当たるのに読めないファイル (JSON 破損・proof 構造なし) は `readSubmission` が `unreadable` で返し、CLI は失敗として数える** (#292。かつては黙って捨てて、壊れたタブが未検証のまま PASS / exit 0 になった)。ヘッダにファイル名と理由を出し、他の proof の検証・`--analysis-*` は止めない。壊れた proof しか無い ZIP も「proof 無し」ではなく破損として報告する。命名に当たらない JSON (`tab-switches.json` / `screenshots/manifest.json` / 設定) は従来どおり無視。`cliZipBrokenProof.test.ts` が固定
4. **stdout は人間向け、stderr はエラーログ**: パイプして grep される可能性を考慮
5. **proof / ZIP 由来の文字列は `output.ts` の `safe()` を通してから stdout へ出す** (#266): 生値のままだと改行と ANSI エスケープで**任意の行を偽造できる** (ZIP エントリ名から Summary に緑の `✓ <正規ファイル名>` を生やせることを再現済み)。exit code は守られるので壊れるのは grep する採点運用と端末表示。`safe()` が保証するのは「未信頼値が 1 行に収まり行頭を乗っ取れない」ところまで — 行内に `Hash Chain:  PASS` という**文字列**が残るのは防げないので、**採点は行頭を固定して** grep する。整形を `cli.ts` の `console.log` に直接書かない (テストを当てられなくなる。`formatProofHeader` / `formatMultiSummary` のように `output.ts` へ寄せる)
6. **位置引数の入力は全件検証する** (#294): `positional[0]` だけを処理すると `valid.json broken.json` が未検証のまま exit 0 になり、順序を入れ替えると結論が変わった。入力ごとの読込・パース・未対応拡張子・ZIP 内 proof 無しは全体を落とさず、summary に `valid: false` として積んで残りの入力へ進む (1 件でも失敗なら exit 1)。複数入力のときの ZIP 内 proof の表示名 (= `--analysis-*` の `filename`) は `<入力>:<エントリ名>`。`--exam-package` などのオプションは全入力に共通。`cliInputs.test.ts` が固定

7. **ZIP の同梱ソースは `proof.content` と照合し、不一致は exit 1** (#293): proof を検証しても、同梱ソースが検証済みの内容と同じである保証にはならない (かつては content `x` の proof に `THIS IS NOT THE VERIFIED CONTENT` のソースを同梱しても `PASSED` / `Integrity: PROVEN` / exit 0 だった)。対応規則と照合は **verifier の `verifySubmissionWithDetail` (中身は shared の `matchSubmissionSources`)** (verify Web と同一実装。再実装しない)。CLI が持つのは `--- Submission ---` 節の出力 (`output.ts`、名前は `safe()`) と、結論を総合 `valid` に畳むところだけ。守ること: ① 不一致・`ambiguous` は **valid=false (exit 1)** だが **`assurance` (Integrity) は落とさない** (proof は改ざんされていない。ADR-0020 の語彙、#218 の「ゲート誤用で integrity を落とさない」と同型)。`valid` を落とすのは `verifyInput.ts` の 1 か所で、`--analysis-json` の `valid` にも同じ値を使う ② 欠落 (`MISSING`)・孤立ソースは警告で exit 非干渉。JSON 単体入力は `Submission: not checked` を明示する ③ **期待名は proof の `filename` / `language` から作る。内容が一致する別名のソースを探して割り当てない** (本物を `valid_1.js`、偽物を期待名 `valid.js` に置かれると通ってしまう) ④ 比較はバイト厳密 (改行・BOM を正規化しない)。ZIP のソースは BOM を落とさないよう生バイトのまま (`readSubmission` の `sources`) 比べる。`cliSubmission.test.ts` (実プロセス) と shared の `submissionSources.test.ts` が固定する。`--extract-sources` (submitted と verified の書き出し) は不変条件 8

8. **`--extract-sources` は元のソースを上書きせず、`<dir>` の外に書かない** (#409): ZIP の proof ごとに `<dir>/<proof のベース名>/` へ `submitted.<ext>` (同梱ソースの原文バイト)・`verified.<ext>` (`proof.content`)・`report.json` を書く。実装は `src/extractSources.ts` で、`verifyInput.ts` は検証の結果 (または検証の例外) を渡すだけ。守ること: ① **上書きしない**: ファイルは `open(path, 'wx')` (O_EXCL。既存・シンボリックリンクのどちらも失敗する)、ディレクトリは非 recursive の `mkdir` で、既存なら**その proof は何も書かずに失敗**させる (再実行で黙って別名を作らない)。入力 ZIP は読むだけ。`wx` と `mkdir` の組を `w` / recursive に緩めない (`extractSources.test.ts` と `cliExtractSources.test.ts` が固定) ② **`<dir>` の外に書かない**: ディレクトリ名は ZIP エントリ名、拡張子は期待ソース名 (proof の `filename` / `language` 由来) から作る。どちらも攻撃者が書けるので `sanitizeEntryName` (最後のパス区切りより後ろだけ・文字種を `\p{L}\p{N}\p{M}._-` に絞る・先頭末尾の `.` を除く・予約名と空を置換・長さを切る) と `sanitizeExtension` (英数字のみ、外れたら `txt`) を通し、さらに書く直前に解決したパスが `<dir>` の直下かを確かめる。名前の組み立てをこの 2 関数の外へ出さない ③ 同じ実行で名前が衝突したら (複数 ZIP の同名エントリ。大文字小文字を区別しない) `createDirNamer` が `_2`… を付ける ④ **`submitted` は対にできた `match` / `mismatch` だけ**、**`verified` はチェーンが検証に通った proof だけ** (名前が「検証済み」を約束する)。検証失敗・不一致でも submitted は書く (コード回収を検証の結論に妨げさせない。#300) ⑤ 書き出しは**検証の判定を変えない**: exit code を動かすのは書き出し自体の失敗 (exit 1) だけ。`valid` や `assurance` に書き出しの結果を混ぜない。対応規則 (`matchSubmissionSources`) と ZIP の読み出し (verifier の `readSubmission` が 1 回だけ読んだ `sources`) は再実装・再読込しない

9. **すべての proof を `@typedcode/verifier` に渡し、仕様を自分で見分けない** (#933 / #995 / #1123)。入力 (ZIP・JSON 単体) は `readSubmission` で 1 回だけ読み (展開の上限も合計で 1 回分)、`legacy-view` の `verifySubmissionWithDetail` (中身は shared の `verifyProofBySpec`) に渡す (#1260)。CLI が持つのは proof ごとの結論 (`verify.ts` の `interpretVerifiedProof`)・表示・記録と、切り替え前の振る舞いを保つ 4 点 (拡張子と中身の食い違いは切り替え前の文言・`events` を回せない proof を含む ZIP は入力ごと失敗・検証中の例外は失敗に数えて続ける・1 件ずつ表示する) だけ (`verifyInput.ts`・`verifyInput.test.ts`)。問題パッケージも検証せずに渡す (「束縛を検証済み」と申告しない)。対応していない版・構造不正は検査していない (`support`・`Integrity: NOT EVALUATED`) として exit 1 にし、改ざんとは書かない。**鍵の一覧は絞らずに渡し、信頼する環境の範囲を verifier の `officialTrustSnapshot` (中身は shared の `trustedCheckpointKeyEnvironments`) で渡す (#987)。テスト鍵を注入する口は `verifyProof` の引数にだけ置く (CLI のフラグ・環境変数に出さない)**。結果の写し方は shared の `projectSpecResult` (verify と共有) で、**legacy より甘くしない** (全文: [docs/spec-dispatch.md](docs/spec-dispatch.md))

## ファイル構成

```
scripts/
└── build.mjs      # esbuild で dist/cli.js (単一 ESM) に bundle (#298)
src/
├── cli.ts         # エントリポイント (引数・終了コード・ファイルへの書き出し)
├── verifyInput.ts # 入力 1 つの読み込み・検証・表示 (@typedcode/verifier の提出物の入口を通す。#1260)
├── verify.ts      # 検証ロジック (@typedcode/verifier を呼ぶ薄いラッパ。仕様ごとの振り分け = 不変条件 9)
├── specResult.ts  # 新仕様の結果を既存の出力へ写す純関数 (#933)。試験束縛以外は shared の projectSpecResult (#942)
├── resultJson.ts  # --result-json の failedCheck の導出と 1 要素の組み立て
├── extractSources.ts  # --extract-sources の名前の無害化と書き出し (#409)
├── output.ts      # 結果の整形
└── progress.ts    # 進捗表示
```

## よくある罠

- **build は esbuild による単一 ESM bundle** (#298, `scripts/build.mjs`): `@typedcode/shared` の `main` は `src/index.ts` (raw TypeScript、中の import は `.js` 拡張子の bundler 解決前提) なので、tsc の出力を `node` で起動すると shared の解決で `ERR_MODULE_NOT_FOUND` になる (Node のバージョンとは無関係)。shared を JS 生成に変えると editor / verify / workers の Vite 解決と PoSW Worker の URL に波及するので、**CLI 側で shared ごと `dist/cli.js` 1 ファイルに取り込む**。`tsc` は型検査専用 (`build` は `tsc --noEmit && node scripts/build.mjs`)。**`dev` / `build` を `tsc` の emit に戻さない** (dist が素の node で起動しなくなる)。ESM bundle には `require` が無いので `createRequire` の banner を付けてある (CJS 依存が Node builtin を動的 `require` した時点で落ちる罠の防御)。`--analyzer` の外部モジュールは実行時の動的 import なので bundle に入らない
- **配布物の smoke は `npm run test:dist`** (`distSmoke.test.ts` / `vitest.dist.config.ts`): build 後に `dist/` だけを一時ディレクトリへ写し、素の node で `--help` / 有効 proof / 壊れた proof / `--analyzer` を叩く。`dist/cli.js` が無ければ fail。通常の `test:run` からは除外 (build していない環境で壊さないため) — CI の check job が build 直後に回す。tsx で `src/cli.ts` を起動するテスト (`cliExitProcess.test.ts`、e2e) では配布物の解決は確かめられない
- **有効 proof の fixture** (`src/__tests__/fixtures/proofs/valid.json`) は実 PoSW 付き。proof フォーマットが変わって通らなくなったら同じディレクトリの `generate-valid.mts` で作り直す
- **新しい proof フォーマットへの対応**: shared 側で `parseJsonString` / `parseZipBuffer` を拡張すれば CLI もそのまま追従する。CLI 側に判定ロジックを書かない
- **進捗表示は TTY 検出**: パイプ先や CI ログでは ANSI エスケープを抑制する
