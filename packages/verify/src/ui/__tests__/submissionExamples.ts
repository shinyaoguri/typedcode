/**
 * 検証 SDK・verify-cli・検証 Web の結果を比べる提出物の例 (#1265)。比べるのは `submissionWorkerParity.test.ts`。
 *
 * proof は凍結したものと、verify-cli の実 PoSW 付きの有効 proof (`valid.json`。1 イベントなので full でも速い) を読むだけで、作り直さない。
 * 画像の例だけは、撮影をチェーンに焼いた proof をその場で作る。
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';
import { sha256HexOfBytes, type CheckpointPublicKey, type ExamAuthorityKey } from '@typedcode/shared';
import { buildMonitoringProof } from '../../../../verify-cli/src/__tests__/helpers/monitoringProof.js';
import type { Conditions } from './submissionParties.js';

// happy-dom 環境では import.meta.url が file: にならないので、パッケージルート (= cwd) から引く
const PROOFS = resolve(process.cwd(), '../verify-cli/src/__tests__/fixtures/proofs');
const FROZEN = resolve(process.cwd(), '../shared/src/__tests__/fixtures/frozen-proofs');

/** パス → 中身 */
export type Entries = Record<string, string | Uint8Array>;
/** パス → 受理したか */
export type Verdicts = Record<string, boolean>;
export type Example = [label: string, entries: Entries, expected: Verdicts];

export async function zipOf(entries: Entries): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

const readFrozen = (path: string): string => readFileSync(join(FROZEN, path), 'utf-8');
const parseFrozen = <T>(path: string): T => JSON.parse(readFrozen(path)) as T;

export type FrozenProof =
  | 'casual-anchored'
  | 'exam-v1'
  | 'exam-v2'
  | 'typing-proof-1/casual'
  | 'typing-proof-1/session'
  | 'typing-proof-1/exam'
  | 'typing-proof-2/casual'
  | 'typing-proof-2/session';

/** 凍結 proof の JSON (legacy 1.2.0・typing-proof@1・typing-proof@2) */
export const frozenProof = (name: FrozenProof): string => readFrozen(`${name}.proof.json`);

/** 凍結した試験の proof に合う問題パッケージ */
export const frozenExamPackage = (name: 'exam-v2' | 'typing-proof-1/exam'): unknown =>
  parseFrozen(name === 'exam-v2' ? 'exam-v2.tcexam.json' : 'typing-proof-1/exam.package.json');

/** 凍結 proof と `valid.json` をどれも検証できる条件。鍵は registry に無いので、凍結 proof の鍵だけを信頼させる */
export const CONDITIONS: Conditions = {
  mode: 'full',
  evaluationTime: '2026-12-31T00:00:00.000Z',
  keys: {
    checkpoint: [
      // legacy の鍵の JSON は環境 (#321) より前に作ったので、読むときに足す (shared の frozenProofFixtures.ts と同じ)
      { ...parseFrozen<CheckpointPublicKey>('checkpoint-key.json'), environment: 'production' },
      parseFrozen<CheckpointPublicKey>('typing-proof-1/checkpoint-key.json'),
      parseFrozen<CheckpointPublicKey>('typing-proof-2/checkpoint-key.json'),
    ],
    examAuthority: [
      parseFrozen<ExamAuthorityKey>('exam-authority-key.json'),
      parseFrozen<ExamAuthorityKey>('typing-proof-1/exam-authority-key.json'),
    ],
  },
};

/** 全仕様の凍結 proof を、フォルダごとに 1 件ずつ入れた提出物 (同梱ソースは無い) */
export function frozenEntries(): Entries {
  const names: FrozenProof[] = [
    'casual-anchored',
    'exam-v1',
    'exam-v2',
    'typing-proof-1/casual',
    'typing-proof-1/session',
    'typing-proof-1/exam',
    'typing-proof-2/casual',
    'typing-proof-2/session',
  ];
  return Object.fromEntries(names.map((name) => [`${name}/main_proof.json`, frozenProof(name)]));
}

/** 実 PoSW 付きの有効 proof (`content: ok`・`language: javascript`)。`filename` はチェーンの外の自己申告 */
const VALID = JSON.parse(readFileSync(join(PROOFS, 'valid.json'), 'utf-8')) as Record<string, unknown>;

