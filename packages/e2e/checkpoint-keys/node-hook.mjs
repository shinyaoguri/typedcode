/**
 * verify-cli (tsx) 用の module resolve フック (#934 / #916 D2)。vite-plugin.mjs の Node 版 (exam-keys/node-hook.mjs の checkpoint 鍵版)。
 *
 * shared の `checkpointKeys/index.ts` が読む `./localKeys` を、凍結 proof のテスト鍵を足した
 * `local-keys-with-frozen.mjs` に差し替える。node-register.mjs が登録する。
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isCheckpointLocalKeysImport, LOCAL_KEYS_WITH_FROZEN_MODULE } from './vite-plugin.mjs';

export async function resolve(specifier, context, nextResolve) {
  const importer = context.parentURL?.startsWith('file:') ? fileURLToPath(context.parentURL) : undefined;
  if (isCheckpointLocalKeysImport(specifier, importer)) {
    return { url: pathToFileURL(LOCAL_KEYS_WITH_FROZEN_MODULE).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
