/**
 * E2E の実行時だけ `examAuthorityKeys/index.ts` が読む `./localKeys` の代わりに使う出題者鍵の一覧 (#941 / #916 D2b)。
 *
 * E2E の使い捨ての出題者「公開」鍵 (fixtures/exam/authority-keys.mjs。setup-exam-fixture.mjs が生成) に、shared の凍結 proof
 * (`typing-proof-1/`。`exam-package@1` を署名したテスト鍵) の公開鍵を足す。凍結 proof の試験の束縛を検証 Web / verify-cli の e2e で
 * 見るための入力だが、その鍵は registry に無いので、そのままでは信頼されない (checkpoint-keys/local-keys-with-frozen.mjs の出題者鍵版)。
 *
 * - 差し替えるのは `vite-plugin.mjs` (verify・editor の dev サーバ) と `node-hook.mjs` (verify-cli の tsx) だけ。**本番ビルド・
 *   通常の `npm run dev`・配布物の verify-cli はこの鍵を信頼しない**。開発者の鍵置き場 `localKeys.ts` 自体は書き換えない
 * - fixtures/exam/authority-keys.mjs が無いときは差し替えない (vite-plugin.mjs が存在を確かめてから使う)
 */
import { LOCAL_EXAM_AUTHORITY_KEYS as FIXTURE } from '../fixtures/exam/authority-keys.mjs';
import frozenKey from '../../shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1/exam-authority-key.json' with {
  type: 'json',
};

export const LOCAL_EXAM_AUTHORITY_KEYS = [...FIXTURE, frozenKey];
