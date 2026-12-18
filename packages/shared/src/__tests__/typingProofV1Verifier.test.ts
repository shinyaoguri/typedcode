/**
 * typing-proof@1 の検証器 (#914 受け入れ条件 1)。書き手 (TypingProof の v1 モード) で記録・export した proof を
 * `verifyProofBySpec` で検証し、共通の結果の各軸を固定する。
 *
 * - 書き手で作った問題 (exam-package@1) → 編集 → export の proof が、問題束縛・チェーン・PoSW・署名・内容まで pass
 * - 各検査は、対象の値だけを書き換えた proof で、その軸が落ちることを 1 ケースずつ示す
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  verifyProofBySpec,
  type SpecVerificationResult,
  type TypingProofV1Detail,
} from '../index.js';
import { computeHash } from '../utils/hashUtils.js';
import {
  computeEventHashV1,
  computeFinalHashV1,
  computeRootV1,
  type SignedCheckpointPayloadV1,
} from '../specs/typingProofV1/index.js';
import type { ExportedProofV1 } from '../types.js';
import {
  V1_SESSION_ID,
  cloneV1,
  createV1TestKeys,
  examFixtureV1,
  insertAt,
  recordV1Proof,
  sessionAnchorV1,
  signCheckpointsV1,
  typeAbInC,
  v1Context,
  type V1ExamFixture,
  type V1TestKeys,
} from './fixtures/typingProofV1Fixtures.js';

let keys: V1TestKeys;
let exam: V1ExamFixture;
let casual: ExportedProofV1;
let session: ExportedProofV1;
let examProof: ExportedProofV1;

/** p2 (starter 無し) を c で解く。編集・Backspace・別言語を挟まない */
async function solveP2(): Promise<ExportedProofV1> {
  return recordV1Proof(
    'exam',
    exam.anchor,
    async (tp) => {
      await tp.recordLanguageSet('c');
      await tp.recordEvent(insertAt(0, 'x'));
      await tp.recordEvent(insertAt(1, '=1;'));
      await tp.recordEvent({
        type: 'contentChange',
        inputType: 'deleteContentBackward',
        data: '',
        rangeOffset: 3,
        rangeLength: 1,
        range: { startLineNumber: 1, startColumn: 4, endLineNumber: 1, endColumn: 5 },
      });
      await tp.recordEvent(insertAt(3, ';'));
    },
    'x=1;'
  );
}

beforeAll(async () => {
  keys = await createV1TestKeys();
  exam = await examFixtureV1(keys);
  casual = await recordV1Proof('casual', { type: 'none' });
  session = await signCheckpointsV1(await recordV1Proof('class', await sessionAnchorV1(keys)), keys.checkpoint, {
    eventIndexes: [1, 3],
  });
  examProof = await signCheckpointsV1(await solveP2(), keys.checkpoint);
});

const ALL_PASS_EXCEPT = (overrides: Partial<SpecVerificationResult['checks']>): SpecVerificationResult['checks'] => ({
  structure: { status: 'pass' },
  metadata: { status: 'pass' },
  root: { status: 'pass' },
  chain: { status: 'pass' },
  posw: { status: 'pass' },
  finalHash: { status: 'pass' },
  content: { status: 'pass' },
  checkpoints: { status: 'pass' },
  signedCheckpoints: { status: 'pass' },
  sessionAnchor: { status: 'pass' },
  problemBinding: { status: 'pass' },
  declarations: { status: 'pass' },
  ...overrides,
});

describe('typing-proof@1 and the sources of a multi-source C run (#713)', () => {
  it('passes every check of a casual proof whose codeExecution start carries the sources and their chain roots, as without them', async () => {
    const proof = await recordV1Proof('casual', { type: 'none' }, async (tp) => {
      await typeAbInC(tp);
      await tp.recordEvent({
        type: 'codeExecution',
        data: {
          phase: 'start',
          filename: 'main.c',
          language: 'c',
          sources: [
            { path: 'main.c', chainRoot: 'a'.repeat(64) },
            { path: 'add.c', chainRoot: 'b'.repeat(64) },
            { path: 'add.h' },
          ],
        },
      });
    });

    const [withSources, baseline] = await Promise.all([
      verifyProofBySpec(proof, v1Context(keys)),
      verifyProofBySpec(casual, v1Context(keys)),
    ]);
    expect(withSources.checks).toEqual(baseline.checks);
  });
});

