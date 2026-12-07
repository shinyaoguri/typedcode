/**
 * typing-proof@1 の proof を verify (web) の検証経路が、verify-cli と同じ判定で検証する (#934 / #916 D2)。
 *
 * shared の凍結 proof (読むだけ。作り直さない) を「verify (web) の `runProofVerification`」と「verify-cli の `verifyProof`」に通し、
 * 総合判定・各検査・三層保証 (時刻の層の上限を含む)・束縛・仕様と言語の履歴が一致することを固定する。`services/specResult.ts` は
 * verify-cli の写しと同じ判定にそろえた別実装なので、片方だけ直すとここが赤くなる。鍵は registry に無いので、
 * 注入口 (`signedCheckpointKeyRegistry` / `examAuthorityRegistry`。UI・本番のビルドには無い) にこのテストの中だけで渡す。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { CheckpointPublicKey, ExamAuthorityKey, ExamPackageManifest } from '@typedcode/shared';
import { verifyProof } from '../../../../verify-cli/src/verify.js';
import { buildSamplePackage, makeExamAuthority } from '../../../../shared/src/__tests__/fixtures/examFixtures.js';
import {
  deriveAssuranceForResult,
  findUnsupportedProofReason,
  isOverallValid,
  runProofVerification,
  usesSpecEntry,
} from '../proofVerification.js';
import type { ProofFile } from '../../types.js';

const FROZEN_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1'
);

function loadFrozen<T>(name: string): T {
  return JSON.parse(readFileSync(join(FROZEN_DIR, name), 'utf-8')) as T;
}

type FrozenName = 'casual' | 'session' | 'exam';
const load = (name: FrozenName): ProofFile => loadFrozen<ProofFile>(`${name}.proof.json`);

const EVALUATION_TIME = loadFrozen<{ evaluationTime: string }>('expected.json').evaluationTime;
const CHECKPOINT_KEYS = [loadFrozen<CheckpointPublicKey>('checkpoint-key.json')];
const EXAM_KEYS = [loadFrozen<ExamAuthorityKey>('exam-authority-key.json')];

type Mode = 'full' | 'fast';

interface Options {
  /** false = 凍結 proof の鍵を信頼しない (registry に無い鍵と同じ) */
  keys?: boolean;
  /** legacy の `.tcexam` の manifest (新仕様の proof には束縛できない) */
  manifest?: ExamPackageManifest;
  /** `exam-package@1` のファイルを JSON.parse した値 (verify-cli の `--exam-package` に渡るものと同じ) */
  examPackageV1?: unknown;
}

/** 両方の入口が比べられる値 (CLI の `CLIVerificationResult` と Web の `VerificationResultData` から同じ軸を取り出す) */
interface Conclusion {
  valid: boolean;
  metadataValid: boolean;
  rootValid: boolean | undefined;
  chainValid: boolean;
  finalHashValid: boolean | undefined;
  contentValid: boolean | undefined;
  rootAnchored: boolean;
  sessionTokenMismatch: boolean;
  integrity: string;
  temporal: string;
  pureTyping: boolean;
  examPresent: boolean | undefined;
  examBindingValid: boolean | undefined;
  spec: string | null | undefined;
  languageHistory: unknown;
}

async function webConclusion(proof: ProofFile, mode: Mode, options: Options = {}): Promise<Conclusion> {
  const result = await runProofVerification(proof, {
    mode,
    evaluationTime: EVALUATION_TIME,
    ...(options.keys === false
      ? {}
      : { signedCheckpointKeyRegistry: CHECKPOINT_KEYS, examAuthorityRegistry: EXAM_KEYS }),
    ...(options.manifest ? { manifest: options.manifest } : {}),
    ...(options.examPackageV1 !== undefined ? { examPackageV1: options.examPackageV1 } : {}),
  });
  const assurance = deriveAssuranceForResult(result);
  return {
    valid: isOverallValid(result),
    metadataValid: result.metadataValid,
    rootValid: result.rootValid,
    chainValid: result.chainValid,
    finalHashValid: result.finalHashValid,
    contentValid: result.contentValid,
    rootAnchored: result.rootAnchored ?? false,
    sessionTokenMismatch: result.sessionTokenMismatch ?? false,
    integrity: assurance.integrity,
    temporal: assurance.temporal,
    pureTyping: assurance.provenance.pureTyping,
    examPresent: result.exam?.present,
    examBindingValid: result.exam?.binding?.valid,
    spec: result.spec ?? null,
    languageHistory: result.languageHistory ?? null,
  };
}

