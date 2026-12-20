/**
 * 新仕様 `typing-proof@2` の固定ベクタを**一度だけ**生成したスクリプト (#1140)。
 *
 * **作り直さないこと。** ベクタは式 (system-spec §4.12) の正本の写しで、`specV2Vectors.test.ts` が
 * `specs/typingProofV2/` の純関数の再計算と、独立に組んだ計算の両方と突き合わせる。式の実装を変えたときにベクタを
 * 作り直すと、その変化がベクタに焼き込まれて検査の意味が無くなる (frozen-proofs/README.md と同じ理由)。
 *
 *   npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-2/generate.mts          # 生成 (既存のファイルがあれば失敗する)
 *   npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-2/generate.mts --check  # 署名以外を再計算して突き合わせる
 *   npx biome format --write packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-2/
 *
 * - ファイルは `flag: 'wx'` で書くので、既存のファイルを上書きしない
 * - 入力 (nonce・fingerprint など) は固定のラベルの SHA-256 から作る。署名と、署名を含む値 (`envelopeHash`・受領と SEB の
 *   イベントの hash) 以外は、実行のたびに同じ値になる
 * - テスト鍵 (token / 署名 cp / SEB の記録用) は実行のたびに作り、公開鍵 (JWK) だけを書き出す。秘密鍵は捨てる
 * - `--check` は署名以外を再計算して比べ、署名は書き出した公開鍵で検証する
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  canonicalizeV1,
  computeContentHashV1,
  deriveLanguageHistoryV1,
  importVerifyKeyV1,
  signCanonicalV1,
  taggedHashV1,
  verifyCanonicalSignatureV1,
  type FinalHashInputV1,
  type SignedEnvelopeV1,
} from '../../../../specs/typingProofV1/index.js';
import {
  MAX_RECORDED_TEXT_LENGTH_V2,
  SPEC_V2_TAGS,
  computeCheckpointEnvelopeHashV2,
  computeCheckpointLinkHashV2,
  computeEventHashV2,
  computeFinalHashV2,
  computeRootV2,
  createSessionTokenV2,
  createSignedCheckpointV2,
  pickHashedEventFieldsV2,
  truncateRecordedTextV2,
  validateSebAttestationPayloadV1,
  verifySessionTokenV2,
  verifySignedCheckpointV2,
  type EditKindV2,
  type EditV2,
  type RootInputV2,
  type SebAttestationPayloadV1,
  type SessionTokenPayloadV2,
  type SignedCheckpointPayloadV2,
} from '../../../../specs/typingProofV2/index.js';

const OUT_DIR = fileURLToPath(new URL('./', import.meta.url));
const CHECK = process.argv.includes('--check');

const KEY_ID = 'spec-vector-checkpoint-0002';
const SESSION_ID = 'spec-vector-session-0002';

type Json = Record<string, unknown>;

function sha256Hex(s: string): string {
  return bytesToHex(sha256(utf8ToBytes(s)));
}

/** 固定のラベルから作る hex (`bytes` バイト)。乱数を使わないので実行のたびに同じ値になる */
function fixedHex(label: string, bytes = 32): string {
  return sha256Hex(`typedcode spec vector @2: ${label}`).slice(0, bytes * 2);
}

const FINGERPRINT_HASH = fixedHex('fingerprint');
const SERVER_NONCE = fixedHex('server-nonce');

// ============================================================================
// root
// ============================================================================

const SESSION_ROOT: RootInputV2 = {
  mode: 'class',
  fingerprintHash: FINGERPRINT_HASH,
  nonce: fixedHex('root-nonce-session'),
  anchor: { type: 'session', serverNonce: SERVER_NONCE },
};

const EXAM_ROOT: RootInputV2 = {
  mode: 'exam',
  fingerprintHash: FINGERPRINT_HASH,
  nonce: fixedHex('root-nonce-exam'),
  anchor: {
    type: 'exam',
    packageSpec: 'exam-package@2',
    // exam-package@2 の core と packageHash の式は #1144。ここでは root の式のための 64 桁の hex
    packageHash: fixedHex('exam-package-hash'),
    startToken: 'K7M2Q9XR',
    problemId: 'p1',
    problemContentHash: fixedHex('problem-content'),
  },
};

