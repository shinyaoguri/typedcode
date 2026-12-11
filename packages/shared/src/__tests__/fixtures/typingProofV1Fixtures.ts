/**
 * typing-proof@1 の検証器のテスト (#914) で使う、書き手 (TypingProof の v1 モード) と token / 署名 cp /
 * exam-package@1 の組み立て。鍵はテストごとに作るテスト鍵で、公開鍵だけを `trust` に入れる。
 *
 * proof は書き手で記録して `JSON.parse(JSON.stringify(...))` を通す (ファイルとして書き出した後の値)。
 * token・署名 cp は shared の `createSessionTokenV1` / `createSignedCheckpointV1` で作る (workers の発行は #915)。
 */

import { EXAM_BUNDLE_SCHEMA, computeBundleProblemHash } from '../../exam/examBundle.js';
import { buildExamPackageV1, examPackageCoreOfV1, type ExamPackageFileV1 } from '../../exam/examPackageV1.js';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  type CheckpointPublicKey,
  type ExamAuthorityKey,
  type SpecVerificationContext,
} from '../../index.js';
import {
  canonicalizeV1,
  computeCheckpointLinkHashV1,
  computeContentHashV1,
  computeEventHashV1,
  computeExamPackageHashV1,
  computeFinalHashV1,
  computeFingerprintHashV1,
  computePoswIntermediateHashV1,
  createSessionTokenV1,
  createSignedCheckpointV1,
  type ProofModeV1,
  type SessionTokenPayloadV1,
  type SignedCheckpointPayloadV1,
  type SignedEnvelopeV1,
} from '../../specs/typingProofV1/index.js';
import { TypingProof } from '../../typingProof/TypingProof.js';
import type {
  CheckpointDataV1,
  ExamBundleProblem,
  ExportedProofV1,
  FingerprintComponents,
  RecordEventInput,
  TypingProofV1AnchorSource,
} from '../../types.js';

export const V1_COMPONENTS = { lang: 'ja-JP' } as unknown as FingerprintComponents;
/** 書き手が components から導く fingerprintHash (`SHA-256(UTF-8(C(components)))`) */
export const V1_FP = computeFingerprintHashV1(V1_COMPONENTS);
export const V1_SERVER_NONCE = 'c'.repeat(64);
export const V1_START_TOKEN = 'ABCD2345';
export const V1_SESSION_ID = 'v1-session';
export const V1_EVALUATION_TIME = '2026-12-10T00:00:00.000Z';
export const V1_KEY_VALID_FROM = '2026-01-01T00:00:00.000Z';
export const V1_ISSUED_AT = '2026-12-01T00:00:00.000Z';
/** 試験の release (出題者鍵の有効期間はこの時刻で判定する) */
export const V1_RELEASE_TIME = '2026-12-01T00:00:00.000Z';
/** 極小の Argon2id (テストの復号を速くする。params は core に載って署名される) */
export const V1_FAST_KDF = {
  salt: '00112233445566778899aabbccddeeff',
  params: { memKiB: 256, iterations: 1, parallelism: 1 },
};

export interface V1Signer {
  keyId: string;
  privateKey: CryptoKey;
}

export interface V1TestKeys {
  checkpoint: V1Signer;
  checkpointEntry: CheckpointPublicKey;
  examAuthority: V1Signer;
  examAuthorityEntry: ExamAuthorityKey;
}

async function generateKey(keyId: string): Promise<{ signer: V1Signer; publicKeyJwk: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const publicKeyJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  return { signer: { keyId, privateKey: pair.privateKey }, publicKeyJwk };
}

export async function createV1TestKeys(): Promise<V1TestKeys> {
  const checkpoint = await generateKey('v1-test-checkpoint');
  const examAuthority = await generateKey('v1-test-exam');
  return {
    checkpoint: checkpoint.signer,
    checkpointEntry: {
      keyId: checkpoint.signer.keyId,
      algorithm: 'ECDSA-P256',
      publicKeyJwk: checkpoint.publicKeyJwk,
      status: 'active',
      validFrom: V1_KEY_VALID_FROM,
      environment: 'production',
    },
    examAuthority: examAuthority.signer,
    examAuthorityEntry: {
      keyId: examAuthority.signer.keyId,
      algorithm: 'ECDSA-P256',
      publicKeyJwk: examAuthority.publicKeyJwk,
      status: 'active',
      validFrom: V1_KEY_VALID_FROM,
    },
  };
}

/** テスト鍵だけを信頼する context */
export function v1Context(keys: V1TestKeys, overrides: Partial<SpecVerificationContext> = {}): SpecVerificationContext {
  return {
    mode: 'full',
    trust: {
      checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
      checkpointKeys: [keys.checkpointEntry],
      examAuthorityKeys: [keys.examAuthorityEntry],
    },
    evaluationTime: V1_EVALUATION_TIME,
    ...overrides,
  };
}

