/**
 * E2E の実行時だけ `checkpointKeys/index.ts` が読む `./localKeys` の代わりに使う鍵の一覧 (#934 / #916 D2)。
 *
 * 開発者の鍵置き場 `localKeys.ts` (gitignore 済み。無ければ E2E の setup が作る) の鍵に、shared の凍結 proof
 * (`exam-package-2/` の試験。typing-proof@2) の署名 cp と token を署名したテスト鍵の公開鍵を足す。検証 Web / verify-cli が
 * 出す結論を e2e で見るための入力だが、その鍵は registry に無いので、そのままでは信頼されない。
 *
 * - `localKeys.ts` の鍵の環境は `checkpointKeys/index.ts` が常に `development` にする (#321)。足した鍵も同じ扱いになる
 * - `typing-proof-2/` の鍵は足さない。その署名付きの凍結 proof は SEB の記録を持ち、記録は環境 `production` を名乗るので、
 *   `development` の鍵では「環境が違う」で落ちる (shared と verify の unit が、鍵の環境ごと渡して見ている)
 * - 差し替えるのは `vite-plugin.mjs` (verify の dev サーバ) と `node-hook.mjs` (verify-cli の tsx) だけ。**本番ビルド・
 *   通常の `npm run dev`・配布物の verify-cli はこの鍵を信頼しない**。`localKeys.ts` 自体は書き換えない
 */
import { LOCAL_CHECKPOINT_PUBLIC_KEYS as ORIGINAL } from '../../shared/src/checkpointKeys/localKeys.ts';
import frozenKey from '../../shared/src/__tests__/fixtures/frozen-proofs/exam-package-2/checkpoint-key.json' with {
  type: 'json',
};

export const LOCAL_CHECKPOINT_PUBLIC_KEYS = [...ORIGINAL, frozenKey];
