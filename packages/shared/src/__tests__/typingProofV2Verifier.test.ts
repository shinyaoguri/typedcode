/**
 * typing-proof@2 の検証器 (#1141、system-spec §4.12 / §6.5) を、入口 `verifyProofBySpec` から通して縛る。
 *
 * - 正直な proof は `full` でも `fast` でも `proven` で、`posw` は `not-applicable` (typing-proof@1 の `fast` は `partial` のまま)
 * - 改変の例は、落ちることだけでなく、**どの検査がどのコードで落ちるか**まで見る
 * - 記録の欠け (置換の記録が無い・受領の指す cp が無い) は、落とさずに `detail` に出る
 *
 * 検査の手順の多くは 版によらない部品 (`specs/typingProofChecks.ts`) で、細かい境界は `typingProofV2Verifier{Checks,Edges}.test.ts` が
 * 縛る。ここは `@2` の式と識別子が差し込まれていること、`@2` だけの規則を見る。凍結 proof は `specFrozenProofsV2.test.ts`、
 * 最初の署名より前の幅 (#1164) は `typingProofV2LeadingSpan.test.ts`。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  NO_PROCTOR_CODE_START_TOKEN,
  deriveAssurance,
  identifyProofSpec,
  projectExamBinding,
  projectSpecResult,
  trustedCheckpointKeyEnvironments,
  verifyProofBySpec,
  type CheckpointPublicKey,
  type SpecCheck,
  type SpecChecks,
  type SpecVerificationContext,
  type SpecVerificationResult,
  type StoredEvent,
  type TypingProofV2Detail,
} from '../index.js';
import type { ExamPackageFileV2 } from '../exam/examPackageV2.js';
import { computeCheckpointEnvelopeHashV2 } from '../specs/typingProofV2/index.js';
import type { ExamProofBlockV2, ExportedProofV2 } from '../types.js';
import { cloneJson, createTestKeys, testContext, type TestKeys } from './fixtures/recordedProofFixtures.js';
import { loadFrozenFixture } from './fixtures/frozenProofFixtures.js';
import { V2Recorder, examFixtureV2, sessionTokenV2 } from './fixtures/typingProofV2Fixtures.js';

let keys: TestKeys;
let otherKeys: TestKeys;
/** casual: 検索語の付いた置換 (記録あり) と打鍵 */
let casual: ExportedProofV2;
/** class: token・署名 cp 2 個・受領・SEB の記録 */
let session: ExportedProofV2;
let sessionReceipts: number[];
let sessionSeb: number;

/** 言語を決めて打ち、`x` を置換する */
function writeProgram(recorder: V2Recorder): void {
  recorder.language('c');
  recorder.type('x = x;\n');
  recorder.replaceAll('x', 'count');
}

async function sessionRecorder(): Promise<V2Recorder> {
  const recorder = new V2Recorder({ token: await sessionTokenV2(keys.checkpoint) });
  recorder.language('c');
  return recorder;
}

beforeAll(async () => {
  keys = await createTestKeys();
  otherKeys = await createTestKeys();

  const casualRecorder = new V2Recorder();
  writeProgram(casualRecorder);
  casual = casualRecorder.exportProof();

  const recorder = await sessionRecorder();
  const first = await recorder.signAndReceive(keys.checkpoint);
  sessionSeb = await recorder.attestSeb(keys.checkpoint);
  recorder.type('x = x;\n');
  recorder.replaceAll('x', 'count');
  const second = await recorder.signAndReceive(keys.checkpoint);
  await recorder.sign(keys.checkpoint);
  sessionReceipts = [first, second];
  session = recorder.exportProof();
});

type Overrides = Partial<SpecVerificationContext>;
const verify = (proof: unknown, overrides: Overrides = {}): Promise<SpecVerificationResult> =>
  verifyProofBySpec(proof, testContext(keys, overrides));

const detailOf = (result: SpecVerificationResult): TypingProofV2Detail => result.detail as TypingProofV2Detail;

/** 落ちた検査だけを取り出す */
function failuresOf(result: SpecVerificationResult): Partial<Record<keyof SpecChecks, SpecCheck['code']>> {
  return Object.fromEntries(
    Object.entries(result.checks).flatMap(([name, check]) => (check.status === 'fail' ? [[name, check.code]] : []))
  );
}

const eventIndexOf = (proof: ExportedProofV2, type: string): number =>
  proof.proof.events.findIndex((event) => event.type === type);

