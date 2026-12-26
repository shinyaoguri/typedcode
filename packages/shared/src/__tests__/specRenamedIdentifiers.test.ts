/**
 * 旧新の混在と名乗り替えが検証器の段で成功しないこと (#914 受け入れ条件 2、#810 条件 2)。
 *
 * - 識別子 (kind / specVersion / version) だけを変えた proof は、別の仕様の検証器で試し直されない
 * - 別種類の署名の流用 (署名 cp の envelope を token として) は payload の検査で落ちる
 * - legacy (`version: 1`) の token / 署名 cp を typing-proof@2 の proof に混ぜると落ち、その逆も落ちる
 *
 * legacy 側の名乗り替え (legacy proof に kind を付ける) は specDispatch.test.ts が持つ。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  createSessionStartToken,
  createSignedCheckpointEnvelope,
  verifyProofBySpec,
  type SpecVerificationResult,
} from '../index.js';
import type { ExportedProofV2 } from '../types.js';
import {
  frozenCheckpointKey,
  frozenContext,
  frozenExamAuthorityKey,
  loadFrozenProof,
} from './fixtures/frozenProofFixtures.js';
import {
  TEST_FP,
  TEST_SERVER_NONCE,
  TEST_SESSION_ID,
  cloneJson,
  createTestKeys,
  recordProof,
  sessionAnchor,
  signCheckpoints,
  testContext,
  type TestKeys,
} from './fixtures/recordedProofFixtures.js';

let keys: TestKeys;
let session: ExportedProofV2;

beforeAll(async () => {
  keys = await createTestKeys();
  session = await signCheckpoints(await recordProof('class', await sessionAnchor(keys)), keys.checkpoint);
});

/** 何も検査しなかった (どの検証器も呼ばなかった) か */
function ranNoVerifier(result: SpecVerificationResult): boolean {
  return Object.values(result.checks).every((check) => check.status === 'not-checked') && result.detail === undefined;
}

describe('renaming the spec identifier does not fall back to another verifier', () => {
  it('reports a typing-proof@2 proof renamed to an unregistered specVersion as unsupported', async () => {
    const result = await verifyProofBySpec({ ...cloneJson(session), specVersion: 3 }, testContext(keys));
    expect(result.support).toEqual({
      status: 'unsupported',
      declared: { kind: 'typing-proof', specVersion: 3 },
      code: 'kind-not-registered',
    });
  });

  it('runs no verifier on a typing-proof@2 proof renamed to an unregistered specVersion', async () => {
    const result = await verifyProofBySpec({ ...cloneJson(session), specVersion: 3 }, testContext(keys));
    expect(ranNoVerifier(result)).toBe(true);
  });

  it('reports a typing-proof@2 proof that also carries a legacy version as malformed', async () => {
    const result = await verifyProofBySpec({ ...cloneJson(session), version: '1.2.0' }, testContext(keys));
    expect(result.support).toEqual({
      status: 'malformed',
      declared: { kind: 'typing-proof', specVersion: 2 },
      code: 'structure-invalid',
    });
  });

  it('reads a typing-proof@2 proof renamed to version 1.2.0 as a malformed legacy proof', async () => {
    const { kind: _kind, specVersion: _specVersion, ...rest } = cloneJson(session);
    const result = await verifyProofBySpec({ ...rest, version: '1.2.0' }, testContext(keys));
    expect(result.support).toEqual({ status: 'malformed', declared: { version: '1.2.0' }, code: 'structure-invalid' });
  });

  it('runs no verifier on a typing-proof@2 proof renamed to version 1.2.0', async () => {
    const { kind: _kind, specVersion: _specVersion, ...rest } = cloneJson(session);
    const result = await verifyProofBySpec({ ...rest, version: '1.2.0' }, testContext(keys));
    expect(ranNoVerifier(result)).toBe(true);
  });

  it('reports a legacy proof renamed to typing-proof@2 without its version as malformed', async () => {
    const { version: _version, ...rest } = loadFrozenProof('casual-anchored');
    const result = await verifyProofBySpec({ ...rest, kind: 'typing-proof', specVersion: 2 }, frozenContext());
    expect(result.support).toEqual({
      status: 'malformed',
      declared: { kind: 'typing-proof', specVersion: 2 },
      code: 'structure-invalid',
    });
  });
});

