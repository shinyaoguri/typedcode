/**
 * SEB の記録と問題パッケージの Config Key の照合 `summarizeSebEvidence` と、受理要件 `applySebPolicy` のテスト (#1053 / ADR-0064)。
 *
 * 検証した proof から照合する順 (アプリと同じ) で見る。期待するハッシュは shared の関数を使わず `node:crypto` で計算する
 * (同じ関数で作ると、式を間違えても合う)。記録の署名・鍵・`chainHash` の検査は `typingProofV2Verifier.test.ts` が見る。
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SEB_VIOLATION_MESSAGES,
  applySebPolicy,
  normalizeAcceptancePolicy,
  projectSpecResult,
  summarizeSebEvidence,
  verifyProofBySpec,
  type AcceptancePolicyResult,
  type ExamPackageFileV2,
  type SebEvidence,
  type SebViolationCode,
  type SpecVerificationContext,
  type StoredEvent,
} from '../index.js';
import type { ExamProofBlockV2, ExportedProofV2 } from '../types.js';
import { createV1TestKeys, v1Context, type V1TestKeys } from './fixtures/typingProofV1Fixtures.js';
import { V2Recorder, examFixtureV2 } from './fixtures/typingProofV2Fixtures.js';

// happy-dom の URL は file: を扱えないので、パスは node:path で組み立てる
const FROZEN = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'frozen-proofs');
const frozen = (name: string): unknown => JSON.parse(readFileSync(join(FROZEN, name), 'utf-8'));

const URL_1 = 'https://typedcode.dev/seb/w/exam/v2-exam?sebNonce=n1';
const URL_2 = 'https://typedcode.dev/seb/w/exam/v2-exam?sebNonce=n2';
const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);
/** 配布物に無い Config Key */
const KEY_OTHER = 'c'.repeat(64);

/** SEB が返す Config Key のハッシュ (ADR-0064): SHA-256(URL + Config Key) の小文字 16 進 */
const sebHash = (url: string, configKey: string): string =>
  createHash('sha256')
    .update(url + configKey, 'utf8')
    .digest('hex');

let keys: V1TestKeys;
/** Config Key を 2 つ指定した問題パッケージ */
let file: ExamPackageFileV2;
let exam: ExamProofBlockV2;

beforeAll(async () => {
  keys = await createV1TestKeys();
  ({ file, exam } = await examFixtureV2(keys, { seb: { configKeys: [KEY_A, KEY_B] } }));
});

/** 試験の proof を記録する。`record` は言語を決めた直後に呼ぶ (最初の記録はイベント 1) */
async function examProof(
  record: (recorder: V2Recorder) => unknown = () => undefined,
  block: ExamProofBlockV2 = exam
): Promise<ExportedProofV2> {
  const recorder = new V2Recorder({ exam: block });
  recorder.language('c');
  await record(recorder);
  recorder.type('a');
  return recorder.exportProof();
}

const attest = (recorder: V2Recorder, configKey: string, url = URL_1): Promise<number> =>
  recorder.attestSeb(keys.checkpoint, { url, configKeyHash: sebHash(url, configKey) });

/** アプリと同じ順に、検証してから照合する。`examPackage: undefined` はパッケージを渡していない */
async function summarize(
  proof: unknown,
  { examPackage = file, ...overrides }: Partial<SpecVerificationContext> & { examPackage?: unknown } = {}
): Promise<SebEvidence | null> {
  const given = examPackage === NO_PACKAGE ? undefined : examPackage;
  const verification = await verifyProofBySpec(
    proof,
    v1Context(keys, { mode: 'fast', examPackage: given, ...overrides })
  );
  const events = (proof as { proof: { events: StoredEvent[] } }).proof.events;
  const { integrityValid } = projectSpecResult({ proof, events, spec: verification }).result;
  return summarizeSebEvidence({ verification, integrityValid, examPackageProvided: given !== undefined, events });
}
const NO_PACKAGE = Symbol('no exam package');

