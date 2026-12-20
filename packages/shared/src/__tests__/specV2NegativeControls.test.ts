/**
 * typing-proof@1 と @2 を混ぜた組と、識別子だけの書き換えが成功しないこと (#1140、system-spec §4.12、ADR-0053 §3)。
 *
 * - token・署名 cp・問題パッケージは、もう片方の版のものを受けない (署名が正しくても)
 * - `kind` か `specVersion` だけを書き換えた証拠は、どちらの版の検査・式にも合わない
 *
 * proof 全体を `typing-proof@2` の検証器に読ませた結果は `typingProofV2Verifier.test.ts` が持つ。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyProofBySpec, type SpecVerificationResult } from '../index.js';
import {
  computeEventHashV1,
  computeFinalHashV1,
  computeRootV1,
  type FinalHashInputV1,
  type RootInputV1,
} from '../specs/typingProofV1/formulas.js';
import {
  createSessionTokenV1,
  createSignedCheckpointV1,
  verifySessionTokenV1,
  verifySignedCheckpointV1,
} from '../specs/typingProofV1/payloads.js';
import {
  computeEventHashV2,
  computeFinalHashV2,
  computeRootV2,
  createSessionTokenV2,
  createSignedCheckpointV2,
  verifySessionTokenV2,
  verifySignedCheckpointV2,
  type RootInputV2,
} from '../specs/typingProofV2/index.js';
import { frozenContext } from './fixtures/frozenProofFixtures.js';
import {
  CHECKPOINT_PAYLOAD,
  EXAM_ROOT,
  NONE_ROOT,
  TOKEN_PAYLOAD,
  asV1Payload,
  rejectionOf,
  sampleProof,
  withField,
  withoutKey,
  type Json,
} from './specV2Samples.js';

const V1_VECTOR_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'spec-vectors', 'typing-proof-1');

// ============================================================================
// token と署名 cp
// ============================================================================

type Verify = (envelope: unknown, publicKey: CryptoKey) => Promise<{ valid: boolean; code?: string }>;
type SpecName = 'session-token' | 'signed-checkpoint';

describe('signed envelopes of one version do not stand in for the other', () => {
  let publicKey: CryptoKey;
  const envelopes = {} as Record<`${SpecName}@${1 | 2}`, Json>;
  const verifiers: Record<`${SpecName}@${1 | 2}`, Verify> = {
    'session-token@1': verifySessionTokenV1,
    'session-token@2': verifySessionTokenV2,
    'signed-checkpoint@1': verifySignedCheckpointV1,
    'signed-checkpoint@2': verifySignedCheckpointV2,
  };

  beforeAll(async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    publicKey = pair.publicKey;
    const signer = { keyId: 'mixing-key', privateKey: pair.privateKey };
    const made = {
      'session-token@1': await createSessionTokenV1(asV1Payload(TOKEN_PAYLOAD) as never, signer),
      'session-token@2': await createSessionTokenV2(TOKEN_PAYLOAD, signer),
      'signed-checkpoint@1': await createSignedCheckpointV1(asV1Payload(CHECKPOINT_PAYLOAD) as never, signer),
      'signed-checkpoint@2': await createSignedCheckpointV2(CHECKPOINT_PAYLOAD, signer),
    };
    Object.assign(envelopes, made);
  });

  it.each(['session-token@1', 'session-token@2', 'signed-checkpoint@1', 'signed-checkpoint@2'] as const)(
    'verifies %s as itself (positive control)',
    async (spec) => {
      expect((await verifiers[spec](envelopes[spec], publicKey)).valid).toBe(true);
    }
  );

  it.each([
    ['session-token@1', 'session-token@2'],
    ['session-token@2', 'session-token@1'],
    ['signed-checkpoint@1', 'signed-checkpoint@2'],
    ['signed-checkpoint@2', 'signed-checkpoint@1'],
  ] as const)('rejects a validly signed %s as %s', async (made, readAs) => {
    expect(await verifiers[readAs](envelopes[made], publicKey)).toEqual({
      valid: false,
      code: 'spec-version-mismatch',
    });
  });

  it.each([
    ['session-token@1', 'session-token@2', 2],
    ['session-token@2', 'session-token@1', 1],
    ['signed-checkpoint@1', 'signed-checkpoint@2', 2],
    ['signed-checkpoint@2', 'signed-checkpoint@1', 1],
  ] as const)('rejects %s read as %s after only its specVersion is rewritten', async (made, readAs, specVersion) => {
    const renamed = withField(envelopes[made], 'payload.specVersion', specVersion);
    expect(await verifiers[readAs](renamed, publicKey)).toEqual({ valid: false, code: 'proof-spec-mismatch' });
  });

  it.each([
    ['session-token@2', 'signed-checkpoint@2', 'signed-checkpoint'],
    ['signed-checkpoint@2', 'session-token@2', 'session-token'],
  ] as const)('rejects %s read as %s after only its kind is rewritten', async (made, readAs, kind) => {
    const renamed = withField(envelopes[made], 'payload.kind', kind);
    expect(await verifiers[readAs](renamed, publicKey)).toEqual({ valid: false, code: 'key-set-mismatch' });
  });

  it.each(['session-token@2', 'signed-checkpoint@2'] as const)(
    'rejects a @1 payload fully rewritten into %s because the signature covers the identifiers',
    async (spec) => {
      const made = envelopes[spec.replace('@2', '@1') as 'session-token@1'];
      const rewritten = { ...made, payload: (envelopes[spec] as { payload: Json }).payload };
      expect(await verifiers[spec](rewritten, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
    }
  );
});

// ============================================================================
// 問題パッケージ
// ============================================================================

describe('exam packages of one version do not anchor the root of the other', () => {
  const REJECTED = { code: 'anchor-invalid', path: 'anchor.packageSpec' };

  it('rejects an exam-package@1 anchor in a typing-proof@2 root', () => {
    const input = withField(EXAM_ROOT as Json, 'anchor.packageSpec', 'exam-package@1');
    expect(rejectionOf(() => computeRootV2(input as unknown as RootInputV2))).toEqual(REJECTED);
  });

  it('rejects an exam-package@2 anchor in a typing-proof@1 root', () => {
    expect(rejectionOf(() => computeRootV1(EXAM_ROOT as unknown as RootInputV1))).toEqual(REJECTED);
  });
});

// ============================================================================
// proof の識別子だけの書き換え
// ============================================================================

describe('a typing-proof@2 proof renamed to another spec', () => {
  const proof = sampleProof();
  const verify = (changes: object): Promise<SpecVerificationResult> =>
    verifyProofBySpec({ ...proof, ...changes }, frozenContext({ mode: 'fast' }));
  const ranNoCheck = (result: SpecVerificationResult) =>
    Object.values(result.checks).every((check) => check.status === 'not-checked');

  it('is reproduced by the @2 formulas before the renaming (positive control)', () => {
    const data = proof.typingProofData;
    expect({
      root: computeRootV2(NONE_ROOT),
      events: proof.proof.events.map((event) => computeEventHashV2(event)),
      final: computeFinalHashV2(data),
    }).toEqual({
      root: data.initialEventChainHash,
      events: proof.proof.events.map((event) => event.hash),
      final: proof.typingProofHash,
    });
  });

  it('is malformed as typing-proof@1 after only its specVersion is rewritten', async () => {
    const result = await verify({ specVersion: 1 });
    expect(result.support).toEqual({
      status: 'malformed',
      declared: { kind: 'typing-proof', specVersion: 1 },
      code: 'structure-invalid',
    });
  });

  it('runs no check after only its specVersion is rewritten', async () => {
    expect(ranNoCheck(await verify({ specVersion: 1 }))).toBe(true);
  });

  it('is unsupported after only its kind is rewritten', async () => {
    expect((await verify({ kind: 'session-token' })).support.status).toBe('unsupported');
  });

  it('keeps a root that the @1 formula does not reproduce', () => {
    expect(computeRootV1(NONE_ROOT)).not.toBe(proof.typingProofData.initialEventChainHash);
  });

  it('keeps a final hash that the @1 formula does not reproduce', () => {
    expect(computeFinalHashV1(proof.typingProofData)).not.toBe(proof.typingProofHash);
  });

  it('is verified by the typing-proof@2 rules under its own name (positive control, independently hashed)', async () => {
    const result = await verify({});
    expect({ support: result.support, integrity: result.integrity }).toEqual({
      support: { status: 'supported', spec: 'typing-proof@2', declared: { kind: 'typing-proof', specVersion: 2 } },
      integrity: 'proven',
    });
  });
});

describe('typing-proof@1 evidence read as typing-proof@2', () => {
  // `@1` の凍結した固定ベクタを、「`specVersion` だけを 2 に書き換えた proof」の証拠として読む
  const load = (name: string) => JSON.parse(readFileSync(join(V1_VECTOR_DIR, name), 'utf8')) as unknown;
  const roots = (load('root.json') as { cases: { input: Json; root: string }[] }).cases;
  const events = (load('event.json') as { events: { event: Json; hash: string }[] }).events;
  const final = load('final.json') as { input: FinalHashInputV1; finalHash: string };

  it.each(roots.filter(({ input }) => input.mode !== 'exam').map(({ input, root }) => [input.mode, input, root]))(
    'does not reproduce the recorded %s root',
    (_mode, input, root) => {
      expect(computeRootV2(input as unknown as RootInputV2)).not.toBe(root);
    }
  );

  it('rejects the exam root because it names exam-package@1', () => {
    const exam = roots.find(({ input }) => input.mode === 'exam')!;
    expect(rejectionOf(() => computeRootV2(exam.input as unknown as RootInputV2))).toEqual({
      code: 'anchor-invalid',
      path: 'anchor.packageSpec',
    });
  });

  it('rejects every recorded event because it carries a PoSW', () => {
    expect(events.map(({ event }) => rejectionOf(() => computeEventHashV2(event)))).toEqual(
      events.map(() => ({ code: 'key-set-mismatch', path: 'posw' }))
    );
  });

  it('does not reproduce the recorded event hashes after the PoSW is removed and edit is added', () => {
    const edit = { kind: 'type', group: 0, replacementSource: null };
    const reproduced = events.filter(({ event, hash }) => {
      const stripped = withoutKey(event, 'posw');
      return computeEventHashV2(event.type === 'contentChange' ? { ...stripped, edit } : stripped) === hash;
    });
    expect(reproduced).toEqual([]);
  });

  it('hashes the recorded events with the @1 formula (positive control)', () => {
    expect(events.map(({ event }) => computeEventHashV1(event))).toEqual(events.map(({ hash }) => hash));
  });

  it('does not reproduce the recorded final hash', () => {
    expect(computeFinalHashV2(final.input)).not.toBe(final.finalHash);
  });
});