async function cliConclusion(proof: ProofFile, mode: Mode, options: Options = {}): Promise<Conclusion> {
  const result = await verifyProof(proof, {
    mode,
    evaluationTime: EVALUATION_TIME,
    ...(options.keys === false
      ? {}
      : { signedCheckpointKeyRegistry: CHECKPOINT_KEYS, examAuthorityKeyRegistry: EXAM_KEYS }),
    ...(options.manifest ? { examPackageManifest: options.manifest } : {}),
    ...(options.examPackageV1 !== undefined ? { examPackageJson: options.examPackageV1 } : {}),
  });
  return {
    valid: result.valid,
    metadataValid: result.metadataValid,
    rootValid: result.rootValid,
    chainValid: result.chainValid,
    finalHashValid: result.finalHashValid,
    contentValid: result.contentValid,
    rootAnchored: result.rootAnchored,
    sessionTokenMismatch: result.sessionTokenMismatch ?? false,
    integrity: result.assurance.integrity,
    temporal: result.assurance.temporal,
    pureTyping: result.assurance.provenance.pureTyping,
    examPresent: result.exam?.present,
    examBindingValid: result.exam?.binding?.valid,
    spec: result.spec,
    languageHistory: result.languageHistory,
  };
}

async function bothConclusions(
  proof: ProofFile,
  mode: Mode,
  options: Options = {}
): Promise<{ web: Conclusion; cli: Conclusion }> {
  return { web: await webConclusion(proof, mode, options), cli: await cliConclusion(proof, mode, options) };
}

describe.each<[FrozenName, Mode]>([
  ['casual', 'fast'],
  ['casual', 'full'],
  ['session', 'fast'],
  ['session', 'full'],
  ['exam', 'fast'],
  ['exam', 'full'],
])('the frozen typing-proof@1 %s proof in %s mode', (name, mode) => {
  it('gets the same conclusion from verify (web) and verify-cli', async () => {
    const { web, cli } = await bothConclusions(load(name), mode);

    expect(web).toEqual(cli);
    expect(web.valid).toBe(true);
    expect(web.spec).toBe('typing-proof@1');
    expect(web.integrity).toBe(mode === 'full' ? 'proven' : 'partial');
  });
});

describe('the language history of a frozen proof', () => {
  it('lists every language switch recorded in the chain', async () => {
    const web = await webConclusion(load('session'), 'fast');

    expect(web.languageHistory).toEqual([
      { sequence: 1, language: 'javascript' },
      { sequence: 25, language: 'typescript' },
      { sequence: 27, language: 'javascript' },
    ]);
  });
});

describe('the temporal layer of a new-spec proof', () => {
  it('stops at partial for signed checkpoints, because post-hoc is not checked (#939), exactly like verify-cli', async () => {
    const { web, cli } = await bothConclusions(load('session'), 'fast');

    expect(web.rootAnchored).toBe(true);
    expect(web.temporal).toBe('partial');
    expect(cli.temporal).toBe('partial');
  });

  it('is unanchored without any anchor', async () => {
    const web = await webConclusion(load('casual'), 'fast');

    expect(web.temporal).toBe('unanchored');
  });
});

