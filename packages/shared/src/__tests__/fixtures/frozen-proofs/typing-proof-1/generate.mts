/**
 * typing-proof@1 の凍結 proof を**一度だけ**生成したスクリプト (#914)。
 *
 * **作り直さないこと。** 親ディレクトリの legacy 1.2.0 の凍結 proof (README.md) と同じく、記録側と検証側が
 * 同じ式 (`specs/typingProofV1/`) を使うので、両側を同時に変えるとユニットはすべて緑のまま、出回った
 * typing-proof@1 の proof だけが検証できなくなる。fixture を作り直すとその変化が焼き込まれる。
 * `specFrozenProofsV1.test.ts` が落ちたら、fixture ではなく**検証器側が既存の proof を壊している**と読むこと。
 *
 * 書き込みは `flag: 'wx'` (既存のファイルがあれば失敗する) なので、再実行しても既存の fixture は上書きされない。
 * 下見は出力先を引数で渡して別の場所に書く:
 *
 *   npx tsx packages/shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1/generate.mts [出力先]
 *   npx biome format --write packages/shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1/
 *
 * - テスト鍵 (署名 cp と token 用の checkpoint 鍵、出題者鍵) は実行のたびに新しく作り、公開鍵の registry
 *   エントリだけを書き出す。秘密鍵は捨てる
 * - proof は v1 の `TypingProof` (`initializeV1` / `recordLanguageSet` / `exportProofV1`) で記録する。PoSW は
 *   本物を計算する (Node に Worker は無いので、`postMessage` が throw する偽 Worker で main-thread に落とす)
 * - token と署名 cp は shared の `createSessionTokenV1` / `createSignedCheckpointV1` とテスト鍵で作る
 *   (workers の発行は #915)。署名 cp の連鎖は checkpointIndex 連番・previousSignedCheckpointHash
 *   (`computeCheckpointLinkHashV1`)・totalEventsSincePrevious
 * - `expected.json` は検証器の出力から作らず、ここで手で書いた期待値 (証拠の時刻だけは生成した値) を書く
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXAM_BUNDLE_SCHEMA,
  TypingProof,
  buildExamPackageV1,
  computeBundleProblemHash,
  computeHash,
  examPackageCoreOfV1,
  typingProofV1,
  type CheckpointDataV1,
  type CheckpointPublicKey,
  type ExamAuthorityKey,
  type ExamBundle,
  type ExportedProofV1,
  type FingerprintComponents,
  type HumanAttestationEventData,
  type InputType,
  type RecordEventInput,
  type TypingProofV1AnchorSource,
} from '../../../../index.js';

const {
  POSW_ITERATIONS_V1,
  canonicalizeV1,
  computeCheckpointLinkHashV1,
  computeContentHashV1,
  computeExamPackageHashV1,
  createSessionTokenV1,
  createSignedCheckpointV1,
} = typingProofV1;
type SignedCheckpointPayloadV1 = typingProofV1.SignedCheckpointPayloadV1;

const OUT_DIR = process.argv[2] ?? fileURLToPath(new URL('./', import.meta.url));

const CHECKPOINT_KEY_ID = 'frozen-v1-checkpoint-0001';
const EXAM_AUTHORITY_KEY_ID = 'frozen-v1-exam-0001';
const KEY_VALID_FROM = '2026-01-01T00:00:00.000Z';
const HOSTNAME = 'typedcode.dev';
const OPEN_DEADLINE = '2999-12-31T23:59:59.999Z';
/** Argon2id の極小パラメータ (テストの復号を速くする。params は core に載って署名される) */
const FAST_KDF_PARAMS = { memKiB: 256, iterations: 1, parallelism: 1 } as const;
/** 検証の評価時刻 (expected.json に書き、テストが context に渡す。typing-proof@1 の判定には使われない) */
const EVALUATION_TIME = '2026-12-31T00:00:00.000Z';

const components: FingerprintComponents = {
  userAgent: 'TypedCode frozen typing-proof@1 fixture',
  language: 'ja',
  languages: ['ja', 'en'],
  platform: 'FixtureOS',
  hardwareConcurrency: 8,
  deviceMemory: 8,
  screen: {
    width: 1440,
    height: 900,
    availWidth: 1440,
    availHeight: 860,
    colorDepth: 24,
    pixelDepth: 24,
    devicePixelRatio: 2,
  },
  timezone: 'Asia/Tokyo',
  timezoneOffset: -540,
  canvas: 'frozen-fixture',
  webgl: { vendor: 'frozen-fixture', renderer: 'frozen-fixture' },
  fonts: ['Arial'],
  cookieEnabled: true,
  doNotTrack: 'unspecified',
  maxTouchPoints: 0,
};

