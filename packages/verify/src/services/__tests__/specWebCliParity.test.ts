/**
 * typing-proof@2 の proof を verify (web) の検証経路が、verify-cli と同じ判定で検証する (#934 / #1141)。読み書きをやめた
 * typing-proof@1 の proof を、どちらも「対応していない版」とする (#1403)。
 *
 * shared の凍結 proof (読むだけ。作り直さない) を「verify (web) の `runProofVerification`」と「verify-cli の `verifyProof`」に通し、
 * 総合判定・各検査・三層保証 (時刻の層と post-hoc の照合を含む。#939)・束縛・仕様と言語の履歴が一致することを固定する。exam 以外の写しは
 * shared の `projectSpecResult` 1 か所にある (#942)。ここが見張るのは、各アプリに残る exam の写し・shared への配線・
 * 三層保証の導出 (`temporalCapped` を含む) が Web と CLI でずれないこと。鍵は registry に無いので、
 * 注入口 (`signedCheckpointKeyRegistry` / `examAuthorityRegistry`。UI・本番のビルドには無い) にこのテストの中だけで渡す。
 *
 * CLI の経路を通すケースは、同じ入力を `@typedcode/verifier` の公開入口 `verifyProof` にも通し、`decision` が
 * `accepted` かどうかが CLI の `valid` と一致することも確かめる (#1123 受け入れ条件 3。`expectSdkAgreesWithCli`)。
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  NO_PROCTOR_CODE_START_TOKEN,
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  verifyProofBySpec,
  type CheckpointPublicKey,
  type CheckpointReceiptSummary,
  type CoverageIntervalSummary,
  type ExamAuthorityKey,
  type ExamPackageManifest,
  type PoswCheckStatus,
  type PoswCheckSummary,
  type RecordedOperations,
  type SebEvidence,
  type SpecVerificationResult,
  type TypingProofV2Detail,
} from '@typedcode/shared';
import {
  officialTrustSnapshot,
  verifyProof as verifyWithSdk,
  type AcceptancePolicy,
  type AcceptanceViolationCode,
  type ProofReason,
  type ProofResult,
} from '@typedcode/verifier';
import { projectSpecResult as projectCliSpecResult } from '../../../../verify-cli/src/specResult.js';
import { verifyProof } from '../../../../verify-cli/src/verify.js';
import { projectSpecResult as projectWebSpecResult } from '../specResult.js';
import { buildSamplePackage, makeExamAuthority } from '../../../../shared/src/__tests__/fixtures/examFixtures.js';
import { createTestKeys } from '../../../../shared/src/__tests__/fixtures/recordedProofFixtures.js';
import { V2Recorder, examFixtureV2 } from '../../../../shared/src/__tests__/fixtures/typingProofV2Fixtures.js';
import {
  buildPostHocV2Fixture,
  type PostHocV2Fixture,
} from '../../../../verify-cli/src/__tests__/helpers/postHocV2.js';
import { deriveAssuranceForResult, isOverallValid, runProofVerification } from '../proofVerification.js';
import { t } from '../../i18n/index.js';
import type { ProofFile } from '../../types.js';
import { TrustCalculator } from '../TrustCalculator.js';

const FROZEN_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../shared/src/__tests__/fixtures/frozen-proofs'
);

function loadFrozen<T>(name: string): T {
  return JSON.parse(readFileSync(join(FROZEN_DIR, name), 'utf-8')) as T;
}

type FrozenName = 'casual' | 'session' | 'exam';
/** typing-proof@2 の凍結 proof (試験の proof だけ、exam-package@2 の凍結 fixture にある) */
const load = (name: FrozenName): ProofFile =>
  loadFrozen<ProofFile>(`${name === 'exam' ? 'exam-package-2' : 'typing-proof-2'}/${name}.proof.json`);

const EVALUATION_TIME = loadFrozen<{ evaluationTime: string }>('typing-proof-2/expected.json').evaluationTime;
const CHECKPOINT_KEYS = ['typing-proof-2', 'exam-package-2'].map((dir) =>
  loadFrozen<CheckpointPublicKey>(`${dir}/checkpoint-key.json`)
);
const EXAM_KEYS = [loadFrozen<ExamAuthorityKey>('exam-package-2/exam-authority-key.json')];

/** 鍵を信頼させなくても通る legacy 1.2.0 の proof */
const VALID_LEGACY = loadFrozen<ProofFile>('../../../../../verify-cli/src/__tests__/fixtures/proofs/valid.json');

type Mode = 'full' | 'fast';