const ROOT_INPUTS: { name: string; input: RootInputV2 }[] = [
  {
    name: 'casual without anchor',
    input: {
      mode: 'casual',
      fingerprintHash: FINGERPRINT_HASH,
      nonce: fixedHex('root-nonce-none'),
      anchor: { type: 'none' },
    },
  },
  { name: 'class anchored by a session token', input: SESSION_ROOT },
  { name: 'exam bound to exam-package@2', input: EXAM_ROOT },
];

function rootVector() {
  return {
    tag: SPEC_V2_TAGS.root,
    cases: ROOT_INPUTS.map(({ name, input }) => ({ name, input, root: computeRootV2(input) })),
  };
}

// ============================================================================
// event
// ============================================================================

const NO_EDIT_FIELDS = { inputType: null, rangeOffset: null, rangeLength: null, range: null, edit: null };

function plain(type: string, data: unknown): Json {
  return { type, ...NO_EDIT_FIELDS, data };
}

/** 編集を順に当てながら、`contentChange` の body (編集前の範囲) を作る */
class Edits {
  content = '';

  private position(offset: number): { line: number; column: number } {
    const lines = this.content.slice(0, offset).split('\n');
    return { line: lines.length, column: lines.at(-1)!.length + 1 };
  }

  apply(
    kind: EditKindV2,
    inputType: string,
    [offset, length, data]: [number, number, string],
    group: number,
    replacementSource: EditV2['replacementSource'] = null
  ): Json {
    const start = this.position(offset);
    const end = this.position(offset + length);
    this.content = this.content.slice(0, offset) + data + this.content.slice(offset + length);
    return {
      type: 'contentChange',
      inputType,
      data,
      rangeOffset: offset,
      rangeLength: length,
      range: { startLineNumber: start.line, startColumn: start.column, endLineNumber: end.line, endColumn: end.column },
      edit: { kind, group, replacementSource },
    };
  }
}

const EDITOR_ASSIST = { schema: 'editor-assist/1', quickSuggestions: true, snippetSuggestions: null };

/**
 * チェーンに載せる event の body (sequence・timestamp・previousHash は `buildChain` が埋める)。18 種類の `edit.kind` と、
 * 署名を含まない新しいイベント、既存の型 (`edit` は null) を 1 回以上含む。編集は順に当てると `FINAL_CONTENT` になる。
 * 署名を含む `checkpointReceived` と `sebAttestation` は、signed-checkpoint.json と seb-attestation.json に置く。
 */
