# spec-vectors/exam-package-2 (`exam-package@2` の固定ベクタ)

問題パッケージ `exam-package@2` の署名 core・packageHash・署名の固定ベクタ (#1402、[ADR-0069](../../../../../../../docs/adr/0069-typing-proof-v2-contents-and-rollout.md) 決定 7、[ADR-1017](../../../../../../../docs/adr/1017-signed-exam-input-conditions.md))。
式の正本は [docs/system-spec.md](../../../../../../../docs/system-spec.md) §4.12「問題パッケージ (exam-package@2)」で、実装は `packages/shared/src/specs/typingProofV2/examPackage.ts`。
`../../../specExamPackageV2Vectors.test.ts` が、実装の関数と、実装を通さない計算の両方で突き合わせる。

`typing-proof@2` の本体の式は `../typing-proof-2/` が先に凍結した (2026-12-20)。`exam-package@2` は入力条件の形が決まるのを待って、別に凍結した。

## 作り直さない

**このディレクトリのベクタ・鍵を作り直さないこと。** ベクタは式の写しで、配った問題パッケージを今後の検証器が同じ値で読めるかの基準になる。
`specExamPackageV2Vectors.test.ts` が落ちたら、ベクタではなく**式の実装が仕様からずれている**。core の項目 (`seb` / `input` を含む)・値の範囲・正準化・タグを変えるのが意図なら、
新しい `specVersion` を割り当て、別のディレクトリにベクタを足す。

生成スクリプトは既存のファイルを上書きしない (`writeFileSync(..., { flag: 'wx' })`)。

## 生成時の情報

| 項目 | 値 |
|---|---|
| 生成日 | 2026-12-26 |
| 識別子 | `exam-package@2` (root の anchor は `typing-proof@2`) |

## 中身

| ファイル | 内容 |
|---|---|
| `exam-package.json` | core 4 通り (指定なし・SEB と区分と入力条件のすべて・貼り付けだけ・補助だけ) と、それぞれの正準化した文字列・packageHash・出題者の署名。2 つ目の packageHash を anchor に持つ root の入力と値、公開テスト鍵 (JWK) |
| `generate.mts` | 生成に使ったスクリプト (記録と `--check`) |

- 暗号文 (`encryption.ciphertext` など) は式のための値で、監督コードでは開けない。復号まで通るファイルは `../../frozen-proofs/exam-package-2/`
- テスト鍵は生成時に作り、公開鍵だけを書き出した。**秘密鍵は捨てており、どこにも残っていない**。この公開鍵を registry に足さないこと

## 生成手順 (記録) と照合

```bash
# 生成 (既存のファイルがあると EEXIST で止まる)
npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/exam-package-2/generate.mts
npx biome format --write packages/shared/src/__tests__/fixtures/spec-vectors/exam-package-2/

# 照合: 署名以外を再計算してファイルと比べ、署名は書き出した公開鍵で検証する (ファイルは書かない)
npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/exam-package-2/generate.mts --check
```