/** `postMessage` が throw する Worker。PoswManager が main-thread の実 PoSW に落ちる */
class FailingWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(): void {
    throw new Error('no worker in Node');
  }
  terminate(): void {}
}

async function generateEcdsaKey(): Promise<{ privateKey: CryptoKey; publicKeyJwk: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const publicKeyJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  return { privateKey: pair.privateKey, publicKeyJwk };
}

/** 既存のファイルがあれば失敗する (作り直さない) */
function writeJson(name: string, value: unknown): void {
  const path = join(OUT_DIR, name);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  console.log(`wrote ${path}`);
}

function randomHex(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('hex');
}

/** offset から長さ length の範囲を Monaco の 1-origin range にする (編集前の content で数える) */
function rangeAt(content: string, offset: number, length: number): RecordEventInput['range'] {
  const position = (at: number): { line: number; column: number } => {
    const before = content.slice(0, at).split('\n');
    return { line: before.length, column: (before[before.length - 1]?.length ?? 0) + 1 };
  };
  const start = position(offset);
  const end = position(offset + length);
  return { startLineNumber: start.line, startColumn: start.column, endLineNumber: end.line, endColumn: end.column };
}

/** editor と同じ形で contentChange を記録し、手元の content を進める (親の generate.mts と同じ) */
class Session {
  content = '';
  constructor(readonly proof: TypingProof) {}

  async record(input: RecordEventInput): Promise<void> {
    const result = await this.proof.recordEvent(input);
    if (!result.recorded) throw new Error(`event was not recorded: ${input.type}`);
  }

  async change(offset: number, deleteLength: number, text: string, inputType: InputType): Promise<void> {
    const range = rangeAt(this.content, offset, deleteLength);
    await this.record({
      type: 'contentChange',
      inputType,
      data: text,
      rangeOffset: offset,
      rangeLength: deleteLength,
      range,
      isMultiLine: range!.startLineNumber !== range!.endLineNumber,
      description: inputType,
      ...(deleteLength > 0 && { deletedLength: deleteLength }),
      ...(text.length > 0 && { insertedText: text, insertLength: text.length }),
      ...(deleteLength > 0 && text.length === 0 && { deleteDirection: 'backward' as const }),
    });
    this.content = this.content.slice(0, offset) + text + this.content.slice(offset + deleteLength);
  }

  async type(text: string, at = this.content.length): Promise<void> {
    let offset = at;
    for (const ch of text) {
      await this.change(offset, 0, ch, ch === '\n' ? 'insertLineBreak' : 'insertText');
      offset += ch.length;
    }
  }

  async backspace(offset = this.content.length): Promise<void> {
    await this.change(offset - 1, 1, '', 'deleteContentBackward');
  }

  async replaceRange(offset: number, length: number, text: string): Promise<void> {
    await this.change(offset, length, text, 'replaceContent');
  }
}

function attestation(action: string, verified: boolean): HumanAttestationEventData {
  return {
    verified,
    score: verified ? 1 : 0,
    action,
    timestamp: new Date().toISOString(),
    hostname: HOSTNAME,
    signature: verified ? `session-start-token:${CHECKPOINT_KEY_ID}` : 'unsigned',
    success: verified,
  };
}

/** 未署名 cp と署名 cp の contentHash (`SHA-256(UTF-8(C(data ?? null)))`) */
function checkpointContentHash(data: unknown): string {
  return computeContentHashV1(canonicalizeV1(data ?? null));
}

/**
 * export 済みの cp と追加の eventIndex の和集合に signed-checkpoint@1 の署名を付ける。各 cp の時刻は
 * 「イベントの記録時刻 + 遅延」で、サーバ時刻は単調増加させる。最後の cp は最終イベント (export が作る)。
 */
