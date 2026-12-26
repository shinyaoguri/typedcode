# exam-package-2 (`exam-package@2` の問題パッケージと、それで受けた試験の凍結 proof)

`exam-package@2` のファイルと、それに束縛された `typing-proof@2` の試験の proof を、現行の検証器が今も同じ結論で検証できるかを
見る互換の検査用 fixture (#1402)。`../../../specFrozenExamPackageV2.test.ts` が、復号・問題束縛・チェーン・署名を full と fast で検証し、
`expected.json` と照合する。同じテストが、パッケージの入力条件を 1 か所書き換えた写しなどが落ちることも見る。

## 作り直さない

**このディレクトリのパッケージ・proof・鍵・期待値を作り直さないこと。**

作問画面・記録する側・検証器は同じ式を使う。同時に変えるとほかのユニットテストはすべて緑のまま、配った問題パッケージと提出された
答案だけが検証できなくなる。fixture を作り直すと、その変化が新しい fixture に焼き込まれて検査の意味が無くなる。

`specFrozenExamPackageV2.test.ts` が落ちたら、fixture ではなく**読み手か検証器が既存のファイルを壊している**。形を変えるのが意図した変更なら、
新しい `specVersion` を割り当てる (式は固定ベクタ `../../spec-vectors/exam-package-2/` も縛る)。

`generate.mts` は書き込みに `flag: 'wx'` を使うので、再実行しても既存のファイルは上書きされず `EEXIST` で失敗する。

## 生成時の情報

| 項目 | 値 |
|---|---|
| 生成日 | 2026-12-26 (UTC) |
| 仕様 | `exam-package@2` / `typing-proof@2` / `signed-checkpoint@2` |
| 監督コード | `H4D8W2NP` |
| 評価時刻 (`expected.json` の `evaluationTime`) | `2026-12-31T00:00:00.000Z` |

## 中身

| ファイル | 内容 |
|---|---|
| `exam.package.json` | 2 問の問題パッケージ。区分 (`variant`) は `A`、入力条件は外からの貼り付けの禁止と、補完・自動インデントを切る指定。SEB の指定は無い |
| `exam.proof.json` | 1 問目 (starter つき) に答えた試験の proof。29 イベント: #0 humanAttestation、examOpened、languageSet、templateInjection、environmentProbe、打鍵、checkpointReceived、preExportAttestation。署名 cp 2 個 |
| `checkpoint-key.json` / `exam-authority-key.json` | 署名 cp と問題パッケージを署名したテスト鍵の公開鍵。テストが信頼する鍵として渡す |
| `expected.json` | 期待値 (packageHash・support・integrity・鍵・束縛された識別子・復号した問題)。検証器の出力から作らず、`generate.mts` に手で書いた値 |
| `generate.mts` | 生成に使ったスクリプト (記録として残す。作り直しには使わない) |

- 秘密鍵は生成時に捨てており、どこにも残っていない。この公開鍵を本番の registry に足さないこと
- **editor が記録した proof ではない。** テスト用の記録器 (`../../typingProofV2Fixtures.ts`) がイベントを 1 件ずつつないだ。時刻は仮想の時計の値。
  作問画面から検証までの実物の流れは `packages/e2e/tests/exam-package-v2.spec.ts` が見る

## 生成手順 (記録)

```bash
npx tsx packages/shared/src/__tests__/fixtures/frozen-proofs/exam-package-2/generate.mts [出力先]
npx biome format --write packages/shared/src/__tests__/fixtures/frozen-proofs/exam-package-2/
```
