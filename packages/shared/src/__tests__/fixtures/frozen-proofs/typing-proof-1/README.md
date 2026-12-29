# typing-proof-1 (読み書きをやめた typing-proof@1 の凍結 proof)

`typing-proof@1` (#914) を読んでいた頃に作った proof・問題パッケージと鍵。この版は beta にしか出ておらず、#1403 で書き手・検証器・Workers の発行を外した ([ADR-0069](../../../../../../../docs/adr/0069-typing-proof-v2-contents-and-rollout.md) 決定 8)。

いまは、当時の検証器で `proven` だった proof と開けた問題パッケージを、どの入口も「対応していない版」として断り、「失敗」とも「合格」とも言わないことを見る素材に使う (`../../../specRetiredVersions.test.ts`、editor・検証 Web・CLI のテスト、E2E)。

## 作り直さない

**このディレクトリの proof・鍵・パッケージを作り直さないこと。** 作る側のコードがもう無いので、消すと作り直せない (生成スクリプトも #1403 で外した。`git log -- <このディレクトリ>/generate.mts` で読める)。

## 生成時の情報

| 項目 | 値 |
|---|---|
| 生成日 | 2026-12-01 (UTC) |
| 生成時のコミット | `ce7c7bd` の上の作業ツリー (#914。fingerprintHash を `fingerprint.components` の正準化 C から導く修正を含む。それより前に生成した版は main に入る前に捨てて作り直した) |
| fingerprintHash | `SHA-256(UTF-8(C(fingerprint.components)))` (`computeFingerprintHashV1`。legacy の `JSON.stringify` の hash ではない) |
| 仕様 | `typing-proof@1` / `session-token@1` / `signed-checkpoint@1` / `exam-package@1` |
| `POSW_ITERATIONS_V1` | `1000` |
| 評価時刻 (`expected.json` の `evaluationTime`) | `2026-12-31T00:00:00.000Z` (typing-proof@1 の判定には使われない) |

## 中身

| ファイル | 内容 |
|---|---|
| `casual.proof.json` | casual、anchor 無し。16 イベント: #0 humanAttestation (best-effort)、languageSet `python`、打鍵 (insertText / insertLineBreak)、Backspace、preExportAttestation。署名 cp なし (未署名の最終 cp 1 個) |
| `session.proof.json` | class、`sessionStartToken` (session-token@1) で root をサーバアンカー。30 イベント: #0 humanAttestation、languageSet `javascript`、打鍵、Backspace、languageSet `typescript`、改行、languageSet `javascript` (履歴は javascript → typescript → javascript)、範囲選択して打ち替え (replaceContent)、preExportAttestation。署名 cp 3 個 (event 8 / 18 / 29 = 最終イベント) |
| `exam.proof.json` / `exam.package.json` | exam、exam-package@1 (2 問バンドル、p1 に束縛、許可言語 `c`)。12 イベント: #0 humanAttestation (best-effort)、#1 examOpened、languageSet `c`、starter の templateInjection、replaceContent、打鍵、preExportAttestation。署名 cp 2 個 (event 5 / 11 = 最終イベント) |
| `checkpoint-key.json` | 署名 cp と token を署名したテスト鍵の公開鍵 (`CheckpointPublicKey`、環境 `production`)。テストが `trust.checkpointKeys` に入れる |
| `exam-authority-key.json` | exam-package@1 を署名したテスト出題者鍵の公開鍵 (`ExamAuthorityKey`)。テストが `trust.examAuthorityKeys` に入れる |
| `expected.json` | `@1` の検証器があった頃の期待値の記録 (fixture・モードごとの support・integrity・各検査)。どのテストも読まない |

- 秘密鍵は生成時に捨てており、どこにも残っていない。これらの公開鍵を本番の registry に足さないこと
- exam-package@1 の Argon2id は極小パラメータ (256 KiB / 1 iter / 1 lane) で封印している (テストの復号を速くする
  ため。params は core に載って署名されるので、検証の手順は本番の既定値と変わらない)
- PoSW は本物を計算している (Node に Worker が無いので、PoswManager の main-thread fallback に落とした)
