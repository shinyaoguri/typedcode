/**
 * verifier のテストが使う凍結 proof と信頼の入力 (#811 段階 E)。
 *
 * fixture は shared の凍結 proof (`packages/shared/src/__tests__/fixtures/frozen-proofs/`) を読むだけで作り直さない
 * (各 README)。呼ぶたびに新しく parse するので、テストが返り値を書き換えても他のテストに漏れない。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  type CheckpointPublicKey,
  type ExamAuthorityKey,
} from '@typedcode/shared';
import type { TrustSnapshot, VerifyOptions } from '../types.js';

const FROZEN_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../shared/src/__tests__/fixtures/frozen-proofs'
);

function load<T>(path: string): T {
  return JSON.parse(readFileSync(join(FROZEN_DIR, path), 'utf-8')) as T;
}

/** legacy 1.2.0 の凍結 proof */
export type LegacyFixture = 'casual-anchored' | 'exam-v1' | 'exam-v2';
/** typing-proof@2 の凍結 proof (試験の proof だけ、exam-package@2 の凍結 fixture にある) */
export type V2Fixture = 'casual' | 'session' | 'exam';

/** proof を JSON.parse した値 (テストが書き換えてよい) */
export type ProofJson = Record<string, unknown> & { proof: { events: Array<Record<string, unknown>> } };

export function loadLegacyProof(name: LegacyFixture): ProofJson {
  return load<ProofJson>(`${name}.proof.json`);
}

export function loadV2Proof(name: V2Fixture): ProofJson {
  return load<ProofJson>(`${name === 'exam' ? 'exam-package-2' : 'typing-proof-2'}/${name}.proof.json`);
}

/** 読み書きをやめた typing-proof@1 の凍結 proof (#1403。対応していない版として断ることを確かめる) */
export function loadRetiredProof(name: 'casual' | 'session' | 'exam'): ProofJson {
  return load<ProofJson>(`typing-proof-1/${name}.proof.json`);
}

/** legacy の exam の proof に対応する `.tcexam` */
export function loadLegacyExamPackage(name: 'exam-v1' | 'exam-v2'): unknown {
  return load<unknown>(`${name}.tcexam.json`);
}

/** typing-proof@2 の exam の proof に対応する exam-package@2 */
export function loadV2ExamPackage(): unknown {
  return load<unknown>('exam-package-2/exam.package.json');
}

/** 凍結 proof の評価時刻 (どの仕様の判定にも使われない) */
export const EVALUATION_TIME = '2026-12-31T00:00:00.000Z';

/** 凍結 proof の鍵 (legacy と typing-proof@2 の両方) だけを信頼する入力 */
export function frozenTrust(): TrustSnapshot {
  return {
    label: 'frozen-fixtures',
    checkpointKeys: [
      // legacy の鍵の JSON は環境 (#321) より前に作ったので、読むときに足す (shared の frozenProofFixtures.ts と同じ)
      { ...load<Omit<CheckpointPublicKey, 'environment'>>('checkpoint-key.json'), environment: 'production' },
      load<CheckpointPublicKey>('typing-proof-2/checkpoint-key.json'),
      load<CheckpointPublicKey>('exam-package-2/checkpoint-key.json'),
    ],
    checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
    examAuthorityKeys: [
      load<ExamAuthorityKey>('exam-authority-key.json'),
      load<ExamAuthorityKey>('exam-package-2/exam-authority-key.json'),
    ],
  };
}

/** 凍結 proof の鍵を信頼し、評価時刻を固定した options (`overrides` で差し替える) */
export function frozenOptions(overrides: Partial<VerifyOptions> = {}): VerifyOptions {
  return { trust: frozenTrust(), evaluationTime: EVALUATION_TIME, ...overrides };
}

/** full モードは PoSW を再計算する (legacy は 10,000 回 × イベント数)。カバレッジ計測下でも収まる余裕をとる */
export const FULL_VERIFY_TIMEOUT_MS = 120_000;
