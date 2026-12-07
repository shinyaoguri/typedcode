/**
 * verify-cli (tsx) 用の module resolve フック (#229)。vite-plugin.mjs の Node 版。
 *
 * shared の `examAuthorityKeys/index.ts` が読む `./localKeys` を、E2E の出題者公開鍵
 * (fixtures/exam/authority-keys.mjs) に差し替える。開発者の鍵置き場 `localKeys.ts` (gitignore 済み) は書き換えない。
 * node-register.mjs が登録する。fixture が無ければ何もしない。
 */
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AUTHORITY_KEYS_MODULE, FIXTURE_KEYS_MODULE, isExamLocalKeysImport } from './vite-plugin.mjs';

/**
 * 差し替え先の上書き。環境変数 `E2E_EXAM_AUTHORITY_KEYS_MODULE` があればそのファイルだけを信頼させる
 * (テストが作った使い捨ての出題者鍵。#936。helpers/verifyCli.ts の `examAuthorityKeysModule`)。
 * 無ければ、fixture があるときに fixture と凍結 proof の鍵 (`AUTHORITY_KEYS_MODULE`。#941) へ差し替える。
 */
const KEYS_OVERRIDE = process.env.E2E_EXAM_AUTHORITY_KEYS_MODULE || '';

export async function resolve(specifier, context, nextResolve) {
  const importer = context.parentURL?.startsWith('file:') ? fileURLToPath(context.parentURL) : undefined;
  if (KEYS_OVERRIDE ? existsSync(KEYS_OVERRIDE) : existsSync(FIXTURE_KEYS_MODULE)) {
    if (isExamLocalKeysImport(specifier, importer)) {
      return { url: pathToFileURL(KEYS_OVERRIDE || AUTHORITY_KEYS_MODULE).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
