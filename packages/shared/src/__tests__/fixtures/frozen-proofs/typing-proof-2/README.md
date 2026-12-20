# typing-proof-2 (typing-proof@2 の凍結 proof)

新仕様 `typing-proof@2` (system-spec §4.12 / §5.3、#1141) の proof を、現行の検証器が今も同じ結論で検証できるかを
見る互換の検査用 fixture。`../../../specFrozenProofsV2.test.ts` が各 proof を full と fast で検証し、`expected.json` と
照合する。同じテストが、proof を 1 か所だけ書き換えた写し (編集の原因・検索語の 1 文字) が落ちることも見る。

## 作り直さない

**このディレクトリの proof・鍵・期待値を作り直さないこと。**

記録する側と検証器 (`specs/typingProofV2Verifier.ts`) は同じ式 (`specs/typingProofV2/`) を使う。両側を同時に変えると
ユニットテストはすべて緑のまま、出回った typing-proof@2 の proof だけが検証できなくなる。fixture を作り直すと、その変化が
新しい fixture に焼き込まれて検査の意味が無くなる。

`specFrozenProofsV2.test.ts` が落ちたら、fixture ではなく**検証器側が既存の proof を壊している**。式を変えるのが
意図した変更なら、新しい `specVersion` を割り当てる (typing-proof@2 の式は固定ベクタ `../../spec-vectors/typing-proof-2/` も
縛る)。

`generate.mts` は書き込みに `flag: 'wx'` を使うので、再実行しても既存のファイルは上書きされず `EEXIST` で失敗する。

## 生成時の情報

| 項目 | 値 |
|---|---|
| 生成日 | 2026-12-20 (UTC) |
| 生成時のコミット | `dd53ae3` の上の作業ツリー (#1141。違いはこのディレクトリと、それを読むテストだけ) |
| 仕様 | `typing-proof@2` / `session-token@2` / `signed-checkpoint@2` / `seb-attestation@1` |
| 評価時刻 (`expected.json` の `evaluationTime`) | `2026-12-31T00:00:00.000Z` (typing-proof@2 の判定には使われない) |

## 中身

| ファイル | 内容 |
|---|---|
| `casual.proof.json` | casual、anchor 無し。31 イベント: #0 humanAttestation (best-effort)、environmentProbe、languageSet `python`、打鍵、Backspace、検索、1 件の置換、「すべて置換」(3 か所) とその取り消し、preExportAttestation。署名 cp なし (未署名の最終 cp 1 個) |
| `session.proof.json` | class、`sessionStartToken` (session-token@2) で root をサーバアンカー。48 イベント: #0 humanAttestation、environmentProbe、sebAttestation、languageSet `c`、打鍵、検索、「すべて置換」(3 か所)、screenshotFailed、sebAbsent、preExportAttestation。署名 cp 4 個 (event 0 / 22 / 43 / 47 = 最終イベント) と、はじめの 3 個の受領 (checkpointReceived) |
| `checkpoint-key.json` | 署名 cp・token・SEB の記録を署名したテスト鍵の公開鍵 (`CheckpointPublicKey`、環境 `production`)。テストが `trust.checkpointKeys` に入れる |
| `expected.json` | fixture ごと・モード (full / fast) ごとの期待値 (support・integrity・各検査・limitations・trust.keys と、記録の突き合わせの件数 `records`)。PoSW が無いので full と fast は同じ。検証器の出力から作らず、`generate.mts` に手で書いた値 (鍵の anchor だけは生成した証拠の時刻) |
| `generate.mts` | 生成に使ったスクリプト (記録として残す。作り直しには使わない) |

- 秘密鍵は生成時に捨てており、どこにも残っていない。この公開鍵を本番の registry に足さないこと
- **書き手が作った proof ではない。** 書き手 (`TypingProof` の v2 モード) は生成時にまだ無かった (#1143) ので、テスト用の
  記録器 (`../../typingProofV2Fixtures.ts`) がイベントを 1 件ずつつないだ。時刻は仮想の時計の値
- 置換の出どころ (`replacementSource`) はすべて `typed`
- **試験の答案は無い。** `exam-package@2` の形は入力条件 (#1017) を同じ版に入れるかで変わりうるので、凍結は新しいタブの
  既定を切り替えるとき (#1138) に行う。それまでの照合のテストは `typingProofV2Verifier.test.ts` が、パッケージをその場で作る

## 生成手順 (記録)

```bash
npx tsx packages/shared/src/__tests__/fixtures/frozen-proofs/typing-proof-2/generate.mts [出力先]
npx biome format --write packages/shared/src/__tests__/fixtures/frozen-proofs/typing-proof-2/
```

出力先を省略するとこのディレクトリに書く (既存のファイルがあれば失敗する)。テスト鍵は実行のたびに新しく作られる
ので、別の出力先に書いても中身は別物になる。
