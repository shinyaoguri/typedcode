/**
 * 新仕様 `typing-proof@1` の固定ベクタを**一度だけ**生成したスクリプト (#810 段階 A / #913)。
 *
 * **作り直さないこと。** ベクタは式 (system-spec §4.11) の正本の写しで、`specV1Vectors.test.ts` が
 * `specs/typingProofV1/` の純関数の再計算と突き合わせる。式の実装を変えたときにベクタを作り直すと、
 * その変化がベクタに焼き込まれて検査の意味が無くなる (frozen-proofs/README.md と同じ理由)。
 *
 *   npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-1/generate.mts          # 生成 (既存のファイルがあれば失敗する)
 *   npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-1/generate.mts --check  # 決定的な部分を再計算して突き合わせる
 *   npx biome format --write packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-1/
 *
 * - ファイルは `flag: 'wx'` で書くので、既存のファイルを上書きしない
 * - 入力 (nonce・fingerprint など) は固定のラベルの SHA-256 から作る。署名以外は実行のたびに同じ値になる
 * - テスト鍵 (token / 署名 cp 用、出題者用) は実行のたびに作り、公開鍵 (JWK) だけを書き出す。秘密鍵は捨てる
 * - `--check` は署名以外を再計算して比べ、署名は書き出した公開鍵で検証する
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  POSW_ITERATIONS_V1,
  SPEC_V1_TAGS,
  canonicalizeV1,
  computeCheckpointLinkHashV1,
  computeContentHashV1,
  computeEventHashV1,
  computeExamPackageHashV1,
  computeFinalHashV1,
  computePoswIntermediateHashV1,
  computePoswSeedV1,
  computeRootV1,
  createSessionTokenV1,
  createSignedCheckpointV1,
  deriveLanguageHistoryV1,
  importVerifyKeyV1,
  signExamPackageCoreV1,
  taggedHashV1,
  verifyExamPackageCoreSignatureV1,
  verifySessionTokenV1,
  verifySignedCheckpointV1,
  type ExamPackageCoreV1,
  type FinalHashInputV1,
  type RootInputV1,
  type SessionTokenPayloadV1,
  type SignedCheckpointPayloadV1,
} from '../../../../specs/typingProofV1/index.js';

const OUT_DIR = fileURLToPath(new URL('./', import.meta.url));
const CHECK = process.argv.includes('--check');

const CHECKPOINT_KEY_ID = 'spec-vector-checkpoint-0001';
const EXAM_AUTHORITY_KEY_ID = 'spec-vector-exam-0001';

function sha256Hex(s: string): string {
  return bytesToHex(sha256(utf8ToBytes(s)));
}

/** 固定のラベルから作る hex (`bytes` バイト)。乱数を使わないので実行のたびに同じ値になる */
function fixedHex(label: string, bytes = 32): string {
  return sha256Hex(`typedcode spec vector: ${label}`).slice(0, bytes * 2);
}

const FINGERPRINT_HASH = fixedHex('fingerprint');
const SERVER_NONCE = fixedHex('server-nonce');

// ============================================================================
// 決定的なベクタ
// ============================================================================