function eventBodies(): { bodies: Json[]; content: string } {
  const edits = new Edits();
  const bodies: Json[] = [
    plain('humanAttestation', {
      verified: true,
      score: 1,
      action: 'create_tab',
      timestamp: '2026-12-01T00:00:00.000Z',
      hostname: 'typedcode.dev',
      signature: `session-start-token:${KEY_ID}`,
    }),
    plain('environmentProbe', {
      webdriver: false,
      automationGlobals: [],
      editorAssist: EDITOR_ASSIST,
      trigger: 'start',
      status: 'ok',
    }),
    plain('sebAbsent', {}),
    plain('languageSet', { language: 'c' }),
    plain('keyDown', { key: 'a', code: 'KeyA', isTrusted: true }),
    edits.apply('type', 'insertText', [0, 0, 'a'], 0),
    edits.apply('composition', 'insertCompositionText', [1, 0, 'あ'], 1),
    edits.apply('paste', 'insertFromInternalPaste', [2, 0, 'a b\n'], 2),
    edits.apply('cut', 'deleteByCut', [0, 1, ''], 3),
    edits.apply('delete', 'deleteContentBackward', [0, 1, ''], 4),
    // 1 回の変更イベントの 2 つの編集は、同じ group になる
    edits.apply('drag', 'insertFromDrop', [4, 0, 'b'], 5),
    edits.apply('drag', 'deleteByDrag', [2, 1, ''], 5),
    edits.apply('drop', 'insertFromDrop', [4, 0, '😀'], 6),
    plain('cursorPositionChange', { lineNumber: 2, column: 4 }),
    plain('searchPerformed', {
      query: { text: 'a', length: 1 },
      querySource: 'typed',
      regex: false,
      matchCase: true,
      wholeWord: false,
    }),
    plain('replacePerformed', {
      query: { text: 'a', length: 1 },
      querySource: 'internal',
      regex: false,
      matchCase: true,
      wholeWord: false,
      replacement: { text: 'x', length: 1 },
      replacementSource: 'typed',
      preserveCase: false,
      group: 7,
      matchCount: 1,
    }),
    edits.apply('replace', 'replaceContent', [0, 1, 'x'], 7, 'typed'),
    plain('replacePerformed', {
      query: { text: '[xb]', length: 4 },
      querySource: 'mixed',
      regex: true,
      matchCase: false,
      wholeWord: true,
      replacement: { text: 'yy', length: 2 },
      replacementSource: 'pasted',
      preserveCase: true,
      group: 8,
      matchCount: null,
    }),
    edits.apply('replaceAll', 'replaceContent', [3, 1, 'yy'], 8, 'pasted'),
    edits.apply('replaceAll', 'replaceContent', [0, 1, 'yy'], 8, 'pasted'),
    edits.apply('suggest', 'insertReplacementText', [0, 2, 'printf'], 9),
    edits.apply('snippet', 'insertReplacementText', [6, 0, '()'], 10),
    edits.apply('inlineCompletion', 'insertReplacementText', [7, 0, '"a"'], 11),
    edits.apply('codeAction', 'insertReplacementText', [11, 0, ';'], 12),
    edits.apply('command', 'insertTab', [0, 0, '  '], 13),
    edits.apply('undo', 'historyUndo', [0, 2, ''], 14),
    edits.apply('redo', 'historyRedo', [0, 0, '  '], 15),
    edits.apply('program', 'insertReplacementText', [0, 0, '// c\n'], 16),
    edits.apply('unknown', 'insertReplacementText', [3, 1, 'C'], 17),
    plain('screenshotFailed', { captureType: 'periodic', reason: 'frame-unavailable' }),
    plain('environmentProbe', {
      webdriver: null,
      automationGlobals: ['__playwright', 'cdc_x'],
      editorAssist: null,
      trigger: 'visible',
      status: 'failed',
    }),
    plain('externalInput', 'abc'),
    plain('screenShareOptOut', null),
    plain('languageSet', { language: 'python' }),
  ];
  return { bodies, content: edits.content };
}

/** timestamp は浮動小数の ms (2 進で割り切れない値を含む) */
const timestampAt = (sequence: number): number => sequence * 100.1;

function buildChain(root: string): { event: Json; hash: string }[] {
  let previousHash = root;
  return eventBodies().bodies.map((body, sequence) => {
    const event = { sequence, timestamp: timestampAt(sequence), ...body, previousHash };
    const hash = computeEventHashV2(event);
    previousHash = hash;
    return { event, hash };
  });
}

const CHAIN_ROOT = computeRootV2(SESSION_ROOT);
const CHAIN = buildChain(CHAIN_ROOT);
const LAST_HASH = CHAIN.at(-1)!.hash;

/** 最後のイベントの次に置くイベント (署名を含むので、チェーンの本体には入れない) */
function nextEvent(type: string, data: unknown): Json {
  const sequence = CHAIN.length;
  return { sequence, timestamp: timestampAt(sequence), ...plain(type, data), previousHash: LAST_HASH };
}

function eventVector() {
  const cursor = CHAIN.find(({ event }) => event.type === 'cursorPositionChange')!;
  const { sequence, timestamp, type, data, previousHash } = cursor.event;
  return {
    tag: SPEC_V2_TAGS.event,
    root: { input: SESSION_ROOT, root: CHAIN_ROOT },
    events: CHAIN,
    languageHistory: deriveLanguageHistoryV1(CHAIN.map((c) => c.event as never)),
    omittedFields: {
      description: 'null の項目 (edit を含む) のキーが無くても、hash の対象でない項目が付いていても、hash は変わらない',
      event: { sequence, timestamp, type, data, previousHash, hash: cursor.hash, description: 'ignored' },
      hash: cursor.hash,
    },
  };
}