interface Options {
  /** false = 凍結 proof の鍵を信頼しない (registry に無い鍵と同じ) */
  keys?: boolean;
  /** 署名 cp と token の鍵を凍結 proof の鍵の代わりに使う (post-hoc の fixture のテスト鍵) */
  checkpointKeys?: CheckpointPublicKey[];
  /** 問題パッケージの鍵を凍結 proof の鍵の代わりに使う */
  examKeys?: ExamAuthorityKey[];
  /** legacy の `.tcexam` の manifest (新仕様の proof には束縛できない) */
  manifest?: ExamPackageManifest;
  /** `exam-package@2` のファイルを JSON.parse した値 (verify-cli の `--exam-package` に渡るものと同じ) */
  sealedExamPackage?: unknown;
  /** staging の鍵を時刻証拠に数えるか (#987)。web は staging ビルドの値、CLI は `--allow-staging-keys` */
  trustStagingKeys?: boolean;
  /** beta の鍵を時刻証拠に数えるか (#845)。web は beta ビルドの値、CLI は `--allow-beta-keys` */
  trustBetaKeys?: boolean;
  /**
   * 受理方針 (CLI の `--require-*` と SDK の `policy`)。Web の経路には受理方針を渡す口が無いので、`webConclusion` は読まない
   * (使うケースは `cliConclusion` だけを呼ぶ)。`acceptedSpecs` は CLI に無いので除く
   */
  policy?: Omit<AcceptancePolicy, 'acceptedSpecs'>;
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
  /** post-hoc (#320) の照合の結論 (#939)。照合が無ければ undefined */
  postHocSuspected: boolean | undefined;
  /** 信頼しない環境の鍵だったために数えなかった token と署名 cp の鍵 (#987) */
  untrustedKeys: unknown;
  pureTyping: boolean;
  examPresent: boolean | undefined;
  examBindingValid: boolean | undefined;
  /** 監督コードなしの試験か (#1624) */
  examWithoutProctorCode: boolean | undefined;
  spec: string | null | undefined;
  languageHistory: unknown;
  /** typing-proof@2 で増えた記録の要約 (#1145)。検査を実施していなければ undefined */
  recordedOperations: RecordedOperations | undefined;
  /** 署名 cp を受け取った記録から読める時刻の範囲 (#1147)。検査を実施していなければ undefined */
  checkpointReceipts: CheckpointReceiptSummary | undefined;
  /** 署名 cp で区切った区間ごとの分析の材料 (#1019)。検査を実施していなければ undefined */
  coverageIntervals: CoverageIntervalSummary | undefined;
  /** PoSW の検査の区分と、仕様が定める反復数 (#1185)。検査を実施していなければ undefined */
  poswCheck: PoswCheckSummary | undefined;
}

async function webConclusion(proof: ProofFile, mode: Mode, options: Options = {}): Promise<Conclusion> {
  const result = await runProofVerification(proof, {
    mode,
    evaluationTime: EVALUATION_TIME,
    ...(options.keys === false
      ? {}
      : {
          signedCheckpointKeyRegistry: options.checkpointKeys ?? CHECKPOINT_KEYS,
          examAuthorityRegistry: options.examKeys ?? EXAM_KEYS,
        }),
    ...(options.manifest ? { manifest: options.manifest } : {}),
    ...(options.trustStagingKeys !== undefined ? { trustStagingKeys: options.trustStagingKeys } : {}),
    ...(options.trustBetaKeys !== undefined ? { trustBetaKeys: options.trustBetaKeys } : {}),
    ...(options.sealedExamPackage !== undefined ? { sealedExamPackage: options.sealedExamPackage } : {}),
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
    postHocSuspected: result.signedCheckpointTemporal?.postHocSuspected,
    untrustedKeys: [result.rootAnchorUntrustedKey, result.signedCheckpointUntrustedKeys],
    pureTyping: assurance.provenance.pureTyping,
    examPresent: result.exam?.present,
    examBindingValid: result.exam?.binding?.valid,
    examWithoutProctorCode: result.exam?.present ? result.exam.withoutProctorCode : undefined,
    spec: result.spec ?? null,
    languageHistory: result.languageHistory ?? null,
    recordedOperations: result.recordedOperations,
    checkpointReceipts: result.checkpointReceipts,
    coverageIntervals: result.coverageIntervals,
    poswCheck: result.poswCheck,
  };
}

/**
 * SDK (`@typedcode/verifier` の公開入口) の経路: 同じ入力・信頼・受理方針・評価時刻・問題パッケージで `verifyProof` を呼び、
 * `decision === 'accepted'` が CLI の `valid` と一致することを確かめる (#1123 受け入れ条件 3)。信頼は CLI と同じく公式の
 * registry に、テスト鍵の注入口と同じ一覧を差し込む (`keys: false` なら公式の registry のまま)。理由を確かめるケースのために結果を返す。
 */
async function expectSdkAgreesWithCli(
  proof: ProofFile,
  mode: Mode,
  cliValid: boolean,
  options: Options & { examPackage?: unknown } = {}
): Promise<ProofResult> {
  const official = officialTrustSnapshot({
    allowStagingKeys: options.trustStagingKeys === true,
    allowBetaKeys: options.trustBetaKeys === true,
  });
  const result = await verifyWithSdk(proof, {
    trust:
      options.keys === false
        ? official
        : {
            ...official,
            checkpointKeys: options.checkpointKeys ?? CHECKPOINT_KEYS,
            examAuthorityKeys: options.examKeys ?? EXAM_KEYS,
          },
    evaluationTime: EVALUATION_TIME,
    mode,
    examPackage: options.sealedExamPackage ?? options.manifest ?? options.examPackage,
    policy: options.policy,
  });

  expect(result.decision === 'accepted', JSON.stringify(result.reasons)).toBe(cliValid);
  return result;
}

async function cliConclusion(proof: ProofFile, mode: Mode, options: Options = {}): Promise<Conclusion> {
  const result = await verifyProof(proof, {
    mode,
    evaluationTime: EVALUATION_TIME,
    ...(options.keys === false
      ? {}
      : {
          signedCheckpointKeyRegistry: options.checkpointKeys ?? CHECKPOINT_KEYS,
          examAuthorityKeyRegistry: options.examKeys ?? EXAM_KEYS,
        }),
    ...(options.manifest ? { examPackage: options.manifest } : {}),
    allowStagingKeys: options.trustStagingKeys,
    allowBetaKeys: options.trustBetaKeys,
    ...(options.sealedExamPackage !== undefined ? { examPackage: options.sealedExamPackage } : {}),
    requireRootAnchor: options.policy?.requireRootAnchor,
    requireAnchorDensity: options.policy?.requireAnchorDensity,
    requireSignedCheckpoints: options.policy?.requireSignedCheckpoints,
    requireTerminalAnchor: options.policy?.requireTerminalAnchor,
  });
  await expectSdkAgreesWithCli(proof, mode, result.valid, options);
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
    postHocSuspected: result.signedCheckpoints?.temporal?.postHocSuspected,
    untrustedKeys: [result.rootAnchorUntrustedKey, result.signedCheckpoints?.untrustedKeys],
    pureTyping: result.assurance.provenance.pureTyping,
    examPresent: result.exam?.present,
    examBindingValid: result.exam?.binding?.valid,
    examWithoutProctorCode: result.exam?.present ? result.exam.withoutProctorCode : undefined,
    spec: result.spec,
    languageHistory: result.languageHistory,
    recordedOperations: result.recordedOperations,
    checkpointReceipts: result.checkpointReceipts,
    coverageIntervals: result.coverageIntervals,
    poswCheck: result.poswCheck,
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
])('the frozen typing-proof@2 %s proof in %s mode', (name, mode) => {
  it('gets the same conclusion from verify (web) and verify-cli', async () => {
    const { web, cli } = await bothConclusions(load(name), mode);

    expect(web).toEqual(cli);
    expect(web.valid).toBe(true);
    expect(web.spec).toBe('typing-proof@2');
    // PoSW の無い版なので、どちらのモードでも同じところまで確かめる
    expect(web.integrity).toBe('proven');
  });
});

