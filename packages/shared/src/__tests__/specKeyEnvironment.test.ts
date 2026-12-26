/**
 * 仕様別の入口が、信頼しない環境の鍵の証拠を 2 つの仕様で同じに扱う (#987 / #321 / ADR-0002 の追補)。
 *
 * - 署名・有効期間・連鎖・照合値の検査をすべて通った署名 cp と token は、鍵の環境が `checkpointKeyEnvironments` の外なら
 *   「証拠が無い」(有効・時刻アンカーなし) になる。legacy 1.2.0 と typing-proof@2 で結論が同じ
 * - 検査に落ちた証拠 (未登録の鍵・壊れた署名・連鎖の切れ・期限切れの鍵) は、環境に依らず失敗のまま (負の対照)
 *
 * - beta の鍵 (#845) も staging と同じ扱いで、staging の許可と beta の許可は互いに影響しない
 *
 * 凍結 proof (読むだけ) を使い、信頼に入れる鍵のエントリの環境だけを staging や beta に替える (= その環境の Worker と
 * 正直にやり取りした proof と同じ状況。環境は registry の値で、署名には入らない)。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  projectSpecResult,
  trustedCheckpointKeyEnvironments,
  verifyProofBySpec,
  type CheckpointKeyEnvironment,
  type CheckpointPublicKey,
  type ProofFile,
  type SpecId,
  type SpecVerificationContext,
  type SpecVerificationResult,
  type TypingProofV2Detail,
} from '../index.js';
import { verifyProofFile } from '../verification.js';

import type { ExportedProofV2 } from '../types.js';
import {
  EVALUATION_TIME,
  FULL_VERIFY_TIMEOUT_MS,
  frozenCheckpointKey,
  loadFrozenProof,
} from './fixtures/frozenProofFixtures.js';
import {
  cloneJson,
  createTestKeys,
  recordProof,
  sessionAnchor,
  signCheckpoints,
  type TestKeys,
} from './fixtures/recordedProofFixtures.js';
import { createSignedCheckpointV2 } from '../specs/typingProofV2/index.js';

/** token と署名 cp (2 個以上) を持つ凍結 proof。テストが触るのは両方の仕様に共通の場所だけ */
interface SignedProof {
  proof: { events: unknown[] };
  typingProofData: { initialEventChainHash: string };
  sessionStartToken: { keyId: string; signature: string };
  checkpoints: Array<{ signature?: { keyId: string; signature: string } }>;
}

interface SpecCase {
  spec: SpecId;
  load: () => SignedProof;
  key: () => CheckpointPublicKey;
}

const LEGACY: SpecCase = {
  spec: 'legacy-typing-proof@1.2.0',
  load: () => loadFrozenProof('casual-anchored') as unknown as SignedProof,
  key: frozenCheckpointKey,
};
const V2: SpecCase = {
  spec: 'typing-proof@2',
  load: () => cloneJson(recordedV2) as unknown as SignedProof,
  key: () => recordedV2Key,
};

/** legacy の凍結 proof と同じ形 (token と署名 cp だけ) の記録。受領や SEB の記録の鍵は `typingProofV2Verifier.test.ts` が見る */
let recordedV2: ExportedProofV2;
let recordedV2Key: CheckpointPublicKey;

beforeAll(async () => {
  const keys = await createTestKeys();
  recordedV2Key = keys.checkpointEntry;
  recordedV2 = await signCheckpoints(await recordProof('class', await sessionAnchor(keys)), keys.checkpoint, {
    eventIndexes: [1, 3],
  });
});

const WITHOUT_STAGING = trustedCheckpointKeyEnvironments({ allowStaging: false, allowBeta: false });
const WITH_STAGING = trustedCheckpointKeyEnvironments({ allowStaging: true, allowBeta: false });
const WITH_BETA = trustedCheckpointKeyEnvironments({ allowStaging: false, allowBeta: true });

const asStaging = (key: CheckpointPublicKey): CheckpointPublicKey => ({ ...key, environment: 'staging' });