// ============================================================================
// 最終 hash
// ============================================================================

const FINAL_CONTENT = eventBodies().content;

function finalInput(): FinalHashInputV1 {
  return {
    initialEventChainHash: CHAIN_ROOT,
    finalEventChainHash: LAST_HASH,
    finalContentHash: computeContentHashV1(FINAL_CONTENT),
    fingerprintHash: FINGERPRINT_HASH,
    nonce: SESSION_ROOT.nonce,
    // 数は式のための値 (イベントから数え直した値ではない。再計算は検証器の仕事)
    metadata: {
      totalEvents: CHAIN.length,
      pasteEvents: 1,
      internalPasteEvents: 2,
      dropEvents: 3,
      insertEvents: 4,
      deleteEvents: 5,
      bulkInsertEvents: 6,
      totalTypingTime: timestampAt(CHAIN.length - 1),
      averageTypingSpeed: 0.1 + 0.2,
    },
  };
}

function finalVector() {
  const input = finalInput();
  return { tag: SPEC_V2_TAGS.final, content: FINAL_CONTENT, input, finalHash: computeFinalHashV2(input) };
}

// ============================================================================
// 切り詰め
// ============================================================================

function truncationVector() {
  const x = (n: number): string => 'x'.repeat(n);
  const values: { name: string; value: string }[] = [
    { name: 'empty', value: '' },
    { name: '1,000 code units are kept whole', value: x(1000) },
    { name: '1,001 code units are cut to 1,000', value: x(1001) },
    { name: 'a pair across the limit is cut before the pair (999)', value: `${x(999)}😀` },
    { name: 'a pair that ends at the limit is kept (1,000)', value: `${x(998)}😀y` },
    { name: 'a text of exactly 1,000 code units that ends with a pair is kept whole', value: `${x(998)}😀` },
    { name: 'the first pair (U+10000) across the limit', value: `${x(999)}\u{10000}` },
    { name: 'the last pair (U+10FFFF) across the limit', value: `${x(999)}\u{10ffff}` },
    { name: 'length counts code units, not bytes or characters', value: 'é日😀' },
  ];
  return {
    description: '検索語・置換の文字列を {text, length} にする。単位は UTF-16 のコード単位',
    limit: MAX_RECORDED_TEXT_LENGTH_V2,
    cases: values.map(({ name, value }) => ({ name, value, recorded: truncateRecordedTextV2(value) })),
  };
}

// ============================================================================
// 署名付きの payload
// ============================================================================

function tokenPayload(): SessionTokenPayloadV2 {
  return {
    kind: 'session-token',
    specVersion: 2,
    proofSpec: 'typing-proof@2',
    sessionId: SESSION_ID,
    serverNonce: SERVER_NONCE,
    fingerprintHash: FINGERPRINT_HASH,
    issuedAt: '2026-12-01T00:00:00.000Z',
    turnstileVerified: true,
    hostname: 'typedcode.dev',
    action: 'create_tab',
  };
}

