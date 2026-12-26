// @vitest-environment happy-dom
/**
 * 大きさの上限を超えた提出物と、検証の途中の中断が、検証 SDK・verify-cli・検証 Web で決まった結果になる (#1265 受け入れ条件 4)。
 *
 * | | SDK | verify-cli | 検証 Web |
 * |---|---|---|---|
 * | 上限の超過 | `unreadable` とコード | 読めない入力 (`failedCheck: 'unreadable'`)・終了コード 1 | エラーの表示だけで、proof の行を出さない |
 * | 検証の途中の中断 | 中断の理由で reject | シグナルで終わり、結果のファイルを書かない | その proof だけ `cancelled` (合格にも失敗にも数えない) |
 *
 * 大きなファイルは作らない。既定の上限は、空のエントリの数と申告サイズの書き換えだけで超えさせ、ほかは上限を小さくする。
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ZIP_ENTRIES, MAX_ZIP_TOTAL_UNCOMPRESSED } from '@typedcode/shared';
import { officialTrustSnapshot, verifySubmission, type SubmissionReadLimits } from '@typedcode/verifier';
import { forgeDeclaredSize } from '../../../../verifier/src/__tests__/forgeDeclaredSize.js';
import { t } from '../../i18n/index.js';
import { summarizeVerification } from '../../services/verificationSummary.js';
import { CONDITIONS, HONEST_TAB, frozenProof, validProof, zipOf, type Entries } from './submissionExamples.js';
import { cliView, runCli, runSdk, runWeb, sdkView, webView, type Submission } from './submissionParties.js';
import { closeSubmissions, openSubmission } from './submissionWorkerStack.js';

const TIMEOUT = 60_000;
// happy-dom 環境では import.meta.url が file: にならないので、パッケージルート (= cwd) から引く
const CLI_ROOT = resolve(process.cwd(), '../verify-cli');
const TSX = pathToFileURL(createRequire(join(process.cwd(), 'package.json')).resolve('tsx')).href;

interface CliExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  /** `--result-json` の中身。書かれていなければ undefined */
  results?: Array<{ valid: boolean; failedCheck?: string }>;
}

/** 本物の verify-cli を 1 プロセスで動かす。`onStdout` は、出力が増えるたびに全文とシグナルを送る関数を受ける */
async function spawnCli(
  zip: Uint8Array,
  onStdout: (stdout: string, kill: (signal: NodeJS.Signals) => void) => void = () => {}
): Promise<CliExit> {
  const dir = mkdtempSync(join(tmpdir(), 'tc-limits-'));
  const input = join(dir, 'export.zip');
  const resultJson = join(dir, 'result.json');
  writeFileSync(input, zip);
  const child = spawn(
    process.execPath,
    ['--import', TSX, join(CLI_ROOT, 'src/cli.ts'), input, '--mode', 'full', '--result-json', resultJson],
    { cwd: CLI_ROOT, stdio: ['ignore', 'pipe', 'ignore'], timeout: TIMEOUT }
  );
  let stdout = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf-8');
    onStdout(stdout, (signal) => child.kill(signal));
  });
  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((done, fail) => {
    child.on('error', fail);
    child.on('close', (...exit) => done(exit));
  });
  const results = existsSync(resultJson) ? JSON.parse(readFileSync(resultJson, 'utf-8')) : undefined;
  return { code, signal, stdout, results };
}

const bytesOf = (content: string | Uint8Array) =>
  typeof content === 'string' ? new TextEncoder().encode(content) : content;
const totalBytes = (entries: Entries) =>
  Object.values(entries).reduce((sum, content) => sum + bytesOf(content).length, 0);

/** 正直なタブと、空のエントリ。ファイルの数は合わせて `count` */
async function zipWithEntries(count: number): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(HONEST_TAB)) zip.file(name, content);
  for (let n = Object.keys(HONEST_TAB).length; n < count; n++) zip.file(`${n}.txt`, '');
  return zip.generateAsync({ type: 'uint8array' });
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  // verify-cli は読めない入力の理由を stderr に出す
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  closeSubmissions();
  vi.restoreAllMocks();
});

