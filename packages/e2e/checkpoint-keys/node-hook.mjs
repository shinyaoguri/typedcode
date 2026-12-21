/**
 * verify-cli (tsx) 用の module resolve フック (#934 / #916 D2)。vite-plugin.mjs の Node 版 (exam-keys/node-hook.mjs の checkpoint 鍵版)。
 *
 * shared の `checkpointKeys/index.ts` が読む `./localKeys` を、凍結 proof のテスト鍵を足した
 * `local-keys-with-frozen.mjs` に差し替える。node-register.mjs が登録する。
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isCheckpointLocalKeysImport, LOCAL_KEYS_WITH_FROZEN_MODULE } from './vite-plugin.mjs';

/**
 * 差し替え先の上書き。環境変数 `E2E_CHECKPOINT_KEYS_MODULE` があれば、そのファイルの鍵だけを信頼させる (テストが作った使い捨ての鍵。
 * #1053。helpers/verifyCli.ts の `checkpointKeysModule`)。exam-keys/node-hook.mjs の `E2E_EXAM_AUTHORITY_KEYS_MODULE` と同じ形。
 */
const KEYS_MODULE = process.env.E2E_CHECKPOINT_KEYS_MODULE || LOCAL_KEYS_WITH_FROZEN_MODULE;

export async function resolve(specifier, context, nextResolve) {
  const importer = context.parentURL?.startsWith('file:') ? fileURLToPath(context.parentURL) : undefined;
  if (isCheckpointLocalKeysImport(specifier, importer)) {
    return { url: pathToFileURL(KEYS_MODULE).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