export const validProof = (filename: string, overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({ ...VALID, filename, ...overrides });

/** legacy 1.2.0 の証明が必ず持つ欄 (`events` は `proof` の中)。`version` を欠くと版を、ほかを欠くと構造を理由に、検査しない */
export const REQUIRED_FIELDS = ['version', 'typingProofHash', 'typingProofData', 'content', 'events'] as const;

/** 必須の欄を 1 つだけ欠く、ほかは有効な proof (#1312) */
export function validProofWithout(filename: string, field: (typeof REQUIRED_FIELDS)[number]): string {
  const proof = JSON.parse(validProof(filename)) as Record<string, unknown> & { proof: Record<string, unknown> };
  delete (field === 'events' ? proof.proof : proof)[field];
  return JSON.stringify(proof);
}

/** 最初のイベントの PoSW だけを書き換えた有効 proof のコピー (#1185) */
function withFirstPosw(filename: string, posw: Record<string, unknown>): string {
  const proof = JSON.parse(validProof(filename)) as { proof: { events: Array<{ posw: Record<string, unknown> }> } };
  Object.assign(proof.proof.events[0]!.posw, posw);
  return JSON.stringify(proof);
}

/** macOS が ZIP に足す AppleDouble のファイルの先頭 (#1182) */
const APPLE_DOUBLE = new Uint8Array([0x00, 0x05, 0x16, 0x07]);

/** 正直なタブ 1 つ (proof と、それに合う同梱ソース) */
export const HONEST_TAB: Entries = { 'honest_proof.json': validProof('honest'), 'honest.js': 'ok' };

/** legacy の形 (版・本文・ハッシュ) を欠く証明 */
export const SHAPELESS_PROOF = readFileSync(join(PROOFS, 'tampered.json'), 'utf-8');

/** 1 つの提出物に、通るもの・通らない理由の違うものを 1 件ずつ入れたもの (#1254) */
export const MIXED: Example = [
  'one file for each way a proof passes or fails',
  {
    ...HONEST_TAB,
    // 本文だけを書き換え、同梱ソースもそれに合わせた
    'edited_proof.json': validProof('edited', { content: 'ok!' }),
    'edited.js': 'ok!',
    // ソースだけを差し替えた
    'swapped_proof.json': validProof('swapped'),
    'swapped.js': 'THIS IS NOT THE VERIFIED CONTENT',
    // ソースが無い
    'alone_proof.json': validProof('alone'),
    // 番号 0 の証明が無い
    'twice_proof_1.json': validProof('twice'),
    'twice_1.js': 'ok',
    'broken_proof.json': '{"proof":',
    'hollow_proof.json': '{"hello":1}',
    'future_proof.json': validProof('future', { version: '9.9.9' }),
    'future.js': 'ok',
    'v1/main_proof.json': frozenProof('typing-proof-1/session'),
    'v1/main.js': (JSON.parse(frozenProof('typing-proof-1/session')) as { content: string }).content,
  },
  {
    'honest_proof.json': true,
    'edited_proof.json': false,
    'swapped_proof.json': false,
    'alone_proof.json': true,
    'twice_proof_1.json': false,
    'broken_proof.json': false,
    'hollow_proof.json': false,
    'future_proof.json': false,
    'v1/main_proof.json': true,
  },
];

/** `main.c` の 2 タブと `main_1.c` のタブ。2 つ目の `main.c` のソースは、別のタブの実名を飛ばして `main_2.c` になる (#1180) */
const COLLIDING: Entries = {
  'main_proof.json': validProof('main.c', { language: 'c' }),
  'main_proof_1.json': validProof('main.c', { language: 'c' }),
  'main_1_proof.json': validProof('main_1.c', { language: 'c' }),
  'main.c': 'ok',
  'main_1.c': 'ok',
};

/** #1180・#1182・#1185・#1258 の比較の例 */
export const EXAMPLES: Example[] = [
  MIXED,
  // 読めない証明だけが通らないので、受理結果から落とせば「全件通った」になる
  [
    'an honest proof next to one that is not JSON (#292)',
    { ...HONEST_TAB, 'broken_proof.json': '{"proof":' },
    { 'honest_proof.json': true, 'broken_proof.json': false },
  ],
  [
    'tabs whose automatic number skips another tab name (#1180)',
    { ...COLLIDING, 'main_2.c': 'ok' },
    { 'main_proof.json': true, 'main_proof_1.json': true, 'main_1_proof.json': true },
  ],
  [
    'a replaced source under the number that skipped another tab name (#1180)',
    { ...COLLIDING, 'main_2.c': 'FAKE' },
    { 'main_proof.json': true, 'main_proof_1.json': false, 'main_1_proof.json': true },
  ],
  [
    'an older ZIP whose sources overwrote each other (#1180)',
    COLLIDING,
    { 'main_proof.json': true, 'main_proof_1.json': false, 'main_1_proof.json': false },
  ],
  [
    'a replaced source of a tab whose name starts with a dot (#1182)',
    { ...HONEST_TAB, '.draft_proof.json': validProof('.draft.c', { language: 'c' }), '.draft.c': 'FAKE' },
    { 'honest_proof.json': true, '.draft_proof.json': false },
  ],
  [
    'a submission zipped again on macOS (#1182)',
    { ...HONEST_TAB, '._honest_proof.json': APPLE_DOUBLE, '__MACOSX/._honest_proof.json': APPLE_DOUBLE },
    { 'honest_proof.json': true },
  ],
  [
    'run outputs that look like proofs (#1258)',
    {
      ...HONEST_TAB,
      'outputs/honest.js/copy_proof.json': validProof('copy'),
      'outputs/honest.js/broken_proof.json': '{',
      'outputs/honest.js/result.txt': 'sum=60',
    },
    { 'honest_proof.json': true },
  ],
  [
    'a proof whose PoSW iteration count was changed (#1185)',
    { ...HONEST_TAB, 'posw_proof.json': withFirstPosw('posw', { iterations: 9_999 }), 'posw.js': 'ok' },
    { 'honest_proof.json': true, 'posw_proof.json': false },
  ],
  [
    'a proof whose recomputed PoSW does not match (#1185)',
    { ...HONEST_TAB, 'posw_proof.json': withFirstPosw('posw', { intermediateHash: '0'.repeat(64) }), 'posw.js': 'ok' },
    { 'honest_proof.json': true, 'posw_proof.json': false },
  ],
];

const IMAGE = new Uint8Array([1, 2, 3, 4]);
const OTHER = new Uint8Array([9, 9, 9, 9]);

/** 画像の一覧 (`filename` → 一覧に書くハッシュの元のバイト列) */
async function manifest(listed: Record<string, Uint8Array>): Promise<Entries> {
  const entries = Object.entries(listed).map(async ([filename, bytes]) => ({
    filename,
    imageHash: await sha256HexOfBytes(bytes),
  }));
  return { 'screenshots/manifest.json': JSON.stringify(await Promise.all(entries)) };
}

/** 画像の例 (#1181)。どれも `screenshotTabs` のタブと一緒に提出する。`accepted` は 2 タブとも同じ */
export const SCREENSHOT_EXAMPLES: Array<[label: string, images: () => Promise<Entries>, accepted: boolean]> = [
  ['the recorded image', async () => ({ ...(await manifest({ 'a.webp': IMAGE })), 'screenshots/a.webp': IMAGE }), true],
  [
    'an image whose bytes were replaced',
    async () => ({ ...(await manifest({ 'a.webp': IMAGE })), 'screenshots/a.webp': OTHER }),
    false,
  ],
  [
    'an image replaced together with its manifest entry',
    async () => ({ ...(await manifest({ 'a.webp': OTHER })), 'screenshots/a.webp': OTHER }),
    false,
  ],
  [
    'an image no proof recorded next to the recorded one (#1181)',
    async () => ({
      ...(await manifest({ 'a.webp': IMAGE, 'b.webp': OTHER })),
      'screenshots/a.webp': IMAGE,
      'screenshots/b.webp': OTHER,
    }),
    false,
  ],
  ['a missing image', () => manifest({ 'a.webp': IMAGE }), true],
  ['a capture that is only in the chain', async () => ({}), true],
];

/** 撮影を 1 枚チェーンに焼いた proof と、撮影の無い proof の 2 タブ */
export async function screenshotTabs(): Promise<Entries> {
  const shot = await buildMonitoringProof('shot', [
    { kind: 'start' },
    { kind: 'capture', image: IMAGE },
    { kind: 'type', ch: 'x' },
  ]);
  return { ...HONEST_TAB, 'shot_proof.json': JSON.stringify(shot), 'shot.js': 'x' };
}