function checkpointPayloads(): SignedCheckpointPayloadV2[] {
  // contentHash は @1 と同じく「cp を打った event の data」を正準化した hash (§4.11「未署名 cp の contentHash」)
  const at = (eventIndex: number) => ({
    eventIndex,
    chainHash: CHAIN[eventIndex]!.hash,
    contentHash: sha256Hex(canonicalizeV1(CHAIN[eventIndex]!.event.data)),
  });
  const base = {
    kind: 'signed-checkpoint' as const,
    specVersion: 2 as const,
    proofSpec: 'typing-proof@2' as const,
    sessionId: SESSION_ID,
    tabId: 'spec-vector-tab-0002',
    initialEventChainHash: CHAIN_ROOT,
    firstSeenAt: '2026-12-01T00:00:01.000Z',
  };
  const first: SignedCheckpointPayloadV2 = {
    ...base,
    checkpointIndex: 0,
    ...at(9),
    previousSignedCheckpointHash: null,
    totalEventsSincePrevious: 10,
    clientTimestamp: '2026-12-01T00:00:00.900Z',
    serverTimestamp: '2026-12-01T00:00:01.000Z',
  };
  const second: SignedCheckpointPayloadV2 = {
    ...base,
    checkpointIndex: 1,
    ...at(CHAIN.length - 1),
    previousSignedCheckpointHash: computeCheckpointLinkHashV2(first),
    totalEventsSincePrevious: CHAIN.length - 10,
    clientTimestamp: '2026-12-01T00:00:02.900Z',
    serverTimestamp: '2026-12-01T00:00:03.000Z',
  };
  return [first, second];
}

function sebPayloads(): SebAttestationPayloadV1[] {
  const nonce = fixedHex('seb-nonce');
  const base = {
    kind: 'seb-attestation' as const,
    specVersion: 1 as const,
    proofSpec: 'typing-proof@2' as const,
    sessionId: SESSION_ID,
    url: `https://typedcode.dev/seb/exam?sebNonce=${nonce}`,
    nonce,
    configKeyHash: fixedHex('seb-config-key'),
    serverTimestamp: '2026-12-01T00:00:01.500Z',
    // 2 件とも同じ鍵で署名するので、鍵の環境の名前も同じにする
    environment: 'production',
  };
  return [
    // nonce を求めた時点の先頭が、イベントの hash のとき
    { ...base, chainHash: CHAIN[1]!.hash, browserExamKeyHash: null },
    // 最初のイベントより前 (root) のとき
    { ...base, chainHash: CHAIN_ROOT, browserExamKeyHash: fixedHex('seb-browser-exam-key') },
  ];
}

function checkpointRecord(envelope: SignedEnvelopeV1<SignedCheckpointPayloadV2>) {
  const envelopeHash = computeCheckpointEnvelopeHashV2(envelope);
  const event = nextEvent('checkpointReceived', { checkpointIndex: envelope.payload.checkpointIndex, envelopeHash });
  return {
    envelope,
    signingInput: canonicalizeV1(envelope.payload),
    linkHash: computeCheckpointLinkHashV2(envelope.payload),
    envelopeHash,
    received: { event, hash: computeEventHashV2(event) },
  };
}

function sebRecord(envelope: SignedEnvelopeV1<SebAttestationPayloadV1>) {
  const event = nextEvent('sebAttestation', envelope);
  return { signingInput: canonicalizeV1(envelope.payload), event, hash: computeEventHashV2(event) };
}

// ============================================================================
// 負のベクタ
// ============================================================================

const asV1 = (payload: object): Json => ({
  ...payload,
  specVersion: 1,
  proofSpec: 'typing-proof@1',
  poswIterations: 1000,
});

function payloadNegatives(payload: SessionTokenPayloadV2 | SignedCheckpointPayloadV2, otherKind: string) {
  const { sessionId: _omitted, ...withoutSessionId } = payload;
  return [
    { name: 'the payload of @1', payload: asV1(payload), code: 'spec-version-mismatch' },
    {
      name: 'the payload of @1 with only specVersion rewritten to 2',
      payload: { ...asV1(payload), specVersion: 2 },
      code: 'proof-spec-mismatch',
    },
    {
      name: 'the payload of @1 with specVersion and proofSpec rewritten',
      payload: { ...asV1(payload), specVersion: 2, proofSpec: 'typing-proof@2' },
      code: 'key-set-mismatch',
    },
    { name: 'kind rewritten', payload: { ...payload, kind: otherKind }, code: 'kind-mismatch' },
    { name: 'specVersion rewritten to 1', payload: { ...payload, specVersion: 1 }, code: 'spec-version-mismatch' },
    {
      name: 'proofSpec rewritten to typing-proof@1',
      payload: { ...payload, proofSpec: 'typing-proof@1' },
      code: 'proof-spec-mismatch',
    },
    { name: 'sessionId missing', payload: withoutSessionId, code: 'key-set-mismatch' },
  ];
}

