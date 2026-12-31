/**
 * 授業・課題の答案に残った SEB の記録と、配布物 (`.tcclass`) の Config Key の照合のテスト (#1639 / ADR-1051)。
 *
 * アプリと同じ順 (検証 → 配布物との照合 → SEB の照合) で通す。期待するハッシュは shared の関数を使わず `node:crypto` で計算する。
 * 式と 4 つの code の優先順は、試験と共通の `sebEvidence.test.ts` が見る。
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  EXAM_BUNDLE_SCHEMA,
  checkClassAttachments,
  collectSebRecords,
  encodeClassPackage,
  projectSpecResult,
  readClassPackage,
  sourceSha256,
  verifyProofBySpec,
  withClassSebEvidence,
  type AnyClassPackage,
  type ClassAttachmentCheck,
  type ClassPackageInput,
  type SpecVerificationContext,
  type StoredEvent,
} from '../index.js';
import { createTestKeys, testContext, type TestKeys } from './fixtures/recordedProofFixtures.js';
import { V2Recorder } from './fixtures/typingProofV2Fixtures.js';

const FROZEN = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'frozen-proofs');

const CLASS_ID = '第 7 週/a';
const urlOf = (classId: string): string =>
  `https://typedcode.dev/seb/w/class/${encodeURIComponent(classId)}/classroom-seb?sebNonce=n1`;
const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);
/** 配布物に無い Config Key */
const KEY_OTHER = 'c'.repeat(64);

function packageOf(overrides: Partial<ClassPackageInput> = {}): AnyClassPackage {
  const json = encodeClassPackage({
    classId: CLASS_ID,
    allowed: { languages: ['c'] },
    bundle: { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'sum', statement: '# 合計' }] },
    seb: { configKeys: [KEY_A, KEY_B] },
    ...overrides,
  });
  const read = readClassPackage(JSON.parse(json));
  if (!read.ok) throw new Error(`fixture: ${read.reason}`);
  return read.package;
}

let keys: TestKeys;
beforeAll(async () => {
  keys = await createTestKeys();
});

/** 授業の答案。`record` は言語を決めた直後に呼ぶ (最初の記録はイベント 1)。雛形も教材も無いので、問題は分からない */
async function answer(record: (recorder: V2Recorder) => unknown = () => undefined) {
  const recorder = new V2Recorder({ mode: 'class' });
  recorder.language('c');
  await record(recorder);
  recorder.type('a');
  return recorder.exportProof();
}

const attest = (
  recorder: V2Recorder,
  configKey: string,
  { url = urlOf(CLASS_ID), ...overrides }: { url?: string; environment?: string } = {},
  tamper?: Parameters<V2Recorder['attestSeb']>[2]
): Promise<number> =>
  recorder.attestSeb(
    keys.checkpoint,
    { url, configKeyHash: createHash('sha256').update(`${url}${configKey}`).digest('hex'), ...overrides },
    tamper
  );

/** `problem` は、答案と同じフォルダの一覧 (`attachments.json`) が挙げる問題。省くと一覧が無い */
async function compare(
  proof: unknown,
  classPackage: AnyClassPackage,
  { problem, ...context }: Partial<SpecVerificationContext> & { problem?: { classId: string; problemId: string } } = {}
): Promise<ClassAttachmentCheck> {
  const verification = await verifyProofBySpec(proof, testContext(keys, { mode: 'fast', ...context }));
  const events = (proof as { proof: { events: StoredEvent[] } }).proof.events;
  const { integrityValid } = projectSpecResult({ proof, events, spec: verification }).result;
  const tab = {
    ...problem,
    proof: 'a_proof.json',
    source: 'a.c',
    materials: [{ path: 'input.txt', size: 1, sha256: sourceSha256('1') }],
    outputs: { status: 'none' },
  };
  const [check] = checkClassAttachments({
    proofs: [{ path: 'a_proof.json', proof }],
    attachments: problem
      ? [{ path: 'attachments.json', manifest: { schema: 'tcclass-attachments/2', tabs: [tab] } }]
      : [],
    classPackage,
  });
  return withClassSebEvidence(check!, collectSebRecords({ verification, integrityValid, events }), classPackage);
}

const notApplicable = (code: string) => ({ status: 'not-applicable', code });

describe('matching the SEB records of a class answer against the Config Keys of the class package (#1639)', () => {
  it('returns seb-match with the event when the record is made from a Config Key of the package', async () => {
    const { seb } = await compare(await answer((r) => attest(r, KEY_B)), packageOf());

    expect(seb).toEqual({
      status: 'evaluated',
      code: 'seb-match',
      matchedEventIndexes: [1],
      mismatchedEventIndexes: [],
      absentEventIndexes: [],
      untrustedEnvironmentEventIndexes: [],
    });
  });

  it.each<[string, (recorder: V2Recorder) => unknown, object]>([
    [
      'seb-config-key-mismatch',
      async (r) => {
        await attest(r, KEY_A);
        await attest(r, KEY_OTHER);
      },
      { matchedEventIndexes: [1], mismatchedEventIndexes: [2] },
    ],
    ['seb-not-recorded', () => undefined, { matchedEventIndexes: [], mismatchedEventIndexes: [] }],
    ['seb-opened-outside', (r) => r.record({ type: 'sebAbsent', data: {} }), { absentEventIndexes: [1] }],
  ])('returns %s', async (code, record, indexes) => {
    const { seb } = await compare(await answer(record), packageOf());

    expect(seb).toMatchObject({ status: 'evaluated', code, ...indexes });
  });

  it('gives the same result whether or not the problem of the answer is known', async () => {
    const proof = await answer((r) => attest(r, KEY_OTHER));
    const unknown = await compare(proof, packageOf());
    const known = await compare(proof, packageOf(), { problem: { classId: CLASS_ID, problemId: 'sum' } });

    expect([unknown.code, known.code]).toEqual(['unidentified', 'mismatch']);
    expect(known.seb).toEqual(unknown.seb);
    expect(known.seb?.code).toBe('seb-config-key-mismatch');
  });

  it('never puts the URL or the hash of a record, which the student can write, into the result', async () => {
    const { seb } = await compare(await answer((r) => attest(r, KEY_OTHER)), packageOf());

    expect(JSON.stringify(seb)).not.toMatch(/https:|[0-9a-f]{64}/);
  });
});

