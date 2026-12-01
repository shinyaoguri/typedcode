/**
 * PoSW の反復数を仕様ごとに照合する (#611 の shared 側、#914 受け入れ条件 5〜7)。
 *
 * legacy 1.2.0 は 10,000、typing-proof@1 は 1,000 (`POSW_ITERATIONS_V1`)。反復数はファイルから読まず仕様の
 * 定数で照合するので、食い違い (v1 で 10,000、legacy 1.2.0 で 1,000) は PoSW を再計算しない fast でも
 * 落ちる。token と署名 cp の `poswIterations` も同じで、legacy の関数は 10,000、v1 の関数は 1,000 だけを受ける。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  POSW_ITERATIONS,
  deterministicStringify,
  hashSignedCheckpointPayload,
  verifyProofBySpec,
  verifySessionStartToken,
  verifySignedCheckpoints,
  type CheckpointData,
  type CheckpointPublicKey,
  type SessionStartToken,
  type SignedCheckpointEnvelope,
  type SpecVerificationResult,
} from '../index.js';
import {
  POSW_ITERATIONS_V1,
  computeEventHashV1,
  computeFinalHashV1,
  importVerifyKeyV1,
  signCanonicalV1,
  verifySessionTokenV1,
  verifySignedCheckpointV1,
} from '../specs/typingProofV1/index.js';
import type { ExportedProofV1 } from '../types.js';
import { FULL_VERIFY_TIMEOUT_MS, frozenContext, loadFrozenProof } from './fixtures/frozenProofFixtures.js';
import {
  cloneV1,
  createV1TestKeys,
  recordV1Proof,
  sessionTokenPayloadV1,
  signCheckpointsV1,
  v1Context,
  type V1TestKeys,
} from './fixtures/typingProofV1Fixtures.js';

let keys: V1TestKeys;
let v1Proof: ExportedProofV1;

beforeAll(async () => {
  keys = await createV1TestKeys();
  v1Proof = await recordV1Proof('casual', { type: 'none' });
});

/** ECDSA-P256 で legacy の署名入力 (`deterministicStringify(payload)`) に署名した hex */
async function signLegacy(payload: unknown, privateKey: CryptoKey): Promise<string> {
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(deterministicStringify(payload)) as unknown as ArrayBuffer
  );
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, '0')).join('');
}

const modes = ['fast', 'full'] as const;

describe('legacy 1.2.0 frozen proofs keep their 10,000-iteration PoSW', () => {
  it.each(modes)(
    'verifies the frozen casual proof in %s mode with the chain passing',
    async (mode) => {
      const result = await verifyProofBySpec(loadFrozenProof('casual-anchored'), frozenContext({ mode }));
      expect({ chain: result.checks.chain, integrity: result.integrity }).toEqual({
        chain: { status: 'pass' },
        integrity: mode === 'full' ? 'proven' : 'partial',
      });
    },
    FULL_VERIFY_TIMEOUT_MS
  );
});

describe('a PoSW iteration count that disagrees with the spec is rejected in both modes', () => {
  /** v1 proof の 1 イベントを 10,000 回と名乗らせ、hash 以降を作り直す (PoSW の再計算が無くても通る形にする) */
  function v1WithLegacyIterations(): ExportedProofV1 {
    const proof = cloneV1(v1Proof);
    const events = proof.proof.events;
    events[1]!.posw.iterations = POSW_ITERATIONS;
    for (let i = 1; i < events.length; i++) {
      if (i > 1) events[i]!.previousHash = events[i - 1]!.hash;
      // computeEventHashV1 は 1,000 以外を拒否するので、10,000 の event の hash は 1,000 で求めた値を置く
      events[i]!.hash = computeEventHashV1({ ...events[i]!, posw: { ...events[i]!.posw, iterations: 1000 } });
    }
    proof.proof.finalHash = events.at(-1)!.hash;
    proof.typingProofData.finalEventChainHash = proof.proof.finalHash;
    proof.typingProofHash = computeFinalHashV1(proof.typingProofData);
    proof.checkpoints = [];
    return proof;
  }

  it.each(modes)('rejects a typing-proof@1 event that claims 10,000 iterations in %s mode', async (mode) => {
    const result = await verifyProofBySpec(v1WithLegacyIterations(), v1Context(keys, { mode }));
    expect([result.checks.chain, result.integrity]).toEqual([
      { status: 'fail', code: 'posw-iterations-mismatch' },
      'failed',
    ]);
  });

  it.each(modes)(
    'rejects a legacy 1.2.0 event that claims 1,000 iterations in %s mode',
    async (mode) => {
      const proof = loadFrozenProof('casual-anchored');
      proof.proof.events[3]!.posw.iterations = POSW_ITERATIONS_V1;
      const result = await verifyProofBySpec(proof, frozenContext({ mode }));
      expect([result.checks.chain, result.integrity]).toEqual([
        { status: 'fail', code: 'posw-iterations-mismatch' },
        'failed',
      ]);
    },
    FULL_VERIFY_TIMEOUT_MS
  );
});