describe('typing-proof@1 round trip: an exam proof written against an exam-package@1', () => {
  let result: SpecVerificationResult;

  beforeAll(async () => {
    result = await verifyProofBySpec(examProof, v1Context(keys, { examPackage: exam.file }));
  });

  it('selects the typing-proof@1 verifier from kind and specVersion', () => {
    expect(result.support).toEqual({
      status: 'supported',
      spec: 'typing-proof@1',
      declared: { kind: 'typing-proof', specVersion: 1 },
    });
  });

  it('passes the problem binding, chain, PoSW, signatures, content and declarations', () => {
    expect(result.checks).toEqual(ALL_PASS_EXCEPT({ sessionAnchor: { status: 'not-applicable' } }));
  });

  it('reports the integrity as proven', () => {
    expect(result.integrity).toBe('proven');
  });

  it('lists only the self-declared authority key anchor as a limitation', () => {
    expect(result.limitations).toEqual(['exam-key-anchor-self-declared']);
  });

  it('records the checkpoint key and the authority key as trusted at their evidence anchors', () => {
    expect(result.trust.keys).toEqual([
      { role: 'checkpoint', keyId: 'v1-test-checkpoint', status: 'trusted', anchor: '2026-12-01T00:01:00.000Z' },
      { role: 'exam-authority', keyId: 'v1-test-exam', status: 'trusted', anchor: '2026-12-01T00:00:00.000Z' },
    ]);
  });

  it('reports the verified identifiers and the language history in the detail', () => {
    const detail = result.detail as TypingProofV1Detail;
    expect({ ids: detail.examBinding?.verifiedIds, history: detail.languageHistory }).toEqual({
      ids: { examId: 'v1-exam', problemId: 'p2', variant: null },
      history: [{ sequence: 0, language: 'c' }],
    });
  });

  it('evaluates the acceptance policy and exempts the bound exam from the root anchor requirement', async () => {
    const strict = await verifyProofBySpec(
      examProof,
      v1Context(keys, { examPackage: exam.file, policy: { requireRootAnchor: true, requireTerminalAnchor: true } })
    );
    expect({ evaluated: strict.acceptance.evaluated, violations: strict.acceptance.violations }).toEqual({
      evaluated: true,
      violations: [],
    });
  });
});

describe('typing-proof@1 round trip: casual and session proofs', () => {
  it('proves a casual proof without anchors and marks the anchors as not applicable', async () => {
    const result = await verifyProofBySpec(casual, v1Context(keys));
    expect({ integrity: result.integrity, checks: result.checks }).toEqual({
      integrity: 'proven',
      checks: ALL_PASS_EXCEPT({
        signedCheckpoints: { status: 'not-applicable' },
        sessionAnchor: { status: 'not-applicable' },
        problemBinding: { status: 'not-applicable' },
      }),
    });
  });

  it('proves a session proof whose token and signed checkpoints share the session', async () => {
    const result = await verifyProofBySpec(session, v1Context(keys));
    expect({ integrity: result.integrity, checks: result.checks }).toEqual({
      integrity: 'proven',
      checks: ALL_PASS_EXCEPT({ problemBinding: { status: 'not-applicable' } }),
    });
  });

  it('records the token key at issuedAt before the checkpoint key', async () => {
    const result = await verifyProofBySpec(session, v1Context(keys));
    expect(result.trust.keys.map((k) => [k.role, k.status, k.anchor])).toEqual([
      ['session-token', 'trusted', '2026-12-01T00:00:00.000Z'],
      ['checkpoint', 'trusted', '2026-12-01T00:01:01.000Z'],
    ]);
  });

  it('counts the root of a verified token as server-anchored for the acceptance policy', async () => {
    const result = await verifyProofBySpec(session, v1Context(keys, { policy: { requireRootAnchor: true } }));
    expect(result.acceptance.violations).toEqual([]);
  });

  it('reports a missing root anchor as a violation for a casual proof', async () => {
    const result = await verifyProofBySpec(casual, v1Context(keys, { policy: { requireRootAnchor: true } }));
    expect(result.acceptance.violations.map((v) => v.code)).toEqual(['root-anchor-missing']);
  });

  it('skips the PoSW recomputation in fast mode and reports partial integrity', async () => {
    const result = await verifyProofBySpec(casual, v1Context(keys, { mode: 'fast' }));
    expect({ posw: result.checks.posw, integrity: result.integrity, limitations: result.limitations }).toEqual({
      posw: { status: 'not-checked' },
      integrity: 'partial',
      limitations: ['posw-not-recomputed'],
    });
  });

  it('leaves the problem binding not checked when the exam package is not provided', async () => {
    const result = await verifyProofBySpec(examProof, v1Context(keys));
    expect({ check: result.checks.problemBinding, limitations: result.limitations }).toEqual({
      check: { status: 'not-checked' },
      limitations: ['problem-package-not-provided'],
    });
  });
});