describe('answers with nothing to match (#1639)', () => {
  it.each<[string, (recorder: V2Recorder) => unknown]>([
    ['a SEB record', (r) => attest(r, KEY_OTHER)],
    ['a record of opening outside SEB', (r) => r.record({ type: 'sebAbsent', data: {} })],
    ['no record', () => undefined],
  ])('says that the package does not specify SEB for an answer with %s', async (_label, record) => {
    const { seb } = await compare(await answer(record), packageOf({ seb: undefined }));

    expect(seb).toEqual(notApplicable('seb-not-specified'));
  });

  it('says that the spec does not record SEB, instead of a missing record', async () => {
    const proof = JSON.parse(readFileSync(join(FROZEN, 'exam-v1.proof.json'), 'utf-8')) as unknown;

    expect((await compare(proof, packageOf())).seb).toEqual(notApplicable('seb-unsupported-spec'));
  });

  it.each([
    ['another class', { classId: 'week-9', problemId: 'sum' }],
    ['a problem the package does not have', { classId: CLASS_ID, problemId: 'sort' }],
  ])('does not match an answer to %s, whatever its records say', async (_label, problem) => {
    const proofs = await Promise.all([
      answer(),
      answer((r) => attest(r, KEY_OTHER)),
      answer((r) => r.record({ type: 'sebAbsent', data: {} })),
    ]);
    for (const proof of proofs) {
      const check = await compare(proof, packageOf(), { problem });
      expect([check.code, check.seb]).toEqual(['problem-mismatch', notApplicable('seb-other-package')]);
    }
  });

  it('takes an answer of an unknown problem as one of another package when it was recorded in another class', async () => {
    const proof = await answer((r) => attest(r, KEY_OTHER, { url: urlOf('week-9') }));

    expect((await compare(proof, packageOf())).seb).toEqual(notApplicable('seb-other-package'));
  });

  it('does not let the URL excuse an answer whose problem is in the package', async () => {
    const proof = await answer((r) => attest(r, KEY_OTHER, { url: urlOf('week-9') }));
    const { seb } = await compare(proof, packageOf(), { problem: { classId: CLASS_ID, problemId: 'sum' } });

    expect(seb?.code).toBe('seb-config-key-mismatch');
  });

  it.each([
    'https://typedcode.dev/class?sebNonce=n1',
    'https://typedcode.dev/w/class/%E0%A4%A/classroom-seb',
    'not a url',
  ])('still matches a record whose URL names no class (%s)', async (url) => {
    const { seb } = await compare(await answer((r) => attest(r, KEY_OTHER, { url })), packageOf());

    expect(seb?.code).toBe('seb-config-key-mismatch');
  });
});

describe('records of a class answer that do not count (#1639)', () => {
  it('leaves out the records signed by a key of an untrusted environment, and tells which they are', async () => {
    const proof = await answer(async (r) => {
      await attest(r, KEY_A, { environment: 'staging' });
      await attest(r, KEY_OTHER, { environment: 'staging' });
    });
    const staging = { ...keys.checkpointEntry, environment: 'staging' as const };
    const trust = { ...testContext(keys).trust, checkpointKeys: [staging] };

    expect((await compare(proof, packageOf(), { trust })).seb).toMatchObject({
      code: 'seb-not-recorded',
      matchedEventIndexes: [],
      mismatchedEventIndexes: [],
      untrustedEnvironmentEventIndexes: [1, 2],
    });
  });

  it.each<[string, () => Promise<unknown>, Partial<SpecVerificationContext>?]>([
    [
      'the signature of the record is wrong',
      () =>
        answer((r) =>
          attest(r, KEY_A, {}, (envelope) => {
            envelope.payload.nonce = 'other';
          })
        ),
    ],
    [
      'the key of the record is unknown',
      () => answer((r) => attest(r, KEY_A)),
      {
        trust: {
          checkpointKeys: [],
          checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
          examAuthorityKeys: [],
        },
      },
    ],
    [
      'the record names a chain hash of another answer',
      () => answer((r) => r.attestSeb(keys.checkpoint, { chainHash: 'f'.repeat(64) })),
    ],
    [
      'the content was replaced after the recording',
      async () => {
        const proof = await answer((r) => attest(r, KEY_A));
        return { ...proof, content: `${proof.content}x` };
      },
    ],
  ])('says nothing about SEB when %s', async (_label, proof, context) => {
    const check = await compare(await proof(), packageOf(), context);

    expect(check.code).toBe('unidentified');
    expect(check).not.toHaveProperty('seb');
  });
});
