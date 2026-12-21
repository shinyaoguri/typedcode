/**
 * 入力 1 つの読み込み・検証・表示 (`verifyInput.ts`) の契約 (#1260)。
 *
 * CLI は読み込みと照合を verifier の 1 本 (`readSubmission` → `verifySubmissionWithDetail`) に任せる。ここでは、それで
 * 変わること (ZIP を読むのが 1 回・展開の上限が合計で 1 回分) と、切り替え前の CLI から保つ振る舞い (#1260 のコメントの
 * 差分: 壊れた `.zip` の文言・`events` を回せない proof・検証中の例外・1 件ずつの表示) を固定する。
 *
 * 終了コードは `cli.ts` が `records.summary` の全件 valid (と書き出しの失敗 0) で決める (exitCode.test.ts)。ここで見る
 * `summary` の valid: false は、そのまま exit 1 になる。`cli.ts` は import しただけで process を操作するので、ここを呼ぶ。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analyzer } from '@typedcode/shared';
import { createDirNamer } from '../extractSources.js';
import { createInputRecords, verifyInput, type InputOptions, type InputRecords } from '../verifyInput.js';
import { fixture } from './helpers/runCli.js';

/** 実 PoSW 付きの有効 proof (`content: ok`・`language: javascript`)。`filename` はチェーンの外の自己申告 */
const VALID = JSON.parse(readFileSync(fixture('proofs', 'valid.json'), 'utf-8')) as Record<string, unknown>;
const valid = (filename: string, overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ ...VALID, filename, ...overrides });

type Entries = Record<string, string | Uint8Array>;

function tempPath(name: string): string {
  return join(mkdtempSync(join(tmpdir(), 'tc-verify-cli-input-')), name);
}

async function zipBytes(entries: Entries): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

function writeInput(name: string, bytes: Uint8Array | string): string {
  const path = tempPath(name);
  writeFileSync(path, bytes);
  return path;
}

async function writeZip(entries: Entries): Promise<string> {
  return writeInput('export.zip', await zipBytes(entries));
}

/** 展開後のバイト数の合計 */
function totalBytes(entries: Entries): number {
  return Object.values(entries).reduce((sum, content) => sum + new TextEncoder().encode(content as string).length, 0);
}

/**
 * `name` のエントリの申告サイズ (ローカルヘッダと中央ディレクトリの `uncompressedSize`) を `declared` に書き換える。
 * 申告値の検査を通り、展開して初めて大きさの分かる ZIP になる (#234。verifier のテストの同名の関数と同じ)
 */
function forgeDeclaredSize(zip: Uint8Array, name: string, declared: number): Uint8Array {
  const bytes = zip.slice();
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  if (view.getUint32(end, true) !== 0x06054b50) throw new Error('end of central directory not found');
  let record = view.getUint32(end + 16, true);
  while (view.getUint32(record, true) === 0x02014b50) {
    const nameLength = view.getUint16(record + 28, true);
    if (new TextDecoder().decode(bytes.subarray(record + 46, record + 46 + nameLength)) === name) {
      view.setUint32(record + 24, declared, true);
      view.setUint32(view.getUint32(record + 42, true) + 22, declared, true);
      return bytes;
    }
    record += 46 + nameLength + view.getUint16(record + 30, true) + view.getUint16(record + 32, true);
  }
  throw new Error(`entry not found: ${name}`);
}

const OPTIONS: InputOptions = {
  multiInput: false,
  verify: { mode: 'fast' },
  dirNamer: createDirNamer(),
  analysisBundle: false,
  aggregateBundle: false,
};

async function run(input: string, options: Partial<InputOptions> = {}): Promise<InputRecords> {
  const records = createInputRecords();
  await verifyInput(input, { ...OPTIONS, ...options }, records);
  return records;
}

/** `summary` の filename → valid */
function verdicts(records: InputRecords): Record<string, boolean> {
  return Object.fromEntries(records.summary.map((entry) => [entry.filename, entry.valid]));
}