describe('the PoSW check of a legacy proof (#1185)', () => {
  const legacy = (): ProofFile => loadFrozen<ProofFile>('casual-anchored.proof.json');
  const withFirstPosw = (overrides: Partial<{ iterations: number; intermediateHash: string }>): ProofFile => {
    const proof = legacy();
    Object.assign(proof.proof.events[0]!.posw as object, overrides);
    return proof;
  };

  // full は web と CLI がそれぞれ PoSW を再計算する (10,000 回 × イベント数)。並列実行の負荷が重なると既定の 5 秒を超えうる (#977)
  it.each<[string, Mode, PoswCheckStatus, () => ProofFile]>([
    ['an untouched proof', 'full', 'pass', legacy],
    ['an untouched proof', 'fast', 'skipped', legacy],
    ['a declared count other than the spec value', 'full', 'not-reached', () => withFirstPosw({ iterations: 999 })],
    ['a declared count other than the spec value', 'fast', 'skipped', () => withFirstPosw({ iterations: 999 })],
    ['a PoSW that does not match', 'full', 'fail', () => withFirstPosw({ intermediateHash: '0'.repeat(64) })],
  ])(
    'is reported alike by verify (web) and verify-cli for %s in %s mode: %s',
    async (_label, mode, status, proof) => {
      const { web, cli } = await bothConclusions(proof(), mode);

      expect(web.poswCheck).toEqual(cli.poswCheck);
      expect(web.poswCheck).toEqual({ status, specIterations: 10_000 });
    },
    60_000
  );
});

describe('the language history of a frozen proof', () => {
  it('lists the language recorded in the chain', async () => {
    const web = await webConclusion(load('session'), 'fast');

    expect(web.languageHistory).toEqual([{ sequence: 3, language: 'c' }]);
  });
});

describe('the temporal layer of a new-spec proof', () => {
  let postHoc: PostHocV2Fixture;

  beforeAll(async () => {
    postHoc = await buildPostHocV2Fixture();
  });

  it('is anchored for the honest session proof, because the post-hoc check finds nothing (#939), exactly like verify-cli', async () => {
    const { web, cli } = await bothConclusions(load('session'), 'fast');

    expect(web).toEqual(cli);
    expect({ postHoc: web.postHocSuspected, temporal: web.temporal }).toEqual({ postHoc: false, temporal: 'anchored' });
  });

  it('is anchored for a long session signed while it was recorded, exactly like verify-cli', async () => {
    const { web, cli } = await bothConclusions(postHoc.whileRecording, 'fast', { checkpointKeys: [postHoc.key] });

    expect(web).toEqual(cli);
    expect({ postHoc: web.postHocSuspected, temporal: web.temporal }).toEqual({ postHoc: false, temporal: 'anchored' });
  });

  it('stops at partial when the same checkpoints were signed after the session, exactly like verify-cli', async () => {
    const { web, cli } = await bothConclusions(postHoc.afterTheFact, 'fast', { checkpointKeys: [postHoc.key] });

    expect(web).toEqual(cli);
    expect({ valid: web.valid, postHoc: web.postHocSuspected, temporal: web.temporal }).toEqual({
      valid: true,
      postHoc: true,
      temporal: 'partial',
    });
  });

  it('keeps the same safety net: passing signed checkpoints without a post-hoc comparison are not anchored', async () => {
    const proof = load('session');
    const spec = await verifyProofBySpec(proof, {
      mode: 'fast',
      trust: {
        checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
        checkpointKeys: CHECKPOINT_KEYS,
        examAuthorityKeys: EXAM_KEYS,
      },
      evaluationTime: EVALUATION_TIME,
    });
    const detail = spec.detail as TypingProofV2Detail;
    const withoutTemporal: SpecVerificationResult = {
      ...spec,
      detail: { ...detail, signedCheckpoints: { ...detail.signedCheckpoints!, temporal: null } },
    };
    const input = { proof, events: proof.proof.events, spec: withoutTemporal, examPackage: undefined };

    expect({
      web: projectWebSpecResult(input).postHocUnchecked,
      cli: projectCliSpecResult(input).postHocUnchecked,
    }).toEqual({ web: true, cli: true });
  });

  it('is unanchored without any anchor', async () => {
    const web = await webConclusion(load('casual'), 'fast');

    expect(web.temporal).toBe('unanchored');
  });
});

