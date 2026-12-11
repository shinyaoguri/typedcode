/**
 * legacy 1.2.0 の凍結 proof から作る変種 (改ざん・鍵の状態・token と署名 cp の失敗・問題パッケージの組み合わせ)。
 * 「仕様別の入口の結果を、legacy の検証器を直接呼んだ結果と突き合わせる」テストが共有する
 * (`specIntegrity.test.ts` #809・`specLegacyProjection.test.ts` #995)。
 */

import {
  computeHash,
  type CheckpointPublicKey,
  type ExamAuthorityKey,
  type ProofFile,
  type SpecVerificationContext,
} from '../../index.js';
import {
  frozenCheckpointKey,
  frozenContext,
  frozenExamAuthorityKey,
  loadFrozenExamPackage,
  loadFrozenProof,
} from './frozenProofFixtures.js';

type Fixture = 'casual-anchored' | 'exam-v1' | 'exam-v2';

export function flipLastHex(hex: string): string {
  return hex.slice(0, -1) + (hex.at(-1) === '0' ? '1' : '0');
}

export function withKeys(
  context: SpecVerificationContext,
  keys: { checkpointKeys?: CheckpointPublicKey[]; examAuthorityKeys?: ExamAuthorityKey[] }
): SpecVerificationContext {
  return { ...context, trust: { ...context.trust, ...keys } };
}

/** 突き合わせる変種: proof の作り方と context */
export interface LegacyVariant {
  name: string;
  fixture: Fixture;
  edit?: (proof: ProofFile) => void | Promise<void>;
  context?: (base: SpecVerificationContext) => SpecVerificationContext;
  withPackage?: boolean;
}

const revoked = (revokedAt?: string) => ({ status: 'revoked' as const, ...(revokedAt ? { revokedAt } : {}) });
const KEY_VARIANTS: Array<{ label: string; entry: Record<string, unknown> }> = [
  { label: 'revoked after the anchors', entry: revoked('2027-01-01T00:00:00.000Z') },
  { label: 'revoked before the anchors', entry: revoked('2026-01-02T00:00:00.000Z') },
  { label: 'revoked without revokedAt', entry: revoked() },
  { label: 'expired', entry: { validUntil: '2026-01-02T00:00:00.000Z' } },
  { label: 'expired between the checkpoints', entry: { validUntil: '2026-11-04T16:01:05.000Z' } },
  { label: 'not yet valid', entry: { validFrom: '2027-01-01T00:00:00.000Z' } },
  { label: 'a malformed date', entry: { validFrom: 'not a date' } },
];