describe('legacy session token and signed checkpoint functions accept only 10,000 iterations', () => {
  let legacyKey: { privateKey: CryptoKey; entry: CheckpointPublicKey };

  beforeAll(async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    legacyKey = {
      privateKey: pair.privateKey,
      entry: {
        keyId: 'legacy-611-key',
        algorithm: 'ECDSA-P256',
        publicKeyJwk: (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey,
        status: 'active',
        validFrom: '2026-01-01T00:00:00.000Z',
        environment: 'production',
      },
    };
  });

  async function legacyToken(poswIterations: number): Promise<SessionStartToken> {
    const token = loadFrozenProof('casual-anchored').sessionStartToken!;
    const payload = { ...token.payload, poswIterations };
    return {
      ...token,
      keyId: legacyKey.entry.keyId,
      payload,
      signature: await signLegacy(payload, legacyKey.privateKey),
    };
  }

  /** 凍結 casual proof の署名 cp をテスト鍵で署名し直す。`iterationsAt` の cp だけ反復数を変える */
  async function legacyCheckpoints(iterationsAt: number | null, poswIterations: number): Promise<CheckpointData[]> {
    const proof = loadFrozenProof('casual-anchored');
    let previous: SignedCheckpointEnvelope['payload'] | null = null;
    for (const [i, cp] of (proof.checkpoints ?? []).filter((c) => c.signature).entries()) {
      const envelope = cp.signature!;
      envelope.payload.previousSignedCheckpointHash = previous ? await hashSignedCheckpointPayload(previous) : null;
      if (i === iterationsAt) envelope.payload.poswIterations = poswIterations;
      envelope.keyId = legacyKey.entry.keyId;
      envelope.signature = await signLegacy(envelope.payload, legacyKey.privateKey);
      previous = envelope.payload;
    }
    return proof.checkpoints ?? [];
  }

  async function verifyLegacyCheckpoints(checkpoints: CheckpointData[]) {
    const proof = loadFrozenProof('casual-anchored');
    return verifySignedCheckpoints(proof.proof.events, checkpoints, proof.typingProofData.initialEventChainHash, {
      registry: [legacyKey.entry],
    });
  }

  it('accepts a legacy token that carries 10,000 iterations', async () => {
    expect((await verifySessionStartToken(await legacyToken(POSW_ITERATIONS), [legacyKey.entry])).valid).toBe(true);
  });

  it('rejects a correctly signed legacy token that carries 1,000 iterations', async () => {
    expect((await verifySessionStartToken(await legacyToken(POSW_ITERATIONS_V1), [legacyKey.entry])).valid).toBe(false);
  });

  it('accepts legacy signed checkpoints that carry 10,000 iterations', async () => {
    expect((await verifyLegacyCheckpoints(await legacyCheckpoints(null, POSW_ITERATIONS))).valid).toBe(true);
  });

  it('rejects a correctly signed legacy checkpoint that carries 1,000 iterations', async () => {
    expect((await verifyLegacyCheckpoints(await legacyCheckpoints(1, POSW_ITERATIONS_V1))).valid).toBe(false);
  });
});

describe('typing-proof@1 session token and signed checkpoint functions accept only 1,000 iterations', () => {
  let publicKey: CryptoKey;

  beforeAll(async () => {
    publicKey = await importVerifyKeyV1(keys.checkpointEntry.publicKeyJwk);
  });

  /** 検査を通さずに payload へ署名した envelope (createSessionTokenV1 は 1,000 以外を作らない) */
  async function envelopeOf(payload: Record<string, unknown>) {
    return {
      payload,
      signature: await signCanonicalV1(payload, keys.checkpoint.privateKey),
      keyId: keys.checkpoint.keyId,
      algorithm: 'ECDSA-P256',
    };
  }

  async function signedCheckpointPayload(): Promise<Record<string, unknown>> {
    const proof = await signCheckpointsV1(v1Proof, keys.checkpoint);
    return { ...proof.checkpoints!.at(-1)!.signature!.payload };
  }

  it('accepts a typing-proof@1 token that carries 1,000 iterations', async () => {
    const envelope = await envelopeOf({ ...sessionTokenPayloadV1() });
    expect(await verifySessionTokenV1(envelope, publicKey)).toMatchObject({ valid: true });
  });

  it('rejects a correctly signed typing-proof@1 token that carries 10,000 iterations', async () => {
    const envelope = await envelopeOf({ ...sessionTokenPayloadV1(), poswIterations: POSW_ITERATIONS });
    expect(await verifySessionTokenV1(envelope, publicKey)).toEqual({ valid: false, code: 'posw-iterations-mismatch' });
  });

  it('accepts a typing-proof@1 signed checkpoint that carries 1,000 iterations', async () => {
    const envelope = await envelopeOf(await signedCheckpointPayload());
    expect(await verifySignedCheckpointV1(envelope, publicKey)).toMatchObject({ valid: true });
  });

  it('rejects a correctly signed typing-proof@1 checkpoint that carries 10,000 iterations', async () => {
    const envelope = await envelopeOf({ ...(await signedCheckpointPayload()), poswIterations: POSW_ITERATIONS });
    expect(await verifySignedCheckpointV1(envelope, publicKey)).toEqual({
      valid: false,
      code: 'posw-iterations-mismatch',
    });
  });

  it('fails a typing-proof@1 proof whose signed checkpoint claims 10,000 iterations', async () => {
    const proof = await signCheckpointsV1(v1Proof, keys.checkpoint);
    const cp = proof.checkpoints!.at(-1)!;
    const tampered = await envelopeOf({ ...cp.signature!.payload, poswIterations: POSW_ITERATIONS });
    cp.signature = tampered as never;
    const result: SpecVerificationResult = await verifyProofBySpec(proof, v1Context(keys, { mode: 'fast' }));
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
  });
});