export function sessionTokenPayloadV1(overrides: Partial<SessionTokenPayloadV1> = {}): SessionTokenPayloadV1 {
  return {
    kind: 'session-token',
    specVersion: 1,
    proofSpec: 'typing-proof@1',
    sessionId: V1_SESSION_ID,
    serverNonce: V1_SERVER_NONCE,
    fingerprintHash: V1_FP,
    issuedAt: V1_ISSUED_AT,
    turnstileVerified: true,
    hostname: null,
    action: null,
    poswIterations: 1000,
    ...overrides,
  };
}

export async function sessionAnchorV1(
  keys: V1TestKeys,
  overrides: Partial<SessionTokenPayloadV1> = {}
): Promise<Extract<TypingProofV1AnchorSource, { type: 'session' }>> {
  const payload = sessionTokenPayloadV1(overrides);
  return {
    type: 'session',
    serverNonce: payload.serverNonce,
    sessionStartToken: await createSessionTokenV1(payload, keys.checkpoint),
  };
}

export interface V1ExamFixture {
  file: ExamPackageFileV1;
  anchor: Extract<TypingProofV1AnchorSource, { type: 'exam' }>;
}

/** 2 問のバンドル (`p1` は c の starter 付き、`p2` は starter 無し) の exam-package@1 と、`problemId` の anchor */
export async function examFixtureV1(
  keys: V1TestKeys,
  options: { allowedLanguages?: string[]; problemId?: 'p1' | 'p2'; problems?: ExamBundleProblem[] } = {}
): Promise<V1ExamFixture> {
  const problems = options.problems ?? [
    {
      problemId: 'p1',
      statement: '# Problem 1',
      starter: { filename: 'p1.c', language: 'c', content: '/* TODO */\n' },
    },
    { problemId: 'p2', statement: '# Problem 2' },
  ];
  const file = await buildExamPackageV1(
    {
      examId: 'v1-exam',
      problemId: 'bundle',
      variant: null,
      kdf: V1_FAST_KDF,
      releaseTime: V1_RELEASE_TIME,
      deadline: '2999-12-31T23:59:59.999Z',
      allowed: { languages: options.allowedLanguages ?? ['c'] },
    },
    { schema: EXAM_BUNDLE_SCHEMA, problems },
    V1_START_TOKEN,
    keys.examAuthority
  );
  const problem = problems.find((p) => p.problemId === (options.problemId ?? 'p2'))!;
  return {
    file,
    anchor: {
      type: 'exam',
      packageHash: computeExamPackageHashV1(examPackageCoreOfV1(file)),
      examId: file.examId,
      problemId: problem.problemId,
      variant: null,
      startToken: V1_START_TOKEN,
      problemContentHash: await computeBundleProblemHash(problem),
    },
  };
}

/** 記録の手順。`tp` に直接イベントを足す */
export type V1Script = (tp: TypingProof) => Promise<void>;

/** offset に text を打つ contentChange (1 回) */
export function insertAt(offset: number, text: string): RecordEventInput {
  return {
    type: 'contentChange',
    inputType: 'insertText',
    data: text,
    rangeOffset: offset,
    rangeLength: 0,
    range: { startLineNumber: 1, startColumn: offset + 1, endLineNumber: 1, endColumn: offset + 1 },
  };
}

/** 言語 c を決めて `ab` を打つ */
export const typeAbInC: V1Script = async (tp) => {
  await tp.recordLanguageSet('c');
  await tp.recordEvent({ type: 'keyDown', data: null });
  await tp.recordEvent(insertAt(0, 'a'));
  await tp.recordEvent(insertAt(1, 'b'));
};

/** 書き手で記録して export し、JSON を通した値を返す */
export async function recordV1Proof(
  mode: ProofModeV1,
  anchor: TypingProofV1AnchorSource,
  script: V1Script = typeAbInC,
  content = 'ab'
): Promise<ExportedProofV1> {
  const tp = new TypingProof();
  await tp.initializeV1({ mode, fingerprintComponents: V1_COMPONENTS, anchor });
  await script(tp);
  return JSON.parse(JSON.stringify(await tp.exportProofV1(content))) as ExportedProofV1;
}

/** 未署名 cp と署名 cp の contentHash の式 (`SHA-256(UTF-8(C(data ?? null)))`) */
export function checkpointContentHashV1(data: unknown): string {
  return computeContentHashV1(canonicalizeV1(data ?? null));
}

export interface SignCheckpointsOptions {
  /** 署名する eventIndex (未署名 cp が無いところには cp を作る)。省略は export 済みの cp すべて */
  eventIndexes?: number[];
  sessionId?: string;
  /** 1 個目の serverTimestamp (以降は 1 秒ずつ進める) */
  firstServerTime?: string;
  /** payload を署名の前に書き換える (負の対照用) */
  mutate?: (payload: SignedCheckpointPayloadV1, index: number) => void;
}

/**
 * proof の cp に signed-checkpoint@1 の署名を付けた写しを返す (連鎖は checkpointIndex 連番・
 * previousSignedCheckpointHash・totalEventsSincePrevious。editor の SignedCheckpointService と同じ規則)。
 */
