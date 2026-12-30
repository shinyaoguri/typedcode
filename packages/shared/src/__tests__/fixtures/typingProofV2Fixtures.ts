/**
 * typing-proof@2 の検証器のテスト (#1141) と凍結 proof の生成で使う、小さな記録器。
 *
 * 書き手 (`TypingProof` の v2 モード) は #1143 でまだ無いので、`specs/typingProofV2/` の式でイベントを 1 件ずつつなぐ。
 * 署名 cp・受領・SEB の記録を、記録の途中に (正しい順でも、間違った順でも) 挟めるようにしてある。時計は仮想で、
 * `advance` でだけ進む。鍵と context は版によらないので typing-proof@1 のもの (`createTestKeys`・`testContext`) を使う。
 *
 * `exportProof` は `JSON.parse(JSON.stringify(...))` を通した値 (ファイルとして書き出した後の値) を返す。
 */

import { EXAM_BUNDLE_SCHEMA, computeBundleProblemHash } from '../../exam/examBundle.js';
import { buildExamPackageV2, examPackageCoreOfV2, type ExamPackageFileV2 } from '../../exam/examPackageV2.js';
import { canonicalizeV1 } from '../../specs/typingProofV1/canonical.js';
import {
  computeContentHashV1,
  computeFingerprintHashV1,
  type EventLikeV1,
} from '../../specs/typingProofV1/formulas.js';
import { createEnvelope, type SignedEnvelopeV1 } from '../../specs/typingProofV1/payloads.js';
import type { ProofModeV1 } from '../../specs/typingProofV1/constants.js';
import {
  computeExamPackageHashV2,
  type ExamPackageInputV2,
  type ExamPackageSebV2,
} from '../../specs/typingProofV2/examPackage.js';
import {
  computeCheckpointEnvelopeHashV2,
  computeCheckpointLinkHashV2,
  computeEventHashV2,
  computeFinalHashV2,
  computeRootV2,
  createSessionTokenV2,
  createSignedCheckpointV2,
  truncateRecordedTextV2,
  validateSebAttestationPayloadV1,
  type EditV2,
  type EventDataByTypeV2,
  type RootAnchorV2,
  type SebAttestationPayloadV1,
  type SessionTokenPayloadV2,
  type SignedCheckpointPayloadV2,
} from '../../specs/typingProofV2/index.js';
import { evaluatePureTyping } from '../../typingProof/structuralEdit.js';
import type {
  CheckpointDataV2,
  ExamProofBlockV2,
  ExportedProofV2,
  FingerprintComponents,
  InputType,
  StoredEvent,
  StoredEventV2,
} from '../../types.js';
import {
  TEST_COMPONENTS,
  TEST_FAST_KDF,
  TEST_ISSUED_AT,
  TEST_RELEASE_TIME,
  TEST_SERVER_NONCE,
  TEST_START_TOKEN,
  type TestSigner,
  type TestKeys,
} from './recordedProofFixtures.js';

export const V2_SESSION_ID = 'v2-session';
const ROOT_NONCE = 'd'.repeat(64);

const iso = (ms: number): string => new Date(ms).toISOString();

export interface V2RecorderOptions {
  mode?: ProofModeV1;
  /** session の anchor */
  token?: SignedEnvelopeV1<SessionTokenPayloadV2>;
  /** exam の anchor */
  exam?: ExamProofBlockV2;
  components?: FingerprintComponents;
  rootNonce?: string;
  sessionId?: string;
  /** イベント時刻 0 の実時刻 (署名のサーバ時刻の基点) */
  startedAt?: string;
}

type EventFields = Partial<Omit<StoredEventV2, 'sequence' | 'timestamp' | 'previousHash' | 'hash'>> & {
  type: StoredEventV2['type'];
};

export interface SignOptions {
  /** 署名するイベント (省略は最後のイベント) */
  eventIndex?: number;
  /** 指すイベントの時刻から、サーバ時刻までの遅れ (既定 1 秒) */
  delayMs?: number;
  /** payload を署名の前に書き換える (負の対照用) */
  mutate?: (payload: SignedCheckpointPayloadV2) => void;
}

export class V2Recorder {
  readonly events: StoredEventV2[] = [];
  readonly root: string;
  content = '';
  clockMs = 0;
  private readonly checkpoints: CheckpointDataV2[] = [];
  private readonly mode: ProofModeV1;
  private readonly fingerprint: { hash: string; components: FingerprintComponents };
  private readonly options: V2RecorderOptions;
  private readonly startedAtMs: number;
  private nextGroup = 0;

