/**
 * 提出物の検証 SDK (`@typedcode/verifier` の `verifySubmission`) と、CLI のいまの経路が、同じ ZIP のファイルごとに同じ結論を
 * 出す (#1254 受け入れ条件 5)。
 *
 * CLI の経路は `cli.ts` と同じ組み立て: ZIP を読み (`zip.ts`)、shared の `matchSubmissionSources` で対にし、画像を
 * `checkScreenshotArtifacts` で照合して集計を `verifyProof` に渡し、その `valid` に `submissionSeverity` を合流させ、読めなかった
 * 証明を失敗に数える。`cli.ts` は import しただけで process を操作するので、最後の合流だけをここに写す。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  checkScreenshotArtifacts,
  collectChainImageHashes,
  matchSubmissionSources,
  sha256HexOfBytes,
  submissionSeverity,
  summarizeScreenshotChecks,
} from '@typedcode/shared';
import { officialTrustSnapshot, verifySubmission } from '@typedcode/verifier';
import { verifyProof } from '../verify.js';
import { extractAllProofs, extractScreenshotArtifacts, extractSubmissionSources } from '../zip.js';
import { frozenKeyOptions, loadFrozenProof } from './helpers/frozenV1.js';
import { buildMonitoringProof } from './helpers/monitoringProof.js';
import { fixture } from './helpers/runCli.js';

/** 実 PoSW 付きの有効 proof (`content: ok`・`language: javascript`)。`filename` はチェーンの外の自己申告 */
const VALID = JSON.parse(readFileSync(fixture('proofs', 'valid.json'), 'utf-8')) as Record<string, unknown>;
const TAMPERED = readFileSync(fixture('proofs', 'tampered.json'), 'utf-8');
const SESSION = loadFrozenProof('session');

const valid = (filename: string, overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ ...VALID, filename, ...overrides });

type Entries = Record<string, string | Uint8Array>;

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
  // typing-proof@1 (token と署名 cp 付き)
  'v1/main_proof.json': JSON.stringify(SESSION),
  'v1/main.js': (SESSION as unknown as { content: string }).content,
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

/** CLI のいまの経路でのファイルごとの `valid` */
async function verdictsOfCli(zipPath: string): Promise<Verdicts> {
  const { proofs, failures } = await extractAllProofs(zipPath);
  const report = matchSubmissionSources({
    proofs: proofs.map(({ filename: path, proof }) => {
      const claim = proof as unknown as { filename?: unknown; language?: unknown; content?: unknown };
      return { path, filename: claim.filename, language: claim.language, content: claim.content };
    }),
    unreadableProofPaths: failures.map((failure) => failure.filename),
    sources: await extractSubmissionSources(zipPath),
  });
  const chainImageHashes = collectChainImageHashes(proofs.map(({ proof }) => proof.proof.events));
  const artifacts = await extractScreenshotArtifacts(zipPath);
  const checks = await checkScreenshotArtifacts({
    entries: artifacts?.entries ?? [],
    getImageBytes: async (filename) => artifacts?.images.get(filename) ?? null,
    chainImageHashes,
  });
  const screenshotSummary = summarizeScreenshotChecks(checks, chainImageHashes);
  const verdicts: Verdicts = Object.fromEntries(failures.map((failure) => [failure.filename, false]));
  for (const [index, { filename, proof }] of proofs.entries()) {
    const result = await verifyProof(proof, { mode: 'full', ...frozenKeyOptions(), screenshotSummary });
    verdicts[filename] = result.valid && submissionSeverity(report, report.pairs[index]!) !== 'failure';
  }
  return verdicts;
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
    ['an honest typing-proof@1 proof with signed checkpoints', 'v1/main_proof.json', true],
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

describe('verifySubmission and verify-cli on the screenshots of a submission', () => {
  const IMAGE = new Uint8Array([1, 2, 3, 4]);
  const OTHER = new Uint8Array([9, 9, 9, 9]);
  /** 撮影を 1 枚チェーンに焼いた proof と、撮影の無い proof の 2 タブ */
  let tabs: Entries;

  const manifest = (imageHash: string): Entries => ({
    'screenshots/manifest.json': JSON.stringify([{ filename: 'a.webp', imageHash }]),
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
    ['the recorded image', async (hashOf) => ({ ...manifest(await hashOf(IMAGE)), 'screenshots/a.webp': IMAGE }), true],
    [
      'an image whose bytes were replaced',
      async (hashOf) => ({ ...manifest(await hashOf(IMAGE)), 'screenshots/a.webp': OTHER }),
      false,
    ],
    [
      'an image replaced together with its manifest entry',
      async (hashOf) => ({ ...manifest(await hashOf(OTHER)), 'screenshots/a.webp': OTHER }),
      false,
    ],
    ['a missing image', async (hashOf) => manifest(await hashOf(IMAGE)), true],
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