/** テストが書き換えるイベントの項目 */
interface AlterableEvent {
  type: string;
  edit: { kind: string };
  data: { query: { text: string } };
  posw?: unknown;
}

/** イベントを 1 件だけ書き換えた写し (hash は直さない) */
function withEvent(proof: ExportedProofV2, index: number, mutate: (event: AlterableEvent) => void): unknown {
  const copy = cloneJson(proof);
  mutate(copy.proof.events[index] as unknown as AlterableEvent);
  return copy;
}

describe('an honest typing-proof@2 proof', () => {
  it.each(['full', 'fast'] as const)(
    'is proven in %s mode with PoSW not applicable and no limitation',
    async (mode) => {
      for (const proof of [casual, session]) {
        const result = await verify(proof, { mode });
        expect([result.support.spec, result.integrity, result.checks.posw, result.limitations]).toEqual([
          'typing-proof@2',
          'proven',
          { status: 'not-applicable' },
          [],
        ]);
      }
    }
  );

  it('passes every check of a proof with a token, signed checkpoints, receipts and a SEB attestation', async () => {
    const { checks } = await verify(session);
    const statuses = Object.fromEntries(Object.entries(checks).map(([name, check]) => [name, check.status]));
    expect(statuses).toEqual({
      structure: 'pass',
      metadata: 'pass',
      root: 'pass',
      chain: 'pass',
      posw: 'not-applicable',
      finalHash: 'pass',
      content: 'pass',
      checkpoints: 'pass',
      signedCheckpoints: 'pass',
      sessionAnchor: 'pass',
      problemBinding: 'not-applicable',
      declarations: 'pass',
    });
  });

  it('derives proven integrity and an anchored time in fast mode through the projection the apps read', async () => {
    const events = session.proof.events as unknown as StoredEvent[];
    const spec = await verify(session, { mode: 'fast' });
    const { result } = projectSpecResult({ proof: session, events, spec });
    const signed = result.signedCheckpoints!;
    const { integrity, temporal } = deriveAssurance({
      evaluated: true,
      metadataValid: result.metadataValid,
      chainValid: result.chainValid,
      rootAnchored: result.rootAnchored ?? false,
      signedCheckpoints: {
        anchored: signed.anchored,
        valid: signed.valid,
        sparse: signed.density?.sparse,
        postHocSuspected: signed.temporal?.postHocSuspected,
        terminal: signed.coverage.terminalAnchored,
      },
      sessionTokenMismatch: result.sessionTokenMismatch ?? false,
      isPureTyping: result.isPureTyping,
      poswSkipped: result.poswSkipped ?? true,
    });
    expect([result.valid, integrity, temporal]).toEqual([true, 'proven', 'anchored']);
  });

  it('reads the purity of the typing from events that carry no PoSW', async () => {
    const recorder = new V2Recorder();
    recorder.language('c');
    const proof = recorder.type('int x;\n').exportProof();
    const events = proof.proof.events as unknown as StoredEvent[];
    expect(projectSpecResult({ proof, events, spec: await verify(proof) }).result.isPureTyping).toBe(true);
  });
});