  constructor(options: V2RecorderOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? (options.exam ? 'exam' : options.token ? 'class' : 'casual');
    const components = JSON.parse(JSON.stringify(options.components ?? TEST_COMPONENTS)) as FingerprintComponents;
    this.fingerprint = { hash: computeFingerprintHashV1(components), components };
    this.startedAtMs = Date.parse(options.startedAt ?? TEST_ISSUED_AT);
    this.root = computeRootV2({
      mode: this.mode,
      fingerprintHash: this.fingerprint.hash,
      nonce: this.rootNonce,
      anchor: this.anchor(),
    });
  }

  private get rootNonce(): string {
    return this.options.rootNonce ?? ROOT_NONCE;
  }

  private anchor(): RootAnchorV2 {
    const { exam, token } = this.options;
    if (exam) {
      const { packageSpec, packageHash, startToken, problemId, problemContentHash } = exam;
      return { type: 'exam', packageSpec, packageHash, startToken, problemId, problemContentHash };
    }
    return token ? { type: 'session', serverNonce: token.payload.serverNonce } : { type: 'none' };
  }

  /** いまのチェーンの先頭の hash */
  get head(): string {
    return this.events.at(-1)?.hash ?? this.root;
  }

  advance(ms: number): this {
    this.clockMs += ms;
    return this;
  }

  /** イベントを 1 件つなぎ、その番号を返す */
  record(fields: EventFields): number {
    const event = {
      inputType: null,
      data: null,
      rangeOffset: null,
      rangeLength: null,
      range: null,
      edit: null,
      ...fields,
      sequence: this.events.length,
      timestamp: this.clockMs,
      previousHash: this.head,
    };
    const hash = computeEventHashV2(event as unknown as EventLikeV1);
    this.events.push({ ...event, hash } as unknown as StoredEventV2);
    return this.events.length - 1;
  }

  language(language: string): number {
    return this.record({ type: 'languageSet', data: { language } as never });
  }

  /** 編集 1 件。`edit` の省略は、新しい番号の打鍵 */
  change(offset: number, deleteLength: number, text: string, inputType: InputType, edit?: EditV2): number {
    const position = (at: number) => {
      const lines = this.content.slice(0, at).split('\n');
      return { line: lines.length, column: lines.at(-1)!.length + 1 };
    };
    const start = position(offset);
    const end = position(offset + deleteLength);
    const index = this.record({
      type: 'contentChange',
      inputType,
      data: text,
      rangeOffset: offset,
      rangeLength: deleteLength,
      range: {
        startLineNumber: start.line,
        startColumn: start.column,
        endLineNumber: end.line,
        endColumn: end.column,
      },
      edit: edit ?? { kind: 'type', group: this.group(), replacementSource: null },
    });
    this.content = this.content.slice(0, offset) + text + this.content.slice(offset + deleteLength);
    return index;
  }

  /** 末尾に 1 文字ずつ打つ (1 打鍵 `intervalMs`) */
  type(text: string, intervalMs = 100): this {
    for (const char of text) {
      this.advance(intervalMs);
      this.change(this.content.length, 0, char, char === '\n' ? 'insertLineBreak' : 'insertText');
    }
    return this;
  }

  /** 同じ変更イベントの編集に振る番号を 1 つ取る */
  group(): number {
    return this.nextGroup++;
  }

  /**
   * 「すべて置換」: 一致した所を後ろから置き換え、どれも同じ番号 (`group`) にする。`recorded: false` は、置換の記録
   * (`replacePerformed`) を残さない
   */
  replaceAll(
    query: string,
    replacement: string,
    { recorded = true, source = 'typed' }: { recorded?: boolean; source?: EditV2['replacementSource'] } = {}
  ): { group: number; eventIndexes: number[] } {
    const group = this.group();
    const offsets: number[] = [];
    for (let at = this.content.indexOf(query); at >= 0; at = this.content.indexOf(query, at + query.length)) {
      offsets.unshift(at);
    }
    if (recorded) {
      const data: EventDataByTypeV2['replacePerformed'] = {
        query: truncateRecordedTextV2(query),
        querySource: 'typed',
        regex: false,
        matchCase: true,
        wholeWord: false,
        replacement: truncateRecordedTextV2(replacement),
        replacementSource: source!,
        preserveCase: false,
        group,
        matchCount: offsets.length,
      };
      this.record({ type: 'replacePerformed', data });
    }
    const edit: EditV2 = { kind: 'replaceAll', group, replacementSource: source };
    const eventIndexes = offsets.map((at) => this.change(at, query.length, replacement, 'replaceContent', edit));
    return { group, eventIndexes };
  }

