/**
 * editor / verify の dev サーバ (vite.editor.config.mjs / vite.verify.config.mjs) が使う Vite プラグイン (#229)。
 *
 * shared の `examAuthorityKeys/index.ts` が読む `./localKeys` を、E2E の出題者「公開」鍵
 * (fixtures/exam/authority-keys.mjs。setup-exam-fixture.mjs が生成) に差し替える。
 * 開発者の鍵置き場 `localKeys.ts` (gitignore 済み) を書き換えずに、E2E の使い捨て鍵を信頼させるための仕組み。
 *
 * fixture が無ければ何もしない (通常の localKeys.ts がそのまま使われる)。dev サーバ専用で、
 * 本番ビルドの設定 (packages/editor/vite.config.ts / packages/verify/vite.config.ts) には入っていない。
 */
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** setup-exam-fixture.mjs が書く E2E の出題者「公開」鍵。これが在るときだけ差し替える。 */
export const FIXTURE_KEYS_MODULE = resolve(HERE, '../fixtures/exam/authority-keys.mjs');

/**
 * 差し替え先: 上の fixture の鍵に、shared の凍結 proof (typing-proof@1 の試験) のテスト出題者鍵を足したもの (#941)。
 * 凍結 proof の鍵は registry に無いので、検証 Web / verify-cli の e2e が束縛を検証できるようにするため。
 */
export const AUTHORITY_KEYS_MODULE = resolve(HERE, 'authority-keys-with-frozen.mjs');

/** `examAuthorityKeys/index.ts` から `./localKeys` を読む import か。 */
export function isExamLocalKeysImport(specifier, importer) {
  return (
    /^\.\/localKeys\.(js|ts)$/.test(specifier) && /[\\/]examAuthorityKeys[\\/]index\.(js|ts)$/.test(importer ?? '')
  );
}

export function examAuthorityKeysPlugin() {
  return {
    name: 'e2e-exam-authority-keys',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!existsSync(FIXTURE_KEYS_MODULE)) return null;
      return isExamLocalKeysImport(source, importer) ? AUTHORITY_KEYS_MODULE : null;
    },
  };
}
