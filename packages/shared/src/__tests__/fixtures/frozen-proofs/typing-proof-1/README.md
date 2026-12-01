# typing-proof-1 (typing-proof@1 の凍結 proof)

新仕様 `typing-proof@1` (system-spec §4.11 / §5.3、#914) の proof を、現行の検証器が今も同じ結論で検証できるかを
見る互換の検査用 fixture。`../../../specFrozenProofsV1.test.ts` が各 proof を full と fast で検証し、
`expected.json` と照合する。親ディレクトリの legacy 1.2.0 の凍結 proof (`../README.md`) とは別名で置く
(既存の fixture は作り直さない)。

## 作り直さない

**このディレクトリの proof・鍵・パッケージ・期待値を作り直さないこと。**

記録側 (`TypingProof` の v1 モード) と検証器 (`specs/typingProofV1Verifier.ts`) は同じ式
(`specs/typingProofV1/` の `computeRootV1`・`computeEventHashV1`・`computePoswIntermediateHashV1`・
`computeFinalHashV1`・`computeCheckpointLinkHashV1`・`computeExamPackageHashV1`) を使う。両側を同時に変えると
ユニットテストはすべて緑のまま、出回った typing-proof@1 の proof だけが検証できなくなる。fixture を作り直すと、
その変化が新しい fixture に焼き込まれて検査の意味が無くなる。

`specFrozenProofsV1.test.ts` が落ちたら、fixture ではなく**検証器側が既存の proof を壊している**。式を変えるのが
意図した変更なら、新しい `specVersion` を割り当てる (typing-proof@1 の式は固定ベクタ
`../../spec-vectors/typing-proof-1/` も縛る)。

`generate.mts` は書き込みに `flag: 'wx'` を使うので、再実行しても既存のファイルは上書きされず `EEXIST` で失敗する。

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
| `expected.json` | fixture ごと・モード (full / fast) ごとの期待値 (support・integrity・各検査・limitations・trust.keys)。検証器の出力から作らず、`generate.mts` に手で書いた値 (鍵の anchor だけは生成した証拠の時刻) |
| `generate.mts` | 生成に使ったスクリプト (記録として残す。作り直しには使わない) |

- 秘密鍵は生成時に捨てており、どこにも残っていない。これらの公開鍵を本番の registry に足さないこと
- exam-package@1 の Argon2id は極小パラメータ (256 KiB / 1 iter / 1 lane) で封印している (テストの復号を速くする
  ため。params は core に載って署名されるので、検証の手順は本番の既定値と変わらない)
- PoSW は本物を計算している (Node に Worker が無いので、PoswManager の main-thread fallback に落とした)

## 生成手順 (記録)

```bash
npx tsx packages/shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1/generate.mts [出力先]
npx biome format --write packages/shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1/
```

出力先を省略するとこのディレクトリに書く (既存のファイルがあれば失敗する)。テスト鍵は実行のたびに新しく作られる
ので、別の出力先に書いても中身は別物になる。
