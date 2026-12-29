# spec-vectors/typing-proof-1 (読み書きをやめた `typing-proof@1` の固定ベクタ)

`typing-proof@1` (と組む `session-token@1`・`signed-checkpoint@1`・`exam-package@1`) の式の固定ベクタ (#913)。この版は beta にしか出ておらず、#1403 で書き手・検証器・Workers の発行を外した ([ADR-0069](../../../../../../../docs/adr/0069-typing-proof-v2-contents-and-rollout.md) 決定 8)。

いまの使い道は 2 つ。

- `canonical.json`: 正準化 C は `typing-proof@2` も同じ式を使う ([system-spec](../../../../../../../docs/system-spec.md) §4.11)。`../../../specV1Canonical.test.ts` が突き合わせる
- それ以外: 当時は正しかった `@1` の証拠を、いまの入口が「対応していない版」として断ることを見る素材 (`../../../specRetiredVersions.test.ts`・`../../../specV2NegativeControls.test.ts`)。式を再計算して比べる実装は残っていない

## 作り直さない

**このディレクトリのベクタ・鍵を作り直さないこと。** 正準化 C のベクタは、他の実装 (他言語の検証器など) が同じ値を出すかを見る基準になる。`@1` の証拠は、作る側のコードがもう無いので、消すと作り直せない (生成スクリプトも #1403 で外した。`git log -- <このディレクトリ>/generate.mts` で読める)。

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

- 入力 (nonce・fingerprint・salt など) は固定のラベルの SHA-256 から作った値で、乱数ではない。署名以外は生成のたびに同じ値になる
- テスト鍵は生成時に作り、公開鍵 (JWK) だけを書き出した。**秘密鍵は捨てており、どこにも残っていない**。これらの公開鍵を registry に足さないこと