describe('a typing-proof@2 proof altered after it was recorded', () => {
  it('fails the chain when the kind of one edit is rewritten', async () => {
    const altered = withEvent(casual, eventIndexOf(casual, 'contentChange'), (event) => {
      event.edit.kind = 'paste';
    });
    expect(failuresOf(await verify(altered))).toEqual({ chain: 'hash-mismatch' });
  });

  it('fails the chain when one character of a recorded search term is rewritten', async () => {
    const altered = withEvent(casual, eventIndexOf(casual, 'replacePerformed'), (event) => {
      event.data.query.text = 'y';
    });
    expect(failuresOf(await verify(altered))).toEqual({ chain: 'hash-mismatch' });
  });

  it.each([null, { iterations: 1000, nonce: 'ab'.repeat(16), intermediateHash: 'c'.repeat(64), computeTimeMs: 1 }])(
    'fails the chain when an event carries a posw key (%j) that the hash does not cover',
    async (posw) => {
      const altered = withEvent(casual, 1, (event) => {
        event.posw = posw;
      });
      expect(failuresOf(await verify(altered))).toEqual({ chain: 'hash-mismatch' });
    }
  );

  it('does not read the content of records whose chain is broken', async () => {
    const altered = withEvent(session, eventIndexOf(session, 'contentChange'), (event) => {
      event.edit.kind = 'paste';
    });
    const result = await verify(altered);
    const { replacements, checkpointReceipts, sebAttestations } = detailOf(result);
    expect([replacements, checkpointReceipts, sebAttestations]).toEqual([null, null, null]);
    // 鍵に残るのは token と署名 cp のものだけ
    expect(result.trust.keys.map((key) => key.role)).toEqual(['session-token', 'checkpoint']);
  });

  it('is malformed when an event type is not part of the spec', () => {
    const altered = withEvent(casual, 1, (event) => {
      event.type = 'somethingElse';
    });
    expect(identifyProofSpec(altered)).toMatchObject({ status: 'malformed', code: 'structure-invalid' });
  });

  it('is malformed when its exam block names an exam-package@1', async () => {
    const { exam } = await examFixtureV2(keys);
    const proof = new V2Recorder({ exam }).exportProof();
    (proof.exam as { packageSpec: string }).packageSpec = 'exam-package@1';
    expect(identifyProofSpec(proof)).toMatchObject({ status: 'malformed', code: 'structure-invalid' });
  });

  it('fails the root when the mode is rewritten', async () => {
    expect(failuresOf(await verify({ ...cloneJson(casual), mode: 'class' }))).toEqual({ root: 'root-mismatch' });
  });

  it('fails the metadata when a counter is rewritten', async () => {
    const altered = cloneJson(casual);
    altered.typingProofData.metadata.insertEvents += 1;
    expect(failuresOf(await verify(altered))).toEqual({ metadata: 'typing-proof-hash-mismatch' });
  });

  it('fails the token when its issue time is rewritten', async () => {
    const altered = cloneJson(session);
    altered.sessionStartToken!.payload.issuedAt = '2026-12-01T00:00:00.001Z';
    expect(failuresOf(await verify(altered))).toEqual({ sessionAnchor: 'token-invalid' });
  });

  it('fails the signed checkpoints when a server time is rewritten', async () => {
    const altered = cloneJson(session);
    altered.checkpoints![0]!.signature!.payload.serverTimestamp = '2026-12-01T00:00:00.999Z';
    expect(failuresOf(await verify(altered))).toEqual({ signedCheckpoints: 'signed-checkpoint-invalid' });
  });

  it('does not compare receipts with signed checkpoints that failed their own check', async () => {
    const altered = cloneJson(session);
    altered.checkpoints![0]!.signature!.payload.serverTimestamp = '2026-12-01T00:00:00.999Z';
    expect(detailOf(await verify(altered)).checkpointReceipts).toBeNull();
  });
});

describe('replacement edits and their records', () => {
  it('lists the edits of a recorded replacement as complete', async () => {
    expect(detailOf(await verify(casual)).replacements).toEqual({ editCount: 2, recordCount: 1, unrecorded: [] });
  });

  it('reports a replacement without its record as a gap, without failing the proof', async () => {
    const recorder = new V2Recorder();
    recorder.language('c');
    recorder.type('x = x;\n');
    const unrecorded = recorder.replaceAll('x', 'count', { recorded: false });
    recorder.replaceAll('count', 'n');
    const result = await verify(recorder.exportProof());
    expect([result.integrity, detailOf(result).replacements]).toEqual([
      'proven',
      { editCount: 4, recordCount: 1, unrecorded: [unrecorded] },
    ]);
  });
});