function canonicalVector() {
  const inputs: { name: string; input: unknown }[] = [
    {
      name: 'RFC 8785 number serialization (ECMAScript Number to string)',
      input: [
        0,
        1,
        -1,
        1e21,
        1e-7,
        0.1 + 0.2,
        1e-6,
        4.5,
        333333333.3333333,
        9007199254740992,
        5e-324,
        1.7976931348623157e308,
      ],
    },
    {
      name: 'RFC 8785 §3.2.3 key order by UTF-16 code units (legacy deterministicStringify puts "1" first instead)',
      input: {
        '€': 'Euro Sign',
        '\r': 'Carriage Return',
        דּ: 'Hebrew Letter Dalet With Dagesh',
        '1': 'One',
        '😀': 'Emoji: Grinning Face',
        '\u0080': 'Control',
        ö: 'Latin Small Letter O With Diaeresis',
      },
    },
    { name: 'integer-like keys sort as strings', input: { '2': 'b', '10': 'a', a: 'c' } },
    { name: 'string escapes follow JSON.stringify', input: '\u0000\u0001\b\t\n\f\r\u001f"\\/\u007f\u2028\u2029é😀' },
    { name: 'nested containers', input: { b: [1, { z: null, a: true }], a: {}, c: [], d: false, e: '日本語' } },
    { name: 'scalars', input: [null, true, false, '', 0] },
    { name: 'tagged pair', input: [SPEC_V1_TAGS.root, { mode: 'casual' }] },
  ];
  return {
    description:
      'canonicalizeV1 の正の例 (canonical は出力、utf8Sha256 は SHA-256(UTF-8(canonical))) と、JSON で書ける拒否の例',
    cases: inputs.map(({ name, input }) => {
      const canonical = canonicalizeV1(input);
      return { name, input, canonical, utf8Sha256: sha256Hex(canonical) };
    }),
    rejects: [
      { name: 'lone high surrogate in a string', input: '\ud800', code: 'lone-surrogate' },
      { name: 'lone low surrogate in a string', input: ['a\udc00'], code: 'lone-surrogate' },
      { name: 'reversed surrogate pair', input: '\ude00\ud83d', code: 'lone-surrogate' },
      { name: 'lone surrogate in a key', input: { '\ud800': 1 }, code: 'lone-surrogate' },
    ],
  };
}

const ROOT_INPUTS: { name: string; input: RootInputV1 }[] = [
  {
    name: 'casual without anchor',
    input: {
      mode: 'casual',
      fingerprintHash: FINGERPRINT_HASH,
      nonce: fixedHex('root-nonce-none'),
      anchor: { type: 'none' },
    },
  },
  {
    name: 'class anchored by a session token',
    input: {
      mode: 'class',
      fingerprintHash: FINGERPRINT_HASH,
      nonce: fixedHex('root-nonce-session'),
      anchor: { type: 'session', serverNonce: SERVER_NONCE },
    },
  },
];

function examCore(): ExamPackageCoreV1 {
  return {
    kind: 'exam-package',
    specVersion: 1,
    examId: 'spec-vector-exam',
    problemId: 'p1',
    variant: null,
    kdf: {
      algorithm: 'argon2id',
      salt: fixedHex('exam-kdf-salt', 16),
      params: { memKiB: 65536, iterations: 3, parallelism: 1 },
    },
    cipher: {
      algorithm: 'AES-256-GCM',
      iv: fixedHex('exam-cipher-iv', 12),
      // 式のための固定バイト列 (復号できる封印ではない)
      ciphertext: Buffer.from(fixedHex('exam-ciphertext'), 'hex').toString('base64'),
    },
    releaseTime: '2026-12-01T00:00:00.000Z',
    deadline: '2999-12-31T23:59:59.999Z',
    allowed: { languages: ['c', 'python'] },
    keyId: EXAM_AUTHORITY_KEY_ID,
    algorithm: 'ECDSA-P256',
  };
}

function examRootInput(): RootInputV1 {
  return {
    mode: 'exam',
    fingerprintHash: FINGERPRINT_HASH,
    nonce: fixedHex('root-nonce-exam'),
    anchor: {
      type: 'exam',
      packageSpec: 'exam-package@1',
      packageHash: computeExamPackageHashV1(examCore()),
      startToken: 'K7M2Q9XR',
      problemId: 'p1',
      problemContentHash: fixedHex('problem-content'),
    },
  };
}

function rootVector() {
  const cases = [...ROOT_INPUTS, { name: 'exam bound to exam-package@1', input: examRootInput() }];
  return {
    tag: SPEC_V1_TAGS.root,
    cases: cases.map(({ name, input }) => ({ name, input, root: computeRootV1(input) })),
  };
}

const RANGE_1_1 = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 };

