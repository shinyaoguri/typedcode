# spec-vectors/typing-proof-2 (新仕様 `typing-proof@2` の固定ベクタ)

新仕様 `typing-proof@2` (と組む `session-token@2`・`signed-checkpoint@2`・`seb-attestation@1`) の式の固定ベクタ (#1140、[ADR-0069](../../../../../../../docs/adr/0069-typing-proof-v2-contents-and-rollout.md))。
式の正本は [docs/system-spec.md](../../../../../../../docs/system-spec.md) §4.12 で、実装は `packages/shared/src/specs/typingProofV2/`。
`../../../specV2Vectors.test.ts` が各ベクタを、実装の純関数と、実装を通さない計算の両方で突き合わせ、負のベクタが拒否されるか一致しないことを確かめる。

## 作り直さない

**このディレクトリのベクタ・鍵を作り直さないこと。**

ベクタは式の写しで、他の実装 (他言語の検証器、#1141 の検証器、#1142 の workers、#1143 の editor) が同じ値を出すかを見る基準になる。
式の実装を変えたときにベクタを作り直すと、その変化がベクタに焼き込まれて検査の意味が無くなる (凍結 proof の
[frozen-proofs/README.md](../../frozen-proofs/README.md) と同じ理由)。`specV2Vectors.test.ts` が落ちたら、
ベクタではなく**式の実装が仕様からずれている**。式・キー集合・値の一覧 (`edit.kind` など) を変えるのが意図なら、
新しい specVersion を割り当て、別のディレクトリにベクタを足す。

生成スクリプトは既存のファイルを上書きしない (`writeFileSync(..., { flag: 'wx' })`)。

## 生成時の情報

| 項目 | 値 |
|---|---|
| 生成日 | 2026-12-20 |
| 生成時のコミット | `e3a7998` (main) に #1140 のブランチを重ねた作業ツリー (式は `512e339`。squash で main に入るので、番号は main に残らない) |
| 識別子 | `typing-proof@2` / `session-token@2` / `signed-checkpoint@2` / `seb-attestation@1` (root の anchor は `exam-package@2` を名乗る) |

## 中身

| ファイル | 内容 |
|---|---|
| `root.json` | root の 3 種 (anchor が none / session / exam)。exam の `packageHash` は式のための 64 桁の hex (`exam-package@2` の core と packageHash の式は #1144) |
| `event.json` | session アンカーの root からのイベントの連鎖と、各イベントの hash。18 種類の `edit.kind`、署名を含まない新しいイベント、`environmentProbe`、`edit` が null の既存の型を含む。`languageHistory` は導いた言語の履歴、`omittedFields` は null の項目のキーが無くても、hash の対象でない項目が付いていても、hash が変わらない例 |
| `final.json` | `event.json` の連鎖の最終 hash の入力と値。`content` は連鎖の編集を順に当てた内容。`metadata` の数は式のための値で、イベントから数え直した値ではない |
| `truncation.json` | 検索語・置換の文字列の切り詰め (1,000 / 1,001 文字、上限をまたぐサロゲートの組) |
| `session-token.json` | session-token@2 の署名済み envelope、署名の入力 (`C(payload)`)、公開テスト鍵 (JWK) |
| `signed-checkpoint.json` | signed-checkpoint@2 の署名済み envelope 2 個 (2 個目の `previousSignedCheckpointHash` は 1 個目の連鎖 hash)、署名の入力、連鎖 hash、`envelopeHash`、それを受け取った `checkpointReceived` のイベントと hash、公開テスト鍵 |
| `seb-attestation.json` | seb-attestation@1 の署名済み envelope を `data` に持つ `sebAttestation` のイベント 2 個 (`chainHash` がイベントの hash / root) と hash、署名の入力、公開テスト鍵 |
| `negative.json` | 負の対照: `@1` の payload と、kind・specVersion・proofSpec だけを書き換えた payload、`exam-package@1` を名乗る anchor、mode と anchor の食い違い、`posw` の付いた event、`edit` の欠け・余分なキー・知らない `kind`・`contentChange` 以外に付いた `edit`・`replacementSource` との組の違反、新しいイベントの `data` の余分なキーと値域外、同じ body を別のタグで計算した値 |
| `generate.mts` | 生成に使ったスクリプト (記録と `--check`) |

- 署名を含む `checkpointReceived` と `sebAttestation` のイベントは、`event.json` の連鎖の次に置くイベントとして、それぞれ別に作った (互いには連なっていない)
- 正準化 C と `fingerprintHash` は `@1` と同じ式なので、ここには置かない (`../typing-proof-1/canonical.json`)
- 入力 (nonce・fingerprint など) は固定のラベルの SHA-256 から作った値で、乱数ではない。署名と、署名を含む値 (`envelopeHash`、受領と SEB のイベントの hash) 以外は、生成のたびに同じ値になる
- テスト鍵は生成時に作り、公開鍵 (JWK) だけを書き出した。**秘密鍵は捨てており、どこにも残っていない**。この公開鍵を registry に足さないこと

## 生成手順 (記録) と照合

```bash
# 生成 (既存のファイルがあると EEXIST で止まる)
npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-2/generate.mts
npx biome format --write packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-2/

# 照合: 署名以外を再計算してファイルと比べ、署名は書き出した公開鍵で検証する (ファイルは書かない)
npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-2/generate.mts --check
```