describe('receipts of signed checkpoints', () => {
  it('turns each receipt into a lower bound of its time from the signed server time', async () => {
    const signed = session.checkpoints!.map((cp) => cp.signature!.payload);
    expect(detailOf(await verify(session)).checkpointReceipts).toEqual({
      count: 2,
      lowerBounds: sessionReceipts.map((eventIndex, checkpointIndex) => ({
        eventIndex,
        checkpointIndex,
        serverTimestamp: signed[checkpointIndex]!.serverTimestamp,
      })),
      missingCheckpointEventIndexes: [],
      untrustedEnvironmentEventIndexes: [],
    });
  });

  it('fails the chain when a receipt records the hash of another envelope', async () => {
    const recorder = await sessionRecorder();
    await recorder.sign(keys.checkpoint);
    recorder.receiveRaw(0, 'f'.repeat(64));
    const result = await verify(recorder.exportProof());
    expect([failuresOf(result), detailOf(result).checkpointReceipts]).toEqual([
      { chain: 'checkpoint-receipt-mismatch' },
      null,
    ]);
  });

  it('fails the chain when a receipt records another signed checkpoint of the same proof', async () => {
    const recorder = await sessionRecorder();
    const first = await recorder.sign(keys.checkpoint);
    recorder.type('a');
    await recorder.sign(keys.checkpoint);
    recorder.receiveRaw(1, computeCheckpointEnvelopeHashV2(first));
    expect(failuresOf(await verify(recorder.exportProof()))).toEqual({ chain: 'checkpoint-receipt-mismatch' });
  });

  it('fails the chain when a receipt comes before the event its checkpoint signs', async () => {
    const recorder = await sessionRecorder();
    recorder.receiveRaw(0, 'f'.repeat(64));
    recorder.type('a');
    await recorder.sign(keys.checkpoint);
    expect(failuresOf(await verify(recorder.exportProof()))).toEqual({ chain: 'checkpoint-receipt-order' });
  });

  it('fails the chain when a receipt is itself the event its checkpoint signs', async () => {
    const recorder = await sessionRecorder();
    const eventIndex = recorder.receiveRaw(0, 'f'.repeat(64));
    await recorder.sign(keys.checkpoint, { eventIndex });
    expect(failuresOf(await verify(recorder.exportProof()))).toEqual({ chain: 'checkpoint-receipt-order' });
  });

  it('reports a receipt whose checkpoint is not in the proof, without failing or using it as a lower bound', async () => {
    const proof = cloneJson(session);
    proof.checkpoints = proof.checkpoints!.slice(0, 1);
    const result = await verify(proof);
    const { lowerBounds, missingCheckpointEventIndexes } = detailOf(result).checkpointReceipts!;
    expect([result.integrity, lowerBounds.map((bound) => bound.eventIndex), missingCheckpointEventIndexes]).toEqual([
      'proven',
      [sessionReceipts[0]],
      [sessionReceipts[1]],
    ]);
  });
});

describe('SEB attestations', () => {
  /** SEB の記録を 1 件持つ proof を検証する */
  async function verifyAttestation(
    attest: (recorder: V2Recorder) => Promise<unknown>,
    overrides: Overrides = {}
  ): Promise<SpecVerificationResult> {
    const recorder = new V2Recorder();
    recorder.language('c');
    recorder.type('a');
    await attest(recorder);
    return verify(recorder.exportProof(), overrides);
  }

  it('counts an attestation that passed every check and records its key', async () => {
    const result = await verify(session);
    expect(detailOf(result).sebAttestations).toEqual({
      count: 1,
      verifiedEventIndexes: [sessionSeb],
      untrustedEnvironmentEventIndexes: [],
    });
    expect(result.trust.keys).toContainEqual({
      role: 'seb-attestation',
      keyId: keys.checkpoint.keyId,
      status: 'trusted',
      anchor: expect.any(String),
    });
  });

  it.each([
    ['the root', (recorder: V2Recorder) => recorder.root],
    ['an event some way back', (recorder: V2Recorder) => recorder.events[0]!.hash],
  ])('accepts an attestation issued at %s', async (_name, chainHashOf) => {
    const result = await verifyAttestation((r) => r.attestSeb(keys.checkpoint, { chainHash: chainHashOf(r) }));
    expect(result.integrity).toBe('proven');
  });

  it('fails the chain when an attestation was issued for the chain of another proof', async () => {
    const result = await verifyAttestation((r) =>
      r.attestSeb(keys.checkpoint, { chainHash: casual.proof.events[1]!.hash })
    );
    expect([failuresOf(result), detailOf(result).sebAttestations]).toEqual([
      { chain: 'seb-attestation-chain-mismatch' },
      null,
    ]);
  });

  it('fails the chain when the signature does not cover the recorded payload', async () => {
    const result = await verifyAttestation((r) =>
      r.attestSeb(keys.checkpoint, {}, (envelope) => {
        envelope.payload.configKeyHash = '0'.repeat(64);
      })
    );
    expect(failuresOf(result)).toEqual({ chain: 'seb-attestation-invalid' });
  });

  it('fails the chain when the declared environment is not the environment of the signing key', async () => {
    const result = await verifyAttestation((r) => r.attestSeb(keys.checkpoint, { environment: 'staging' }));
    expect(failuresOf(result)).toEqual({ chain: 'seb-attestation-environment-mismatch' });
  });

  it('fails the chain and names the key when the signing key is not registered', async () => {
    const result = await verifyAttestation((r) => r.attestSeb({ ...otherKeys.checkpoint, keyId: 'unregistered-key' }));
    expect(failuresOf(result)).toEqual({ chain: 'seb-attestation-key-untrusted' });
    expect(result.trust.keys).toEqual([
      { role: 'seb-attestation', keyId: 'unregistered-key', status: 'unknown', anchor: expect.any(String) },
    ]);
  });

  it('fails the chain when the attestation was issued before the key became valid', async () => {
    const result = await verifyAttestation((r) =>
      r.attestSeb(keys.checkpoint, { serverTimestamp: '2025-12-31T23:59:59.000Z' })
    );
    expect(failuresOf(result)).toEqual({ chain: 'seb-attestation-key-untrusted' });
    expect(result.trust.keys.map((key) => key.status)).toEqual(['not-yet-valid']);
  });
});