/** チェーンに載せる event (previousHash と posw は buildChain が埋める) */
const EVENT_BODIES: Record<string, unknown>[] = [
  {
    type: 'humanAttestation',
    inputType: null,
    data: {
      verified: true,
      score: 1,
      action: 'create_tab',
      timestamp: '2026-12-01T00:00:00.000Z',
      hostname: 'typedcode.dev',
      signature: 'session-start-token:spec-vector-checkpoint-0001',
    },
    rangeOffset: null,
    rangeLength: null,
    range: null,
  },
  { type: 'languageSet', inputType: null, data: { language: 'c' }, rangeOffset: null, rangeLength: null, range: null },
  { type: 'contentChange', inputType: 'insertText', data: 'i', rangeOffset: 0, rangeLength: 0, range: RANGE_1_1 },
  {
    type: 'contentChange',
    inputType: 'insertLineBreak',
    data: '\n',
    rangeOffset: 1,
    rangeLength: 0,
    range: { startLineNumber: 1, startColumn: 2, endLineNumber: 1, endColumn: 2 },
  },
  {
    type: 'cursorPositionChange',
    inputType: null,
    data: { lineNumber: 2, column: 1 },
    rangeOffset: null,
    rangeLength: null,
    range: null,
  },
  {
    type: 'languageSet',
    inputType: null,
    data: { language: 'python' },
    rangeOffset: null,
    rangeLength: null,
    range: null,
  },
  {
    type: 'codeExecution',
    inputType: null,
    data: { phase: 'start', filename: 'main.py', language: 'python' },
    rangeOffset: null,
    rangeLength: null,
    range: null,
  },
];
/** timestamp は浮動小数の ms (0.1 + 0.2 の形を含める) */
const EVENT_TIMESTAMPS = [0, 0.1 + 0.2, 12.5, 101.30000000000001, 377.7, 1024.125, 2048];
const COMPUTE_TIME_MS = [3.25, 2.5, 2.75, 3, 2.125, 2.625, 4.5];
const FINAL_CONTENT = 'i\n';

function buildChain(root: string) {
  let previousHash = root;
  return EVENT_BODIES.map((body, sequence) => {
    const fields = { sequence, timestamp: EVENT_TIMESTAMPS[sequence], ...body, previousHash };
    const nonce = fixedHex(`posw-nonce-${sequence}`, 16);
    const posw = {
      iterations: POSW_ITERATIONS_V1,
      nonce,
      intermediateHash: computePoswIntermediateHashV1(fields, nonce),
      computeTimeMs: COMPUTE_TIME_MS[sequence],
    };
    const event = { ...fields, posw };
    const hash = computeEventHashV1(event);
    previousHash = hash;
    return { event, poswSeed: computePoswSeedV1(fields, nonce), hash };
  });
}

function eventVector() {
  const root = ROOT_INPUTS[1]!;
  const chainRoot = computeRootV1(root.input);
  const chain = buildChain(chainRoot);
  return {
    tags: { poswSeed: SPEC_V1_TAGS.poswSeed, event: SPEC_V1_TAGS.event },
    poswIterations: POSW_ITERATIONS_V1,
    root: { input: root.input, root: chainRoot },
    events: chain,
    languageHistory: deriveLanguageHistoryV1(chain.map((c) => c.event as never)),
  };
}

function finalInput(): { input: FinalHashInputV1; content: string } {
  const root = ROOT_INPUTS[1]!;
  const chainRoot = computeRootV1(root.input);
  const chain = buildChain(chainRoot);
  return {
    content: FINAL_CONTENT,
    input: {
      initialEventChainHash: chainRoot,
      finalEventChainHash: chain[chain.length - 1]!.hash,
      finalContentHash: computeContentHashV1(FINAL_CONTENT),
      fingerprintHash: FINGERPRINT_HASH,
      nonce: root.input.nonce,
      metadata: {
        totalEvents: chain.length,
        pasteEvents: 0,
        internalPasteEvents: 0,
        dropEvents: 0,
        insertEvents: 2,
        deleteEvents: 0,
        bulkInsertEvents: 0,
        totalTypingTime: 2048,
        averageTypingSpeed: 0.1 + 0.2,
      },
    },
  };
}

function finalVector() {
  const { input, content } = finalInput();
  return { tag: SPEC_V1_TAGS.final, content, input, finalHash: computeFinalHashV1(input) };
}

function tokenPayload(): SessionTokenPayloadV1 {
  return {
    kind: 'session-token',
    specVersion: 1,
    proofSpec: 'typing-proof@1',
    sessionId: 'spec-vector-session-0001',
    serverNonce: SERVER_NONCE,
    fingerprintHash: FINGERPRINT_HASH,
    issuedAt: '2026-12-01T00:00:00.000Z',
    turnstileVerified: true,
    hostname: 'typedcode.dev',
    action: 'create_tab',
    poswIterations: 1000,
  };
}

