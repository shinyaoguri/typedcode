/**
 * typing-proof@2 の凍結 proof を**一度だけ**生成したスクリプト (#1141)。
 *
 * **作り直さないこと。** `../typing-proof-1/generate.mts` と同じく、記録する側と検証器が同じ式
 * (`specs/typingProofV2/`) を使うので、両側を同時に変えるとユニットはすべて緑のまま、出回った typing-proof@2 の proof
 * だけが検証できなくなる。fixture を作り直すとその変化が焼き込まれる。`specFrozenProofsV2.test.ts` が落ちたら、
 * fixture ではなく**検証器側が既存の proof を壊している**と読むこと。
 *
 * 書き込みは `flag: 'wx'` (既存のファイルがあれば失敗する) なので、再実行しても既存の fixture は上書きされない。
 * 下見は出力先を引数で渡して別の場所に書く:
 *
 *   npx tsx packages/shared/src/__tests__/fixtures/frozen-proofs/typing-proof-2/generate.mts [出力先]
 *   npx biome format --write packages/shared/src/__tests__/fixtures/frozen-proofs/typing-proof-2/
 *
 * - テスト鍵は実行のたびに新しく作り、公開鍵の registry エントリだけを書き出す。秘密鍵は捨てる
 * - 書き手 (`TypingProof` の v2 モード) は #1143 でまだ無いので、テスト用の記録器 (`../../typingProofV2Fixtures.ts`) で
 *   イベントをつなぐ。時計は仮想で、イベントの時刻と署名のサーバ時刻は記録器が進めた値
 * - 試験の答案は凍結しない。`exam-package@2` の形は #1017 で変わりうるので、凍結は既定を切り替えるとき (#1138) に行う
 * - 置換の出どころは `typed` だけを使う (`pasted` / `mixed` の扱いは Pure Typing の判定 = #1143 で変わる)
 * - `expected.json` は検証器の出力から作らず、ここで手で書いた期待値 (証拠の時刻だけは生成した値) を書く
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CheckpointPublicKey, FingerprintComponents, HumanAttestationEventData } from '../../../../index.js';
import { computeFingerprintHashV1 } from '../../../../specs/typingProofV1/formulas.js';
import {
  createSessionTokenV2,
  truncateRecordedTextV2,
  type EventDataByTypeV2,
} from '../../../../specs/typingProofV2/index.js';
import { V2Recorder } from '../../typingProofV2Fixtures.js';

const OUT_DIR = process.argv[2] ?? fileURLToPath(new URL('./', import.meta.url));

const CHECKPOINT_KEY_ID = 'frozen-v2-checkpoint-0001';
const KEY_VALID_FROM = '2026-01-01T00:00:00.000Z';
const HOSTNAME = 'typedcode.dev';
const STARTED_AT = '2026-12-20T00:00:00.000Z';
/** 検証の評価時刻 (expected.json に書き、テストが context に渡す。typing-proof@2 の判定には使われない) */
const EVALUATION_TIME = '2026-12-31T00:00:00.000Z';

