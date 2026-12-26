/**
 * 新仕様の検証器のテスト (#914) で使う、書き手 (`TypingProof` の typing-proof@2 モード) と token / 署名 cp /
 * exam-package@2 の組み立て。鍵はテストごとに作るテスト鍵で、公開鍵だけを `trust` に入れる。
 *
 * proof は書き手で記録して `JSON.parse(JSON.stringify(...))` を通す (ファイルとして書き出した後の値)。署名 cp の順序や時刻を
 * 記録の途中で細かく決めたいテストは、式から 1 件ずつつなぐ `typingProofV2Fixtures.ts` の記録器を使う。
 */

import { EXAM_BUNDLE_SCHEMA, computeBundleProblemHash } from '../../exam/examBundle.js';
import { buildExamPackageV2, examPackageCoreOfV2, type ExamPackageFileV2 } from '../../exam/examPackageV2.js';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  type CheckpointPublicKey,
  type ExamAuthorityKey,
  type SpecVerificationContext,
} from '../../index.js';
import {
  canonicalizeV1,
  computeContentHashV1,
  computeFingerprintHashV1,
  type ProofModeV1,
  type SignedEnvelopeV1,
} from '../../specs/typingProofV1/index.js';
import {
  computeCheckpointLinkHashV2,
  computeEventHashV2,
  computeExamPackageHashV2,
  computeFinalHashV2,
  createSessionTokenV2,
  createSignedCheckpointV2,
  type SessionTokenPayloadV2,
  type SignedCheckpointPayloadV2,
} from '../../specs/typingProofV2/index.js';
import { TypingProof } from '../../typingProof/TypingProof.js';
import type {
  CheckpointDataV2,
  ExamBundleProblem,
  ExportedProofV2,
  FingerprintComponents,
  RecordEventInput,
  TypingProofV2AnchorSource,
} from '../../types.js';

export const TEST_COMPONENTS = { lang: 'ja-JP' } as unknown as FingerprintComponents;
/** 書き手が components から導く fingerprintHash (`SHA-256(UTF-8(C(components)))`) */
export const TEST_FP = computeFingerprintHashV1(TEST_COMPONENTS);
export const TEST_SERVER_NONCE = 'c'.repeat(64);
export const TEST_START_TOKEN = 'ABCD2345';
export const TEST_SESSION_ID = 'test-session';
export const TEST_EVALUATION_TIME = '2026-12-10T00:00:00.000Z';
export const TEST_KEY_VALID_FROM = '2026-01-01T00:00:00.000Z';
export const TEST_ISSUED_AT = '2026-12-01T00:00:00.000Z';
/** 試験の release (出題者鍵の有効期間はこの時刻で判定する) */
export const TEST_RELEASE_TIME = '2026-12-01T00:00:00.000Z';
/** 極小の Argon2id (テストの復号を速くする。params は core に載って署名される) */
export const TEST_FAST_KDF = {
  salt: '00112233445566778899aabbccddeeff',
  params: { memKiB: 256, iterations: 1, parallelism: 1 },
};

export interface TestSigner {
  keyId: string;
  privateKey: CryptoKey;
}

export interface TestKeys {
  checkpoint: TestSigner;
  checkpointEntry: CheckpointPublicKey;
  examAuthority: TestSigner;
  examAuthorityEntry: ExamAuthorityKey;
}

async function generateKey(keyId: string): Promise<{ signer: TestSigner; publicKeyJwk: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const publicKeyJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  return { signer: { keyId, privateKey: pair.privateKey }, publicKeyJwk };
}

export async function createTestKeys(): Promise<TestKeys> {
  const checkpoint = await generateKey('test-checkpoint');
  const examAuthority = await generateKey('test-exam');
  return {
    checkpoint: checkpoint.signer,
    checkpointEntry: {
      keyId: checkpoint.signer.keyId,
      algorithm: 'ECDSA-P256',
      publicKeyJwk: checkpoint.publicKeyJwk,
      status: 'active',
      validFrom: TEST_KEY_VALID_FROM,
      environment: 'production',
    },
    examAuthority: examAuthority.signer,
    examAuthorityEntry: {
      keyId: examAuthority.signer.keyId,
      algorithm: 'ECDSA-P256',
      publicKeyJwk: examAuthority.publicKeyJwk,
      status: 'active',
      validFrom: TEST_KEY_VALID_FROM,
    },
  };
}

/** テスト鍵だけを信頼する context */
export function testContext(keys: TestKeys, overrides: Partial<SpecVerificationContext> = {}): SpecVerificationContext {
  return {
    mode: 'full',
    trust: {
      checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
      checkpointKeys: [keys.checkpointEntry],
      examAuthorityKeys: [keys.examAuthorityEntry],
    },
    evaluationTime: TEST_EVALUATION_TIME,
    ...overrides,
  };
}

