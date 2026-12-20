/**
 * 提出物の検証 SDK (`@typedcode/verifier` の `verifySubmission`) と、CLI のいまの経路が、同じ ZIP のファイルごとに同じ結論を
 * 出す (#1254 受け入れ条件 5)。
 *
 * CLI の経路は `cli.ts` と同じ組み立て: ZIP を読み (`zip.ts`)、shared の `matchSubmissionSources` で対にし、`verifyProof` の
 * `valid` に `submissionSeverity` を合流させ、読めなかった証明を失敗に数える。`cli.ts` は import しただけで process を操作する
 * ので、最後の合流だけをここに写す (画像の改ざんの合流は、SDK の結論に入れないので比べない)。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { matchSubmissionSources, submissionSeverity } from '@typedcode/shared';
import { officialTrustSnapshot, verifySubmission } from '@typedcode/verifier';
import { verifyProof } from '../verify.js';
import { extractAllProofs, extractSubmissionSources } from '../zip.js';
import { frozenKeyOptions, loadFrozenProof } from './helpers/frozenV1.js';
import { fixture } from './helpers/runCli.js';

/** 実 PoSW 付きの有効 proof (`content: ok`・`language: javascript`)。`filename` はチェーンの外の自己申告 */
const VALID = JSON.parse(readFileSync(fixture('proofs', 'valid.json'), 'utf-8')) as Record<string, unknown>;
const TAMPERED = readFileSync(fixture('proofs', 'tampered.json'), 'utf-8');
const SESSION = loadFrozenProof('session');

const valid = (filename: string, overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ ...VALID, filename, ...overrides });

const ENTRIES: Record<string, string> = {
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
  const verdicts: Verdicts = Object.fromEntries(failures.map((failure) => [failure.filename, false]));
  for (const [index, { filename, proof }] of proofs.entries()) {
    const result = await verifyProof(proof, { mode: 'full', ...frozenKeyOptions() });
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

describe('verifySubmission and the per-file verdict of verify-cli', () => {
  let cli: Verdicts;
  let sdk: Verdicts;

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const zip = new JSZip();
    for (const [name, content] of Object.entries(ENTRIES)) zip.file(name, content);
    const path = join(mkdtempSync(join(tmpdir(), 'tc-verify-cli-parity-')), 'export.zip');
    writeFileSync(path, await zip.generateAsync({ type: 'uint8array' }));
    cli = await verdictsOfCli(path);
    sdk = await verdictsOfSdk(path);
  }, 60_000);

  afterAll(() => {
    vi.restoreAllMocks();
  });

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