describe('evidence signed by a key of an untrusted environment (#987)', () => {
  const staging = (): CheckpointPublicKey => ({ ...keys.checkpointEntry, environment: 'staging' });
  const contextWith = (key: CheckpointPublicKey, allowStaging: boolean): Overrides => ({
    trust: {
      checkpointKeys: [key],
      checkpointKeyEnvironments: trustedCheckpointKeyEnvironments({ allowStaging, allowBeta: false }),
      examAuthorityKeys: [],
    },
  });

  async function stagingProof(tamperReceipt = false): Promise<ExportedProofV2> {
    const recorder = await sessionRecorder();
    const envelope = await recorder.sign(keys.checkpoint);
    if (tamperReceipt) recorder.receiveRaw(0, 'f'.repeat(64));
    else recorder.receive(envelope);
    await recorder.attestSeb(keys.checkpoint, { environment: 'staging' });
    return recorder.exportProof();
  }

  it('counts neither the receipt nor the SEB attestation, without failing the proof', async () => {
    const result = await verify(await stagingProof(), contextWith(staging(), false));
    const { checkpointReceipts, sebAttestations } = detailOf(result);
    expect([result.integrity, checkpointReceipts, sebAttestations]).toEqual([
      'proven',
      { count: 1, lowerBounds: [], missingCheckpointEventIndexes: [], untrustedEnvironmentEventIndexes: [1] },
      { count: 1, verifiedEventIndexes: [], untrustedEnvironmentEventIndexes: [2] },
    ]);
    expect(result.trust.keys.map((key) => [key.role, key.untrustedEnvironment])).toEqual([
      ['session-token', 'staging'],
      ['checkpoint', 'staging'],
      ['seb-attestation', 'staging'],
    ]);
  });

  it('counts both when the staging environment is trusted (control)', async () => {
    const { checkpointReceipts, sebAttestations } = detailOf(
      await verify(await stagingProof(), contextWith(staging(), true))
    );
    expect([checkpointReceipts!.lowerBounds.length, sebAttestations!.verifiedEventIndexes]).toEqual([1, [2]]);
  });

  it('does not count an attestation of a key whose environment is not labelled', async () => {
    // 型では必須だが、呼び出し側が渡す registry に無いことはある
    const { environment: _environment, ...unlabelled } = keys.checkpointEntry;
    const context = contextWith(unlabelled as CheckpointPublicKey, true);
    const result = await verify(await stagingProof(), context);
    expect([result.integrity, detailOf(result).sebAttestations!.verifiedEventIndexes]).toEqual(['proven', []]);
  });

  it('still fails a receipt that does not match its checkpoint', async () => {
    const result = await verify(await stagingProof(true), contextWith(staging(), false));
    expect(failuresOf(result)).toEqual({ chain: 'checkpoint-receipt-mismatch' });
  });
});