export function sessionTokenPayload(overrides: Partial<SessionTokenPayloadV2> = {}): SessionTokenPayloadV2 {
  return {
    kind: 'session-token',
    specVersion: 2,
    proofSpec: 'typing-proof@2',
    sessionId: TEST_SESSION_ID,
    serverNonce: TEST_SERVER_NONCE,
    fingerprintHash: TEST_FP,
    issuedAt: TEST_ISSUED_AT,
    turnstileVerified: true,
    hostname: null,
    action: null,
    ...overrides,
  };
}

export async function sessionAnchor(
  keys: TestKeys,
  overrides: Partial<SessionTokenPayloadV2> = {}
): Promise<Extract<TypingProofV2AnchorSource, { type: 'session' }>> {
  const payload = sessionTokenPayload(overrides);
  return {
    type: 'session',
    serverNonce: payload.serverNonce,
    sessionStartToken: await createSessionTokenV2(payload, keys.checkpoint),
  };
}

export interface ExamFixture {
  file: ExamPackageFileV2;
  anchor: Extract<TypingProofV2AnchorSource, { type: 'exam' }>;
}

/** 2 問のバンドル (`p1` は c の starter 付き、`p2` は starter 無し) の exam-package@2 と、`problemId` の anchor */
export async function examFixture(
  keys: TestKeys,
  options: { allowedLanguages?: string[]; problemId?: 'p1' | 'p2'; problems?: ExamBundleProblem[] } = {}
): Promise<ExamFixture> {
  const problems = options.problems ?? [
    {
      problemId: 'p1',
      statement: '# Problem 1',
      starter: { filename: 'p1.c', language: 'c', content: '/* TODO */\n' },
    },
    { problemId: 'p2', statement: '# Problem 2' },
  ];
  const file = await buildExamPackageV2(
    {
      examId: 'test-exam',
      problemId: 'bundle',
      variant: null,
      kdf: TEST_FAST_KDF,
      releaseTime: TEST_RELEASE_TIME,
      deadline: '2999-12-31T23:59:59.999Z',
      allowed: { languages: options.allowedLanguages ?? ['c'] },
      seb: null,
      input: null,
    },
    { schema: EXAM_BUNDLE_SCHEMA, problems },
    TEST_START_TOKEN,
    keys.examAuthority
  );
  const problem = problems.find((p) => p.problemId === (options.problemId ?? 'p2'))!;
  return {
    file,
    anchor: {
      type: 'exam',
      packageHash: computeExamPackageHashV2(examPackageCoreOfV2(file)),
      examId: file.examId,
      problemId: problem.problemId,
      variant: null,
      startToken: TEST_START_TOKEN,
      problemContentHash: await computeBundleProblemHash(problem),
    },
  };
}

/** 記録の手順。`tp` に直接イベントを足す */
export type RecordingScript = (tp: TypingProof) => Promise<void>;

/** offset に text を打つ contentChange (1 回) */
export function insertAt(offset: number, text: string, group = offset): RecordEventInput {
  return {
    type: 'contentChange',
    inputType: 'insertText',
    data: text,
    rangeOffset: offset,
    rangeLength: 0,
    range: { startLineNumber: 1, startColumn: offset + 1, endLineNumber: 1, endColumn: offset + 1 },
    edit: { kind: 'type', group, replacementSource: null },
  };
}

/** 言語 c を決めて `ab` を打つ */
export const typeAbInC: RecordingScript = async (tp) => {
  await tp.recordLanguageSet('c');
  await tp.recordEvent({ type: 'keyDown', data: null });
  await tp.recordEvent(insertAt(0, 'a'));
  await tp.recordEvent(insertAt(1, 'b'));
};

/** 書き手で記録して export し、JSON を通した値を返す */
export async function recordProof(
  mode: ProofModeV1,
  anchor: TypingProofV2AnchorSource,
  script: RecordingScript = typeAbInC,
  content = 'ab'
): Promise<ExportedProofV2> {
  const tp = new TypingProof();
  await tp.initializeV2({ mode, fingerprintComponents: TEST_COMPONENTS, anchor });
  await script(tp);
  return JSON.parse(JSON.stringify(await tp.exportProofV2(content))) as ExportedProofV2;
}

/** 未署名 cp と署名 cp の contentHash の式 (`SHA-256(UTF-8(C(data ?? null)))`) */
export function checkpointContentHash(data: unknown): string {
  return computeContentHashV1(canonicalizeV1(data ?? null));
}

export interface SignCheckpointsOptions {
  /** 署名する eventIndex (未署名 cp が無いところには cp を作る)。省略は export 済みの cp すべて */
  eventIndexes?: number[];
  sessionId?: string;
  /** 1 個目の serverTimestamp (以降は 1 秒ずつ進める) */
  firstServerTime?: string;
  /** payload を署名の前に書き換える (負の対照用) */
  mutate?: (payload: SignedCheckpointPayloadV2, index: number) => void;
}

/**
 * proof の cp に signed-checkpoint@2 の署名を付けた写しを返す (連鎖は checkpointIndex 連番・
 * previousSignedCheckpointHash・totalEventsSincePrevious。editor の SignedCheckpointService と同じ規則)。
 */
