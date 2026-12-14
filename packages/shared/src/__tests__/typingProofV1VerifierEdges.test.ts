/**
 * typing-proof@1 の検証器の境界と、変異検査 (#914) が見つけた未固定の検査 (typingProofV1Verifier.test.ts の続き)。
 *
 * - root・最終 hash・未署名 cp・署名 cp の時刻の各照合を、他の検査では落ちない書き換えで 1 つずつ固定する
 * - 正直に記録し直した (PoSW も作り直した) proof は通ることを、時刻の同値・イベント 0 件で示す
 * - 問題束縛は proof の `exam` の各値と、出題者鍵の期間・許可言語の制限なしを 1 つずつ固定する
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  EXAM_ROOT_ANCHOR_REQUIRED_MESSAGE,
  verifyProofBySpec,
  type SpecVerificationResult,
  type TypingProofV1Detail,
} from '../index.js';
import {
  computeContentHashV1,
  computeEventHashV1,
  computeFinalHashV1,
  computePoswIntermediateHashV1,
} from '../specs/typingProofV1/index.js';
import type { ExportedProofV1 } from '../types.js';
import {
  checkpointContentHashV1,
  cloneV1,
  createV1TestKeys,
  examFixtureV1,
  insertAt,
  recordV1Proof,
  sessionAnchorV1,
  signCheckpointsV1,
  v1Context,
  type V1ExamFixture,
  type V1TestKeys,
} from './fixtures/typingProofV1Fixtures.js';

let keys: V1TestKeys;
let casual: ExportedProofV1;
let session: ExportedProofV1;
let exam: V1ExamFixture;
let examProof: ExportedProofV1;

beforeAll(async () => {
  keys = await createV1TestKeys();
  casual = await recordV1Proof('casual', { type: 'none' });
  session = await signCheckpointsV1(await recordV1Proof('class', await sessionAnchorV1(keys)), keys.checkpoint, {
    eventIndexes: [1, 3],
  });
  exam = await examFixtureV1(keys);
  examProof = await recordV1Proof('exam', exam.anchor);
});

async function verify(
  proof: ExportedProofV1,
  overrides: Parameters<typeof v1Context>[1] = {}
): Promise<SpecVerificationResult> {
  return verifyProofBySpec(proof, v1Context(keys, overrides));
}

/** `from` 以降のイベントを、PoSW と hash を作り直して繋ぎ直す (改ざんではなく、正直に記録し直した形) */
function rerecordFrom(proof: ExportedProofV1, from: number): void {
  const events = proof.proof.events;
  for (let i = from; i < events.length; i++) {
    const event = events[i]!;
    if (i > 0) event.previousHash = events[i - 1]!.hash;
    event.posw.intermediateHash = computePoswIntermediateHashV1({ ...event }, event.posw.nonce);
    event.hash = computeEventHashV1({ ...event });
  }
  const last = events.at(-1)?.hash ?? proof.typingProofData.initialEventChainHash;
  proof.proof.finalHash = last;
  proof.typingProofData.finalEventChainHash = last;
  proof.typingProofHash = computeFinalHashV1(proof.typingProofData);
  proof.checkpoints = [];
}

describe('typing-proof@1 root and chain edges', () => {
  it('fails the root when the first event starts from another hash even with the chain re-recorded', async () => {
    const proof = cloneV1(casual);
    proof.proof.events[0]!.previousHash = 'a'.repeat(64);
    rerecordFrom(proof, 0);
    const result = await verify(proof);
    expect([result.checks.chain, result.checks.root]).toEqual([
      { status: 'pass' },
      { status: 'fail', code: 'root-mismatch' },
    ]);
  });

  it('accepts two events with the same timestamp when they are honestly recorded', async () => {
    const proof = cloneV1(casual);
    proof.proof.events[2]!.timestamp = proof.proof.events[1]!.timestamp;
    rerecordFrom(proof, 2);
    expect((await verify(proof)).checks.chain).toEqual({ status: 'pass' });
  });

  it('fails the chain with hash-mismatch instead of throwing when a posw nonce is malformed', async () => {
    const proof = cloneV1(casual);
    proof.proof.events[1]!.posw.nonce = 'not-hex';
    expect((await verify(proof, { mode: 'fast' })).checks.chain).toEqual({ status: 'fail', code: 'hash-mismatch' });
  });

  it('fails the final hash when only typingProofData.finalEventChainHash is rewritten and rehashed', async () => {
    const proof = cloneV1(casual);
    proof.typingProofData.finalEventChainHash = 'a'.repeat(64);
    proof.typingProofHash = computeFinalHashV1(proof.typingProofData);
    expect((await verify(proof)).checks.finalHash).toEqual({ status: 'fail', code: 'final-hash-mismatch' });
  });

  it('leaves the session anchor not checked when the root does not match', async () => {
    const proof = cloneV1(session);
    proof.mode = 'assignment';
    expect((await verify(proof)).checks.sessionAnchor).toEqual({ status: 'not-checked' });
  });
});