describe('a submission over a limit', () => {
  const zip = (bytes: Uint8Array): Submission => ({ name: 'export.zip', bytes });
  const LARGE = { ...HONEST_TAB, 'notes.txt': 'n'.repeat(1000) };

  it.each<
    [label: string, () => Promise<Submission>, limits: SubmissionReadLimits | undefined, code: string, reason: RegExp]
  >([
    [
      'more files than the default limit',
      async () => zip(await zipWithEntries(MAX_ZIP_ENTRIES + 1)),
      undefined,
      'max-entries-exceeded',
      /entries/,
    ],
    [
      'files declared larger than the default limit in total',
      async () => zip(forgeDeclaredSize(await zipOf(HONEST_TAB), 'honest.js', MAX_ZIP_TOTAL_UNCOMPRESSED)),
      undefined,
      'max-total-bytes-exceeded',
      /exceeds/,
    ],
    [
      'a source that expands beyond the limit although it is declared as 1 byte',
      async () => zip(forgeDeclaredSize(await zipOf({ ...HONEST_TAB, 'honest.js': 'n'.repeat(1000) }), 'honest.js', 1)),
      { maxTotalBytes: totalBytes(HONEST_TAB) + 500 },
      'max-total-bytes-exceeded',
      /exceeds/,
    ],
    [
      'a JSON larger than the limit',
      async () => ({ name: 'proof.json', bytes: bytesOf(validProof('honest')) }),
      { maxTotalBytes: 100 },
      'max-total-bytes-exceeded',
      /exceeds/,
    ],
  ])(
    'is unreadable for all three because of %s, and no proof in it is judged',
    async (_label, build, limits, code, reason) => {
      const submission = await build();
      const conditions = { ...CONDITIONS, limits };

      const sdk = await runSdk(submission, conditions);
      const cli = await runCli(submission, conditions);
      const web = await runWeb(submission, conditions);

      expect(sdk).toMatchObject({ status: 'unreadable', decision: 'not-accepted', code });
      expect(cli.outputs).toEqual([]);
      expect(cli.records.results).toMatchObject([{ filename: cli.input, valid: false, failedCheck: 'unreadable' }]);
      const [failure] = cli.records.summary;
      expect(failure).toMatchObject({ valid: false, reason: expect.stringMatching(reason) });
      const message = failure!.reason!;
      expect({ rows: web.rows, errors: web.errors }).toEqual({
        rows: [],
        errors: [t(submission.name === 'export.zip' ? 'errors.zipLoadFailed' : 'errors.fileLoadFailed', { message })],
      });
    },
    TIMEOUT
  );

  it(
    'is accepted by all three when it is exactly at both limits',
    async () => {
      const submission = zip(await zipOf(LARGE));
      const limits = { maxEntries: Object.keys(LARGE).length, maxTotalBytes: totalBytes(LARGE) };
      const conditions = { ...CONDITIONS, limits };

      const views = [
        sdkView(await runSdk(submission, conditions)),
        cliView(await runCli(submission, conditions)),
        webView(await runWeb(submission, conditions)),
      ];

      expect(views.map(({ files, accepted }) => ({ files, accepted }))).toEqual(
        Array(3).fill({ files: ['honest_proof.json'], accepted: true })
      );
    },
    TIMEOUT
  );

  it.each([
    ['more files', () => zipWithEntries(MAX_ZIP_ENTRIES + 1)],
    [
      'a larger declared total',
      async () => forgeDeclaredSize(await zipOf(HONEST_TAB), 'honest.js', MAX_ZIP_TOTAL_UNCOMPRESSED),
    ],
  ])(
    'makes the verify-cli process exit with 1 for %s than the default limit, and lists the input as unreadable',
    async (_label, build) => {
      const { code, results } = await spawnCli(await build());

      expect(code).toBe(1);
      expect(results).toMatchObject([{ valid: false, failedCheck: 'unreadable' }]);
    },
    TIMEOUT
  );
});

describe('stopping a verification halfway', () => {
  /** full の検証に時間のかかる proof (PoSW 29 件) */
  const SLOW = frozenProof('casual-anchored');

  it(
    'rejects verifySubmission with the reason of the abort and returns no result',
    async () => {
      const controller = new AbortController();
      const reason = new Error('stopped by the reviewer');
      const { keys, ...options } = CONDITIONS;

      const pending = verifySubmission(await zipOf({ 'slow_proof.json': SLOW, ...HONEST_TAB }), {
        ...options,
        trust: { ...officialTrustSnapshot(), checkpointKeys: keys!.checkpoint, examAuthorityKeys: keys!.examAuthority },
        signal: controller.signal,
        onProgress: () => controller.abort(reason),
      });

      await expect(pending).rejects.toBe(reason);
    },
    TIMEOUT
  );

  it(
    'ends the verify-cli process by the signal, neither with exit code 0 nor with a result file',
    async () => {
      const copies = Array.from({ length: 60 }, (_, n) => [`${n}/slow_proof.json`, SLOW]);
      let sent = false;

      const { code, signal, stdout, results } = await spawnCli(
        await zipOf(Object.fromEntries(copies)),
        (output, kill) => {
          // 1 件目の結果が出てから止める (残りは検証していない)
          if (sent || !output.includes('--- Submission ---')) return;
          sent = true;
          kill('SIGINT');
        }
      );

      expect({ code, signal, results }).toEqual({ code: null, signal: 'SIGINT', results: undefined });
      expect(stdout.split('--- Submission ---').length - 1).toBeLessThan(copies.length);
    },
    TIMEOUT
  );

  it(
    'marks only the cancelled proof of the verify web app as not verified, and still verifies the others',
    async () => {
      const zip = await zipOf({ 'slow_proof.json': SLOW, ...HONEST_TAB });
      let cancelled = false;
      const { keys, evaluationTime } = CONDITIONS;

      const web = await openSubmission(
        new File([zip as BlobPart], 'export.zip'),
        { evaluationTime, signedCheckpointKeyRegistry: keys!.checkpoint, examAuthorityRegistry: keys!.examAuthority },
        'full',
        (filename, cancel) => {
          if (cancelled || filename !== 'slow_proof.json') return;
          cancelled = true;
          cancel();
        }
      );

      const tabs = Object.fromEntries(web.proofTabs().map((tab) => [web.pathOf(tab.id), tab]));
      expect(tabs['slow_proof.json']).toMatchObject({ status: 'cancelled', verificationResult: null });
      expect(tabs['honest_proof.json']!.status).toMatch(/^(success|noted|warning)$/);
      expect(summarizeVerification(web.tabManager.getAllTabs())).toMatchObject({ passed: 1, failed: 0, cancelled: 1 });
    },
    TIMEOUT
  );
});