describe('matching the SEB records against the Config Keys of the exam package', () => {
  it('returns seb-match when the recorded hash is made from the recorded URL and a Config Key of the package', async () => {
    expect(await summarize(await examProof((r) => attest(r, KEY_A)))).toEqual({
      status: 'evaluated',
      code: 'seb-match',
      matchedEventIndexes: [1],
      mismatchedEventIndexes: [],
      absentEventIndexes: [],
      untrustedEnvironmentEventIndexes: [],
    });
  });

  it('returns seb-config-key-mismatch when the recorded hash is made from a Config Key the package does not list', async () => {
    expect(await summarize(await examProof((r) => attest(r, KEY_OTHER)))).toMatchObject({
      code: 'seb-config-key-mismatch',
      matchedEventIndexes: [],
      mismatchedEventIndexes: [1],
    });
  });

  it('returns seb-not-recorded when the chain has no SEB record', async () => {
    expect(await summarize(await examProof())).toMatchObject({ status: 'evaluated', code: 'seb-not-recorded' });
  });

  it('returns seb-opened-outside when the chain records that the exam was opened outside SEB', async () => {
    expect(await summarize(await examProof((r) => r.record({ type: 'sebAbsent', data: {} })))).toMatchObject({
      code: 'seb-opened-outside',
      absentEventIndexes: [1],
    });
  });

  it('accepts a record made from any one of the listed Config Keys', async () => {
    expect((await summarize(await examProof((r) => attest(r, KEY_B))))?.code).toBe('seb-match');
  });

  it('leaves the fragment out of the URL, as SEB does', async () => {
    const proof = await examProof((r) =>
      r.attestSeb(keys.checkpoint, { url: `${URL_1}#L10`, configKeyHash: sebHash(URL_1, KEY_A) })
    );
    expect((await summarize(proof))?.code).toBe('seb-match');
  });

  it('does not match a hash that was made for another URL', async () => {
    const proof = await examProof((r) =>
      r.attestSeb(keys.checkpoint, { url: URL_1, configKeyHash: sebHash(URL_2, KEY_A) })
    );
    expect((await summarize(proof))?.code).toBe('seb-config-key-mismatch');
  });

  it('returns a mismatch when a single one of several records does not match', async () => {
    const proof = await examProof(async (r) => {
      await attest(r, KEY_A);
      await attest(r, KEY_OTHER, URL_2);
      await attest(r, KEY_B);
    });
    expect(await summarize(proof)).toMatchObject({
      code: 'seb-config-key-mismatch',
      matchedEventIndexes: [1, 3],
      mismatchedEventIndexes: [2],
    });
  });

  it('puts an opening outside SEB above a mismatching and a matching record', async () => {
    const proof = await examProof(async (r) => {
      await attest(r, KEY_A);
      await attest(r, KEY_OTHER);
      r.record({ type: 'sebAbsent', data: {} });
    });
    expect((await summarize(proof))?.code).toBe('seb-opened-outside');
  });

  it('does not count a record signed by a key of an untrusted environment, whether or not it matches', async () => {
    const staging = { ...keys.checkpointEntry, environment: 'staging' as const };
    const proof = await examProof(async (r) => {
      for (const key of [KEY_A, KEY_OTHER]) {
        await r.attestSeb(keys.checkpoint, {
          url: URL_1,
          configKeyHash: sebHash(URL_1, key),
          environment: 'staging',
        });
      }
    });
    const trust = { ...v1Context(keys).trust, checkpointKeys: [staging] };
    expect(await summarize(proof, { trust })).toEqual({
      status: 'evaluated',
      code: 'seb-not-recorded',
      matchedEventIndexes: [],
      mismatchedEventIndexes: [],
      absentEventIndexes: [],
      untrustedEnvironmentEventIndexes: [1, 2],
    });
  });
});