function checkpointPayloads(): SignedCheckpointPayloadV1[] {
  const chainRoot = computeRootV1(ROOT_INPUTS[1]!.input);
  const chain = buildChain(chainRoot);
  // contentHash の意味 (どの内容の hash か) は書き手の段 (#914 / #915) で決める。ここでは式のための 64 桁 hex
  const at = (eventIndex: number) => {
    const data = (chain[eventIndex]!.event as { data: unknown }).data;
    return {
      chainHash: chain[eventIndex]!.hash,
      contentHash: computeContentHashV1(typeof data === 'string' ? data : canonicalizeV1(data)),
    };
  };
  const base = {
    kind: 'signed-checkpoint' as const,
    specVersion: 1 as const,
    proofSpec: 'typing-proof@1' as const,
    sessionId: 'spec-vector-session-0001',
    tabId: 'spec-vector-tab-0001',
    initialEventChainHash: chainRoot,
    poswIterations: 1000 as const,
    firstSeenAt: '2026-12-01T00:00:01.000Z',
  };
  const first: SignedCheckpointPayloadV1 = {
    ...base,
    checkpointIndex: 0,
    eventIndex: 2,
    ...at(2),
    previousSignedCheckpointHash: null,
    totalEventsSincePrevious: 3,
    clientTimestamp: '2026-12-01T00:00:00.900Z',
    serverTimestamp: '2026-12-01T00:00:01.000Z',
  };
  const second: SignedCheckpointPayloadV1 = {
    ...base,
    checkpointIndex: 1,
    eventIndex: 6,
    ...at(6),
    previousSignedCheckpointHash: computeCheckpointLinkHashV1(first),
    totalEventsSincePrevious: 4,
    clientTimestamp: '2026-12-01T00:00:02.900Z',
    serverTimestamp: '2026-12-01T00:00:03.000Z',
  };
  return [first, second];
}