const components: FingerprintComponents = {
  userAgent: 'TypedCode frozen typing-proof@2 fixture',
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

/** 既存のファイルがあれば失敗する (作り直さない) */
function writeJson(name: string, value: unknown): void {
  const path = join(OUT_DIR, name);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  console.log(`wrote ${path}`);
}

function randomHex(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('hex');
}

function attestation(action: string, verified: boolean): HumanAttestationEventData {
  return {
    verified,
    score: verified ? 1 : 0,
    action,
    timestamp: STARTED_AT,
    hostname: HOSTNAME,
    signature: verified ? `session-start-token:${CHECKPOINT_KEY_ID}` : 'unsigned',
    success: verified,
  };
}

function probe(trigger: 'start' | 'resume'): EventDataByTypeV2['environmentProbe'] {
  return { webdriver: false, automationGlobals: [], editorAssist: null, trigger, status: 'ok' };
}

function search(query: string): EventDataByTypeV2['searchPerformed'] {
  return {
    query: truncateRecordedTextV2(query),
    querySource: 'typed',
    regex: false,
    matchCase: true,
    wholeWord: false,
  };
}

// ---------------------------------------------------------------------------
// 期待値 (手で書く。証拠の時刻だけは生成した値)
// ---------------------------------------------------------------------------

type Status = 'pass' | 'not-applicable';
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

/** full と fast で同じ (typing-proof@2 には PoSW が無いので、fast が省くものが無い) */
function expectedFor(
  notApplicable: ReadonlyArray<(typeof CHECK_NAMES)[number]>,
  keys: unknown[],
  records: {
    replacements: { edits: number; records: number; unrecorded: number };
    receipts: { count: number; lowerBounds: number };
    sebAttestations: { count: number; verified: number };
  }
) {
  const status = (name: (typeof CHECK_NAMES)[number]): Status =>
    notApplicable.includes(name) ? 'not-applicable' : 'pass';
  const expected = {
    support: { status: 'supported', spec: 'typing-proof@2', declared: { kind: 'typing-proof', specVersion: 2 } },
    integrity: 'proven',
    checks: Object.fromEntries(CHECK_NAMES.map((name) => [name, { status: status(name) }])),
    limitations: [],
    keys,
    records,
  };
  return { full: expected, fast: expected };
}

// ---------------------------------------------------------------------------
// 鍵 (公開鍵だけを書き出す)
// ---------------------------------------------------------------------------

const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
  'sign',
  'verify',
])) as CryptoKeyPair;
const signer = { keyId: CHECKPOINT_KEY_ID, privateKey: pair.privateKey };
const checkpointRegistryEntry: CheckpointPublicKey = {
  keyId: CHECKPOINT_KEY_ID,
  algorithm: 'ECDSA-P256',
  publicKeyJwk: (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey,
  status: 'active',
  validFrom: KEY_VALID_FROM,
  description:
    'Test key for frozen typing-proof@2 fixtures (#1141). Private key discarded; never add to the production registry.',
  environment: 'production',
};

// ---------------------------------------------------------------------------
// 1. casual (anchor none): 検索・1 件の置換・「すべて置換」・取り消し
// ---------------------------------------------------------------------------

function generateCasual() {
  const r = new V2Recorder({ components, rootNonce: randomHex(32), startedAt: STARTED_AT });
  r.record({ type: 'humanAttestation', data: attestation('create_tab', false) });
  r.record({ type: 'environmentProbe', data: probe('start') });
  r.language('python');
  r.type('a = 1\nb = a + a\n').advance(200);
  const lastChar = r.content.length - 1;
  r.change(lastChar, 1, '', 'deleteContentBackward', { kind: 'delete', group: r.group(), replacementSource: null });

  // 検索して 1 件だけ置き換える。1 件の置換も、同じ番号の replacePerformed を残す
  r.advance(1500).record({ type: 'searchPerformed', data: search('1') });
  const group = r.group();
  const replacement = { replacement: truncateRecordedTextV2('2'), replacementSource: 'typed' as const };
  r.advance(800).record({
    type: 'replacePerformed',
    data: { ...search('1'), ...replacement, preserveCase: false, group, matchCount: 1 },
  });
  r.change(r.content.indexOf('1'), 1, '2', 'replaceContent', { kind: 'replace', group, replacementSource: 'typed' });

  // 「すべて置換」と、その取り消し (取り消しは 3 か所が同じ番号の undo になる)
  r.advance(2000).replaceAll('a', 'x');
  const undo = { kind: 'undo' as const, group: r.group(), replacementSource: null };
  r.advance(900);
  for (let at = r.content.lastIndexOf('x'); at >= 0; at = r.content.lastIndexOf('x')) {
    r.change(at, 1, 'a', 'historyUndo', undo);
  }
  r.advance(1200).record({ type: 'preExportAttestation', data: attestation('export_proof', false) });
  r.markCheckpoint();
  return {
    proof: { ...r.exportProof(), filename: 'main.py' },
    expected: expectedFor(['posw', 'signedCheckpoints', 'sessionAnchor', 'problemBinding'], [], {
      // 1 件の置換 + 「すべて置換」の 3 か所 (a = / b = a + a)
      replacements: { edits: 4, records: 2, unrecorded: 0 },
      receipts: { count: 0, lowerBounds: 0 },
      sebAttestations: { count: 0, verified: 0 },
    }),
  };
}

// ---------------------------------------------------------------------------
// 2. class (session-token@2 + 署名 cp 4 個と受領 3 件 + SEB の記録)
// ---------------------------------------------------------------------------

async function generateSession() {
  const sessionId = 'frozen-v2-session';
  const token = await createSessionTokenV2(
    {
      kind: 'session-token',
      specVersion: 2,
      proofSpec: 'typing-proof@2',
      sessionId,
      serverNonce: randomHex(32),
      fingerprintHash: computeFingerprintHashV1(components),
      issuedAt: STARTED_AT,
      turnstileVerified: true,
      hostname: HOSTNAME,
      action: 'create_tab',
    },
    signer
  );
  const r = new V2Recorder({ token, components, sessionId, rootNonce: randomHex(32), startedAt: STARTED_AT });
  r.record({ type: 'humanAttestation', data: attestation('create_tab', true) });
  // 署名 1: 最初のイベント。届くまでに打鍵が進む
  const first = await r.sign(signer, { delayMs: 900 });
  r.record({ type: 'environmentProbe', data: probe('start') });
  const sebIssuedAt = new Date(Date.parse(STARTED_AT) + 400).toISOString();
  r.advance(400);
  await r.attestSeb(signer, { serverTimestamp: sebIssuedAt, configKeyHash: randomHex(32) });
  r.language('c');
  r.type('int x;').advance(100).receive(first);

  r.type('\nx = x + 1;\n').advance(18_000);
  await r.signAndReceive(signer, 700); // 署名 2
  r.record({ type: 'searchPerformed', data: search('x') });
  r.advance(3000).replaceAll('x', 'count');
  r.advance(500).record({ type: 'screenshotFailed', data: { captureType: 'periodic', reason: 'frame-unavailable' } });
  r.type('return count;\n').advance(15_000);
  await r.signAndReceive(signer, 800); // 署名 3
  // SEB の外で再開した記録 (宣言だけで、整合性の判定には使わない)
  r.record({ type: 'environmentProbe', data: probe('resume') });
  r.record({ type: 'sebAbsent', data: {} });
  r.advance(4000).record({ type: 'preExportAttestation', data: attestation('export_proof', true) });
  const last = await r.sign(signer); // 署名 4: 最後のイベント

  const key = (role: string, anchor: string) => ({ role, keyId: CHECKPOINT_KEY_ID, status: 'trusted', anchor });
  return {
    proof: { ...r.exportProof(), filename: 'main.c' },
    expected: expectedFor(
      ['posw', 'problemBinding'],
      [
        key('session-token', STARTED_AT),
        key('checkpoint', last.payload.serverTimestamp),
        key('seb-attestation', sebIssuedAt),
      ],
      {
        // int x; / x = x + 1; の 3 か所
        replacements: { edits: 3, records: 1, unrecorded: 0 },
        receipts: { count: 3, lowerBounds: 3 },
        sebAttestations: { count: 1, verified: 1 },
      }
    ),
  };
}

const casual = generateCasual();
const session = await generateSession();

writeJson('checkpoint-key.json', checkpointRegistryEntry);
writeJson('casual.proof.json', casual.proof);
writeJson('session.proof.json', session.proof);
writeJson('expected.json', {
  evaluationTime: EVALUATION_TIME,
  casual: casual.expected,
  session: session.expected,
});