// 凍結した session は SEB の証拠を持ち、その鍵の環境が違えば検査の失敗になる。鍵の環境だけを変えて見るのは SEB の無い proof
describe('a new-spec proof signed by a staging key (#987)', () => {
  let signed: PostHocV2Fixture;
  beforeAll(async () => {
    signed = await buildPostHocV2Fixture();
  });
  const proofOf = (): ProofFile => structuredClone(signed.whileRecording) as ProofFile;
  const stagingKeys = (): CheckpointPublicKey[] => [{ ...signed.key, environment: 'staging' }];
  const untrusted = () => ({ keyId: signed.key.keyId, environment: 'staging' });
  const inProduction = () =>
    runProofVerification(proofOf(), {
      mode: 'fast',
      evaluationTime: EVALUATION_TIME,
      signedCheckpointKeyRegistry: stagingKeys(),
    });

  it('stays valid without a time anchor in the production build, exactly like the default verify-cli', async () => {
    const { web, cli } = await bothConclusions(proofOf(), 'fast', {
      checkpointKeys: stagingKeys(),
      trustStagingKeys: false,
    });

    expect(web).toEqual(cli);
    expect({ valid: web.valid, temporal: web.temporal, untrustedKeys: web.untrustedKeys }).toEqual({
      valid: true,
      temporal: 'unanchored',
      untrustedKeys: [untrusted(), [untrusted()]],
    });
  });

  it('is anchored in the staging build, exactly like verify-cli --allow-staging-keys', async () => {
    const { web, cli } = await bothConclusions(proofOf(), 'fast', {
      checkpointKeys: stagingKeys(),
      trustStagingKeys: true,
    });

    expect(web).toEqual(cli);
    expect({ valid: web.valid, temporal: web.temporal }).toEqual({ valid: true, temporal: 'anchored' });
  });

  it('is rejected when a checkpoint signature was altered, in both builds and exactly like verify-cli', async () => {
    for (const trustStagingKeys of [false, true]) {
      const proof = proofOf();
      const envelope = proof.checkpoints!.filter((cp) => cp.signature).at(-1)!.signature!;
      envelope.signature = (envelope.signature.startsWith('a') ? 'b' : 'a') + envelope.signature.slice(1);
      const { web, cli } = await bothConclusions(proof, 'fast', { checkpointKeys: stagingKeys(), trustStagingKeys });

      expect(web).toEqual(cli);
      expect(web.valid).toBe(false);
    }
  });

  it('raises the same anchoring notes as a legacy proof signed by a staging key', async () => {
    const result = await inProduction();
    const anchoring = TrustCalculator.calculate(result, undefined).issues.filter((i) => i.component === 'anchoring');

    expect(anchoring.map((i) => [i.severity, i.message])).toEqual([
      ['note', t('trust.issueAnchoringUntrustedKeyEnvironment', untrusted())],
      ['note', t('trust.issueRootUntrustedKeyEnvironment', untrusted())],
    ]);
  });

  it('reports every signed checkpoint as having passed the checks, since none of them failed', async () => {
    const report = (await inProduction()).signedCheckpointReport!;

    expect(report.signedCount).toBeGreaterThan(0);
    expect(report.validCount).toBe(report.signedCount);
  });
});