function eventNegatives() {
  const ofKind = (kind: EditKindV2): Json =>
    CHAIN.find(({ event }) => (event.edit as EditV2 | null)?.kind === kind)!.event;
  const ofType = (type: string): Json => CHAIN.find(({ event }) => event.type === type)!.event;
  const typed = ofKind('type');
  const replaced = ofKind('replace');
  const edit = typed.edit as Json;
  const { edit: _edit, ...withoutEdit } = typed;
  const { group: _group, ...editWithoutGroup } = edit;
  const v1Posw = {
    iterations: 1000,
    nonce: fixedHex('posw', 16),
    intermediateHash: fixedHex('posw'),
    computeTimeMs: 1,
  };
  const withData = (type: string, changes: Json): Json => {
    const event = ofType(type);
    return { ...event, data: { ...(event.data as Json), ...changes } };
  };
  const added = ['searchPerformed', 'replacePerformed', 'sebAbsent', 'screenshotFailed', 'environmentProbe'];
  return [
    { name: 'posw of typing-proof@1', event: { ...typed, posw: v1Posw }, code: 'key-set-mismatch' },
    { name: 'posw null', event: { ...typed, posw: null }, code: 'key-set-mismatch' },
    { name: 'posw empty object', event: { ...typed, posw: {} }, code: 'key-set-mismatch' },
    {
      name: 'posw on an event that is not a contentChange',
      event: { ...ofType('languageSet'), posw: null },
      code: 'key-set-mismatch',
    },
    { name: 'contentChange without edit', event: withoutEdit, code: 'not-an-object' },
    { name: 'contentChange with edit null', event: { ...typed, edit: null }, code: 'not-an-object' },
    { name: 'edit without group', event: { ...typed, edit: editWithoutGroup }, code: 'key-set-mismatch' },
    { name: 'edit with an extra key', event: { ...typed, edit: { ...edit, source: 'x' } }, code: 'key-set-mismatch' },
    {
      name: 'edit with an unknown kind',
      event: { ...typed, edit: { ...edit, kind: 'rename' } },
      code: 'field-invalid',
    },
    { name: 'edit with a negative group', event: { ...typed, edit: { ...edit, group: -1 } }, code: 'field-invalid' },
    {
      name: 'type with a replacementSource',
      event: { ...typed, edit: { ...edit, replacementSource: 'typed' } },
      code: 'field-invalid',
    },
    {
      name: 'replace without a replacementSource',
      event: { ...replaced, edit: { ...(replaced.edit as Json), replacementSource: null } },
      code: 'field-invalid',
    },
    { name: 'edit on languageSet', event: { ...ofType('languageSet'), edit }, code: 'field-invalid' },
    { name: 'edit on replacePerformed', event: { ...ofType('replacePerformed'), edit }, code: 'field-invalid' },
    ...added.map((type) => ({
      name: `${type} with an extra data key`,
      event: withData(type, { note: 'x' }),
      code: 'key-set-mismatch',
    })),
    {
      name: 'sebAttestation without a signature',
      event: nextEvent('sebAttestation', { payload: sebPayloads()[0], keyId: KEY_ID, algorithm: 'ECDSA-P256' }),
      code: 'key-set-mismatch',
    },
    {
      name: 'checkpointReceived with an extra data key',
      event: nextEvent('checkpointReceived', { checkpointIndex: 0, envelopeHash: fixedHex('envelope'), note: 'x' }),
      code: 'key-set-mismatch',
    },
    {
      name: 'searchPerformed with a rangeOffset',
      event: { ...ofType('searchPerformed'), rangeOffset: 0 },
      code: 'field-invalid',
    },
    {
      name: 'searchPerformed with 1,001 code units of text',
      event: withData('searchPerformed', { query: { text: 'x'.repeat(1001), length: 1001 } }),
      code: 'field-invalid',
    },
    {
      name: 'searchPerformed whose length disagrees with a short text',
      event: withData('searchPerformed', { query: { text: 'a', length: 2 } }),
      code: 'field-invalid',
    },
    {
      name: 'replacePerformed with matchCount 0',
      event: withData('replacePerformed', { matchCount: 0 }),
      code: 'field-invalid',
    },
    {
      name: 'screenshotFailed with a free-form reason',
      event: withData('screenshotFailed', { reason: 'NotAllowedError' }),
      code: 'field-invalid',
    },
    {
      name: 'environmentProbe with an unknown trigger',
      event: withData('environmentProbe', { trigger: 'focus' }),
      code: 'field-invalid',
    },
  ];
}