describe('a tampered or untrusted new-spec proof is rejected by both entries', () => {
  it('rejects a changed language declaration (the chain says python)', async () => {
    const proof = load('casual');
    proof.language = 'ruby';
    const { web, cli } = await bothConclusions(proof, 'fast');

    expect(web).toEqual(cli);
    expect(web.valid).toBe(false);
  });

  it('rejects a changed content', async () => {
    const proof = load('casual');
    proof.content += 'x';
    const { web, cli } = await bothConclusions(proof, 'fast');

    expect(web).toEqual(cli);
    expect(web.valid).toBe(false);
  });

  it('rejects an event that declares the legacy PoSW iteration count', async () => {
    const proof = load('casual');
    proof.proof.events[0]!.posw!.iterations = 10_000;
    const { web, cli } = await bothConclusions(proof, 'fast');

    expect(web).toEqual(cli);
    expect(web.valid).toBe(false);
    expect(web.chainValid).toBe(false);
  });

  it('rejects signed checkpoints and a session token from a key the registry does not know', async () => {
    const { web, cli } = await bothConclusions(load('session'), 'fast', { keys: false });

    expect(web).toEqual(cli);
    expect(web.valid).toBe(false);
  });

  it('fails an unregistered specVersion as a malformed version, instead of falling back to the legacy gate', async () => {
    const proof = load('casual') as ProofFile & { specVersion: number };
    proof.specVersion = 2;
    const web = await runProofVerification(proof, { mode: 'fast', evaluationTime: EVALUATION_TIME });
    const cli = await verifyProof(proof, { mode: 'fast', evaluationTime: EVALUATION_TIME });

    expect(isOverallValid(web)).toBe(false);
    expect(cli.valid).toBe(false);
    expect(web.versionStatus).toBe('malformed');
    expect(web.versionStatus).toBe(cli.versionStatus);
    expect(web.spec).toBeUndefined();
    expect(web.languageHistory).toBeUndefined();
  });

  it('fails a problem package (.tcexam) given for a new-spec proof, as verify-cli does', async () => {
    const authority = await makeExamAuthority();
    const { manifest } = await buildSamplePackage(authority.signer);
    const { web, cli } = await bothConclusions(load('exam'), 'fast', { manifest });

    expect(web).toEqual(cli);
    expect(web.valid).toBe(false);
    expect(web.examBindingValid).toBe(false);
  });
});

describe('the exam-package@1 file given for an exam proof (#941)', () => {
  const examPackage = (): Record<string, unknown> => loadFrozen<Record<string, unknown>>('exam.package.json');

  it('binds a new-spec exam proof to its exam-package@1, with the same conclusion as verify-cli', async () => {
    const { web, cli } = await bothConclusions(load('exam'), 'fast', { examPackageV1: examPackage() });

    expect(web).toEqual(cli);
    expect(web.valid).toBe(true);
    expect(web.examBindingValid).toBe(true);
    expect(web.temporal).toBe('exam-t0');
  });

  it('rejects another package (a changed deadline breaks the signature), as verify-cli does', async () => {
    const other = { ...examPackage(), deadline: '2999-12-31T23:59:59.998Z' };
    const { web, cli } = await bothConclusions(load('exam'), 'fast', { examPackageV1: other });

    expect(web).toEqual(cli);
    expect(web.valid).toBe(false);
    expect(web.examBindingValid).toBe(false);
  });

  it('rejects an exam-package@1 file from an authority this verifier does not trust', async () => {
    const web = await runProofVerification(load('exam'), {
      mode: 'fast',
      evaluationTime: EVALUATION_TIME,
      signedCheckpointKeyRegistry: CHECKPOINT_KEYS,
      examAuthorityRegistry: [],
      examPackageV1: examPackage(),
    });

    expect(isOverallValid(web)).toBe(false);
    expect(web.exam?.binding?.valid).toBe(false);
  });

  it('fails a legacy proof given an exam-package@1 file, instead of silently ignoring the package, as verify-cli does', async () => {
    const legacy = loadFrozen<ProofFile>('../exam-v1.proof.json');
    const web = await runProofVerification(legacy, { mode: 'fast', examPackageV1: examPackage() });
    const cli = await verifyProof(legacy, { mode: 'fast', examPackageJson: examPackage() });

    expect(isOverallValid(web)).toBe(false);
    expect(cli.valid).toBe(false);
    expect(web.exam?.packageProvided).toBe(true);
    expect(web.exam?.binding?.valid).toBe(false);
    expect(cli.exam?.binding?.valid).toBe(false);
  });
});

describe('dispatch', () => {
  it('sends only new-format proofs to the spec entry, never a legacy one', () => {
    expect(usesSpecEntry(load('casual'))).toBe(true);
    expect(usesSpecEntry({ version: '1.2.0', proof: { events: [] } })).toBe(false);
    expect(usesSpecEntry({ kind: 'typing-proof', specVersion: 99 })).toBe(true);
  });

  it('does not apply the legacy shape gate to a new-format proof, but still does for a legacy one', () => {
    const newFormat = { ...load('casual'), typingProofData: undefined } as unknown as ProofFile;
    const legacy = { version: '1.2.0', proof: { events: [] } } as unknown as ProofFile;

    expect(findUnsupportedProofReason(newFormat)).toBeNull();
    expect(findUnsupportedProofReason(legacy)).toBe('errors.unsupportedFormat');
  });
});