describe('problem binding to exam-package@2', () => {
  let file: ExamPackageFileV2;
  let exam: ExamProofBlockV2;
  let proof: ExportedProofV2;

  beforeAll(async () => {
    ({ file, exam } = await examFixtureV2(keys, { seb: { configKeys: ['a'.repeat(64)] } }));
    const recorder = new V2Recorder({ exam });
    writeProgram(recorder);
    proof = recorder.exportProof();
  });

  it('is proven when the proof is bound to the package it was given', async () => {
    const result = await verify(proof, { examPackage: file });
    expect([result.integrity, result.checks.problemBinding]).toEqual(['proven', { status: 'pass' }]);
  });

  it('reports the identifiers and the time window of the package it is bound to', async () => {
    const result = await verify(proof, { examPackage: file });
    expect(detailOf(result).examBinding).toMatchObject({
      verifiedIds: { examId: file.examId, problemId: exam.problemId, variant: file.variant },
      timeBox: { releaseTime: file.releaseTime, deadline: file.deadline },
    });
  });

  it('reports the SEB requirement of the package it is bound to', async () => {
    const result = await verify(proof, { examPackage: file });
    expect(detailOf(result).examBinding).toMatchObject({ seb: { configKeys: ['a'.repeat(64)] } });
  });

  it('does not report the SEB requirement of a package it is not bound to', async () => {
    const other = await examFixtureV2(keys, { seb: { configKeys: ['b'.repeat(64)] } });
    const result = await verify(proof, { examPackage: other.file });
    expect(result.checks.problemBinding.status).toBe('fail');
    expect(detailOf(result).examBinding).not.toHaveProperty('seb');
  });

  it('stays unchecked and below proven when no package is given', async () => {
    const result = await verify(proof);
    expect([result.integrity, result.checks.problemBinding, result.limitations]).toEqual([
      'partial',
      { status: 'not-checked' },
      ['problem-package-not-provided'],
    ]);
  });

  it('says that the start is not bound for an exam without a proctor code, with or without its package (#1624)', async () => {
    const open = await examFixtureV2(keys, { startToken: NO_PROCTOR_CODE_START_TOKEN });
    const recorder = new V2Recorder({ exam: open.exam });
    writeProgram(recorder);
    const withPackage = await verify(recorder.exportProof(), { examPackage: open.file });
    const withoutPackage = await verify(recorder.exportProof());
    expect(withPackage.checks.problemBinding).toEqual({ status: 'pass' });
    expect(withPackage.limitations).toContain('exam-start-not-bound');
    expect(withoutPackage.limitations).toEqual(['problem-package-not-provided', 'exam-start-not-bound']);
  });

  it('does not list the unbound start for an exam with a proctor code', async () => {
    expect((await verify(proof, { examPackage: file })).limitations).not.toContain('exam-start-not-bound');
  });

  it('does not read an exam-package@1 file, and says which version it needs', async () => {
    const examPackage = loadFrozenFixture<unknown>('typing-proof-1/exam.package.json');
    const spec = await verify(proof, { examPackage });
    expect(failuresOf(spec)).toEqual({ problemBinding: 'exam-package-malformed' });
    expect(projectExamBinding({ proof, spec, examPackage })?.binding.reason).toBe(
      'the exam package is not a valid exam-package@2 file'
    );
  });

  it('fails when the SEB requirement of the package is removed', async () => {
    const result = await verify(proof, { examPackage: { ...file, seb: null } });
    expect(failuresOf(result)).toEqual({ problemBinding: 'exam-binding-invalid' });
  });

  it('fails when the package is the bound one but its signature is not the signature of the authority', async () => {
    const signature = (file.signature.startsWith('a') ? 'b' : 'a') + file.signature.slice(1);
    const result = await verify(proof, { examPackage: { ...file, signature } });
    expect(failuresOf(result)).toEqual({ problemBinding: 'exam-binding-invalid' });
  });

  it('fails when the package is a correctly signed package of another exam', async () => {
    const other = await examFixtureV2(keys);
    expect(failuresOf(await verify(proof, { examPackage: other.file }))).toEqual({
      problemBinding: 'exam-binding-invalid',
    });
  });

  it('fails when the recorded problem is not the one in the package', async () => {
    const recorder = new V2Recorder({ exam: { ...exam, problemContentHash: 'b'.repeat(64) } });
    writeProgram(recorder);
    expect(failuresOf(await verify(recorder.exportProof(), { examPackage: file }))).toEqual({
      problemBinding: 'exam-binding-invalid',
    });
  });

  it('fails when a language outside the allowed ones was used', async () => {
    const recorder = new V2Recorder({ exam });
    recorder.language('python');
    recorder.language('c');
    expect(failuresOf(await verify(recorder.exportProof(), { examPackage: file }))).toEqual({
      problemBinding: 'exam-language-not-allowed',
    });
  });
});
