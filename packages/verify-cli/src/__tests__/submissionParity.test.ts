/**
 * 提出物の検証 SDK (`@typedcode/verifier` の `verifySubmission`) と、CLI の経路が、同じ ZIP のファイルごとに同じ結論を出す
 * (#1254 受け入れ条件 5・#1260 受け入れ条件 4)。
 *
 * CLI の経路は `cli.ts` が入力ごとに呼ぶ `verifyInput.ts` そのもの (`cli.ts` は import しただけで process を操作するので、ここを
 * 呼ぶ)。CLI は読み込みと照合を verifier の 1 本に任せ、proof ごとの CLI の結論 (受理の要件・画像の改ざん・問題束縛) に同梱ソースの
 * 照合を合流させるので、その合流が verifier のファイルの結論とずれれば、ここで割れる。受理の要件 (`--require-*`) は比べない。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256HexOfBytes } from '@typedcode/shared';
import { officialTrustSnapshot, verifySubmission } from '@typedcode/verifier';
import { createDirNamer } from '../extractSources.js';
import { createInputRecords, verifyInput } from '../verifyInput.js';
import { frozenKeyOptions, loadFrozenProof } from './helpers/frozenV2.js';
import { buildMonitoringProof } from './helpers/monitoringProof.js';
import { fixture } from './helpers/runCli.js';

/** 実 PoSW 付きの有効 proof (`content: ok`・`language: javascript`)。`filename` はチェーンの外の自己申告 */
const VALID = JSON.parse(readFileSync(fixture('proofs', 'valid.json'), 'utf-8')) as Record<string, unknown>;
const TAMPERED = readFileSync(fixture('proofs', 'tampered.json'), 'utf-8');
const SESSION = loadFrozenProof('session');

const valid = (filename: string, overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ ...VALID, filename, ...overrides });

/** 最初のイベントの PoSW だけを書き換えた有効 proof のコピー (#1185) */
function withFirstPosw(filename: string, posw: Record<string, unknown>): string {
  const proof = JSON.parse(valid(filename)) as { proof: { events: Array<{ posw: Record<string, unknown> }> } };
  Object.assign(proof.proof.events[0]!.posw, posw);
  return JSON.stringify(proof);
}

/** macOS が ZIP に足す AppleDouble のファイルの先頭 (#1182) */
const APPLE_DOUBLE = new Uint8Array([0x00, 0x05, 0x16, 0x07]);

type Entries = Record<string, string | Uint8Array>;

/** 正直なタブ 1 つ (proof と、それに合う同梱ソース) */
const HONEST_TAB: Entries = { 'honest_proof.json': valid('honest'), 'honest.js': 'ok' };

const ENTRIES: Entries = {
  'honest_proof.json': valid('honest'),
  'honest.js': 'ok',
  // 本文だけを書き換え、同梱ソースもそれに合わせた
  'edited_proof.json': valid('edited', { content: 'ok!' }),
  'edited.js': 'ok!',
  'forged_proof.json': TAMPERED,
  // ソースだけを差し替えた
  'swapped_proof.json': valid('swapped'),
  'swapped.js': 'THIS IS NOT THE VERIFIED CONTENT',
  'alone_proof.json': valid('alone'),
  // 番号 0 の証明が無い
  'twice_proof_1.json': valid('twice'),
  'twice_1.js': 'ok',
  'broken_proof.json': '{"proof":',
  'hollow_proof.json': '{"hello":1}',
  'future_proof.json': valid('future', { version: '9.9.9' }),
  'future.js': 'ok',
  // typing-proof@2 (token と署名 cp 付き)
  'v2/main_proof.json': JSON.stringify(SESSION),
  'v2/main.js': (SESSION as unknown as { content: string }).content,
};

/** パス → そのファイルが通ったか */
type Verdicts = Record<string, boolean>;

async function writeZip(entries: Entries): Promise<string> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  const path = join(mkdtempSync(join(tmpdir(), 'tc-verify-cli-parity-')), 'export.zip');
  writeFileSync(path, await zip.generateAsync({ type: 'uint8array' }));
  return path;
}