describe('typing-proof@1 proof without events', () => {
  /** イベント 0 件の proof (root から始まり root で終わる)。申告の言語を支える languageSet が無い */
  function emptyProof(): ExportedProofV1 {
    const proof = cloneV1(casual);
    const root = proof.typingProofData.initialEventChainHash;
    proof.proof.events = [];
    proof.proof.totalEvents = 0;
    proof.proof.finalHash = root;
    proof.content = '';
    proof.checkpoints = [];
    proof.typingProofData.finalEventChainHash = root;
    proof.typingProofData.finalContentHash = computeContentHashV1('');
    proof.typingProofData.metadata = {
      totalEvents: 0,
      pasteEvents: 0,
      internalPasteEvents: 0,
      dropEvents: 0,
      insertEvents: 0,
      deleteEvents: 0,
      bulkInsertEvents: 0,
      totalTypingTime: 0,
      averageTypingSpeed: 0,
    };
    proof.typingProofHash = computeFinalHashV1(proof.typingProofData);
    return proof;
  }

  it('roots an empty chain at proof.finalHash and passes the chain', async () => {
    const result = await verify(emptyProof());
    expect([result.checks.root, result.checks.chain, result.checks.finalHash]).toEqual([
      { status: 'pass' },
      { status: 'pass' },
      { status: 'pass' },
    ]);
  });

  it('fails the declarations because no languageSet backs the declared language', async () => {
    expect((await verify(emptyProof())).checks.declarations).toEqual({ status: 'fail', code: 'language-mismatch' });
  });
});

describe('typing-proof@1 unsigned checkpoints', () => {
  it.each<[string, (p: ExportedProofV1) => void]>([
    [
      'a hash of another event',
      (p) => {
        p.checkpoints!.at(-1)!.hash = p.proof.events[0]!.hash;
      },
    ],
    [
      'a timestamp of another event',
      (p) => {
        p.checkpoints!.at(-1)!.timestamp += 1;
      },
    ],
    [
      'an eventIndex that repeats the previous one',
      (p) => {
        p.checkpoints!.push({ ...p.checkpoints!.at(-1)! });
      },
    ],
    [
      'an eventIndex written as a string',
      (p) => {
        const last = p.checkpoints!.at(-1)!;
        (last as { eventIndex: unknown }).eventIndex = String(last.eventIndex);
      },
    ],
    [
      'an eventIndex past the last event',
      (p) => {
        p.checkpoints!.at(-1)!.eventIndex = p.proof.events.length;
      },
    ],
  ])('fails the unsigned checkpoints for %s', async (_label, mutate) => {
    const proof = cloneV1(casual);
    mutate(proof);
    expect((await verify(proof, { mode: 'fast' })).checks.checkpoints).toEqual({
      status: 'fail',
      code: 'checkpoint-mismatch',
    });
  });
});

describe('typing-proof@1 signed checkpoint time order', () => {
  it('fails the signed checkpoints when the second serverTimestamp equals the first', async () => {
    const base = await recordV1Proof('class', await sessionAnchorV1(keys));
    const proof = await signCheckpointsV1(base, keys.checkpoint, {
      eventIndexes: [1, 3],
      mutate: (payload, i) => {
        if (i === 1) payload.serverTimestamp = payload.firstSeenAt;
      },
    });
    expect((await verify(proof, { mode: 'fast' })).checks.signedCheckpoints).toEqual({
      status: 'fail',
      code: 'signed-checkpoint-invalid',
    });
  });
});

describe('typing-proof@1 session anchor edges', () => {
  it('fails the session anchor with token-session-mismatch when an unsigned checkpoint precedes the signed ones of another session', async () => {
    // token の流用の検査は「最初の署名 cp」の sessionId を見る。先頭が未署名 cp の並びで、それを読み飛ばさずに
    // 「最初の cp」を見ると sessionId が無いので検査ごと素通りする (#988)
    const base = await recordV1Proof('class', await sessionAnchorV1(keys));
    const first = base.proof.events[1]!;
    base.checkpoints = [
      { eventIndex: 1, hash: first.hash, timestamp: first.timestamp, contentHash: checkpointContentHashV1(first.data) },
    ];
    const proof = await signCheckpointsV1(base, keys.checkpoint, { eventIndexes: [3], sessionId: 'v1-session-other' });
    expect((await verify(proof, { mode: 'fast' })).checks.sessionAnchor).toEqual({
      status: 'fail',
      code: 'token-session-mismatch',
    });
  });
});

