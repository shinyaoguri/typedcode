/**
 * E2E の実行時だけ `checkpointKeys/index.ts` が読む `./localKeys` の代わりに使う鍵の一覧 (#934 / #916 D2)。
 *
 * 開発者の鍵置き場 `localKeys.ts` (gitignore 済み。無ければ E2E の setup が作る) の鍵に、shared の凍結 proof
 * (`typing-proof-1/`。署名 cp と token を署名したテスト鍵) の公開鍵を足す。凍結 proof は新仕様 `typing-proof@1` の
 * 検証 Web / verify-cli が出す結論を e2e で見るための入力だが、その鍵は registry に無いので、そのままでは信頼されない。
 *
 * - `localKeys.ts` の鍵の環境は `checkpointKeys/index.ts` が常に `development` にする (#321)。足した鍵も同じ扱いになる
 * - 差し替えるのは `vite-plugin.mjs` (verify の dev サーバ) と `node-hook.mjs` (verify-cli の tsx) だけ。**本番ビルド・
 *   通常の `npm run dev`・配布物の verify-cli はこの鍵を信頼しない**。`localKeys.ts` 自体は書き換えない
 */
import { LOCAL_CHECKPOINT_PUBLIC_KEYS as ORIGINAL } from '../../shared/src/checkpointKeys/localKeys.ts';
import frozenKey from '../../shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1/checkpoint-key.json' with {
  type: 'json',
};

export const LOCAL_CHECKPOINT_PUBLIC_KEYS = [...ORIGINAL, frozenKey];