/** casual proof の写しを書き換えて検証する */
async function verifyTampered(
  base: ExportedProofV1,
  mutate: (p: ExportedProofV1) => void,
  overrides: Parameters<typeof v1Context>[1] = {}
): Promise<SpecVerificationResult> {
  const proof = cloneV1(base);
  mutate(proof);
  return verifyProofBySpec(proof, v1Context(keys, overrides));
}

/** event を書き換え、hash と以降の連鎖・最終 hash を作り直す (PoSW は作り直さない) */
function rehashFrom(proof: ExportedProofV1, from: number): void {
  const events = proof.proof.events;
  for (let i = from; i < events.length; i++) {
    const event = events[i]!;
    if (i > 0) event.previousHash = events[i - 1]!.hash;
    event.hash = computeEventHashV1({ ...event });
  }
  const last = events.at(-1)!.hash;
  proof.proof.finalHash = last;
  proof.typingProofData.finalEventChainHash = last;
  proof.typingProofHash = computeFinalHashV1(proof.typingProofData);
  proof.checkpoints = [];
}

describe('typing-proof@1 checks: each check fails on its own evidence', () => {
  it('fails the root when the declared mode is rewritten within the non-exam modes', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.mode = 'class';
    });
    expect(result.checks.root).toEqual({ status: 'fail', code: 'root-mismatch' });
  });

  it('fails the declarations with mode-mismatch when a non-exam proof claims mode exam', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.mode = 'exam';
    });
    expect(result.checks.declarations).toEqual({ status: 'fail', code: 'mode-mismatch' });
  });

  it('fails the root when initialEventChainHash is not the recomputed root', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.typingProofData.initialEventChainHash = 'a'.repeat(64);
      p.typingProofHash = computeFinalHashV1(p.typingProofData);
    });
    expect(result.checks.root).toEqual({ status: 'fail', code: 'root-mismatch' });
  });

  it('fails the root when the nonce is rewritten', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.typingProofData.nonce = '0'.repeat(64);
      p.typingProofHash = computeFinalHashV1(p.typingProofData);
    });
    expect(result.checks.root).toEqual({ status: 'fail', code: 'root-mismatch' });
  });

  it('fails the root with fingerprint-mismatch when fingerprint.hash disagrees with the bound one', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.fingerprint.hash = '0'.repeat(64);
    });
    expect(result.checks.root).toEqual({ status: 'fail', code: 'fingerprint-mismatch' });
  });

  it('fails the root with fingerprint-mismatch when one fingerprint component is rewritten', async () => {
    const result = await verifyTampered(casual, (p) => {
      (p.fingerprint.components as unknown as Record<string, unknown>).lang = 'en-US';
    });
    expect(result.checks.root).toEqual({ status: 'fail', code: 'fingerprint-mismatch' });
  });

  it('fails the root with fingerprint-mismatch for a self-consistent proof bound to the legacy JSON.stringify hash', async () => {
    // legacy は JSON.stringify と deterministicStringify の 2 通りを受けるが、v1 は C の 1 通りだけ。
    // キー順が C と違う components を JSON.stringify で hash し、root とチェーンをその値で作り直す (fast で通る形)
    const components = { b: 1, a: 2 };
    const legacyHash = await computeHash(JSON.stringify(components));
    const result = await verifyTampered(
      casual,
      (p) => {
        p.fingerprint = { hash: legacyHash, components: components as never };
        p.typingProofData.fingerprintHash = legacyHash;
        const root = computeRootV1({
          mode: p.mode,
          fingerprintHash: legacyHash,
          nonce: p.typingProofData.nonce,
          anchor: { type: 'none' },
        });
        p.typingProofData.initialEventChainHash = root;
        p.proof.events[0]!.previousHash = root;
        rehashFrom(p, 0);
      },
      { mode: 'fast' }
    );
    expect([result.checks.chain, result.checks.root]).toEqual([
      { status: 'pass' },
      { status: 'fail', code: 'fingerprint-mismatch' },
    ]);
  });

  it('fails the chain with sequence-mismatch when two events are swapped', async () => {
    const result = await verifyTampered(casual, (p) => {
      const events = p.proof.events;
      [events[1], events[2]] = [events[2]!, events[1]!];
    });
    expect(result.checks.chain).toEqual({ status: 'fail', code: 'sequence-mismatch' });
  });

  it('fails the chain with timestamp-regression when an event goes back in time', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.proof.events[2]!.timestamp = -1;
    });
    expect(result.checks.chain).toEqual({ status: 'fail', code: 'timestamp-regression' });
  });

  it('fails the chain with previous-hash-mismatch when a link is broken', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.proof.events[2]!.previousHash = '0'.repeat(64);
    });
    expect(result.checks.chain).toEqual({ status: 'fail', code: 'previous-hash-mismatch' });
  });

  it('fails the chain with hash-mismatch when hashed data is rewritten', async () => {
    const result = await verifyTampered(
      casual,
      (p) => {
        p.proof.events[2]!.data = 'z';
      },
      { mode: 'fast' }
    );
    expect(result.checks.chain).toEqual({ status: 'fail', code: 'hash-mismatch' });
  });

  it('fails the PoSW in full mode when an event is rehashed without recomputing its PoSW', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.proof.events[2]!.data = 'z';
      rehashFrom(p, 2);
    });
    expect(result.checks.posw).toEqual({ status: 'fail', code: 'posw-mismatch' });
  });

  it('leaves the chain not checked after the PoSW stopped it', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.proof.events[2]!.data = 'z';
      rehashFrom(p, 2);
    });
    expect(result.checks.chain).toEqual({ status: 'not-checked' });
  });

  it('fails the final hash when proof.finalHash does not end the chain', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.proof.finalHash = '0'.repeat(64);
    });
    expect(result.checks.finalHash).toEqual({ status: 'fail', code: 'final-hash-mismatch' });
  });

  it('fails the metadata when typingProofHash is not the final hash of typingProofData', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.typingProofData.metadata.pasteEvents = 1;
    });
    expect(result.checks.metadata).toEqual({ status: 'fail', code: 'typing-proof-hash-mismatch' });
  });

  it('fails the metadata recount when the counts are rewritten and rehashed', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.typingProofData.metadata.pasteEvents = 1;
      p.typingProofHash = computeFinalHashV1(p.typingProofData);
    });
    expect(result.checks.metadata).toEqual({ status: 'fail', code: 'event-metadata-mismatch' });
  });

  it('fails the metadata when proof.totalEvents disagrees with the events', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.proof.totalEvents += 1;
    });
    expect(result.checks.metadata).toEqual({ status: 'fail', code: 'event-metadata-mismatch' });
  });

  it('fails the content replay when the declared content differs from the replayed events', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.content = 'ax';
    });
    expect(result.checks.content).toEqual({ status: 'fail', code: 'content-mismatch' });
  });

  it('fails the unsigned checkpoints when a contentHash uses the legacy rule', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.checkpoints!.at(-1)!.contentHash = '';
    });
    expect(result.checks.checkpoints).toEqual({ status: 'fail', code: 'checkpoint-mismatch' });
  });

  it('fails the signed checkpoints when the last signed payload is altered after signing', async () => {
    // 最後の cp は次の cp の連鎖に入らないので、署名の検証だけが書き換えを見つける
    const result = await verifyTampered(session, (p) => {
      p.checkpoints!.filter((cp) => cp.signature).at(-1)!.signature!.payload.tabId = 'other-tab';
    });
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
  });

  it.each(['hash', 'contentHash'] as const)(
    'fails the signed checkpoints when the checkpoint %s disagrees with its signed payload',
    async (field) => {
      const result = await verifyTampered(session, (p) => {
        p.checkpoints!.filter((cp) => cp.signature).at(-1)![field] = 'a'.repeat(64);
      });
      expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
    }
  );

  it.each<[string, keyof SignedCheckpointPayloadV1 & ('chainHash' | 'contentHash'), 'hash' | 'contentHash']>([
    ['a chainHash', 'chainHash', 'hash'],
    ['a contentHash', 'contentHash', 'contentHash'],
  ])(
    'fails the signed checkpoints when %s names other data on both the payload and its checkpoint',
    async (_label, field, cpField) => {
      const base = await recordV1Proof('class', await sessionAnchorV1(keys));
      const proof = await signCheckpointsV1(base, keys.checkpoint, {
        eventIndexes: [1, 3],
        mutate: (payload, i) => {
          if (i === 1) payload[field] = 'a'.repeat(64);
        },
      });
      proof.checkpoints!.find((cp) => cp.eventIndex === 3)![cpField] = 'a'.repeat(64);
      const result = await verifyProofBySpec(proof, v1Context(keys, { mode: 'fast' }));
      expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
    }
  );

  it.each<[string, (payload: SignedCheckpointPayloadV1) => void]>([
    [
      'a checkpointIndex that skips a number',
      (p) => {
        p.checkpointIndex = 2;
      },
    ],
    [
      'a broken previousSignedCheckpointHash link',
      (p) => {
        p.previousSignedCheckpointHash = 'a'.repeat(64);
      },
    ],
    [
      'a wrong totalEventsSincePrevious',
      (p) => {
        p.totalEventsSincePrevious += 1;
      },
    ],
    [
      'a sessionId that changes between checkpoints',
      (p) => {
        p.sessionId = 'another-session';
      },
    ],
    [
      'a firstSeenAt that changes between checkpoints',
      (p) => {
        p.firstSeenAt = p.serverTimestamp;
      },
    ],
    [
      'an initialEventChainHash of another root',
      (p) => {
        p.initialEventChainHash = 'a'.repeat(64);
      },
    ],
    [
      'a chainHash of another event',
      (p) => {
        p.chainHash = 'a'.repeat(64);
      },
    ],
    [
      'a contentHash of other data',
      (p) => {
        p.contentHash = 'a'.repeat(64);
      },
    ],
    [
      'a serverTimestamp that goes back',
      (p) => {
        p.serverTimestamp = '2026-12-01T00:00:59.000Z';
      },
    ],
  ])('fails the signed checkpoints when the second correctly signed payload has %s', async (_label, mutateSecond) => {
    const base = await recordV1Proof('class', await sessionAnchorV1(keys));
    const proof = await signCheckpointsV1(base, keys.checkpoint, {
      eventIndexes: [1, 3],
      mutate: (payload, i) => {
        if (i === 1) mutateSecond(payload);
      },
    });
    const result = await verifyProofBySpec(proof, v1Context(keys, { mode: 'fast' }));
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
  });

  it('fails the signed checkpoints when a signed checkpoint is not the one its envelope names', async () => {
    const result = await verifyTampered(session, (p) => {
      const signed = p.checkpoints!.filter((cp) => cp.signature);
      [signed[0]!.signature, signed[1]!.signature] = [signed[1]!.signature, signed[0]!.signature];
    });
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-invalid' });
  });

  it('fails the signed checkpoints when their key is not trusted', async () => {
    const result = await verifyTampered(session, () => {}, {
      trust: {
        checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
        checkpointKeys: [],
        examAuthorityKeys: [],
      },
    });
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-key-untrusted' });
  });

  it('fails the signed checkpoints when the key had expired at serverTimestamp', async () => {
    const result = await verifyTampered(session, () => {}, {
      trust: {
        checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
        checkpointKeys: [{ ...keys.checkpointEntry, validUntil: '2026-12-01T00:00:30.000Z' }],
        examAuthorityKeys: [],
      },
    });
    expect(result.checks.signedCheckpoints).toEqual({ status: 'fail', code: 'signed-checkpoint-key-untrusted' });
  });

  it('fails the session anchor with token-unknown-key when the token key is not trusted', async () => {
    const proof = await recordV1Proof('class', await sessionAnchorV1(keys));
    const result = await verifyProofBySpec(
      proof,
      v1Context(keys, {
        trust: {
          checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
          checkpointKeys: [],
          examAuthorityKeys: [],
        },
      })
    );
    expect(result.checks.sessionAnchor).toEqual({ status: 'fail', code: 'token-unknown-key' });
  });

  it('fails the session anchor with token-fingerprint-mismatch for a token issued to another device', async () => {
    const proof = await recordV1Proof('class', await sessionAnchorV1(keys, { fingerprintHash: 'e'.repeat(64) }));
    const result = await verifyProofBySpec(proof, v1Context(keys));
    expect(result.checks.sessionAnchor).toEqual({ status: 'fail', code: 'token-fingerprint-mismatch' });
  });

  it('fails the session anchor with token-session-mismatch when the checkpoints belong to another session', async () => {
    const proof = await signCheckpointsV1(await recordV1Proof('class', await sessionAnchorV1(keys)), keys.checkpoint, {
      sessionId: `${V1_SESSION_ID}-other`,
    });
    const result = await verifyProofBySpec(proof, v1Context(keys));
    expect(result.checks.sessionAnchor).toEqual({ status: 'fail', code: 'token-session-mismatch' });
  });

  it('fails the session anchor with token-invalid when the token key was not yet valid at issuedAt', async () => {
    const proof = await recordV1Proof('class', await sessionAnchorV1(keys));
    const result = await verifyProofBySpec(
      proof,
      v1Context(keys, {
        trust: {
          checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
          checkpointKeys: [{ ...keys.checkpointEntry, validFrom: '2026-12-02T00:00:00.000Z' }],
          examAuthorityKeys: [],
        },
      })
    );
    expect(result.checks.sessionAnchor).toEqual({ status: 'fail', code: 'token-invalid' });
  });

  it('fails the problem binding when the package of another exam is provided', async () => {
    const other = await examFixtureV1(keys, { allowedLanguages: ['c', 'python'] });
    const result = await verifyProofBySpec(examProof, v1Context(keys, { examPackage: other.file }));
    expect(result.checks.problemBinding).toEqual({ status: 'fail', code: 'exam-binding-invalid' });
  });

  it('fails the problem binding with an untrusted authority key when the registry lacks it', async () => {
    const result = await verifyProofBySpec(
      examProof,
      v1Context(keys, {
        examPackage: exam.file,
        trust: {
          checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
          checkpointKeys: [keys.checkpointEntry],
          examAuthorityKeys: [],
        },
      })
    );
    expect(result.checks.problemBinding).toEqual({ status: 'fail', code: 'exam-authority-key-untrusted' });
  });

  it('fails the problem binding as malformed when a legacy .tcexam-shaped object is provided', async () => {
    const { kind: _kind, specVersion: _v, ...legacyLike } = exam.file;
    const result = await verifyProofBySpec(
      examProof,
      v1Context(keys, { examPackage: { ...legacyLike, formatVersion: 1 } })
    );
    expect(result.checks.problemBinding).toEqual({ status: 'fail', code: 'exam-package-malformed' });
  });

  it('fails the problem binding when the proof injects a starter the problem does not seal', async () => {
    const proof = await recordV1Proof(
      'exam',
      exam.anchor,
      async (tp) => {
        await tp.recordLanguageSet('c');
        await tp.recordTemplateInjection({
          templateName: 'x',
          templateHash: 'x',
          filename: 'p2.c',
          content: 'int main(){}',
          contentHash: 'x',
          contentLength: 12,
          totalFilesInTemplate: 1,
          injectionSource: 'file_import',
        });
      },
      'int main(){}'
    );
    const result = await verifyProofBySpec(proof, v1Context(keys, { examPackage: exam.file }));
    expect(result.checks.problemBinding).toEqual({ status: 'fail', code: 'exam-binding-invalid' });
  });

  it('does not evaluate the acceptance policy once the integrity failed', async () => {
    const result = await verifyTampered(casual, (p) => {
      p.proof.finalHash = '0'.repeat(64);
    });
    expect({ integrity: result.integrity, evaluated: result.acceptance.evaluated }).toEqual({
      integrity: 'failed',
      evaluated: false,
    });
  });
});