export const LEGACY_VARIANTS: readonly LegacyVariant[] = [
  ...(['casual-anchored', 'exam-v1', 'exam-v2'] as const).map((fixture) => ({
    name: `${fixture} as frozen`,
    fixture,
    withPackage: true,
  })),
  { name: 'exam-v1 without its package', fixture: 'exam-v1' },
  { name: 'exam-v2 without its package', fixture: 'exam-v2' },
  {
    name: 'exam-v1 with the package of exam-v2',
    fixture: 'exam-v1',
    context: (c) => ({ ...c, examPackage: loadFrozenExamPackage('exam-v2') }),
  },
  { name: 'exam-v1 with an unreadable package', fixture: 'exam-v1', context: (c) => ({ ...c, examPackage: {} }) },
  {
    name: 'exam-v2 with an empty authority registry',
    fixture: 'exam-v2',
    withPackage: true,
    context: (c) => withKeys(c, { examAuthorityKeys: [] }),
  },
  {
    name: 'exam-v2 with an empty checkpoint registry',
    fixture: 'exam-v2',
    withPackage: true,
    context: (c) => withKeys(c, { checkpointKeys: [] }),
  },
  {
    name: 'exam-v1 with a foreign session token',
    fixture: 'exam-v1',
    withPackage: true,
    edit: (p) => {
      p.sessionStartToken = loadFrozenProof('casual-anchored').sessionStartToken;
    },
  },
  {
    name: 'exam-v2 with a foreign session token',
    fixture: 'exam-v2',
    withPackage: true,
    edit: (p) => {
      p.sessionStartToken = loadFrozenProof('casual-anchored').sessionStartToken;
    },
  },
  {
    name: 'casual with an empty checkpoint registry',
    fixture: 'casual-anchored',
    context: (c) => withKeys(c, { checkpointKeys: [] }),
  },
  ...KEY_VARIANTS.map(({ label, entry }) => ({
    name: `casual with the checkpoint key ${label}`,
    fixture: 'casual-anchored' as const,
    context: (c: SpecVerificationContext) =>
      withKeys(c, { checkpointKeys: [{ ...frozenCheckpointKey(), ...entry } as CheckpointPublicKey] }),
  })),
  ...KEY_VARIANTS.map(({ label, entry }) => ({
    name: `exam-v1 with the authority key ${label}`,
    fixture: 'exam-v1' as const,
    withPackage: true,
    context: (c: SpecVerificationContext) =>
      withKeys(c, { examAuthorityKeys: [{ ...frozenExamAuthorityKey(), ...entry } as ExamAuthorityKey] }),
  })),
  {
    name: 'casual with an altered checkpoint signature',
    fixture: 'casual-anchored',
    edit: (p) => {
      const envelope = p.checkpoints![0]!.signature!;
      envelope.signature = flipLastHex(envelope.signature);
    },
  },
  {
    name: 'casual with an altered token payload',
    fixture: 'casual-anchored',
    edit: (p) => {
      p.sessionStartToken!.payload.turnstileVerified = !p.sessionStartToken!.payload.turnstileVerified;
    },
  },
  {
    name: 'casual with checkpoints of another session',
    fixture: 'casual-anchored',
    edit: (p) => {
      for (const cp of p.checkpoints ?? []) if (cp.signature) cp.signature.payload.sessionId = 'another-session';
    },
  },
  {
    name: 'casual without its token',
    fixture: 'casual-anchored',
    edit: (p) => {
      delete p.sessionStartToken;
    },
  },
  {
    name: 'casual without checkpoints',
    fixture: 'casual-anchored',
    edit: (p) => {
      delete p.checkpoints;
    },
  },
  {
    name: 'casual with a PoSW value altered',
    fixture: 'casual-anchored',
    edit: (p) => {
      const e = p.proof.events[5]!;
      e.posw.intermediateHash = flipLastHex(e.posw.intermediateHash);
    },
  },
  {
    name: 'casual with a sequence break',
    fixture: 'casual-anchored',
    edit: (p) => {
      p.proof.events[3]!.sequence = 99;
    },
  },
  {
    name: 'casual with an altered typingProofHash',
    fixture: 'casual-anchored',
    edit: (p) => {
      p.typingProofHash = flipLastHex(p.typingProofHash);
    },
  },
  {
    name: 'casual with a recounted metadata mismatch',
    fixture: 'casual-anchored',
    edit: async (p) => {
      p.typingProofData.metadata.pasteEvents += 1;
      p.typingProofHash = await computeHash(JSON.stringify(p.typingProofData));
    },
  },
  {
    name: 'casual with an altered fingerprint hash',
    fixture: 'casual-anchored',
    edit: (p) => {
      p.fingerprint.hash = flipLastHex(p.fingerprint.hash);
    },
  },
  {
    name: 'casual with an altered content',
    fixture: 'casual-anchored',
    edit: (p) => {
      p.content += ' ';
    },
  },
  {
    name: 'casual with an altered final hash field',
    fixture: 'casual-anchored',
    edit: (p) => {
      p.proof.finalHash = flipLastHex(p.proof.finalHash!);
    },
  },
  {
    name: 'casual with an altered unsigned checkpoint value',
    fixture: 'casual-anchored',
    edit: (p) => {
      p.checkpoints![0]!.timestamp += 1;
    },
  },
  {
    name: 'exam-v2 with an altered event',
    fixture: 'exam-v2',
    withPackage: true,
    edit: (p) => {
      p.proof.events[4]!.timestamp += 1;
    },
  },
];

/** 変種の proof と context を作る (呼ぶたびに新しい object) */
export async function buildLegacyVariant(
  variant: LegacyVariant,
  mode: 'fast' | 'full'
): Promise<{ proof: ProofFile; context: SpecVerificationContext }> {
  const proof = loadFrozenProof(variant.fixture);
  await variant.edit?.(proof);
  const base = frozenContext({
    mode,
    ...(variant.withPackage && variant.fixture !== 'casual-anchored'
      ? { examPackage: loadFrozenExamPackage(variant.fixture) }
      : {}),
  });
  return { proof, context: variant.context ? variant.context(base) : base };
}