  /** 最後のイベントに、署名の無い cp を付ける (書き手が export のときに作るもの) */
  markCheckpoint(): void {
    const event = this.events.at(-1)!;
    const contentHash = computeContentHashV1(canonicalizeV1(event.data ?? null));
    this.checkpoints.push({ eventIndex: event.sequence, hash: event.hash, timestamp: event.timestamp, contentHash });
  }

  /** イベントを指す cp を作って署名する (連鎖は editor の SignedCheckpointService と同じ規則) */
  async sign(signer: TestSigner, options: SignOptions = {}): Promise<SignedEnvelopeV1<SignedCheckpointPayloadV2>> {
    const eventIndex = options.eventIndex ?? this.events.length - 1;
    const event = this.events[eventIndex]!;
    const signed = this.checkpoints.flatMap((cp) => cp.signature?.payload ?? []);
    const previous = signed.at(-1);
    const serverTimestamp = iso(this.startedAtMs + event.timestamp + (options.delayMs ?? 1000));
    const contentHash = computeContentHashV1(canonicalizeV1(event.data ?? null));
    const payload: SignedCheckpointPayloadV2 = {
      kind: 'signed-checkpoint',
      specVersion: 2,
      proofSpec: 'typing-proof@2',
      sessionId: this.options.sessionId ?? V2_SESSION_ID,
      tabId: 'v2-tab',
      checkpointIndex: signed.length,
      eventIndex,
      initialEventChainHash: this.root,
      chainHash: event.hash,
      contentHash,
      previousSignedCheckpointHash: previous ? computeCheckpointLinkHashV2(previous) : null,
      totalEventsSincePrevious: eventIndex - (previous?.eventIndex ?? -1),
      clientTimestamp: iso(Date.parse(serverTimestamp) - 50),
      serverTimestamp,
      firstSeenAt: signed[0]?.firstSeenAt ?? serverTimestamp,
    };
    options.mutate?.(payload);
    const signature = await createSignedCheckpointV2(payload, signer);
    this.checkpoints.push({ eventIndex, hash: event.hash, timestamp: event.timestamp, contentHash, signature });
    return signature;
  }

  /** 署名 cp を受け取ったことを記録する */
  receive(envelope: SignedEnvelopeV1<SignedCheckpointPayloadV2>): number {
    return this.receiveRaw(envelope.payload.checkpointIndex, computeCheckpointEnvelopeHashV2(envelope));
  }

  receiveRaw(checkpointIndex: number, envelopeHash: string): number {
    return this.record({ type: 'checkpointReceived', data: { checkpointIndex, envelopeHash } });
  }

  /** いまの先頭に署名を取り、`networkMs` 後に受け取る。受領のイベントの番号を返す */
  async signAndReceive(signer: TestSigner, networkMs = 1000): Promise<number> {
    const envelope = await this.sign(signer, { delayMs: networkMs });
    return this.advance(networkMs).receive(envelope);
  }

  /** SEB の記録を残す (既定は、いまの先頭で nonce を求めた正しい記録) */
  async attestSeb(
    signer: TestSigner,
    overrides: Partial<SebAttestationPayloadV1> = {},
    tamper: (envelope: SignedEnvelopeV1<SebAttestationPayloadV1>) => void = () => {}
  ): Promise<number> {
    const payload: SebAttestationPayloadV1 = {
      kind: 'seb-attestation',
      specVersion: 1,
      proofSpec: 'typing-proof@2',
      sessionId: this.options.sessionId ?? V2_SESSION_ID,
      chainHash: this.head,
      url: 'https://typedcode.dev/?sebNonce=v2-nonce',
      nonce: 'v2-nonce',
      configKeyHash: 'e'.repeat(64),
      browserExamKeyHash: null,
      serverTimestamp: iso(this.startedAtMs + this.clockMs),
      environment: 'production',
      ...overrides,
    };
    const envelope = await createEnvelope(payload, validateSebAttestationPayloadV1, signer);
    tamper(envelope);
    return this.record({ type: 'sebAttestation', data: envelope });
  }

