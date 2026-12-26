/**
 * shared の typing-proof@2 の凍結 proof (`packages/shared/src/__tests__/fixtures/frozen-proofs/` の `typing-proof-2/` と、試験は
 * `exam-package-2/`) を読むテスト用ヘルパ (#933 / #1141)。fixture は作り直さない (その README.md)。読むだけで、書き換えるテストは読み直した値を変える。
 *
 * 鍵 (署名 cp と token の checkpoint 鍵、出題者鍵) は registry に無い。`verifyProof` の `signedCheckpointKeyRegistry` と
 * `examAuthorityKeyRegistry` にこの鍵を渡すのはテストの中だけで、CLI のフラグには無い (本番の CLI で任意の鍵を信頼させる口は無い)。
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CheckpointPublicKey, ExamAuthorityKey, ProofFile } from '@typedcode/shared';
import { PACKAGE_ROOT } from './runCli.js';

const FROZEN_DIR = resolve(PACKAGE_ROOT, '../shared/src/__tests__/fixtures/frozen-proofs');

/** `frozen-proofs/` の中のファイル。`exam.*` は試験の fixture、ほかの名前だけの指定は typing-proof@2 の fixture を指す */
export function frozenPath(name: string): string {
  if (name.includes('/')) return join(FROZEN_DIR, name);
  return join(FROZEN_DIR, name.startsWith('exam') ? 'exam-package-2' : 'typing-proof-2', name);
}

export function loadFrozen<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(frozenPath(name), 'utf-8')) as T;
}

/** 凍結 proof の評価時刻 (`expected.json`)。typing-proof@2 の判定には使われない */
export const FROZEN_EVALUATION_TIME = loadFrozen<{ evaluationTime: string }>('expected.json').evaluationTime;

/** テスト鍵を注入する `verifyProof` の options (`mode` と問題パッケージは呼び出し側が足す) */
export function frozenKeyOptions(): {
  signedCheckpointKeyRegistry: CheckpointPublicKey[];
  examAuthorityKeyRegistry: ExamAuthorityKey[];
  evaluationTime: string;
} {
  return {
    signedCheckpointKeyRegistry: [
      loadFrozen<CheckpointPublicKey>('checkpoint-key.json'),
      loadFrozen<CheckpointPublicKey>('exam-package-2/checkpoint-key.json'),
    ],
    examAuthorityKeyRegistry: [loadFrozen<ExamAuthorityKey>('exam-authority-key.json')],
    evaluationTime: FROZEN_EVALUATION_TIME,
  };
}

export type FrozenProofName = 'casual' | 'session' | 'exam';

export function loadFrozenProof(name: FrozenProofName): ProofFile {
  return loadFrozen<ProofFile>(`${name}.proof.json`);
}

/** 読み書きをやめた typing-proof@1 の組の凍結ファイル (#1403。対応していない版として断ることを確かめる) */
export function retiredPath(name: string): string {
  return join(FROZEN_DIR, 'typing-proof-1', name);
}