function context(
  checkpointKeys: readonly CheckpointPublicKey[],
  checkpointKeyEnvironments: readonly CheckpointKeyEnvironment[],
  overrides: Partial<SpecVerificationContext> = {}
): SpecVerificationContext {
  return {
    mode: 'fast',
    trust: { checkpointKeys, checkpointKeyEnvironments, examAuthorityKeys: [] },
    evaluationTime: EVALUATION_TIME,
    ...overrides,
  };
}

/** staging の鍵で署名された proof を検証する */
function verifyStaging(
  { load, key }: SpecCase,
  environments: readonly CheckpointKeyEnvironment[],
  overrides: Partial<SpecVerificationContext> = {}
): Promise<SpecVerificationResult> {
  return verifyProofBySpec(load(), context([asStaging(key())], environments, overrides));
}

/** 16 進の署名の 1 文字を変える (形は正しいまま、署名だけが合わない) */
const flip = (signature: string) => (signature.startsWith('a') ? 'b' : 'a') + signature.slice(1);

const signedCheckpoints = (proof: SignedProof) => proof.checkpoints.filter((cp) => cp.signature !== undefined);

describe.each([LEGACY, V2])('$spec: evidence signed by a staging key (#987)', (specCase) => {
  it(
    'keeps the integrity proven and has no time anchor, as if there were no evidence',
    async () => {
      const result = await verifyStaging(specCase, WITHOUT_STAGING, { mode: 'full' });

      expect({
        spec: result.support.spec,
        integrity: result.integrity,
        signedCheckpoints: result.checks.signedCheckpoints,
        sessionAnchor: result.checks.sessionAnchor,
      }).toEqual({
        spec: specCase.spec,
        integrity: 'proven',
        signedCheckpoints: { status: 'not-applicable' },
        sessionAnchor: { status: 'not-applicable' },
      });
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it('names the environment of the untrusted key on both the token and the checkpoint record', async () => {
    const result = await verifyStaging(specCase, WITHOUT_STAGING);

    expect(result.trust.keys.map((k) => [k.role, k.keyId, k.status, k.untrustedEnvironment])).toEqual([
      ['session-token', specCase.key().keyId, 'trusted', 'staging'],
      ['checkpoint', specCase.key().keyId, 'trusted', 'staging'],
    ]);
  });

  it('fails the acceptance requirements on time evidence with the same violations as a proof without evidence', async () => {
    const result = await verifyStaging(specCase, WITHOUT_STAGING, {
      policy: { requireRootAnchor: true, requireSignedCheckpoints: true },
    });

    expect(result.acceptance.evaluated).toBe(true);
    expect(result.acceptance.violations.map((v) => v.code)).toEqual([
      'root-anchor-missing',
      'signed-checkpoints-missing',
    ]);
  });

  it('counts the same evidence as time anchors once staging is trusted', async () => {
    const result = await verifyStaging(specCase, WITH_STAGING);

    expect([result.checks.signedCheckpoints, result.checks.sessionAnchor]).toEqual([
      { status: 'pass' },
      { status: 'pass' },
    ]);
    expect(result.trust.keys.map((k) => k.untrustedEnvironment)).toEqual([undefined, undefined]);
  });

  it('does not trust a registry entry without an environment, even when every environment is trusted', async () => {
    const { environment: _omitted, ...unlabeled } = specCase.key();
    const result = await verifyProofBySpec(
      specCase.load(),
      context([unlabeled as CheckpointPublicKey], ['production', 'staging', 'development'])
    );

    expect(result.integrity).not.toBe('failed');
    expect(result.trust.keys.map((k) => k.untrustedEnvironment)).toEqual(['unlabeled', 'unlabeled']);
  });
});

describe.each([LEGACY, V2])('$spec: evidence signed by a beta key (#845)', (specCase) => {
  const betaKey = (): CheckpointPublicKey => ({ ...specCase.key(), environment: 'beta' });
  const verifyBeta = (environments: readonly CheckpointKeyEnvironment[]) =>
    verifyProofBySpec(specCase.load(), context([betaKey()], environments));
  const anchors = (result: SpecVerificationResult) => [
    result.checks.signedCheckpoints.status,
    result.checks.sessionAnchor.status,
  ];

  it('is not counted as a time anchor by default, without failing the integrity', async () => {
    const result = await verifyBeta(DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS);

    expect(anchors(result)).toEqual(['not-applicable', 'not-applicable']);
    expect(result.integrity).not.toBe('failed');
    expect(result.trust.keys.map((k) => k.untrustedEnvironment)).toEqual(['beta', 'beta']);
  });

  it('is counted as time anchors by a verifier that trusts beta keys', async () => {
    const result = await verifyBeta(WITH_BETA);

    expect(anchors(result)).toEqual(['pass', 'pass']);
    expect(result.trust.keys.map((k) => k.untrustedEnvironment)).toEqual([undefined, undefined]);
  });

  it('is not counted by a verifier that trusts staging keys only', async () => {
    expect(anchors(await verifyBeta(WITH_STAGING))).toEqual(['not-applicable', 'not-applicable']);
  });

  it('does not make a verifier that trusts beta keys count staging-signed evidence', async () => {
    expect(anchors(await verifyStaging(specCase, WITH_BETA))).toEqual(['not-applicable', 'not-applicable']);
  });
});

describe('the two specs agree on the same evidence (#987)', () => {
  it.each([
    ['not trusted', WITHOUT_STAGING],
    ['trusted', WITH_STAGING],
  ])(
    'concludes the same for a staging-signed proof when staging is %s',
    async (_label, environments) => {
      const conclusion = async (specCase: SpecCase) => {
        // legacy は fast だと PoSW を省いて `partial` になるので、full で比べる
        const result = await verifyStaging(specCase, environments, { mode: 'full' });
        return {
          integrity: result.integrity,
          signedCheckpoints: result.checks.signedCheckpoints,
          sessionAnchor: result.checks.sessionAnchor,
          keys: result.trust.keys.map((k) => [k.role, k.status, k.untrustedEnvironment]),
          violations: result.acceptance.violations,
        };
      };

      expect(await conclusion(V2)).toEqual(await conclusion(LEGACY));
    },
    FULL_VERIFY_TIMEOUT_MS
  );
});

// ============================================================================
// 負の対照: 検査に落ちた証拠は、鍵の環境に依らず失敗のまま (D4)
// ============================================================================

describe.each([
  { ...LEGACY, staging: 'not trusted', environments: WITHOUT_STAGING },
  { ...LEGACY, staging: 'trusted', environments: WITH_STAGING },
  { ...V2, staging: 'not trusted', environments: WITHOUT_STAGING },
  { ...V2, staging: 'trusted', environments: WITH_STAGING },
])('$spec: broken evidence still fails when staging is $staging (#987)', ({ environments, ...specCase }) => {
  const stagingKey = () => asStaging(specCase.key());
  const verifyWith = (proof: SignedProof, keys: readonly CheckpointPublicKey[] = [stagingKey()]) =>
    verifyProofBySpec(proof, context(keys, environments));

  it('fails a signed checkpoint and a token whose key is not in the registry', async () => {
    const result = await verifyWith(specCase.load(), []);

    expect(result.integrity).toBe('failed');
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-key-untrusted' });
    expect(result.checks.sessionAnchor).toEqual({ status: 'fail', code: 'token-unknown-key' });
    expect(result.trust.keys.map((k) => [k.status, k.untrustedEnvironment])).toEqual([
      ['unknown', undefined],
      ['unknown', undefined],
    ]);
  });

  it('fails when the last checkpoint signature was altered', async () => {
    const proof = specCase.load();
    const last = signedCheckpoints(proof).at(-1)!.signature!;
    last.signature = flip(last.signature);
    const result = await verifyWith(proof);

    expect(result.integrity).toBe('failed');
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
  });

  it('fails when the chain of signed checkpoints is cut at its start', async () => {
    const proof = specCase.load();
    expect(signedCheckpoints(proof).length).toBeGreaterThan(1);
    delete signedCheckpoints(proof)[0]!.signature;
    const result = await verifyWith(proof);

    expect(result.integrity).toBe('failed');
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
  });

  it('fails when the token signature was altered', async () => {
    const proof = specCase.load();
    proof.sessionStartToken.signature = flip(proof.sessionStartToken.signature);
    const result = await verifyWith(proof);

    expect(result.integrity).toBe('failed');
    expect(result.checks.sessionAnchor).toEqual({ status: 'fail', code: 'token-invalid' });
  });

  it('fails when the key had expired before the evidence was signed', async () => {
    const result = await verifyWith(specCase.load(), [{ ...stagingKey(), validUntil: '2026-01-02T00:00:00.000Z' }]);

    expect(result.integrity).toBe('failed');
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-key-untrusted' });
    expect(result.checks.sessionAnchor).toEqual({ status: 'fail', code: 'token-invalid' });
  });

  it('does not check the session anchor when the root does not match', async () => {
    const proof = specCase.load();
    proof.typingProofData.initialEventChainHash = 'a'.repeat(64);
    const result = await verifyWith(proof);

    expect([result.checks.root.status, result.checks.sessionAnchor.status]).toEqual(['fail', 'not-checked']);
  });
});

// ============================================================================
// typing-proof@2 の内訳と、production と staging が混ざった証拠
// ============================================================================

describe('typing-proof@2 evidence counting with untrusted keys (#987)', () => {
  let keys: TestKeys;
  let staging: TestKeys;
  /** production の token と、`checkpointIndex` 1 だけを staging の鍵で署名した署名 cp を持つ proof */
  let mixed: ExportedProofV2;

  beforeAll(async () => {
    keys = await createTestKeys();
    const other = await createTestKeys();
    const keyId = 'test-staging';
    staging = {
      ...other,
      checkpoint: { ...other.checkpoint, keyId },
      checkpointEntry: { ...other.checkpointEntry, keyId, environment: 'staging' },
    };
    mixed = await signCheckpoints(await recordProof('class', await sessionAnchor(keys)), keys.checkpoint, {
      eventIndexes: [1, 3],
    });
    const second = mixed.checkpoints!.filter((cp) => cp.signature !== undefined)[1]!;
    second.signature = cloneJson(await createSignedCheckpointV2(second.signature!.payload, staging.checkpoint));
  });

  const bothKeys = () => [keys.checkpointEntry, staging.checkpointEntry];

  it('counts no coverage, density or post-hoc comparison for staging-signed checkpoints', async () => {
    const result = await verifyStaging(V2, WITHOUT_STAGING);
    const eventCount = V2.load().proof.events.length;

    expect((result.detail as TypingProofV2Detail).signedCheckpoints).toEqual({
      coverage: {
        signedCount: 0,
        lastSignedEventIndex: null,
        coverageRatio: 0,
        unsignedTailEvents: eventCount,
        terminalAnchored: false,
      },
      density: null,
      temporal: null,
    });
  });

  it('counts none of the checkpoints when only one of them is signed by an untrusted environment', async () => {
    const result = await verifyProofBySpec(mixed, context(bothKeys(), WITHOUT_STAGING));

    expect(result.integrity).not.toBe('failed');
    expect(result.checks.signedCheckpoints).toEqual({ status: 'not-applicable' });
    expect(result.trust.keys.map((k) => [k.role, k.keyId, k.untrustedEnvironment])).toEqual([
      ['session-token', keys.checkpoint.keyId, undefined],
      ['checkpoint', keys.checkpoint.keyId, undefined],
      ['checkpoint', 'test-staging', 'staging'],
    ]);
  });

  it('still anchors the root with a production token when the checkpoints are not counted', async () => {
    const result = await verifyProofBySpec(mixed, context(bothKeys(), WITHOUT_STAGING));

    expect(result.checks.sessionAnchor).toEqual({ status: 'pass' });
  });

  it('counts the mixed checkpoints when both environments are trusted', async () => {
    const result = await verifyProofBySpec(mixed, context(bothKeys(), WITH_STAGING));

    expect(result.checks.signedCheckpoints).toEqual({ status: 'pass' });
  });
});

// ============================================================================
// アプリへの写し
// ============================================================================

describe('projectSpecResult of evidence signed by an untrusted environment (#987)', () => {
  const project = async (proof: SignedProof, key: CheckpointPublicKey) =>
    projectSpecResult({
      proof,
      events: proof.proof.events as ProofFile['proof']['events'],
      spec: await verifyProofBySpec(proof, context([key], WITHOUT_STAGING)),
    }).result;

  it('has the same shape as the legacy verifier gives to the same kind of proof', async () => {
    const projected = await project(V2.load(), asStaging(V2.key()));
    const legacy = await verifyProofFile(LEGACY.load() as unknown as ProofFile, undefined, {
      mode: 'fast',
      signedCheckpointKeyRegistry: [asStaging(LEGACY.key())],
      trustedKeyEnvironments: WITHOUT_STAGING,
    });
    const shape = (r: typeof projected) => ({
      valid: r.valid,
      integrityValid: r.integrityValid,
      rootAnchored: r.rootAnchored,
      rootAnchorFailure: r.rootAnchorFailure,
      rootAnchorUntrustedKey: r.rootAnchorUntrustedKey?.environment,
      anchored: r.signedCheckpoints?.anchored,
      signedValid: r.signedCheckpoints?.valid,
      signedCount: r.signedCheckpoints?.coverage.signedCount,
      untrustedKeys: r.signedCheckpoints?.untrustedKeys?.map((k) => k.environment),
    });

    expect(shape(projected)).toEqual(shape(legacy));
    expect(projected.rootAnchorUntrustedKey).toEqual({ keyId: V2.key().keyId, environment: 'staging' });
    expect(projected.signedCheckpoints?.untrustedKeys).toEqual([{ keyId: V2.key().keyId, environment: 'staging' }]);
  });

  it('does not explain a token and checkpoints that failed the checks as merely untrusted evidence', async () => {
    // 期限切れの staging の鍵: 鍵の記録には環境が残るが、検査は失敗なので「証拠が無い」には写さない
    const projected = await project(V2.load(), { ...asStaging(V2.key()), validUntil: '2026-01-02T00:00:00.000Z' });

    expect(projected.valid).toBe(false);
    expect(projected.rootAnchorFailure?.code).toBe('token-invalid');
    expect(projected.rootAnchorUntrustedKey).toBeUndefined();
    expect(projected.signedCheckpoints).toMatchObject({ anchored: true, valid: false });
    expect(projected.signedCheckpoints?.untrustedKeys).toBeUndefined();
  });

  it('names an untrusted key only for the kind of evidence it signed, and only the untrusted ones', async () => {
    const proof = V2.load();
    const spec = await verifyStaging(V2, WITHOUT_STAGING);
    spec.trust.keys = [
      { role: 'session-token', keyId: 'token-staging', status: 'trusted', untrustedEnvironment: 'staging' },
      { role: 'checkpoint', keyId: 'cp-production', status: 'trusted' },
      { role: 'checkpoint', keyId: 'cp-unlabeled', status: 'trusted', untrustedEnvironment: 'unlabeled' },
      // 結果に載せられない文字種の keyId は、鍵の記録に付かない
      { role: 'checkpoint', status: 'trusted', untrustedEnvironment: 'development' },
    ];
    const events = proof.proof.events as ProofFile['proof']['events'];
    const { result } = projectSpecResult({ proof, events, spec });

    expect(result.rootAnchorUntrustedKey).toEqual({ keyId: 'token-staging', environment: 'staging' });
    expect(result.signedCheckpoints?.untrustedKeys).toEqual([
      { keyId: 'cp-unlabeled' },
      { keyId: '?', environment: 'development' },
    ]);
  });

  it('names no untrusted key when there is no signed checkpoint and the token key is trusted', async () => {
    const keys = await createTestKeys();
    const proof = await recordProof('class', await sessionAnchor(keys));
    const spec = await verifyProofBySpec(proof, context([keys.checkpointEntry], WITHOUT_STAGING));
    const { result } = projectSpecResult({ proof, events: proof.proof.events, spec });

    expect(result.rootAnchored).toBe(true);
    expect(result).not.toHaveProperty('rootAnchorUntrustedKey');
    expect(result.signedCheckpoints).toMatchObject({ valid: true, anchored: false });
    expect(result.signedCheckpoints).not.toHaveProperty('untrustedKeys');
  });
});