describe('proofs with nothing to match', () => {
  it.each([
    ['legacy 1.2.0', 'exam-v1.proof.json'],
    ['typing-proof@1', 'typing-proof-1/casual.proof.json'],
  ])('says that the spec does not record SEB for a %s proof, with or without an exam package', async (_spec, name) => {
    const expected = { status: 'not-applicable', code: 'seb-unsupported-spec' };
    const proof = frozen(name);
    expect([await summarize(proof), await summarize(proof, { examPackage: NO_PACKAGE })]).toEqual([expected, expected]);
  });

  it('says that no exam package was given, even though the proof has SEB records', async () => {
    const proof = await examProof((r) => attest(r, KEY_A));
    expect(await summarize(proof, { examPackage: NO_PACKAGE })).toEqual({
      status: 'not-applicable',
      code: 'seb-package-not-provided',
    });
  });

  it('does not use the Config Keys of a package whose signature was not verified', async () => {
    // 記録に合う Config Key に書き換えたパッケージ。渡された値を信じると「一致」になる
    const proof = await examProof((r) => attest(r, KEY_OTHER));
    expect(await summarize(proof, { examPackage: { ...file, seb: { configKeys: [KEY_OTHER] } } })).toEqual({
      status: 'not-applicable',
      code: 'seb-binding-not-verified',
    });
  });

  it('does not use the Config Keys of a correctly signed package of another exam', async () => {
    const other = await examFixtureV2(keys, { seb: { configKeys: [KEY_OTHER] } });
    const proof = await examProof((r) => attest(r, KEY_OTHER));
    expect((await summarize(proof, { examPackage: other.file }))?.code).toBe('seb-binding-not-verified');
  });

  it('says that the binding is not verified when the proof has no exam block', async () => {
    const recorder = new V2Recorder();
    recorder.language('c');
    expect((await summarize(recorder.exportProof()))?.code).toBe('seb-binding-not-verified');
  });

  it('says that the package does not specify SEB, whatever the proof records', async () => {
    const open = await examFixtureV2(keys, { seb: null });
    const proof = await examProof((r) => attest(r, KEY_A), open.exam);
    expect(await summarize(proof, { examPackage: open.file })).toEqual({
      status: 'not-applicable',
      code: 'seb-not-specified',
    });
  });
});

describe('proofs whose records cannot be trusted', () => {
  it('says nothing when the integrity check failed, even if the chain and its SEB records pass', async () => {
    // チェーンを壊すと SEB の記録の内訳ごと無くなる。記録の検査は通るように、最終の内容だけを変える
    const proof = await examProof((r) => attest(r, KEY_A));
    proof.content += 'x';
    expect(await summarize(proof)).toBeNull();
  });

  it('says nothing about a legacy proof whose integrity check failed', async () => {
    const proof = frozen('exam-v1.proof.json') as { content: string };
    proof.content += 'x';
    expect(await summarize(proof)).toBeNull();
  });

  it('says nothing when the version is not supported', async () => {
    const proof = { ...(await examProof((r) => attest(r, KEY_A))), specVersion: 99 };
    expect(await summarize(proof)).toBeNull();
  });

  it.each<[string, () => Promise<unknown>, Partial<SpecVerificationContext>]>([
    [
      'the version is not supported',
      async () => ({ ...(await examProof((r) => attest(r, KEY_A))), specVersion: 99 }),
      {},
    ],
    [
      'the chain is broken, so the records were not checked',
      async () => {
        const proof = await examProof((r) => attest(r, KEY_A));
        proof.proof.events.at(-1)!.data = 'b';
        return proof;
      },
      {},
    ],
    [
      'the verification stopped at the event limit',
      () => examProof((r) => attest(r, KEY_A)),
      { limits: { maxEvents: 1 } },
    ],
  ])('says nothing even if the caller claims integrity, when %s', async (_label, proof, overrides) => {
    // 呼び出し側が integrityValid を取り違えても、検査していない記録を照合しない (fail-closed)
    const given = await proof();
    const verification = await verifyProofBySpec(
      given,
      v1Context(keys, { mode: 'fast', examPackage: file, ...overrides })
    );
    const events = (given as { proof: { events: StoredEvent[] } }).proof.events;
    expect(summarizeSebEvidence({ verification, integrityValid: true, examPackageProvided: true, events })).toBeNull();
  });

  it('says nothing when the verification did not start because of the event limit', async () => {
    const proof = await examProof((r) => attest(r, KEY_A));
    expect(await summarize(proof, { examPackage: NO_PACKAGE, limits: { maxEvents: 1 } })).toBeNull();
  });
});