describe('a new-spec proof signed by a beta key (#845)', () => {
  let signed: PostHocV2Fixture;
  beforeAll(async () => {
    signed = await buildPostHocV2Fixture();
  });
  const betaKeys = (): CheckpointPublicKey[] => [{ ...signed.key, environment: 'beta' }];
  const untrusted = () => ({ keyId: signed.key.keyId, environment: 'beta' });

  it.each([
    { build: 'the production build and the default verify-cli', trust: {} },
    { build: 'the staging build and --allow-staging-keys', trust: { trustStagingKeys: true } },
  ])('stays valid without a time anchor in $build', async ({ trust }) => {
    const { web, cli } = await bothConclusions(signed.whileRecording as ProofFile, 'fast', {
      checkpointKeys: betaKeys(),
      ...trust,
    });

    expect(web).toEqual(cli);
    expect({ valid: web.valid, temporal: web.temporal, untrustedKeys: web.untrustedKeys }).toEqual({
      valid: true,
      temporal: 'unanchored',
      untrustedKeys: [untrusted(), [untrusted()]],
    });
  });

  it('is anchored in the beta build, exactly like verify-cli --allow-beta-keys', async () => {
    const { web, cli } = await bothConclusions(signed.whileRecording as ProofFile, 'fast', {
      checkpointKeys: betaKeys(),
      trustBetaKeys: true,
    });

    expect(web).toEqual(cli);
    expect({ valid: web.valid, temporal: web.temporal }).toEqual({ valid: true, temporal: 'anchored' });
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

  it('rejects an event that carries a PoSW, which the spec does not have', async () => {
    const proof = load('casual');
    Object.assign(proof.proof.events[0]!, {
      posw: { iterations: 10_000, nonce: '0', intermediateHash: 'a'.repeat(64) },
    });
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

  it('fails an unregistered specVersion as unsupported, instead of falling back to the legacy rules', async () => {
    const proof = load('casual') as ProofFile & { specVersion: number };
    proof.specVersion = 3;
    const web = await runProofVerification(proof, { mode: 'fast', evaluationTime: EVALUATION_TIME });
    const cli = await verifyProof(proof, { mode: 'fast', evaluationTime: EVALUATION_TIME });

    expect(isOverallValid(web)).toBe(false);
    expect(cli.valid).toBe(false);
    await expectSdkAgreesWithCli(proof, 'fast', cli.valid, { keys: false });
    expect(web.support).toMatchObject({ status: 'unsupported', code: 'kind-not-registered' });
    expect(web.support).toEqual(cli.support);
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

/**
 * 受理方針 (#296 / ADR-0043) を立てた typing-proof@2 の proof で、SDK の `decision` が CLI の `valid` と一致する
 * (#1123 受け入れ条件 3)。CLI の `valid` は shared の `projectSpecResult` の `policyClean` から、SDK の `decision` は
 * `acceptance.violations` から決まるので、どちらかの写し方がずれたらここが赤になる (Web には受理方針を渡す口が無いので
 * CLI と SDK だけを比べる)。理由の一覧まで確かめるのは、別の理由 (検査の失敗) で落ちたのを方針の違反と取り違えないため。
 */
describe('the acceptance policy on a typing-proof@2 proof (#1123)', () => {
  type Policy = NonNullable<Options['policy']>;

  async function underPolicy(name: FrozenName, policy: Policy): Promise<{ valid: boolean; reasons: ProofReason[] }> {
    const { valid } = await cliConclusion(load(name), 'fast', { policy });
    const { reasons } = await expectSdkAgreesWithCli(load(name), 'fast', valid, { policy });
    return { valid, reasons };
  }

  it.each<[AcceptanceViolationCode, Policy]>([
    ['root-anchor-missing', { requireRootAnchor: true }],
    ['signed-checkpoints-missing', { requireSignedCheckpoints: true }],
    ['terminal-anchor-missing', { requireTerminalAnchor: true }],
  ])(
    'rejects the casual proof (no session token, no signed checkpoint) for %s alone, as verify-cli does',
    async (code, policy) => {
      expect(await underPolicy('casual', policy)).toEqual({ valid: false, reasons: [{ source: 'acceptance', code }] });
    }
  );

  it('accepts the session proof, whose token and signed checkpoints meet every requirement, as verify-cli does', async () => {
    const policy: Policy = {
      requireRootAnchor: true,
      requireAnchorDensity: true,
      requireSignedCheckpoints: true,
      requireTerminalAnchor: true,
    };

    expect(await underPolicy('session', policy)).toEqual({ valid: true, reasons: [] });
  });
});

describe('the exam-package@2 file given for an exam proof (#941)', () => {
  const examPackage = (): Record<string, unknown> =>
    loadFrozen<Record<string, unknown>>('exam-package-2/exam.package.json');

  it('binds a new-spec exam proof to its exam-package@2, with the same conclusion as verify-cli', async () => {
    const { web, cli } = await bothConclusions(load('exam'), 'fast', { sealedExamPackage: examPackage() });

    expect(web).toEqual(cli);
    expect(web.valid).toBe(true);
    expect(web.examBindingValid).toBe(true);
    expect(web.temporal).toBe('exam-t0');
  });

  it('rejects another package (a changed deadline breaks the signature), as verify-cli does', async () => {
    const other = { ...examPackage(), deadline: '2999-12-31T23:59:59.998Z' };
    const { web, cli } = await bothConclusions(load('exam'), 'fast', { sealedExamPackage: other });

    expect(web).toEqual(cli);
    expect(web.valid).toBe(false);
    expect(web.examBindingValid).toBe(false);
  });

  it('rejects an exam-package@2 file from an authority this verifier does not trust', async () => {
    const web = await runProofVerification(load('exam'), {
      mode: 'fast',
      evaluationTime: EVALUATION_TIME,
      signedCheckpointKeyRegistry: CHECKPOINT_KEYS,
      examAuthorityRegistry: [],
      sealedExamPackage: examPackage(),
    });

    expect(isOverallValid(web)).toBe(false);
    expect(web.exam?.binding?.valid).toBe(false);
  });

  it('fails a legacy proof given an exam-package@2 file, instead of silently ignoring the package, as verify-cli does', async () => {
    const legacy = loadFrozen<ProofFile>('exam-v1.proof.json');
    const web = await runProofVerification(legacy, { mode: 'fast', sealedExamPackage: examPackage() });
    const cli = await verifyProof(legacy, { mode: 'fast', examPackage: examPackage() });

    expect(isOverallValid(web)).toBe(false);
    expect(cli.valid).toBe(false);
    await expectSdkAgreesWithCli(legacy, 'fast', cli.valid, { keys: false, examPackage: examPackage() });
    expect(web.exam?.packageProvided).toBe(true);
    expect(web.exam?.binding?.valid).toBe(false);
    expect(cli.exam?.binding?.valid).toBe(false);
  });
});

describe('a typing-proof@2 proof (#1141)', () => {
  it('is rejected when the kind of one edit is rewritten, exactly like verify-cli', async () => {
    const proof = load('session');
    const edited = proof.proof.events.find((event) => event.type === 'contentChange') as unknown as {
      edit: { kind: string };
    };
    edited.edit.kind = 'paste';
    const { web, cli } = await bothConclusions(proof, 'fast');

    expect(web).toEqual(cli);
    expect([web.valid, web.chainValid]).toEqual([false, false]);
  });

  it('is bound to its exam-package@2, exactly like verify-cli', async () => {
    const keys = await createTestKeys();
    const { file, exam } = await examFixtureV2(keys);
    const recorder = new V2Recorder({ exam });
    recorder.language('c');
    const proof = recorder.type('int x;\n').exportProof() as unknown as ProofFile;
    const { web, cli } = await bothConclusions(proof, 'fast', {
      sealedExamPackage: file,
      examKeys: [keys.examAuthorityEntry],
    });

    expect(web).toEqual(cli);
    expect([web.valid, web.examBindingValid, web.integrity, web.temporal]).toEqual([true, true, 'proven', 'exam-t0']);
  });
});

describe('an exam without a proctor code (#1624)', () => {
  it('is accepted but not timed by the start signal, with or without its package, exactly like verify-cli', async () => {
    const keys = await createTestKeys();
    const { file, exam } = await examFixtureV2(keys, { startToken: NO_PROCTOR_CODE_START_TOKEN });
    const recorder = new V2Recorder({ exam });
    recorder.language('c');
    const proof = recorder.type('int x;\n').exportProof() as unknown as ProofFile;

    for (const sealedExamPackage of [file, undefined]) {
      const examKeys = [keys.examAuthorityEntry];
      const { web, cli } = await bothConclusions(proof, 'fast', { sealedExamPackage, examKeys });
      expect(web).toEqual(cli);
      expect([web.valid, web.temporal, web.examWithoutProctorCode]).toEqual([true, 'unanchored', true]);
    }
  });
});

describe('the operations recorded in a proof (#1145)', () => {
  /** `a = a;` を打ってから、`a` を外部の文字列 `xy` へすべて置換した typing-proof@2 の proof */
  function replacedFromOutside(): ProofFile {
    const recorder = new V2Recorder();
    recorder.language('c');
    recorder.type('a = a;\n').advance(500).replaceAll('a', 'xy', { source: 'pasted' });
    return recorder.exportProof() as unknown as ProofFile;
  }

  it('are the same in verify (web) and verify-cli after replacing everything with text from outside', async () => {
    const { web, cli } = await bothConclusions(replacedFromOutside(), 'fast');

    expect(web).toEqual(cli);
    expect(web.valid).toBe(true);
    expect(web.recordedOperations).toMatchObject({
      status: 'available',
      editCauses: [
        { kind: 'type', edits: 7, insertedChars: 7 },
        { kind: 'replaceAll', edits: 2, insertedChars: 4 },
      ],
      replacementSources: [{ source: 'pasted', edits: 2, insertedChars: 4 }],
      findReplace: [
        {
          action: 'replace',
          query: { text: 'a', length: 1, truncated: false },
          querySource: 'typed',
          replacement: { text: 'xy', length: 2, truncated: false },
          replacementSource: 'pasted',
          matchCount: 2,
        },
      ],
    });
  });

  it('give the same character origins in both for a paste from outside, its undo and a copy of it (#1146)', async () => {
    const recorder = new V2Recorder();
    recorder.language('c');
    const edit = (kind: 'paste' | 'delete' | 'undo') => ({ kind, group: recorder.group(), replacementSource: null });
    recorder.type('x');
    recorder.change(1, 0, 'abc', 'insertText', edit('paste'));
    recorder.change(2, 1, '', 'deleteContentBackward', edit('delete'));
    recorder.change(2, 0, 'b', 'historyUndo', edit('undo'));
    recorder.change(4, 0, 'abc', 'insertText', edit('paste'));
    const { web, cli } = await bothConclusions(recorder.exportProof() as unknown as ProofFile, 'fast');

    expect(web).toEqual(cli);
    expect(web.recordedOperations).toMatchObject({
      characterOrigins: {
        total: { inserted: 7, remaining: 7 },
        origins: [
          { origin: 'type', inserted: 1, remaining: 1 },
          { origin: 'internalCopy', inserted: 3, remaining: 3 },
          { origin: 'external', inserted: 3, remaining: 3 },
        ],
        internalCopySources: { external: { inserted: 3, remaining: 3 }, unknown: { inserted: 0, remaining: 0 } },
      },
    });
  });

  it('are withheld by both when the chain of the typing-proof@2 proof is broken', async () => {
    const proof = replacedFromOutside();
    (proof.proof.events[2] as unknown as { edit: { kind: string } }).edit.kind = 'suggest';
    const { web, cli } = await bothConclusions(proof, 'fast');

    expect(web).toEqual(cli);
    expect(web.recordedOperations).toEqual({ status: 'chain-check-failed' });
  });

  it('are reported by both as not recorded by the version for a legacy 1.2.0 proof', async () => {
    const { web, cli } = await bothConclusions(loadFrozen<ProofFile>('casual-anchored.proof.json'), 'fast');

    // 全体では比べない: Web は legacy の proof に `spec` を載せない (`VerificationResultData.spec`)
    expect([web.recordedOperations, cli.recordedOperations]).toEqual([
      { status: 'not-recorded-by-spec' },
      { status: 'not-recorded-by-spec' },
    ]);
  });
});

describe('the receipts of signed checkpoints in a proof (#1147)', () => {
  // 凍結した session proof は署名 cp 4・受領 3
  it('give the same ranges in verify (web) and verify-cli, next to the same verdict', async () => {
    const { web, cli } = await bothConclusions(load('session'), 'fast');

    expect(web).toEqual(cli);
    expect(web.valid).toBe(true);
    expect(web.checkpointReceipts).toMatchObject({
      status: 'available',
      count: 3,
      intervals: [
        { fromEventIndex: 0, toEventIndex: 0, issuedAfter: null, issuedBefore: { checkpointIndex: 0 } },
        { fromEventIndex: 1, toEventIndex: 9, issuedAfter: null, issuedBefore: { checkpointIndex: 1 } },
        {
          fromEventIndex: 10,
          toEventIndex: 22,
          issuedAfter: { checkpointIndex: 0, serverTimestamp: '2026-12-20T00:00:00.900Z' },
          issuedBefore: { checkpointIndex: 1, serverTimestamp: '2026-12-20T00:00:03.000Z' },
        },
        {
          fromEventIndex: 23,
          toEventIndex: 43,
          issuedAfter: { checkpointIndex: 1 },
          issuedBefore: { checkpointIndex: 2 },
        },
        {
          fromEventIndex: 44,
          toEventIndex: 47,
          issuedAfter: { checkpointIndex: 2 },
          issuedBefore: { checkpointIndex: 3 },
        },
      ],
    });
  });

  it('are kept by both as not counted, with the same verdict, when their signed checkpoint is not in the proof', async () => {
    const proof = load('session');
    proof.checkpoints = proof.checkpoints!.slice(0, 2);
    const { web, cli } = await bothConclusions(proof, 'fast');

    expect(web).toEqual(cli);
    expect(web.valid).toBe(true);
    expect(web.checkpointReceipts).toMatchObject({ count: 3, missingCheckpointEventIndexes: [44] });
  });

  it('are withheld by both when only a signed checkpoint does not pass the check', async () => {
    const proof = load('session');
    proof.checkpoints!.at(-1)!.signature!.payload.serverTimestamp = '2030-01-01T00:00:00.000Z';
    const { web, cli } = await bothConclusions(proof, 'fast');

    expect(web).toEqual(cli);
    expect(web.chainValid, 'the chain itself passes').toBe(true);
    expect(web.checkpointReceipts).toEqual({ status: 'check-failed' });
  });

  it.each([
    ['not recorded by the version for a legacy proof', 'casual-anchored.proof.json', 'not-recorded-by-spec'],
    ['without a record for a typing-proof@2 proof that holds none', 'typing-proof-2/casual.proof.json', 'no-record'],
  ])('are reported by both as %s', async (_, name, status) => {
    const { web, cli } = await bothConclusions(loadFrozen<ProofFile>(name), 'fast');

    // 全体では比べない: Web は legacy の proof に `spec` を載せない (`VerificationResultData.spec`)
    expect([web.checkpointReceipts, cli.checkpointReceipts]).toEqual([{ status }, { status }]);
  });
});

describe('the input counted by interval between signed checkpoints (#1019)', () => {
  it('points at the same events in verify (web) and verify-cli, next to the same verdict', async () => {
    const proof = load('session');
    const { web, cli } = await bothConclusions(proof, 'fast');

    expect(web).toEqual(cli);
    expect(web.valid).toBe(true);
    // 署名 cp はイベント 0・22・43・47 を指し、47 が最後のイベント
    expect(web.coverageIntervals).toMatchObject({
      status: 'available',
      intervals: [
        { fromEventIndex: 0, toEventIndex: 0, startCheckpoint: null, endCheckpoint: { checkpointIndex: 0 } },
        { fromEventIndex: 1, toEventIndex: 22, startCheckpoint: { checkpointIndex: 0 } },
        { fromEventIndex: 23, toEventIndex: 43, endCheckpoint: { serverTimestamp: '2026-12-20T00:00:26.700Z' } },
        { fromEventIndex: 44, toEventIndex: 47, endCheckpoint: { checkpointIndex: 3 } },
      ],
    });
  });

  it('is the same in both for a legacy proof', async () => {
    const { web, cli } = await bothConclusions(loadFrozen<ProofFile>('casual-anchored.proof.json'), 'fast');
    // 全体では比べない: Web は legacy の proof に `spec` を載せない (`VerificationResultData.spec`)
    expect(web.coverageIntervals).toMatchObject({ status: 'available' });
    expect(web.coverageIntervals).toEqual(cli.coverageIntervals);
  });

  it('is left out by both when the proof was not checked', async () => {
    const proof = { ...load('casual'), specVersion: 99 } as unknown as ProofFile;
    const { web, cli } = await bothConclusions(proof, 'fast');
    expect([web.integrity, web.coverageIntervals, cli.coverageIntervals]).toEqual([
      'not-evaluated',
      undefined,
      undefined,
    ]);
  });
});

describe('the SEB records compared with the Config Keys of the exam package (#1053)', () => {
  const SEB_URL = 'https://typedcode.dev/seb/w/exam/v2-exam?sebNonce=parity';
  const CONFIG_KEY = 'a'.repeat(64);
  type SebRecord = 'match' | 'mismatch' | 'absent';

  let keys: Awaited<ReturnType<typeof createTestKeys>>;
  let sebExam: Awaited<ReturnType<typeof examFixtureV2>>;
  let plainExam: Awaited<ReturnType<typeof examFixtureV2>>;
  beforeAll(async () => {
    keys = await createTestKeys();
    sebExam = await examFixtureV2(keys, { seb: { configKeys: [CONFIG_KEY] } });
    plainExam = await examFixtureV2(keys);
  });

  async function submission(exam: typeof sebExam.exam | undefined, ...records: SebRecord[]): Promise<ProofFile> {
    const recorder = new V2Recorder(exam ? { exam } : {});
    recorder.language('c');
    for (const record of records) {
      if (record === 'absent') {
        recorder.record({ type: 'sebAbsent', data: {} });
        continue;
      }
      const configKey = record === 'match' ? CONFIG_KEY : 'b'.repeat(64);
      const configKeyHash = createHash('sha256')
        .update(SEB_URL + configKey)
        .digest('hex');
      await recorder.attestSeb(keys.checkpoint, { url: SEB_URL, configKeyHash });
    }
    return recorder.type('int x;\n').exportProof() as unknown as ProofFile;
  }

  /** 同じ proof と問題パッケージを両方の経路に通す。CLI は `--require-seb` を付けた実行と付けない実行の両方 */
  async function bothEvidences(proof: ProofFile, examPackage?: unknown) {
    const trust = { signedCheckpointKeyRegistry: [keys.checkpointEntry] };
    const web = await runProofVerification(proof, {
      ...trust,
      mode: 'fast',
      examAuthorityRegistry: [keys.examAuthorityEntry],
      sealedExamPackage: examPackage,
    });
    const cli = (requireSeb: boolean) =>
      verifyProof(proof, {
        ...trust,
        mode: 'fast',
        examAuthorityKeyRegistry: [keys.examAuthorityEntry],
        examPackage,
        requireSeb,
      });
    return { web, cli: await cli(true), cliWithoutFlag: await cli(false) };
  }

  it.each<[SebEvidence['code'], () => Promise<ProofFile>, () => unknown]>([
    ['seb-match', () => submission(sebExam.exam, 'match'), () => sebExam.file],
    ['seb-config-key-mismatch', () => submission(sebExam.exam, 'match', 'mismatch'), () => sebExam.file],
    ['seb-not-recorded', () => submission(sebExam.exam), () => sebExam.file],
    ['seb-opened-outside', () => submission(sebExam.exam, 'mismatch', 'absent'), () => sebExam.file],
    ['seb-not-specified', () => submission(plainExam.exam, 'match'), () => plainExam.file],
    ['seb-package-not-provided', () => submission(sebExam.exam, 'match'), () => undefined],
    ['seb-binding-not-verified', () => submission(sebExam.exam, 'match'), () => plainExam.file],
    ['seb-unsupported-spec', async () => VALID_LEGACY, () => undefined],
  ])('are reported as %s by both verify (web) and verify-cli', async (code, proof, examPackage) => {
    const { web, cli } = await bothEvidences(await proof(), examPackage());

    expect(web.sebEvidence).toEqual(cli.seb);
    expect(web.sebEvidence?.code).toBe(code);
  });

  it('never change the conclusion of verify (web), which stays the one of verify-cli without --require-seb', async () => {
    const { web, cli, cliWithoutFlag } = await bothEvidences(await submission(sebExam.exam, 'absent'), sebExam.file);

    expect([isOverallValid(web), cliWithoutFlag.valid, cli.valid]).toEqual([true, true, false]);
    expect(cliWithoutFlag).not.toHaveProperty('seb');
  });

  it('are withheld by both for a proof whose content was replaced', async () => {
    const proof = await submission(sebExam.exam, 'match');
    proof.content += 'tampered';
    const { web, cli } = await bothEvidences(proof, sebExam.file);

    expect([web.contentValid, cli.contentValid]).toEqual([false, false]);
    expect([web.sebEvidence, cli.seb]).toEqual([undefined, undefined]);
  });
});

describe('a proof of the retired typing-proof@1 (#1403)', () => {
  it.each(['casual', 'session', 'exam'])(
    'is unsupported in both for the frozen %s proof, never broken or tampered',
    async (name) => {
      const { web, cli } = await bothConclusions(loadFrozen<ProofFile>(`typing-proof-1/${name}.proof.json`), 'fast');

      expect(web).toEqual(cli);
      expect([web.valid, web.integrity, web.spec]).toEqual([false, 'not-evaluated', null]);
    }
  );
});

describe('dispatch', () => {
  const ANCHORED_LEGACY = loadFrozen<ProofFile>('casual-anchored.proof.json');

  // どの入力も形を見ずに検証器へ渡すので、理由は verify-cli と同じものになる (#995 / #1312)
  it.each([
    ['of an unsupported version', { version: '2.0.0', somethingNew: true }, 'version-not-registered'],
    ['without a version', { proof: { events: [] }, typingProofHash: 'x', typingProofData: {} }, 'version-missing'],
    ['of the legacy version with nothing else', { version: '1.2.0', proof: { events: [] } }, 'structure-invalid'],
    ['of the legacy version without its hash', { ...ANCHORED_LEGACY, typingProofHash: undefined }, 'structure-invalid'],
    ['of a new format without its hash', { ...load('casual'), typingProofHash: undefined }, 'structure-invalid'],
  ])('answers a proof %s with the reason of verify-cli', async (_label, input, code) => {
    const proof = input as unknown as ProofFile;

    const web = await runProofVerification(proof, { mode: 'fast' });
    const cli = await verifyProof(proof as never, { mode: 'fast' });

    expect(web.support).toEqual(cli.support);
    expect([web.support.code, web.valid, cli.valid]).toEqual([code, false, false]);
  });
});