/** CLI の経路でのファイルごとの `valid` (終了コードと `=== Summary ===` の元) */
async function verdictsOfCli(zipPath: string): Promise<Verdicts> {
  const records = createInputRecords();
  await verifyInput(
    zipPath,
    {
      multiInput: false,
      verify: { mode: 'full', ...frozenKeyOptions() },
      dirNamer: createDirNamer(),
      analysisBundle: false,
      aggregateBundle: false,
    },
    records
  );
  return Object.fromEntries(records.summary.map((entry) => [entry.filename, entry.valid]));
}

/** 検証 SDK でのファイルごとの「受理できる」 */
async function verdictsOfSdk(zipPath: string): Promise<Verdicts> {
  const keys = frozenKeyOptions();
  const result = await verifySubmission(readFileSync(zipPath), {
    mode: 'full',
    evaluationTime: keys.evaluationTime,
    trust: {
      ...officialTrustSnapshot(),
      checkpointKeys: keys.signedCheckpointKeyRegistry,
      examAuthorityKeys: keys.examAuthorityKeyRegistry,
    },
  });
  if (result.status !== 'readable') throw new Error(`unexpected unreadable submission: ${result.code}`);
  return Object.fromEntries(result.files.map((file) => [file.path!, file.decision === 'accepted']));
}

async function verdictsOf(entries: Entries): Promise<{ cli: Verdicts; sdk: Verdicts }> {
  const path = await writeZip(entries);
  return { cli: await verdictsOfCli(path), sdk: await verdictsOfSdk(path) };
}