/** 負のベクタ (決定的な部分。署名の流用は signed-checkpoint.json の envelope をテストが使う) */
function negativeVector() {
  const token = tokenPayload();
  const [cp] = checkpointPayloads();
  const session = ROOT_INPUTS[1]!.input;
  const sessionRoot = computeRootV1(session);
  const exam = examRootInput();
  const chain = buildChain(sessionRoot);
  const event = chain[2]!.event as { posw: Record<string, unknown> };
  const { input: finalIn } = finalInput();
  const legacyProofData = {
    finalContentHash: finalIn.finalContentHash,
    initialHashNonce: finalIn.nonce,
    initialEventChainHash: finalIn.initialEventChainHash,
    finalEventChainHash: finalIn.finalEventChainHash,
    deviceId: finalIn.fingerprintHash,
    metadata: finalIn.metadata,
  };
  return {
    description:
      '式の段の負の対照 (#810 の条件 2)。各 payload / 入力は記載の code で拒否されるか、hash が正のベクタと一致しないこと',
    sessionTokenPayloads: [
      {
        name: 'kind rewritten to signed-checkpoint',
        payload: { ...token, kind: 'signed-checkpoint' },
        code: 'kind-mismatch',
      },
      { name: 'specVersion rewritten to 2', payload: { ...token, specVersion: 2 }, code: 'spec-version-mismatch' },
      {
        name: 'proofSpec rewritten to legacy',
        payload: { ...token, proofSpec: 'typing-proof@0' },
        code: 'proof-spec-mismatch',
      },
      { name: 'poswIterations 10000', payload: { ...token, poswIterations: 10000 }, code: 'posw-iterations-mismatch' },
      {
        name: 'legacy v1 token payload (version: 1, poswIterations: 10000)',
        payload: {
          version: 1,
          sessionId: token.sessionId,
          serverNonce: token.serverNonce,
          fingerprintHash: token.fingerprintHash,
          issuedAt: token.issuedAt,
          turnstileVerified: token.turnstileVerified,
          hostname: token.hostname,
          action: token.action,
          poswIterations: 10000,
        },
        code: 'kind-mismatch',
      },
      { name: 'unknown extra key', payload: { ...token, version: 1 }, code: 'key-set-mismatch' },
    ],
    signedCheckpointPayloads: [
      { name: 'kind rewritten to session-token', payload: { ...cp, kind: 'session-token' }, code: 'kind-mismatch' },
      { name: 'specVersion rewritten to 2', payload: { ...cp, specVersion: 2 }, code: 'spec-version-mismatch' },
      { name: 'poswIterations 10000', payload: { ...cp, poswIterations: 10000 }, code: 'posw-iterations-mismatch' },
    ],
    envelopeCrossUse: [
      {
        name: 'signed checkpoint envelope verified as a session token',
        source: 'signed-checkpoint.json checkpoints[0].envelope',
        verifyAs: 'session-token',
        code: 'kind-mismatch',
      },
      {
        name: 'session token envelope verified as a signed checkpoint',
        source: 'session-token.json envelope',
        verifyAs: 'signed-checkpoint',
        code: 'kind-mismatch',
      },
    ],
    rootTagRewrites: [
      {
        name: 'version in the tag rewritten',
        tag: 'typedcode:typing-proof@2:root',
        input: session,
        hash: taggedHashV1('typedcode:typing-proof@2:root', session),
      },
      {
        name: 'kind in the tag rewritten',
        tag: 'typedcode:exam-package@1:root',
        input: session,
        hash: taggedHashV1('typedcode:exam-package@1:root', session),
      },
    ],
    rootInputs: [
      {
        name: 'exam anchor names exam-package@2',
        input: { ...exam, anchor: { ...exam.anchor, packageSpec: 'exam-package@2' } },
        code: 'anchor-invalid',
      },
      { name: 'exam mode with a session anchor', input: { ...session, mode: 'exam' }, code: 'mode-anchor-mismatch' },
      { name: 'class mode with an exam anchor', input: { ...exam, mode: 'class' }, code: 'mode-anchor-mismatch' },
    ],
    events: [
      {
        name: 'posw.iterations 10000 (legacy 1.2.0)',
        event: { ...event, posw: { ...event.posw, iterations: 10000 } },
        code: 'posw-iterations-mismatch',
      },
    ],
    legacyFormulas: {
      root: {
        formula: 'SHA-256(fingerprintHash ‖ nonce ‖ serverNonce) (legacy 1.2.0, ADR-0017)',
        value: sha256Hex(session.fingerprintHash + session.nonce + SERVER_NONCE),
        newRoot: sessionRoot,
      },
      typingProofHash: {
        formula: 'SHA-256(JSON.stringify(proofData)) (legacy 1.2.0)',
        proofData: legacyProofData,
        value: sha256Hex(JSON.stringify(legacyProofData)),
        newFinalHash: computeFinalHashV1(finalIn),
      },
    },
  };
}

// ============================================================================
// 署名つきのベクタ
// ============================================================================

async function generateEcdsaKey(): Promise<{ privateKey: CryptoKey; publicKeyJwk: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const publicKeyJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  return { privateKey: pair.privateKey, publicKeyJwk };
}

async function signedVectors() {
  const checkpointKey = await generateEcdsaKey();
  const examKey = await generateEcdsaKey();
  const signer = { keyId: CHECKPOINT_KEY_ID, privateKey: checkpointKey.privateKey };

  const token = await createSessionTokenV1(tokenPayload(), signer);
  const checkpoints = [];
  for (const payload of checkpointPayloads()) {
    const envelope = await createSignedCheckpointV1(payload, signer);
    checkpoints.push({
      envelope,
      signingInput: canonicalizeV1(payload),
      linkHash: computeCheckpointLinkHashV1(payload),
    });
  }
  const core = examCore();
  return {
    'session-token.json': {
      keyId: CHECKPOINT_KEY_ID,
      publicKeyJwk: checkpointKey.publicKeyJwk,
      signingInput: canonicalizeV1(token.payload),
      envelope: token,
    },
    'signed-checkpoint.json': {
      keyId: CHECKPOINT_KEY_ID,
      publicKeyJwk: checkpointKey.publicKeyJwk,
      linkTag: SPEC_V1_TAGS.checkpointLink,
      checkpoints,
    },
    'exam-package.json': {
      keyId: EXAM_AUTHORITY_KEY_ID,
      publicKeyJwk: examKey.publicKeyJwk,
      tag: SPEC_V1_TAGS.examPackageCore,
      core,
      signingInput: canonicalizeV1(core),
      packageHash: computeExamPackageHashV1(core),
      signature: await signExamPackageCoreV1(core, examKey.privateKey),
    },
  };
}

