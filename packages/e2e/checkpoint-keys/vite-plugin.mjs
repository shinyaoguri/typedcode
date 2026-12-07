/**
 * verify の dev サーバ (vite.verify.config.mjs) が使う Vite プラグイン (#934 / #916 D2)。exam-keys/vite-plugin.mjs の
 * checkpoint 鍵版。
 *
 * shared の `checkpointKeys/index.ts` が読む `./localKeys` を、凍結 proof のテスト鍵を足した
 * `local-keys-with-frozen.mjs` に差し替える。開発者の鍵置き場 `localKeys.ts` (gitignore 済み) は書き換えない。
 * dev サーバ専用で、本番ビルドの設定 (packages/verify/vite.config.ts) には入っていない。
 */
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 差し替え先 (localKeys.ts の鍵 + 凍結 proof のテスト鍵) */
export const LOCAL_KEYS_WITH_FROZEN_MODULE = resolve(HERE, 'local-keys-with-frozen.mjs');

/** `checkpointKeys/index.ts` から `./localKeys` を読む import か。 */
export function isCheckpointLocalKeysImport(specifier, importer) {
  return /^\.\/localKeys\.(js|ts)$/.test(specifier) && /[\\/]checkpointKeys[\\/]index\.(js|ts)$/.test(importer ?? '');
}

export function frozenCheckpointKeysPlugin() {
  return {
    name: 'e2e-frozen-checkpoint-keys',
    enforce: 'pre',
    resolveId(source, importer) {
      return isCheckpointLocalKeysImport(source, importer) ? LOCAL_KEYS_WITH_FROZEN_MODULE : null;
    },
  };
}