export async function signCheckpoints(
  proof: ExportedProofV2,
  signer: TestSigner,
  options: SignCheckpointsOptions = {}
): Promise<ExportedProofV2> {
  const out = JSON.parse(JSON.stringify(proof)) as ExportedProofV2;
  const events = out.proof.events;
  const existing = out.checkpoints ?? [];
  const indexes = [...new Set(options.eventIndexes ?? existing.map((cp) => cp.eventIndex))].sort((a, b) => a - b);
  const startMs = Date.parse(options.firstServerTime ?? '2026-12-01T00:01:00.000Z');
  const firstSeenAt = new Date(startMs).toISOString();

  let previous: SignedCheckpointPayloadV2 | null = null;
  let previousEventIndex = -1;
  const signed = new Map<number, CheckpointDataV2>();
  for (const [i, eventIndex] of indexes.entries()) {
    const event = events[eventIndex]!;
    const contentHash = checkpointContentHash(event.data);
    const payload: SignedCheckpointPayloadV2 = {
      kind: 'signed-checkpoint',
      specVersion: 2,
      proofSpec: 'typing-proof@2',
      sessionId: options.sessionId ?? TEST_SESSION_ID,
      tabId: 'test-tab',
      checkpointIndex: i,
      eventIndex,
      initialEventChainHash: out.typingProofData.initialEventChainHash,
      chainHash: event.hash,
      contentHash,
      previousSignedCheckpointHash: previous ? computeCheckpointLinkHashV2(previous) : null,
      totalEventsSincePrevious: eventIndex - previousEventIndex,
      clientTimestamp: new Date(startMs + i * 1000 - 50).toISOString(),
      serverTimestamp: new Date(startMs + i * 1000).toISOString(),
      firstSeenAt,
    };
    options.mutate?.(payload, i);
    const envelope: SignedEnvelopeV1<SignedCheckpointPayloadV2> = await createSignedCheckpointV2(payload, signer);
    signed.set(eventIndex, {
      eventIndex,
      hash: event.hash,
      timestamp: event.timestamp,
      contentHash,
      signature: envelope,
    });
    previous = payload;
    previousEventIndex = eventIndex;
  }
  const merged = new Map<number, CheckpointDataV2>(existing.map((cp) => [cp.eventIndex, cp]));
  for (const [eventIndex, cp] of signed) merged.set(eventIndex, cp);
  out.checkpoints = [...merged.values()].sort((a, b) => a.eventIndex - b.eventIndex);
  return out;
}

/**
 * 最初のイベント以降のイベント時刻を `intervalMs` 間隔に置き直し、hash を作り直した写しを返す (改ざんではなく、
 * その間隔で打鍵して正直に記録した形。チェーンの検証を通る)。cp は外すので、署名する側が作り直す。
 * post-hoc (事後の一括署名。#320 / #939) の照合を、長いセッションで試すのに使う。
 */
export function spreadEventsApart(proof: ExportedProofV2, intervalMs: number): ExportedProofV2 {
  const out = cloneJson(proof);
  const events = out.proof.events;
  for (let i = 1; i < events.length; i++) {
    const event = events[i]!;
    event.timestamp = events[0]!.timestamp + i * intervalMs;
    event.previousHash = events[i - 1]!.hash;
    event.hash = computeEventHashV2({ ...event });
  }
  const last = events.at(-1)?.hash ?? out.typingProofData.initialEventChainHash;
  out.proof.finalHash = last;
  out.typingProofData.finalEventChainHash = last;
  // 記録の長さ (メタデータの再カウントは、申告がイベントの時間幅より短いと落とす)
  out.typingProofData.metadata.totalTypingTime = events.at(-1)?.timestamp ?? 0;
  out.typingProofHash = computeFinalHashV2(out.typingProofData);
  out.checkpoints = [];
  return out;
}

/**
 * 記録しながら署名した形の署名 cp を付ける: cp のサーバ時刻が token の issuedAt (`TEST_ISSUED_AT`) からイベント時刻と
 * 同じだけ進み、通信に 1 秒かかる。`signCheckpoints` の既定 (issuedAt の 1 分後から 1 秒ずつ) は、長いセッションでは
 * 記録の後でまとめて署名した形 (post-hoc) になる。
 */
export function signCheckpointsWhileRecording(
  proof: ExportedProofV2,
  signer: TestSigner,
  eventIndexes: number[]
): Promise<ExportedProofV2> {
  const issuedAtMs = Date.parse(TEST_ISSUED_AT);
  return signCheckpoints(proof, signer, {
    eventIndexes,
    mutate: (payload) => {
      const at = issuedAtMs + proof.proof.events[payload.eventIndex]!.timestamp + 1000;
      payload.clientTimestamp = new Date(at - 50).toISOString();
      payload.serverTimestamp = new Date(at).toISOString();
    },
  });
}

/** JSON を通した写し (テストが書き換えても元に漏れない) */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