// ============================================================================
// 書き出しと --check
// ============================================================================

function deterministicVectors(): Record<string, unknown> {
  return {
    'canonical.json': canonicalVector(),
    'root.json': rootVector(),
    'event.json': eventVector(),
    'final.json': finalVector(),
    'negative.json': negativeVector(),
  };
}

function readJson(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(`${OUT_DIR}${name}`, 'utf8')) as Record<string, unknown>;
}

/** JSON を通した形 (ファイルから読んだ値と比べるため。-0 などは JSON の表現に揃う) */
function viaJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

async function check(): Promise<boolean> {
  let ok = true;
  const report = (name: string, same: boolean) => {
    console.log(`${same ? 'ok  ' : 'DIFF'} ${name}`);
    ok &&= same;
  };
  for (const [name, expected] of Object.entries(deterministicVectors())) {
    report(name, isDeepStrictEqual(readJson(name), viaJson(expected)));
  }

  const token = readJson('session-token.json') as {
    publicKeyJwk: JsonWebKey;
    signingInput: string;
    envelope: { payload: unknown };
  };
  const tokenKey = await importVerifyKeyV1(token.publicKeyJwk);
  report(
    'session-token.json',
    isDeepStrictEqual(token.envelope.payload, viaJson(tokenPayload())) &&
      token.signingInput === canonicalizeV1(tokenPayload()) &&
      (await verifySessionTokenV1(token.envelope, tokenKey)).valid
  );

  const cps = readJson('signed-checkpoint.json') as {
    publicKeyJwk: JsonWebKey;
    checkpoints: { envelope: { payload: unknown }; signingInput: string; linkHash: string }[];
  };
  const cpKey = await importVerifyKeyV1(cps.publicKeyJwk);
  const payloads = checkpointPayloads();
  let cpSame = cps.checkpoints.length === payloads.length;
  for (const [i, payload] of payloads.entries()) {
    const stored = cps.checkpoints[i];
    cpSame &&=
      stored !== undefined &&
      isDeepStrictEqual(stored.envelope.payload, viaJson(payload)) &&
      stored.signingInput === canonicalizeV1(payload) &&
      stored.linkHash === computeCheckpointLinkHashV1(payload) &&
      (await verifySignedCheckpointV1(stored.envelope, cpKey)).valid;
  }
  report('signed-checkpoint.json', cpSame);

  const exam = readJson('exam-package.json') as {
    publicKeyJwk: JsonWebKey;
    core: ExamPackageCoreV1;
    signingInput: string;
    packageHash: string;
    signature: string;
  };
  const examKey = await importVerifyKeyV1(exam.publicKeyJwk);
  report(
    'exam-package.json',
    isDeepStrictEqual(exam.core, viaJson(examCore())) &&
      exam.signingInput === canonicalizeV1(examCore()) &&
      exam.packageHash === computeExamPackageHashV1(examCore()) &&
      (await verifyExamPackageCoreSignatureV1(exam.core, exam.signature, examKey))
  );
  return ok;
}

function writeJson(name: string, value: unknown): void {
  const path = `${OUT_DIR}${name}`;
  // 見えない文字 (DEL・C1 制御文字・U+2028/2029) は \uXXXX で書く (読む人と編集器のため。parse した値は同じ)
  const json = JSON.stringify(value, null, 2).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
  // 既存のファイルを上書きしない (作り直さない。README.md)
  writeFileSync(path, `${json}\n`, { flag: 'wx' });
  console.log(`wrote ${path}`);
}

if (CHECK) {
  const ok = await check();
  if (!ok) {
    console.error('spec vectors differ from the recomputation');
    process.exit(1);
  }
} else {
  const files = { ...deterministicVectors(), ...(await signedVectors()) };
  for (const [name, value] of Object.entries(files)) writeJson(name, value);
}