describe('the SEB requirement', () => {
  const policy = (overrides: Partial<AcceptancePolicyResult> = {}): AcceptancePolicyResult => ({
    applied: normalizeAcceptancePolicy({}),
    evaluated: true,
    violations: [],
    ...overrides,
  });
  const evaluated = (code: 'seb-match' | 'seb-opened-outside' | 'seb-config-key-mismatch' | 'seb-not-recorded') =>
    ({
      status: 'evaluated',
      code,
      matchedEventIndexes: [],
      mismatchedEventIndexes: [],
      absentEventIndexes: [],
      untrustedEnvironmentEventIndexes: [],
    }) satisfies SebEvidence;
  const VIOLATIONS: Record<SebViolationCode, SebEvidence> = {
    'seb-opened-outside': evaluated('seb-opened-outside'),
    'seb-config-key-mismatch': evaluated('seb-config-key-mismatch'),
    'seb-not-recorded': evaluated('seb-not-recorded'),
    'seb-unsupported-spec': { status: 'not-applicable', code: 'seb-unsupported-spec' },
    'seb-package-not-provided': { status: 'not-applicable', code: 'seb-package-not-provided' },
    'seb-binding-not-verified': { status: 'not-applicable', code: 'seb-binding-not-verified' },
    'seb-not-specified': { status: 'not-applicable', code: 'seb-not-specified' },
  };

  it('returns the same policy result when SEB is not required, whatever the evidence says', () => {
    const before = policy();
    expect(applySebPolicy(before, VIOLATIONS['seb-opened-outside'], { requireSeb: false })).toBe(before);
  });

  it('accepts a match', () => {
    expect(applySebPolicy(policy(), evaluated('seb-match'), { requireSeb: true })).toEqual({
      ...policy(),
      sebApplied: { requireSeb: true },
    });
  });

  it.each(Object.keys(VIOLATIONS) as SebViolationCode[])('rejects %s with its own code and message', (code) => {
    const result = applySebPolicy(policy(), VIOLATIONS[code], { requireSeb: true });
    expect(result.violations).toEqual([{ code, message: SEB_VIOLATION_MESSAGES[code] }]);
  });

  it('gives every code a readable message of its own', () => {
    const messages = Object.values(SEB_VIOLATION_MESSAGES);
    expect(new Set(messages).size).toBe(Object.keys(VIOLATIONS).length);
    for (const message of messages) expect(message).toMatch(/^SEB is required but \S/);
  });

  it('keeps the violations of the other requirements in front', () => {
    const before = policy({ violations: [{ code: 'signed-checkpoints-missing', message: 'm' }] });
    const result = applySebPolicy(before, VIOLATIONS['seb-not-recorded'], { requireSeb: true });
    expect(result.violations.map((v) => v.code)).toEqual(['signed-checkpoints-missing', 'seb-not-recorded']);
  });

  it('adds no violation when the policy was not evaluated', () => {
    const result = applySebPolicy(policy({ evaluated: false }), null, { requireSeb: true });
    expect([result.evaluated, result.violations, result.sebApplied]).toEqual([false, [], { requireSeb: true }]);
  });

  it('throws instead of accepting when an evaluated policy comes without evidence', () => {
    expect(() => applySebPolicy(policy(), null, { requireSeb: true })).toThrow('SEB evidence is required');
  });
});