  /** proof.json にする。`language` の省略は最後の `languageSet` */
  exportProof(overrides: Partial<ExportedProofV2> = {}): ExportedProofV2 {
    const events = this.events;
    const count = (matches: (event: StoredEventV2) => boolean): number => events.filter(matches).length;
    const last = events.at(-1)?.timestamp ?? 0;
    const insertEvents = count((event) => event.type === 'contentChange' && !!event.data);
    const typingProofData: ExportedProofV2['typingProofData'] = {
      initialEventChainHash: this.root,
      finalEventChainHash: this.head,
      finalContentHash: computeContentHashV1(this.content),
      fingerprintHash: this.fingerprint.hash,
      nonce: this.rootNonce,
      metadata: {
        totalEvents: events.length,
        pasteEvents: count((event) => event.inputType === 'insertFromPaste'),
        internalPasteEvents: count((event) => event.inputType === 'insertFromInternalPaste'),
        dropEvents: count((event) => event.inputType === 'insertFromDrop'),
        insertEvents,
        deleteEvents: count((event) => !!event.inputType?.startsWith('delete')),
        bulkInsertEvents: evaluatePureTyping(events as unknown as StoredEvent[]).suspiciousBulkInsertEventIndexes
          .length,
        totalTypingTime: last,
        averageTypingSpeed: last > 0 ? Math.round((insertEvents / (last / 60_000)) * 10) / 10 : 0,
      },
    };
    const languages = events.filter((event) => event.type === 'languageSet');
    const { token, exam } = this.options;
    const proof: ExportedProofV2 = {
      kind: 'typing-proof',
      specVersion: 2,
      mode: this.mode,
      language: (languages.at(-1)?.data as unknown as { language: string } | undefined)?.language ?? 'c',
      typingProofHash: computeFinalHashV2(typingProofData),
      typingProofData,
      proof: { totalEvents: events.length, finalHash: this.head, startTime: 0, endTime: last, events },
      fingerprint: this.fingerprint,
      metadata: { userAgent: 'TypedCode typing-proof@2 fixture', timestamp: TEST_ISSUED_AT, isPureTyping: true },
      ...(this.checkpoints.length > 0 ? { checkpoints: this.checkpoints } : {}),
      ...(token ? { sessionStartToken: token } : {}),
      ...(exam ? { exam } : {}),
      content: this.content,
      ...overrides,
    };
    return JSON.parse(JSON.stringify(proof)) as ExportedProofV2;
  }
}

export function sessionTokenV2(
  signer: TestSigner,
  overrides: Partial<SessionTokenPayloadV2> = {}
): Promise<SignedEnvelopeV1<SessionTokenPayloadV2>> {
  return createSessionTokenV2(
    {
      kind: 'session-token',
      specVersion: 2,
      proofSpec: 'typing-proof@2',
      sessionId: V2_SESSION_ID,
      serverNonce: TEST_SERVER_NONCE,
      fingerprintHash: computeFingerprintHashV1(TEST_COMPONENTS),
      issuedAt: TEST_ISSUED_AT,
      turnstileVerified: true,
      hostname: null,
      action: null,
      ...overrides,
    },
    signer
  );
}

/** 1 問 (`p1`。許可言語 `c`) の exam-package@2 と、それに束縛する proof の `exam` */
export async function examFixtureV2(
  keys: TestKeys,
  {
    seb = null,
    input = null,
    startToken = TEST_START_TOKEN,
  }: { seb?: ExamPackageSebV2 | null; input?: ExamPackageInputV2 | null; startToken?: string } = {}
): Promise<{ file: ExamPackageFileV2; exam: ExamProofBlockV2 }> {
  const problem = { problemId: 'p1', statement: '# Problem 1' };
  const file = await buildExamPackageV2(
    {
      examId: 'v2-exam',
      problemId: 'bundle',
      variant: null,
      kdf: TEST_FAST_KDF,
      releaseTime: TEST_RELEASE_TIME,
      deadline: '2999-12-31T23:59:59.999Z',
      allowed: { languages: ['c'] },
      seb,
      input,
    },
    { schema: EXAM_BUNDLE_SCHEMA, problems: [problem] },
    startToken,
    keys.examAuthority
  );
  return {
    file,
    exam: {
      packageSpec: 'exam-package@2',
      examId: file.examId,
      problemId: problem.problemId,
      variant: file.variant,
      packageHash: computeExamPackageHashV2(examPackageCoreOfV2(file)),
      problemContentHash: await computeBundleProblemHash(problem),
      startToken,
    },
  };
}
