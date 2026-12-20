/**
 * 旧新の混在と名乗り替えが検証器の段で成功しないこと (#914 受け入れ条件 2、#810 条件 2)。
 *
 * - 識別子 (kind / specVersion / version) だけを変えた proof は、別の仕様の検証器で試し直されない
 * - 別種類の署名の流用 (署名 cp の envelope を token として) は payload の検査で落ちる
 * - legacy (`version: 1`) の token / 署名 cp を typing-proof@1 の proof に混ぜると落ち、その逆も落ちる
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
import type { ExportedProofV1 } from '../types.js';
import {
  frozenCheckpointKey,
  frozenContext,
  frozenExamAuthorityKey,
  loadFrozenProof,
} from './fixtures/frozenProofFixtures.js';
import {
  V1_FP,
  V1_SERVER_NONCE,
  V1_SESSION_ID,
  cloneV1,
  createV1TestKeys,
  recordV1Proof,
  sessionAnchorV1,
  signCheckpointsV1,
  v1Context,
  type V1TestKeys,
} from './fixtures/typingProofV1Fixtures.js';

let keys: V1TestKeys;
let session: ExportedProofV1;

beforeAll(async () => {
  keys = await createV1TestKeys();
  session = await signCheckpointsV1(await recordV1Proof('class', await sessionAnchorV1(keys)), keys.checkpoint);
});

/** 何も検査しなかった (どの検証器も呼ばなかった) か */
function ranNoVerifier(result: SpecVerificationResult): boolean {
  return Object.values(result.checks).every((check) => check.status === 'not-checked') && result.detail === undefined;
}

describe('renaming the spec identifier does not fall back to another verifier', () => {
  it('reports a typing-proof@1 proof renamed to an unregistered specVersion as unsupported', async () => {
    const result = await verifyProofBySpec({ ...cloneV1(session), specVersion: 3 }, v1Context(keys));
    expect(result.support).toEqual({
      status: 'unsupported',
      declared: { kind: 'typing-proof', specVersion: 3 },
      code: 'kind-not-registered',
    });
  });

  it('runs no verifier on a typing-proof@1 proof renamed to an unregistered specVersion', async () => {
    const result = await verifyProofBySpec({ ...cloneV1(session), specVersion: 3 }, v1Context(keys));
    expect(ranNoVerifier(result)).toBe(true);
  });

  it('fails every binding check of a typing-proof@1 proof renamed to specVersion 2, without trying the @1 rules', async () => {
    const result = await verifyProofBySpec({ ...cloneV1(session), specVersion: 2 }, v1Context(keys));
    const { root, chain, metadata, signedCheckpoints, sessionAnchor, posw } = result.checks;
    expect({ spec: result.support.spec, root, chain, metadata, signedCheckpoints, sessionAnchor, posw }).toEqual({
      spec: 'typing-proof@2',
      root: { status: 'fail', code: 'root-mismatch' },
      chain: { status: 'fail', code: 'hash-mismatch' },
      metadata: { status: 'fail', code: 'typing-proof-hash-mismatch' },
      signedCheckpoints: { status: 'fail', code: 'signed-checkpoint-invalid' },
      sessionAnchor: { status: 'fail', code: 'token-invalid' },
      posw: { status: 'not-applicable' },
    });
  });

  it('reports a typing-proof@1 proof that also carries a legacy version as malformed', async () => {
    const result = await verifyProofBySpec({ ...cloneV1(session), version: '1.2.0' }, v1Context(keys));
    expect(result.support).toEqual({
      status: 'malformed',
      declared: { kind: 'typing-proof', specVersion: 1 },
      code: 'structure-invalid',
    });
  });

  it('reads a typing-proof@1 proof renamed to version 1.2.0 as a malformed legacy proof', async () => {
    const { kind: _kind, specVersion: _specVersion, ...rest } = cloneV1(session);
    const result = await verifyProofBySpec({ ...rest, version: '1.2.0' }, v1Context(keys));
    expect(result.support).toEqual({ status: 'malformed', declared: { version: '1.2.0' }, code: 'structure-invalid' });
  });

  it('runs no verifier on a typing-proof@1 proof renamed to version 1.2.0', async () => {
    const { kind: _kind, specVersion: _specVersion, ...rest } = cloneV1(session);
    const result = await verifyProofBySpec({ ...rest, version: '1.2.0' }, v1Context(keys));
    expect(ranNoVerifier(result)).toBe(true);
  });

  it('reports a legacy proof renamed to typing-proof@1 without its version as malformed', async () => {
    const { version: _version, ...rest } = loadFrozenProof('casual-anchored');
    const result = await verifyProofBySpec({ ...rest, kind: 'typing-proof', specVersion: 1 }, frozenContext());
    expect(result.support).toEqual({
      status: 'malformed',
      declared: { kind: 'typing-proof', specVersion: 1 },
      code: 'structure-invalid',
    });
  });
});