async function signCheckpoints(options: {
  proof: ExportedProofV1;
  extraEventIndexes: number[];
  sessionId: string;
  tabId: string;
  wallOriginMs: number;
  privateKey: CryptoKey;
}): Promise<{ checkpoints: CheckpointDataV1[]; lastServerTimestamp: string }> {
  const events = options.proof.proof.events;
  const exported = options.proof.checkpoints ?? [];
  const indexes = [...new Set([...exported.map((cp) => cp.eventIndex), ...options.extraEventIndexes])].sort(
    (a, b) => a - b
  );
  const out: CheckpointDataV1[] = [];
  let previous: SignedCheckpointPayloadV1 | null = null;
  let previousEventIndex = -1;
  let lastServerMs = -Infinity;
  let firstSeenAt: string | null = null;
  let lastServerTimestamp = '';

  for (const [i, eventIndex] of indexes.entries()) {
    const event = events[eventIndex];
    if (!event) throw new Error(`checkpoint eventIndex ${eventIndex} out of range`);
    const contentHash = checkpointContentHash(event.data);
    const prior = exported.find((cp) => cp.eventIndex === eventIndex);
    if (prior && prior.contentHash !== contentHash) {
      throw new Error(`contentHash rule drifted from the writer at event ${eventIndex}`);
    }
    const clientMs = Math.round(options.wallOriginMs + event.timestamp) + 30;
    const serverMs = Math.max(lastServerMs + 1, clientMs + 120);
    const serverTimestamp = new Date(serverMs).toISOString();
    firstSeenAt ??= serverTimestamp;
    const payload: SignedCheckpointPayloadV1 = {
      kind: 'signed-checkpoint',
      specVersion: 1,
      proofSpec: 'typing-proof@1',
      sessionId: options.sessionId,
      tabId: options.tabId,
      checkpointIndex: i,
      eventIndex,
      initialEventChainHash: options.proof.typingProofData.initialEventChainHash,
      chainHash: event.hash,
      contentHash,
      previousSignedCheckpointHash: previous ? computeCheckpointLinkHashV1(previous) : null,
      totalEventsSincePrevious: eventIndex - previousEventIndex,
      poswIterations: POSW_ITERATIONS_V1,
      clientTimestamp: new Date(clientMs).toISOString(),
      serverTimestamp,
      firstSeenAt,
    };
    const signature = await createSignedCheckpointV1(payload, {
      keyId: CHECKPOINT_KEY_ID,
      privateKey: options.privateKey,
    });
    out.push({ eventIndex, hash: event.hash, timestamp: event.timestamp, contentHash, signature });
    previous = payload;
    previousEventIndex = eventIndex;
    lastServerMs = serverMs;
    lastServerTimestamp = serverTimestamp;
  }
  return { checkpoints: out, lastServerTimestamp };
}

async function newWriter(
  mode: 'casual' | 'class' | 'exam',
  anchor: TypingProofV1AnchorSource,
  fingerprintHash: string
): Promise<TypingProof> {
  const proof = new TypingProof();
  await proof.initializeV1({
    mode,
    fingerprintHash,
    fingerprintComponents: components,
    anchor,
    externalWorker: new FailingWorker() as unknown as Worker,
  });
  return proof;
}

// ---------------------------------------------------------------------------
// 期待値 (手で書く。証拠の時刻だけは生成した値)
// ---------------------------------------------------------------------------

type Status = 'pass' | 'not-applicable' | 'not-checked';
const CHECK_NAMES = [
  'structure',
  'metadata',
  'root',
  'chain',
  'posw',
  'finalHash',
  'content',
  'checkpoints',
  'signedCheckpoints',
  'sessionAnchor',
  'problemBinding',
  'declarations',
] as const;

function checksWith(overrides: Partial<Record<(typeof CHECK_NAMES)[number], Status>>) {
  return Object.fromEntries(CHECK_NAMES.map((name) => [name, { status: overrides[name] ?? 'pass' }]));
}

function expectedFor(
  notApplicable: Partial<Record<(typeof CHECK_NAMES)[number], Status>>,
  limitations: string[],
  keys: unknown[]
) {
  const support = { status: 'supported', spec: 'typing-proof@1', declared: { kind: 'typing-proof', specVersion: 1 } };
  return {
    full: { support, integrity: 'proven', checks: checksWith(notApplicable), limitations, keys },
    fast: {
      support,
      integrity: 'partial',
      checks: checksWith({ ...notApplicable, posw: 'not-checked' }),
      limitations: ['posw-not-recomputed', ...limitations],
      keys,
    },
  };
}

// ---------------------------------------------------------------------------
// 鍵 (公開鍵だけを書き出す)
// ---------------------------------------------------------------------------

