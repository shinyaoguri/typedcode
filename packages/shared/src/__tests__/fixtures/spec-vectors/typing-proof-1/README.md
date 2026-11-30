# spec-vectors/typing-proof-1 (新仕様 `typing-proof@1` の固定ベクタ)

新仕様 `typing-proof@1` (と組む `session-token@1`・`signed-checkpoint@1`・`exam-package@1`) の式の固定ベクタ (#810 段階 A / #913、[ADR-0053](../../../../../../../docs/adr/0053-versioned-verification-contracts.md) §5)。
式の正本は [docs/system-spec.md](../../../../../../../docs/system-spec.md) §4.11 で、実装は `packages/shared/src/specs/typingProofV1/`。
`../../../specV1Vectors.test.ts` が各ベクタを純関数で再計算して突き合わせ、負のベクタが拒否されるか一致しないことを確かめる。

## 作り直さない

**このディレクトリのベクタ・鍵を作り直さないこと。**

ベクタは式の写しで、他の実装 (他言語の検証器、#914 の書き手と検証器、#915 の workers) が同じ値を出すかを見る基準になる。
式の実装を変えたときにベクタを作り直すと、その変化がベクタに焼き込まれて検査の意味が無くなる (凍結 proof の
[frozen-proofs/README.md](../../frozen-proofs/README.md) と同じ理由)。`specV1Vectors.test.ts` が落ちたら、
ベクタではなく**式の実装が仕様からずれている**。式そのものを変えるのが意図なら、新しい specVersion を割り当て、
別のディレクトリにベクタを足す。

生成スクリプトは既存のファイルを上書きしない (`writeFileSync(..., { flag: 'wx' })`)。

## 生成時の情報

| 項目 | 値 |
|---|---|
| 生成日 | 2026-11-30 (UTC) |
| 生成時のコミット | `9567405` (main。`fix(editor): 練習で規約の通知を押さずに書き始めたら、最初の入力で同意として記録する (#909)`) の上の作業ツリー (#913) |
| `POSW_ITERATIONS_V1` | `1000` (legacy 1.2.0 の `POSW_ITERATIONS` は `10000`) |
| 識別子 | `typing-proof@1` / `session-token@1` / `signed-checkpoint@1` / `exam-package@1` |

## 中身

| ファイル | 内容 |
|---|---|
| `canonical.json` | 正準化 C の正の例 (RFC 8785 の数の表記、UTF-16 順のキー、エスケープ、入れ子) と、JSON で書ける拒否の例 (lone surrogate)。JSON で書けない拒否 (`undefined`・`toJSON`・`NaN` など) と `-0` はテストが作る |
| `root.json` | root の 3 種 (anchor が none / session / exam)。exam の `packageHash` は `exam-package.json` の値 |
| `event.json` | session アンカーの root から 7 イベントの連鎖。各イベントの PoSW (1,000 反復)・種 `poswSeed`・hash。`languageSet` を 2 件 (c → python) 含み、導いた言語の履歴 `languageHistory` を載せる |
| `final.json` | `event.json` の連鎖の最終 hash の入力と値 |
| `session-token.json` | session-token@1 の署名済み envelope、署名の入力 (`C(payload)`)、公開テスト鍵 (JWK) |
| `signed-checkpoint.json` | signed-checkpoint@1 の署名済み envelope 2 個 (2 個目の `previousSignedCheckpointHash` は 1 個目の連鎖 hash)、署名の入力、連鎖 hash、公開テスト鍵 |
| `exam-package.json` | exam-package@1 の署名 core、署名の入力、`packageHash`、署名、公開テスト出題者鍵。`cipher.ciphertext` は式のための固定バイト列で、復号できる封印ではない |
| `negative.json` | 負の対照: kind・specVersion・proofSpec・poswIterations だけを書き換えた token / cp の payload、legacy (`version: 1`) の token の payload、cp の envelope を token として (と逆) 検証する例、タグの kind・版を書き換えた root、`exam-package@2` を名乗る anchor、mode と anchor の食い違い、`iterations: 10000` の event、legacy の式 (区切り無し連結の root、素の `JSON.stringify` の `typingProofHash`) で計算した値 |
| `generate.mts` | 生成に使ったスクリプト (記録と `--check`) |

- 入力 (nonce・fingerprint・salt など) は固定のラベルの SHA-256 から作った値で、乱数ではない。署名以外は生成のたびに同じ値になる
- テスト鍵は生成時に作り、公開鍵 (JWK) だけを書き出した。**秘密鍵は捨てており、どこにも残っていない**。これらの公開鍵を registry に足さないこと

## 生成手順 (記録) と照合

```bash
# 生成 (既存のファイルがあると EEXIST で止まる)
npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-1/generate.mts
npx biome format --write packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-1/

# 照合: 署名以外を再計算してファイルと比べ、署名は書き出した公開鍵で検証する (ファイルは書かない)
npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-1/generate.mts --check
```