export async function signCheckpointsV1(
  proof: ExportedProofV1,
  signer: V1Signer,
  options: SignCheckpointsOptions = {}
): Promise<ExportedProofV1> {
  const out = JSON.parse(JSON.stringify(proof)) as ExportedProofV1;
  const events = out.proof.events;
  const existing = out.checkpoints ?? [];
  const indexes = [...new Set(options.eventIndexes ?? existing.map((cp) => cp.eventIndex))].sort((a, b) => a - b);
  const startMs = Date.parse(options.firstServerTime ?? '2026-12-01T00:01:00.000Z');
  const firstSeenAt = new Date(startMs).toISOString();

  let previous: SignedCheckpointPayloadV1 | null = null;
  let previousEventIndex = -1;
  const signed = new Map<number, CheckpointDataV1>();
  for (const [i, eventIndex] of indexes.entries()) {
    const event = events[eventIndex]!;
    const contentHash = checkpointContentHashV1(event.data);
    const payload: SignedCheckpointPayloadV1 = {
      kind: 'signed-checkpoint',
      specVersion: 1,
      proofSpec: 'typing-proof@1',
      sessionId: options.sessionId ?? V1_SESSION_ID,
      tabId: 'v1-tab',
      checkpointIndex: i,
      eventIndex,
      initialEventChainHash: out.typingProofData.initialEventChainHash,
      chainHash: event.hash,
      contentHash,
      previousSignedCheckpointHash: previous ? computeCheckpointLinkHashV1(previous) : null,
      totalEventsSincePrevious: eventIndex - previousEventIndex,
      poswIterations: 1000,
      clientTimestamp: new Date(startMs + i * 1000 - 50).toISOString(),
      serverTimestamp: new Date(startMs + i * 1000).toISOString(),
      firstSeenAt,
    };
    options.mutate?.(payload, i);
    const envelope: SignedEnvelopeV1<SignedCheckpointPayloadV1> = await createSignedCheckpointV1(payload, signer);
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
  const merged = new Map<number, CheckpointDataV1>(existing.map((cp) => [cp.eventIndex, cp]));
  for (const [eventIndex, cp] of signed) merged.set(eventIndex, cp);
  out.checkpoints = [...merged.values()].sort((a, b) => a.eventIndex - b.eventIndex);
  return out;
}

/**
 * 最初のイベント以降のイベント時刻を `intervalMs` 間隔に置き直し、PoSW と hash を作り直した写しを返す (改ざんではなく、
 * その間隔で打鍵して正直に記録した形。チェーン・PoSW は full の検証を通る)。cp は外すので、署名する側が作り直す。
 * post-hoc (事後の一括署名。#320 / #939) の照合を、長いセッションで試すのに使う。
 */
export function spreadEventsApartV1(proof: ExportedProofV1, intervalMs: number): ExportedProofV1 {
  const out = cloneV1(proof);
  const events = out.proof.events;
  for (let i = 1; i < events.length; i++) {
    const event = events[i]!;
    event.timestamp = events[0]!.timestamp + i * intervalMs;
    event.previousHash = events[i - 1]!.hash;
    event.posw.intermediateHash = computePoswIntermediateHashV1({ ...event }, event.posw.nonce);
    event.hash = computeEventHashV1({ ...event });
  }
  const last = events.at(-1)?.hash ?? out.typingProofData.initialEventChainHash;
  out.proof.finalHash = last;
  out.typingProofData.finalEventChainHash = last;
  // 記録の長さ (メタデータの再カウントは、申告がイベントの時間幅より短いと落とす)
  out.typingProofData.metadata.totalTypingTime = events.at(-1)?.timestamp ?? 0;
  out.typingProofHash = computeFinalHashV1(out.typingProofData);
  out.checkpoints = [];
  return out;
}

/**
 * 記録しながら署名した形の署名 cp を付ける: cp のサーバ時刻が token の issuedAt (`V1_ISSUED_AT`) からイベント時刻と
 * 同じだけ進み、通信に 1 秒かかる。`signCheckpointsV1` の既定 (issuedAt の 1 分後から 1 秒ずつ) は、長いセッションでは
 * 記録の後でまとめて署名した形 (post-hoc) になる。
 */
export function signCheckpointsWhileRecordingV1(
  proof: ExportedProofV1,
  signer: V1Signer,
  eventIndexes: number[]
): Promise<ExportedProofV1> {
  const issuedAtMs = Date.parse(V1_ISSUED_AT);
  return signCheckpointsV1(proof, signer, {
    eventIndexes,
    mutate: (payload) => {
      const at = issuedAtMs + proof.proof.events[payload.eventIndex]!.timestamp + 1000;
      payload.clientTimestamp = new Date(at - 50).toISOString();
      payload.serverTimestamp = new Date(at).toISOString();
    },
  });
}

/** JSON を通した写し (テストが書き換えても元に漏れない) */
export function cloneV1<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