describe('a signed checkpoint envelope cannot stand in for a session token', () => {
  async function withCheckpointAsToken(): Promise<SpecVerificationResult> {
    const proof = cloneV1(session);
    proof.sessionStartToken = proof.checkpoints!.at(-1)!.signature as never;
    return verifyProofBySpec(proof, v1Context(keys));
  }

  it('fails the session anchor because the payload is not a session-token@1', async () => {
    expect((await withCheckpointAsToken()).checks.sessionAnchor).toEqual({ status: 'fail', code: 'token-invalid' });
  });

  it('keeps the typing-proof@1 verifier and reports the integrity as failed', async () => {
    const result = await withCheckpointAsToken();
    expect([result.support.spec, result.integrity]).toEqual(['typing-proof@1', 'failed']);
  });
});

describe('legacy (version 1) tokens and checkpoints do not mix into a typing-proof@1 proof', () => {
  it('fails the session anchor for a legacy token with the same serverNonce and fingerprint', async () => {
    const proof = cloneV1(session);
    proof.sessionStartToken = (await createSessionStartToken(
      { sessionId: V1_SESSION_ID, fingerprintHash: V1_FP },
      {
        serverNonce: V1_SERVER_NONCE,
        issuedAt: '2026-12-01T00:00:00.000Z',
        turnstileVerified: true,
        hostname: null,
        action: null,
      },
      keys.checkpoint
    )) as never;
    const result = await verifyProofBySpec(proof, v1Context(keys));
    // root は serverNonce で自己整合するが、token は session-token@1 として読めない
    expect([result.checks.root, result.checks.sessionAnchor]).toEqual([
      { status: 'pass' },
      { status: 'fail', code: 'token-invalid' },
    ]);
  });

  it('fails the signed checkpoints for a legacy envelope over the same event', async () => {
    const proof = cloneV1(session);
    const cp = proof.checkpoints!.at(-1)!;
    const v1Payload = cp.signature!.payload;
    cp.signature = (await createSignedCheckpointEnvelope(
      {
        sessionId: v1Payload.sessionId,
        tabId: v1Payload.tabId,
        checkpointIndex: v1Payload.checkpointIndex,
        eventIndex: v1Payload.eventIndex,
        initialEventChainHash: v1Payload.initialEventChainHash,
        chainHash: v1Payload.chainHash,
        contentHash: v1Payload.contentHash,
        previousSignedCheckpointHash: v1Payload.previousSignedCheckpointHash,
        totalEventsSincePrevious: v1Payload.totalEventsSincePrevious,
        clientTimestamp: v1Payload.clientTimestamp,
      },
      { serverTimestamp: v1Payload.serverTimestamp, firstSeenAt: v1Payload.firstSeenAt },
      keys.checkpoint
    )) as never;
    const result = await verifyProofBySpec(proof, v1Context(keys));
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
  });
});

describe('typing-proof@1 tokens and checkpoints do not mix into a legacy proof', () => {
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

  it('fails the legacy signed checkpoints for a signed-checkpoint@1 envelope', async () => {
    const proof = loadFrozenProof('casual-anchored');
    const signedIndex = proof.checkpoints!.findIndex((cp) => cp.signature);
    proof.checkpoints![signedIndex]!.signature = session.checkpoints!.at(-1)!.signature as never;
    const result = await verifyProofBySpec(proof, bothKeysContext());
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
  });

  it('fails the legacy root for a session-token@1 envelope', async () => {
    const proof = loadFrozenProof('casual-anchored');
    proof.sessionStartToken = session.sessionStartToken as never;
    const result = await verifyProofBySpec(proof, bothKeysContext());
    expect(result.checks.root).toEqual({ status: 'fail', code: 'root-mismatch' });
  });
});