/** 同じ body を別のタグで計算した値。正のベクタと一致しないこと */
function tagRewrites() {
  const typed = CHAIN.find(({ event }) => event.type === 'contentChange')!;
  const bodies = [
    { of: 'root', tags: ['typedcode:typing-proof@1:root', 'typedcode:exam-package@2:root'], body: SESSION_ROOT },
    {
      of: 'event',
      tags: ['typedcode:typing-proof@1:event', 'typedcode:typing-proof@2:final'],
      body: pickHashedEventFieldsV2(typed.event),
    },
    { of: 'final', tags: ['typedcode:typing-proof@1:final', 'typedcode:typing-proof@2:root'], body: finalInput() },
    {
      of: 'checkpointLink',
      tags: ['typedcode:signed-checkpoint@1:link', 'typedcode:signed-checkpoint@2:envelope'],
      body: checkpointPayloads()[0],
    },
  ];
  return bodies.flatMap(({ of, tags, body }) => tags.map((tag) => ({ of, tag, body, hash: taggedHashV1(tag, body) })));
}

function negativeVector() {
  const [checkpoint] = checkpointPayloads();
  const [seb] = sebPayloads();
  return {
    description:
      '負の対照。各 payload / 入力 / event は記載の code で拒否されるか、hash が正のベクタと一致しないこと。@1 の固定ベクタ (../typing-proof-1/) の envelope・root・event を @2 として読む対照は、テストがそのファイルを使う',
    sessionTokenPayloads: payloadNegatives(tokenPayload(), 'signed-checkpoint'),
    signedCheckpointPayloads: payloadNegatives(checkpoint!, 'session-token'),
    sebAttestationPayloads: [
      { name: 'kind rewritten', payload: { ...seb, kind: 'session-token' }, code: 'kind-mismatch' },
      { name: 'specVersion rewritten to 2', payload: { ...seb, specVersion: 2 }, code: 'spec-version-mismatch' },
      {
        name: 'proofSpec rewritten to typing-proof@1',
        payload: { ...seb, proofSpec: 'typing-proof@1' },
        code: 'proof-spec-mismatch',
      },
      { name: 'an extra key', payload: { ...seb, expectedConfigKey: null }, code: 'key-set-mismatch' },
      { name: 'an uppercase environment', payload: { ...seb, environment: 'Production' }, code: 'field-invalid' },
    ],
    rootInputs: [
      {
        name: 'exam anchor names exam-package@1',
        input: { ...EXAM_ROOT, anchor: { ...EXAM_ROOT.anchor, packageSpec: 'exam-package@1' } },
        code: 'anchor-invalid',
      },
      {
        name: 'exam mode with a session anchor',
        input: { ...SESSION_ROOT, mode: 'exam' },
        code: 'mode-anchor-mismatch',
      },
      { name: 'class mode with an exam anchor', input: { ...EXAM_ROOT, mode: 'class' }, code: 'mode-anchor-mismatch' },
    ],
    events: eventNegatives(),
    tagRewrites: tagRewrites(),
  };
}

// ============================================================================
// 書き出しと --check
// ============================================================================

function deterministicVectors(): Record<string, unknown> {
  return {
    'root.json': rootVector(),
    'event.json': eventVector(),
    'final.json': finalVector(),
    'truncation.json': truncationVector(),
    'negative.json': negativeVector(),
  };
}