const checkpointKey = await generateEcdsaKey();
const checkpointRegistryEntry: CheckpointPublicKey = {
  keyId: CHECKPOINT_KEY_ID,
  algorithm: 'ECDSA-P256',
  publicKeyJwk: checkpointKey.publicKeyJwk,
  status: 'active',
  validFrom: KEY_VALID_FROM,
  description:
    'Test key for frozen typing-proof@1 fixtures (#914). Private key discarded; never add to the production registry.',
  environment: 'production',
};
const examAuthorityKey = await generateEcdsaKey();
const examAuthorityRegistryEntry: ExamAuthorityKey = {
  keyId: EXAM_AUTHORITY_KEY_ID,
  algorithm: 'ECDSA-P256',
  publicKeyJwk: examAuthorityKey.publicKeyJwk,
  status: 'active',
  validFrom: KEY_VALID_FROM,
};

const fingerprintHash = await computeHash(JSON.stringify(components, null, 0));

// fallback 時の console.warn (Worker 不在) は生成スクリプトの出力として不要なので黙らせる
const originalWarn = console.warn;
console.warn = () => {};

// ---------------------------------------------------------------------------
// 1. casual (anchor none)
// ---------------------------------------------------------------------------

async function generateCasual() {
  const proof = await newWriter('casual', { type: 'none' }, fingerprintHash);
  const s = new Session(proof);
  await proof.recordHumanAttestation(attestation('create_tab', false));
  await proof.recordLanguageSet('python');
  await s.type('x = 1\n');
  await s.type('y = 22');
  await s.backspace();
  await proof.recordPreExportAttestation(attestation('export_proof', false));
  const exported = await proof.exportProofV1(s.content);
  return {
    proof: { ...exported, filename: 'main.py' },
    expected: expectedFor(
      { signedCheckpoints: 'not-applicable', sessionAnchor: 'not-applicable', problemBinding: 'not-applicable' },
      [],
      []
    ),
  };
}

// ---------------------------------------------------------------------------
// 2. class (session-token@1 + 署名 cp 3 個。最後は最終イベント)
// ---------------------------------------------------------------------------

async function generateSession() {
  const sessionId = 'frozen-v1-session';
  const serverNonce = randomHex(32);
  const issuedAt = new Date().toISOString();
  const token = await createSessionTokenV1(
    {
      kind: 'session-token',
      specVersion: 1,
      proofSpec: 'typing-proof@1',
      sessionId,
      serverNonce,
      fingerprintHash,
      issuedAt,
      turnstileVerified: true,
      hostname: HOSTNAME,
      action: 'create_tab',
      poswIterations: POSW_ITERATIONS_V1,
    },
    { keyId: CHECKPOINT_KEY_ID, privateKey: checkpointKey.privateKey }
  );
  const wallOriginMs = Date.now();
  const proof = await newWriter('class', { type: 'session', serverNonce, sessionStartToken: token }, fingerprintHash);
  const s = new Session(proof);
  await proof.recordHumanAttestation(attestation('create_tab', true));
  await proof.recordLanguageSet('javascript');
  await s.type('let x = 1;\n');
  await s.type('let y = 2;;');
  await s.backspace();
  // 途中で言語を変えて戻す (履歴は javascript → typescript → javascript)
  await proof.recordLanguageSet('typescript');
  await s.type('\n');
  await proof.recordLanguageSet('javascript');
  await s.replaceRange('let x = '.length, 1, '3');
  await proof.recordPreExportAttestation(attestation('export_proof', true));

  const exported = await proof.exportProofV1(s.content);
  const signed = await signCheckpoints({
    proof: exported,
    extraEventIndexes: [8, 18],
    sessionId,
    tabId: 'frozen-v1-tab',
    wallOriginMs,
    privateKey: checkpointKey.privateKey,
  });
  return {
    proof: { ...exported, checkpoints: signed.checkpoints, filename: 'main.js' },
    expected: expectedFor(
      { problemBinding: 'not-applicable' },
      [],
      [
        { role: 'session-token', keyId: CHECKPOINT_KEY_ID, status: 'trusted', anchor: issuedAt },
        { role: 'checkpoint', keyId: CHECKPOINT_KEY_ID, status: 'trusted', anchor: signed.lastServerTimestamp },
      ]
    ),
  };
}