beforeAll(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe('verifySubmission and the per-file verdict of verify-cli', () => {
  let cli: Verdicts;
  let sdk: Verdicts;

  beforeAll(async () => {
    ({ cli, sdk } = await verdictsOf(ENTRIES));
  }, 60_000);

  it.each([
    ['an honest proof', 'honest_proof.json', true],
    ['an honest typing-proof@2 proof with signed checkpoints', 'v2/main_proof.json', true],
    ['a proof whose source is missing', 'alone_proof.json', true],
    ['a proof whose content was edited', 'edited_proof.json', false],
    ['a forged proof', 'forged_proof.json', false],
    ['a proof whose bundled source was replaced', 'swapped_proof.json', false],
    ['a proof that cannot be paired', 'twice_proof_1.json', false],
    ['a proof of an unsupported version', 'future_proof.json', false],
    ['malformed JSON under a proof name', 'broken_proof.json', false],
    ['other JSON under a proof name', 'hollow_proof.json', false],
  ])('agree on %s', (_label, path, expected) => {
    expect({ cli: cli[path], sdk: sdk[path] }).toEqual({ cli: expected, sdk: expected });
  });

  it('judge the same set of files', () => {
    expect(Object.keys(sdk).sort()).toEqual(Object.keys(cli).sort());
  });
});

describe('verifySubmission and verify-cli on the comparison examples of #1180, #1182 and #1185', () => {
  /** `main.c` の 2 タブと `main_1.c` のタブ。2 つ目の `main.c` のソースは、別のタブの実名を飛ばして `main_2.c` になる (#1180) */
  const colliding: Entries = {
    'main_proof.json': valid('main.c', { language: 'c' }),
    'main_proof_1.json': valid('main.c', { language: 'c' }),
    'main_1_proof.json': valid('main_1.c', { language: 'c' }),
    'main.c': 'ok',
    'main_1.c': 'ok',
  };

  it.each<[string, Entries, Verdicts]>([
    [
      'tabs whose automatic number skips another tab name (#1180)',
      { ...colliding, 'main_2.c': 'ok' },
      { 'main_proof.json': true, 'main_proof_1.json': true, 'main_1_proof.json': true },
    ],
    [
      'a replaced source under the number that skipped another tab name (#1180)',
      { ...colliding, 'main_2.c': 'FAKE' },
      { 'main_proof.json': true, 'main_proof_1.json': false, 'main_1_proof.json': true },
    ],
    [
      'an older ZIP whose sources overwrote each other (#1180)',
      colliding,
      { 'main_proof.json': true, 'main_proof_1.json': false, 'main_1_proof.json': false },
    ],
    [
      'a replaced source of a tab whose name starts with a dot (#1182)',
      { ...HONEST_TAB, '.draft_proof.json': valid('.draft.c', { language: 'c' }), '.draft.c': 'FAKE' },
      { 'honest_proof.json': true, '.draft_proof.json': false },
    ],
    [
      'a submission zipped again on macOS (#1182)',
      { ...HONEST_TAB, '._honest_proof.json': APPLE_DOUBLE, '__MACOSX/._honest_proof.json': APPLE_DOUBLE },
      { 'honest_proof.json': true },
    ],
    [
      'a proof whose PoSW iteration count was changed (#1185)',
      { ...HONEST_TAB, 'posw_proof.json': withFirstPosw('posw', { iterations: 9_999 }), 'posw.js': 'ok' },
      { 'honest_proof.json': true, 'posw_proof.json': false },
    ],
    [
      'a proof whose recomputed PoSW does not match (#1185)',
      {
        ...HONEST_TAB,
        'posw_proof.json': withFirstPosw('posw', { intermediateHash: '0'.repeat(64) }),
        'posw.js': 'ok',
      },
      { 'honest_proof.json': true, 'posw_proof.json': false },
    ],
  ])(
    'agree on %s',
    async (_label, entries, expected) => {
      const { cli, sdk } = await verdictsOf(entries);

      expect({ cli, sdk }).toEqual({ cli: expected, sdk: expected });
    },
    30_000
  );
});

describe('verifySubmission and verify-cli on the screenshots of a submission', () => {
  const IMAGE = new Uint8Array([1, 2, 3, 4]);
  const OTHER = new Uint8Array([9, 9, 9, 9]);
  /** 撮影を 1 枚チェーンに焼いた proof と、撮影の無い proof の 2 タブ */
  let tabs: Entries;

  const manifest = (...entries: Array<[filename: string, imageHash: string]>): Entries => ({
    'screenshots/manifest.json': JSON.stringify(entries.map(([filename, imageHash]) => ({ filename, imageHash }))),
  });

  beforeAll(async () => {
    const shot = await buildMonitoringProof('shot', [
      { kind: 'start' },
      { kind: 'capture', image: IMAGE },
      { kind: 'type', ch: 'x' },
    ]);
    tabs = {
      'shot_proof.json': JSON.stringify(shot),
      'shot.js': 'x',
      'honest_proof.json': valid('honest'),
      'honest.js': 'ok',
    };
  }, 60_000);

  it.each<[string, (hashOf: (bytes: Uint8Array) => Promise<string>) => Promise<Entries>, boolean]>([
    [
      'the recorded image',
      async (hashOf) => ({ ...manifest(['a.webp', await hashOf(IMAGE)]), 'screenshots/a.webp': IMAGE }),
      true,
    ],
    [
      'an image whose bytes were replaced',
      async (hashOf) => ({ ...manifest(['a.webp', await hashOf(IMAGE)]), 'screenshots/a.webp': OTHER }),
      false,
    ],
    [
      'an image replaced together with its manifest entry',
      async (hashOf) => ({ ...manifest(['a.webp', await hashOf(OTHER)]), 'screenshots/a.webp': OTHER }),
      false,
    ],
    [
      'an image no proof recorded next to the recorded one (#1181)',
      async (hashOf) => ({
        ...manifest(['a.webp', await hashOf(IMAGE)], ['b.webp', await hashOf(OTHER)]),
        'screenshots/a.webp': IMAGE,
        'screenshots/b.webp': OTHER,
      }),
      false,
    ],
    ['a missing image', async (hashOf) => manifest(['a.webp', await hashOf(IMAGE)]), true],
    ['a capture that is only in the chain', async () => ({}), true],
  ])(
    'agree on every file of a submission with %s',
    async (_label, screenshots, expected) => {
      const { cli, sdk } = await verdictsOf({ ...tabs, ...(await screenshots(sha256HexOfBytes)) });

      expect({ cli, sdk }).toEqual({
        cli: { 'honest_proof.json': expected, 'shot_proof.json': expected },
        sdk: { 'honest_proof.json': expected, 'shot_proof.json': expected },
      });
    },
    30_000
  );
});