let logged: string[];
let errors: string[];
beforeEach(() => {
  logged = [];
  errors = [];
  vi.spyOn(console, 'log').mockImplementation((message?: unknown) => void logged.push(String(message)));
  vi.spyOn(console, 'error').mockImplementation((message?: unknown) => void errors.push(String(message)));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('one load and one budget per input', () => {
  const PAD = 64 * 1024;
  /** proof・同梱ソース・画像の一覧・画像を 1 つずつ持つ提出物。展開の予算は proof・ソース・画像のどれもが使う */
  const entries: Entries = {
    'a_proof.json': valid('a'),
    'a.js': 'ok',
    'b_proof.json': valid('b'),
    'b.js': 'x'.repeat(PAD),
    'screenshots/manifest.json': JSON.stringify([{ filename: 'a.webp', imageHash: 'a'.repeat(64) }]),
    'screenshots/a.webp': 'y'.repeat(PAD),
  };

  it('loads a ZIP input only once', async () => {
    const input = await writeZip(entries);
    const load = vi.spyOn(JSZip, 'loadAsync');

    await run(input);

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('fails a ZIP whose proofs, sources and images fit the byte limit one by one but not together, naming the limit', async () => {
    // 画像だけ 1 バイトと申告するので、申告値の検査は通る。proof・ソース・画像を別々の予算で読めば、それぞれ単独で収まって通る
    const input = writeInput('export.zip', forgeDeclaredSize(await zipBytes(entries), 'screenshots/a.webp', 1));

    const records = await run(input, { limits: { maxTotalBytes: totalBytes(entries) - 1 } });

    expect(records.summary).toEqual([
      { filename: input, valid: false, reason: expect.stringMatching(/^ZIP extraction exceeds budget /) },
    ]);
  });
});

describe('what verify-cli keeps from before it read submissions through the verifier', () => {
  it('fails a .zip input that is not a ZIP with the message of the ZIP reader', async () => {
    const input = writeInput('export.zip', 'not a zip');

    const records = await run(input);

    expect(records.summary).toEqual([
      { filename: input, valid: false, reason: expect.stringContaining('is this a zip file ?') },
    ]);
  });

  it.each([
    ['a ZIP of a valid proof', async () => zipBytes({ 'a_proof.json': valid('a') })],
    ['a broken ZIP', async () => 'PK\u0003\u0004 not a zip'],
  ])('fails a .json input that is %s with the message of the JSON parser', async (_label, bytes) => {
    const input = writeInput('valid.json', await bytes());

    const records = await run(input);

    expect(records.summary).toEqual([
      { filename: input, valid: false, reason: expect.stringContaining('is not valid JSON') },
    ]);
  });

  it('fails a .zip input that is a proof JSON with the message of the ZIP reader', async () => {
    const input = writeInput('export.zip', valid('a'));

    const records = await run(input);

    expect(records.summary).toEqual([
      { filename: input, valid: false, reason: expect.stringContaining('is this a zip file ?') },
    ]);
  });

  it('fails a .zip input whose ZIP data starts after other bytes, which the verifier does not read as a ZIP', async () => {
    const input = writeInput(
      'export.zip',
      Buffer.concat([Buffer.from('junk'), await zipBytes({ 'a_proof.json': valid('a'), 'a.js': 'ok' })])
    );

    const records = await run(input);

    expect(records.summary).toEqual([
      { filename: input, valid: false, reason: 'Unsupported ZIP: the file does not start with a ZIP entry' },
    ]);
  });

  it('fails the whole ZIP when one of its proofs has events that cannot be read as a list', async () => {
    const input = await writeZip({
      'a_proof.json': valid('a'),
      'b_proof.json': valid('b', { proof: { ...(VALID.proof as object), events: 1 } }),
    });

    const records = await run(input);

    expect(records.summary).toEqual([{ filename: input, valid: false, reason: 'events is not iterable' }]);
  });

  it('counts a proof whose verification throws as a failure and still verifies the proofs after it', async () => {
    const input = await writeZip({
      'a_proof.json': valid('a'),
      'b_proof.json': valid('b'),
      'c_proof.json': valid('c'),
    });
    // b の検証を始めたところ (見出しの表示) で投げる。verifier の中で proof 1 件の検証が投げたときと同じ経路を通る
    const log = console.log as unknown as ReturnType<typeof vi.fn>;
    log.mockImplementation((message?: unknown) => {
      if (String(message).includes('=== b_proof.json ===')) throw new Error('the verification of b broke');
      logged.push(String(message));
    });

    const records = await run(input);

    expect(records.summary).toEqual([
      { filename: 'a_proof.json', valid: true },
      { filename: 'b_proof.json', valid: false, reason: 'the verification of b broke' },
      { filename: 'c_proof.json', valid: true },
    ]);
    expect(errors.join('\n')).toContain('b_proof.json: the verification of b broke');
  });

  it('counts a proof whose CLI verdict throws as a failure and still verifies the proofs after it', async () => {
    const input = await writeZip({ 'a_proof.json': valid('a'), 'b_proof.json': valid('b') });
    let runs = 0;
    // 分析層の失敗は shared が飲むが、版を読めない分析器は CLI の判定 (interpretVerifiedProof) の中で投げる
    const analyzer = {
      id: 'breaks-once',
      get version(): string {
        runs++;
        if (runs === 1) throw new Error('the verdict of a broke');
        return '1';
      },
      analyze: () => [],
    } as unknown as Analyzer;

    const records = await run(input, { verify: { ...OPTIONS.verify, analyzers: [analyzer] } });

    expect(verdicts(records)).toEqual({ 'a_proof.json': false, 'b_proof.json': true });
  });

  it('prints the header and the result of each proof before it verifies the next one', async () => {
    const input = await writeZip({ 'a_proof.json': valid('a'), 'b_proof.json': valid('b') });

    await run(input);

    const shown = logged.flatMap((line) =>
      line.includes('=== TypedCode Proof Verification ===')
        ? ['result']
        : /=== (\w+_proof\.json) ===/.test(line)
          ? [line.match(/=== (\w+_proof\.json) ===/)![1]!]
          : []
    );
    expect(shown).toEqual(['a_proof.json', 'result', 'b_proof.json', 'result']);
  });
});