describe('a signed checkpoint envelope cannot stand in for a session token', () => {
  async function withCheckpointAsToken(): Promise<SpecVerificationResult> {
    const proof = cloneJson(session);
    proof.sessionStartToken = proof.checkpoints!.at(-1)!.signature as never;
    return verifyProofBySpec(proof, testContext(keys));
  }

  it('fails the session anchor because the payload is not a session-token@2', async () => {
    expect((await withCheckpointAsToken()).checks.sessionAnchor).toEqual({ status: 'fail', code: 'token-invalid' });
  });

  it('keeps the typing-proof@2 verifier and reports the integrity as failed', async () => {
    const result = await withCheckpointAsToken();
    expect([result.support.spec, result.integrity]).toEqual(['typing-proof@2', 'failed']);
  });
});

describe('legacy (version 1) tokens and checkpoints do not mix into a typing-proof@2 proof', () => {
  it('fails the session anchor for a legacy token with the same serverNonce and fingerprint', async () => {
    const proof = cloneJson(session);
    proof.sessionStartToken = (await createSessionStartToken(
      { sessionId: TEST_SESSION_ID, fingerprintHash: TEST_FP },
      {
        serverNonce: TEST_SERVER_NONCE,
        issuedAt: '2026-12-01T00:00:00.000Z',
        turnstileVerified: true,
        hostname: null,
        action: null,
      },
      keys.checkpoint
    )) as never;
    const result = await verifyProofBySpec(proof, testContext(keys));
    // root は serverNonce で自己整合するが、token は session-token@2 として読めない
    expect([result.checks.root, result.checks.sessionAnchor]).toEqual([
      { status: 'pass' },
      { status: 'fail', code: 'token-invalid' },
    ]);
  });

  it('fails the signed checkpoints for a legacy envelope over the same event', async () => {
    const proof = cloneJson(session);
    const cp = proof.checkpoints!.at(-1)!;
    const payload = cp.signature!.payload;
    cp.signature = (await createSignedCheckpointEnvelope(
      {
        sessionId: payload.sessionId,
        tabId: payload.tabId,
        checkpointIndex: payload.checkpointIndex,
        eventIndex: payload.eventIndex,
        initialEventChainHash: payload.initialEventChainHash,
        chainHash: payload.chainHash,
        contentHash: payload.contentHash,
        previousSignedCheckpointHash: payload.previousSignedCheckpointHash,
        totalEventsSincePrevious: payload.totalEventsSincePrevious,
        clientTimestamp: payload.clientTimestamp,
      },
      { serverTimestamp: payload.serverTimestamp, firstSeenAt: payload.firstSeenAt },
      keys.checkpoint
    )) as never;
    const result = await verifyProofBySpec(proof, testContext(keys));
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
  });
});

describe('typing-proof@2 tokens and checkpoints do not mix into a legacy proof', () => {
  /** legacy の凍結 proof の検証に、v1 の envelope を署名したテスト鍵も信頼させる */
  function bothKeysContext() {
    return frozenContext({
      mode: 'fast',
      trust: {
        checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
        checkpointKeys: [frozenCheckpointKey(), keys.checkpointEntry],
        examAuthorityKeys: [frozenExamAuthorityKey()],
      },
    });
  }

  it('fails the legacy signed checkpoints for a signed-checkpoint@2 envelope', async () => {
    const proof = loadFrozenProof('casual-anchored');
    const signedIndex = proof.checkpoints!.findIndex((cp) => cp.signature);
    proof.checkpoints![signedIndex]!.signature = session.checkpoints!.at(-1)!.signature as never;
    const result = await verifyProofBySpec(proof, bothKeysContext());
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
  });

  it('fails the legacy root for a session-token@2 envelope', async () => {
    const proof = loadFrozenProof('casual-anchored');
    proof.sessionStartToken = session.sessionStartToken as never;
    const result = await verifyProofBySpec(proof, bothKeysContext());
    expect(result.checks.root).toEqual({ status: 'fail', code: 'root-mismatch' });
  });
});
