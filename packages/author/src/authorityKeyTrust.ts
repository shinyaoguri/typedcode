/**
 * 書き出す試験を、受験者が開けるか (#1664)。受験画面は、出題者鍵の登録簿 (shared の `examAuthorityKeys`) にある鍵の署名しか
 * 受け付けない。作問画面と受験画面は同じコミットからビルドして配るので、この画面に入っている登録簿で判定できる。
 * 署名の判定は受験画面と同じ shared の関数に任せ、ここには写さない
 */

import {
  EXAM_AUTHORITY_KEYS,
  type ExamAuthorityKey,
  findExamAuthorityKey,
  verifyExamPackageFileV2WithRegistry,
  verifyExamPackageSignature,
} from '@typedcode/shared';
import type { CreatedExamPackage, CreatedExamPackageV2 } from './examPackageAuthoring.js';

/**
 * - `trusted`: 受験者が開ける
 * - `unregistered`: keyId が登録簿に無い
 * - `rejected`: keyId はあるが、秘密鍵が登録した公開鍵と組でない・失効している・有効期間の外
 */
export type ExamKeyTrust = 'trusted' | 'unregistered' | 'rejected';

/** keyId が登録簿にあるか。書き出す前に分かるのはここまでで、鍵が組かどうかは書き出した後に `examKeyTrust` で確かめる */
export function isRegisteredKeyId(keyId: string, registry: readonly ExamAuthorityKey[] = EXAM_AUTHORITY_KEYS): boolean {
  return findExamAuthorityKey(keyId, registry) !== undefined;
}

/** 書き出した試験の署名を、受験画面と同じ規則で確かめる */
export async function examKeyTrust(
  manifest: (CreatedExamPackage | CreatedExamPackageV2)['manifest'],
  registry: readonly ExamAuthorityKey[] = EXAM_AUTHORITY_KEYS
): Promise<ExamKeyTrust> {
  const { valid, keyStatus } =
    'kind' in manifest
      ? await verifyExamPackageFileV2WithRegistry(manifest, registry)
      : await verifyExamPackageSignature(manifest, registry);
  if (valid) return 'trusted';
  return keyStatus === 'unknown' ? 'unregistered' : 'rejected';
}