async function signedVectors(): Promise<Record<string, unknown>> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const publicKeyJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  const signer = { keyId: KEY_ID, privateKey: pair.privateKey };
  const key = { keyId: KEY_ID, publicKeyJwk };

  const token = await createSessionTokenV2(tokenPayload(), signer);
  const checkpoints = [];
  for (const payload of checkpointPayloads()) {
    checkpoints.push(checkpointRecord(await createSignedCheckpointV2(payload, signer)));
  }
  // SEB の記録に署名する関数は shared に無い (発行は #1052)。署名の式は token・署名 cp と同じ ECDSA over C(payload)
  const attestations = [];
  for (const payload of sebPayloads()) {
    const signature = await signCanonicalV1(validateSebAttestationPayloadV1(payload), pair.privateKey);
    attestations.push(sebRecord({ payload, signature, keyId: KEY_ID, algorithm: 'ECDSA-P256' }));
  }
  return {
    'session-token.json': { ...key, signingInput: canonicalizeV1(token.payload), envelope: token },
    'signed-checkpoint.json': {
      ...key,
      linkTag: SPEC_V2_TAGS.checkpointLink,
      envelopeTag: SPEC_V2_TAGS.checkpointEnvelope,
      checkpoints,
    },
    'seb-attestation.json': { ...key, attestations },
  };
}

function readJson(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(`${OUT_DIR}${name}`, 'utf8')) as Record<string, unknown>;
}

/** JSON を通した形 (ファイルから読んだ値と比べるため) */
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
    envelope: SignedEnvelopeV1<SessionTokenPayloadV2>;
  };
  report(
    'session-token.json',
    isDeepStrictEqual(token.envelope.payload, viaJson(tokenPayload())) &&
      token.signingInput === canonicalizeV1(tokenPayload()) &&
      (await verifySessionTokenV2(token.envelope, await importVerifyKeyV1(token.publicKeyJwk))).valid
  );

  const cps = readJson('signed-checkpoint.json') as {
    publicKeyJwk: JsonWebKey;
    checkpoints: ReturnType<typeof checkpointRecord>[];
  };
  const cpKey = await importVerifyKeyV1(cps.publicKeyJwk);
  const cpPayloads = checkpointPayloads();
  let cpSame = cps.checkpoints.length === cpPayloads.length;
  for (const [i, payload] of cpPayloads.entries()) {
    const stored = cps.checkpoints[i];
    cpSame &&=
      stored !== undefined &&
      isDeepStrictEqual(stored.envelope.payload, viaJson(payload)) &&
      isDeepStrictEqual(stored, viaJson(checkpointRecord(stored.envelope))) &&
      (await verifySignedCheckpointV2(stored.envelope, cpKey)).valid;
  }
  report('signed-checkpoint.json', cpSame);

  const seb = readJson('seb-attestation.json') as {
    publicKeyJwk: JsonWebKey;
    attestations: ReturnType<typeof sebRecord>[];
  };
  const sebKey = await importVerifyKeyV1(seb.publicKeyJwk);
  const sebExpected = sebPayloads();
  let sebSame = seb.attestations.length === sebExpected.length;
  for (const [i, payload] of sebExpected.entries()) {
    const stored = seb.attestations[i];
    const envelope = stored?.event.data as SignedEnvelopeV1<SebAttestationPayloadV1>;
    sebSame &&=
      stored !== undefined &&
      isDeepStrictEqual(envelope.payload, viaJson(payload)) &&
      isDeepStrictEqual(stored, viaJson(sebRecord(envelope))) &&
      (await verifyCanonicalSignatureV1(envelope.payload, envelope.signature, sebKey));
  }
  report('seb-attestation.json', sebSame);
  return ok;
}

function writeJson(name: string, value: unknown): void {
  const path = `${OUT_DIR}${name}`;
  // 既存のファイルを上書きしない (作り直さない。README.md)
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  console.log(`wrote ${path}`);
}

if (CHECK) {
  if (!(await check())) {
    console.error('spec vectors differ from the recomputation');
    process.exit(1);
  }
} else {
  const files = { ...deterministicVectors(), ...(await signedVectors()) };
  for (const [name, value] of Object.entries(files)) writeJson(name, value);
}