// ---------------------------------------------------------------------------
// 3. exam (exam-package@1、2 問バンドルの p1 に束縛、starter の templateInjection、署名 cp 2 個)
// ---------------------------------------------------------------------------

async function generateExam() {
  const startToken = 'H4D8W2NP';
  const starter = '/* TODO */\n';
  const bundle: ExamBundle = {
    schema: EXAM_BUNDLE_SCHEMA,
    problems: [
      {
        problemId: 'p1',
        statement: '# Problem 1\n\nStore the sum of 1 and 2 in s.\n',
        starter: { filename: 'p1.c', language: 'c', content: starter },
      },
      { problemId: 'p2', statement: '# Problem 2\n\nPrint the product of 6 and 7.\n' },
    ],
  };
  const releaseTime = new Date(Date.now() - 3600_000).toISOString();
  const file = await buildExamPackageV1(
    {
      examId: 'frozen-v1-exam',
      // バンドルの core.problemId は固定ラベル (legacy の v2 と同じ)
      problemId: 'bundle',
      variant: null,
      kdf: { salt: randomHex(16), params: { ...FAST_KDF_PARAMS } },
      releaseTime,
      deadline: OPEN_DEADLINE,
      allowed: { languages: ['c'] },
    },
    bundle,
    startToken,
    { keyId: EXAM_AUTHORITY_KEY_ID, privateKey: examAuthorityKey.privateKey }
  );
  const problem = bundle.problems[0]!;
  const problemContentHash = await computeBundleProblemHash(problem);
  const anchor: TypingProofV1AnchorSource = {
    type: 'exam',
    packageHash: computeExamPackageHashV1(examPackageCoreOfV1(file)),
    examId: file.examId,
    problemId: problem.problemId,
    variant: file.variant,
    startToken,
    problemContentHash,
  };

  const wallOriginMs = Date.now();
  const proof = await newWriter('exam', anchor, fingerprintHash);
  const s = new Session(proof);
  await proof.recordHumanAttestation(attestation('exam_start', false));
  await proof.recordExamOpened({
    examId: file.examId,
    problemId: problem.problemId,
    variant: file.variant,
    packageHash: anchor.packageHash,
    problemContentHash,
    openedAt: new Date().toISOString(),
  });
  await proof.recordLanguageSet('c');
  await proof.recordTemplateInjection({
    templateName: `${file.examId}/${problem.problemId}`,
    templateHash: problemContentHash,
    filename: 'p1.c',
    content: starter,
    contentHash: await computeHash(starter),
    contentLength: starter.length,
    totalFilesInTemplate: 1,
    injectionSource: 'file_import',
  });
  s.content = starter;
  await s.replaceRange('/* '.length, 'TODO'.length, 's');
  await s.type('um', '/* s'.length);
  await s.type('s=3;');
  await proof.recordPreExportAttestation(attestation('export_proof', false));

  const exported = await proof.exportProofV1(s.content);
  const signed = await signCheckpoints({
    proof: exported,
    extraEventIndexes: [5],
    sessionId: 'frozen-v1-exam-session',
    tabId: 'frozen-v1-exam-tab-p1',
    wallOriginMs,
    privateKey: checkpointKey.privateKey,
  });
  return {
    proof: { ...exported, checkpoints: signed.checkpoints, filename: 'p1.c' },
    examPackage: file,
    expected: expectedFor(
      { sessionAnchor: 'not-applicable' },
      ['exam-key-anchor-self-declared'],
      [
        { role: 'checkpoint', keyId: CHECKPOINT_KEY_ID, status: 'trusted', anchor: signed.lastServerTimestamp },
        { role: 'exam-authority', keyId: EXAM_AUTHORITY_KEY_ID, status: 'trusted', anchor: releaseTime },
      ]
    ),
  };
}

const casual = await generateCasual();
const session = await generateSession();
const exam = await generateExam();
console.warn = originalWarn;

writeJson('checkpoint-key.json', checkpointRegistryEntry);
writeJson('exam-authority-key.json', examAuthorityRegistryEntry);
writeJson('casual.proof.json', casual.proof);
writeJson('session.proof.json', session.proof);
writeJson('exam.proof.json', exam.proof);
writeJson('exam.package.json', exam.examPackage);
writeJson('expected.json', {
  evaluationTime: EVALUATION_TIME,
  casual: casual.expected,
  session: session.expected,
  exam: exam.expected,
});