describe('typing-proof@1 problem binding edges', () => {
  it.each<[string, (p: ExportedProofV1) => void]>([
    [
      'an examId of another exam',
      (p) => {
        p.exam!.examId = 'another-exam';
      },
    ],
    [
      'a variant the package does not name',
      (p) => {
        p.exam!.variant = 'B';
      },
    ],
    [
      'a startToken that does not open the package',
      (p) => {
        p.exam!.startToken = 'ZZZZ2345';
      },
    ],
    [
      'a problemId the bundle does not have',
      (p) => {
        p.exam!.problemId = 'p9';
      },
    ],
    [
      'a problemContentHash of other content',
      (p) => {
        p.exam!.problemContentHash = 'a'.repeat(64);
      },
    ],
  ])('fails the problem binding for %s', async (_label, mutate) => {
    const proof = cloneV1(examProof);
    mutate(proof);
    expect((await verify(proof, { mode: 'fast', examPackage: exam.file })).checks.problemBinding).toEqual({
      status: 'fail',
      code: 'exam-binding-invalid',
    });
  });

  it('fails the problem binding with an untrusted authority key that expired before releaseTime', async () => {
    const result = await verify(examProof, {
      mode: 'fast',
      examPackage: exam.file,
      trust: {
        checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
        checkpointKeys: [keys.checkpointEntry],
        examAuthorityKeys: [{ ...keys.examAuthorityEntry, validUntil: '2026-11-30T00:00:00.000Z' }],
      },
    });
    expect([result.checks.problemBinding, result.trust.keys.at(-1)?.status]).toEqual([
      { status: 'fail', code: 'exam-authority-key-untrusted' },
      'expired',
    ]);
  });

  it('records an unknown authority key as unknown at the package release time', async () => {
    const result = await verify(examProof, {
      mode: 'fast',
      examPackage: exam.file,
      trust: {
        checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
        checkpointKeys: [keys.checkpointEntry],
        examAuthorityKeys: [],
      },
    });
    expect(result.trust.keys).toEqual([
      { role: 'exam-authority', keyId: 'v1-test-exam', status: 'unknown', anchor: '2026-12-01T00:00:00.000Z' },
    ]);
  });

  it('passes a history through html when the package declares no allowed languages', async () => {
    const open = await examFixtureV1(keys, { allowedLanguages: [] });
    const proof = await recordV1Proof(
      'exam',
      open.anchor,
      async (tp) => {
        await tp.recordLanguageSet('html');
        await tp.recordEvent(insertAt(0, 'a'));
        await tp.recordLanguageSet('c');
      },
      'a'
    );
    expect((await verify(proof, { mode: 'fast', examPackage: open.file })).checks.problemBinding).toEqual({
      status: 'pass',
    });
  });

  it('leaves the allowed languages unrestricted for an underivable history when the package declares none', async () => {
    const open = await examFixtureV1(keys, { allowedLanguages: [] });
    const proof = await recordV1Proof('exam', open.anchor);
    proof.proof.events[0]!.data = { language: 'C ' };
    expect((await verify(proof, { mode: 'fast', examPackage: open.file })).checks.problemBinding).toEqual({
      status: 'pass',
    });
  });

  it('fails the allowed languages when the language history cannot be derived', async () => {
    const proof = cloneV1(examProof);
    proof.proof.events[0]!.data = { language: 'C ' };
    expect((await verify(proof, { mode: 'fast', examPackage: exam.file })).checks.problemBinding).toEqual({
      status: 'fail',
      code: 'exam-language-not-allowed',
    });
  });

  it.each([
    ['inside the window', '2026-12-01T01:00:00.000Z', true],
    ['before the release', '2026-11-30T23:00:00.000Z', false],
  ] as const)(
    'reports a submission %s in the advisory time-box without failing the binding',
    async (_l, at, within) => {
      const result = await verify(examProof, {
        mode: 'fast',
        examPackage: exam.file,
        submissionTimeMs: Date.parse(at),
      });
      const detail = result.detail as TypingProofV1Detail;
      expect([result.checks.problemBinding.status, detail.examBinding?.timeBox]).toEqual([
        'pass',
        {
          releaseTime: '2026-12-01T00:00:00.000Z',
          deadline: '2999-12-31T23:59:59.999Z',
          windowCoherent: true,
          withinWindow: within,
        },
      ]);
    }
  );

  it('reports the time-box window as unknown without a submission time', async () => {
    const result = await verify(examProof, { mode: 'fast', examPackage: exam.file });
    expect((result.detail as TypingProofV1Detail).examBinding?.timeBox?.withinWindow).toBeNull();
  });

  it('names the exam binding in the root anchor violation of an unbound exam proof', async () => {
    const result = await verify(examProof, { mode: 'fast', policy: { requireRootAnchor: true } });
    expect(result.acceptance.violations).toEqual([
      { code: 'root-anchor-missing', message: EXAM_ROOT_ANCHOR_REQUIRED_MESSAGE },
    ]);
  });
});
