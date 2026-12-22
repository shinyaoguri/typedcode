// @vitest-environment happy-dom
/**
 * 同じ提出物を渡すと、検証 SDK (`verifySubmission`)・verify-cli・検証 Web が同じ結果を出す (#1265 受け入れ条件 1・2。#1264・#1254・#1260)。
 *
 * 結果を「ファイル一覧・ファイルごとの結論・項目ごとの結果と未確認の理由・受理結果」の 4 つに写して比べる (写し方と、3 者をどこから
 * 呼ぶかは `submissionParties.ts`、例は `submissionExamples.ts`)。写しが食い違いを見逃さないことは、1 者の出力だけを書き換えて確かめる。
 *
 * このファイルの検証は、外への通信を止めたまま動かす (`offline.ts`)。1 度でも呼べば、そのテストが落ちる。
 * 大きさの上限と中断は `submissionLimitsAndAbort.test.ts`、proof 1 件の細かい項目は `services/__tests__/specWebCliParity.test.ts`。
 */

import { request } from 'node:https';
import JSZip from 'jszip';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadableFileResult, ReadableSubmissionResult, SubmissionResult } from '@typedcode/verifier';
import { blockNetwork, type BlockedNetwork } from './offline.js';
import {
  CONDITIONS,
  EXAMPLES,
  HONEST_TAB,
  MIXED,
  SCREENSHOT_EXAMPLES,
  SHAPELESS_PROOF,
  frozenEntries,
  frozenExamPackage,
  frozenProof,
  screenshotTabs,
  validProof,
  validProofWithout,
  zipOf,
  type Entries,
  type Verdicts,
} from './submissionExamples.js';
import {
  cliView,
  runCli,
  runSdk,
  runWeb,
  sdkView,
  webView,
  type CliRun,
  type Conditions,
  type Submission,
  type View,
  type WebRun,
} from './submissionParties.js';
import { closeSubmissions } from './submissionWorkerStack.js';

const TIMEOUT = 60_000;

const zipSubmission = async (entries: Entries): Promise<Submission> => ({
  name: 'export.zip',
  bytes: await zipOf(entries),
});

interface Runs {
  sdk: SubmissionResult;
  cli: CliRun;
  web: WebRun;
}

async function run(submission: Submission, conditions: Conditions = CONDITIONS): Promise<Runs> {
  return {
    sdk: await runSdk(submission, conditions),
    cli: await runCli(submission, conditions),
    web: await runWeb(submission, conditions),
  };
}

const viewsOf = ({ sdk, cli, web }: Runs) => ({ sdk: sdkView(sdk), cli: cliView(cli), web: webView(web) });

/** 3 者の写しが同じことを確かめ、その 1 つを返す */
function expectSameView(runs: Runs): View {
  const { sdk, cli, web } = viewsOf(runs);
  expect.soft(cli, 'verify-cli and the SDK').toEqual(sdk);
  expect.soft(web, 'the verify web app and the SDK').toEqual(sdk);
  return sdk;
}

const verdictsOf = (view: View): Verdicts =>
  Object.fromEntries(Object.entries(view.conclusions).map(([path, conclusion]) => [path, conclusion === 'accepted']));

let network: BlockedNetwork;

beforeAll(() => {
  network = blockNetwork();
});

afterAll(() => {
  network.restore();
});

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  closeSubmissions();
  vi.restoreAllMocks();
  expect(network.takeAttempts()).toEqual([]);
});

describe('the blocked network', () => {
  it('throws on fetch and on a request through node:https, and records both', () => {
    expect(() => fetch('https://example.com/')).toThrow('network access is not allowed');
    expect(() => request('https://example.com/')).toThrow('network access is not allowed');
    expect(network.takeAttempts()).toEqual(['fetch', 'https.request']);
  });
});

describe('the SDK, verify-cli and the verify web app on the same submission', () => {
  it.each(EXAMPLES)(
    'agree on the files, conclusions, checks and acceptance of %s',
    async (_label, entries, expected) => {
      const view = expectSameView(await run(await zipSubmission(entries)));

      expect(verdictsOf(view)).toEqual(expected);
      expect(view.accepted).toBe(Object.values(expected).every(Boolean));
    },
    TIMEOUT
  );

  it.each(['full', 'fast'] as const)(
    'agree on the frozen proofs of every registered spec in %s mode, and accept them',
    async (mode) => {
      const view = expectSameView(await run(await zipSubmission(frozenEntries()), { ...CONDITIONS, mode }));

      expect(view.accepted).toBe(true);
      expect(new Set(Object.values(view.items).map(({ posw }) => posw))).toEqual(
        new Set([mode === 'full' ? 'pass' : 'not-checked: skipped', 'not-applicable'])
      );
    },
    TIMEOUT
  );

  it.each(['casual-anchored', 'typing-proof-1/session', 'typing-proof-2/session'] as const)(
    'agree on the JSON of the frozen %s proof alone, without claiming that sources and images were checked',
    async (name) => {
      const bytes = new TextEncoder().encode(frozenProof(name));

      const view = expectSameView(await run({ name: 'proof.json', bytes }));

      expect(view.accepted).toBe(true);
      expect(Object.values(view.items)).toMatchObject([{ source: 'not-checked', images: 'not-checked' }]);
    },
    TIMEOUT
  );

  it.each([
    ['the package of the exam', 'exam-v2', 'exam-v2', 'pass'],
    ['the package of the exam', 'typing-proof-1/exam', 'typing-proof-1/exam', 'pass'],
    ['the package of another exam', 'exam-v2', 'typing-proof-1/exam', 'fail'],
    ['the package of another exam', 'typing-proof-1/exam', 'exam-v2', 'fail'],
  ] as const)(
    'agree on the binding to %s for the frozen %s proof (package: %s)',
    async (_label, proof, examPackage, binding) => {
      const submission = await zipSubmission({ 'exam_proof.json': frozenProof(proof) });

      const view = expectSameView(
        await run(submission, { ...CONDITIONS, examPackage: frozenExamPackage(examPackage) })
      );

      expect(view.items['exam_proof.json']).toMatchObject({ problemBinding: binding });
      expect(view.accepted).toBe(binding === 'pass');
    },
    TIMEOUT
  );

  it(
    'agree that signatures by keys outside the official registry are not proven',
    async () => {
      const submission = await zipSubmission({ 'session_proof.json': frozenProof('typing-proof-1/session') });

      const view = expectSameView(await run(submission, { ...CONDITIONS, keys: undefined }));

      expect(view.items['session_proof.json']).toMatchObject({ signedCheckpoints: 'fail', sessionAnchor: 'fail' });
    },
    TIMEOUT
  );

  it.each<[label: string, proof: string, spec: string]>([
    ['version and content', SHAPELESS_PROOF, 'malformed: version-missing'],
    ['version', validProofWithout('shapeless', 'version'), 'malformed: version-missing'],
    ['typingProofHash', validProofWithout('shapeless', 'typingProofHash'), 'malformed: structure-invalid'],
    ['typingProofData', validProofWithout('shapeless', 'typingProofData'), 'malformed: structure-invalid'],
    ['content', validProofWithout('shapeless', 'content'), 'malformed: structure-invalid'],
  ])(
    'agree on the reason why a proof without %s was not checked (#1312)',
    async (_label, proof, spec) => {
      const view = expectSameView(await run(await zipSubmission({ ...HONEST_TAB, 'shapeless_proof.json': proof })));

      expect(view.conclusions).toEqual({ 'honest_proof.json': 'accepted', 'shapeless_proof.json': 'unsupported' });
      expect(view.items['shapeless_proof.json']).toMatchObject({ spec, metadata: 'not-checked', chain: 'not-checked' });
      expect(view.accepted).toBe(false);
    },
    TIMEOUT
  );

  // verify-cli だけは、`events` を回せない証明が 1 件でもあると入力ごと読めない扱いにする (意図した差。`verifyInput.ts`・#1260)
  it(
    'agree on a proof without events, except that verify-cli rejects the whole submission as unreadable',
    async () => {
      const { sdk, cli, web } = viewsOf(
        await run(
          await zipSubmission({ ...HONEST_TAB, 'shapeless_proof.json': validProofWithout('shapeless', 'events') })
        )
      );

      expect(web).toEqual(sdk);
      expect(web.conclusions).toEqual({ 'honest_proof.json': 'accepted', 'shapeless_proof.json': 'unsupported' });
      expect(web.items['shapeless_proof.json']).toMatchObject({ spec: 'malformed: structure-invalid' });
      expect([sdk, cli, web].map(({ accepted }) => accepted)).toEqual([false, false, false]);
    },
    TIMEOUT
  );
});

describe('the SDK, verify-cli and the verify web app on the screenshots of a submission', () => {
  let tabs: Entries;

  beforeAll(async () => {
    tabs = await screenshotTabs();
  }, TIMEOUT);

  it.each(SCREENSHOT_EXAMPLES)(
    'agree on every file of a submission with %s',
    async (_label, images, accepted) => {
      const view = expectSameView(await run(await zipSubmission({ ...tabs, ...(await images()) })));

      expect(verdictsOf(view)).toEqual({ 'honest_proof.json': accepted, 'shot_proof.json': accepted });
    },
    TIMEOUT
  );
});

describe('the acceptance requirements of a submission', () => {
  // 検証 Web には要件を渡す口が無いので、SDK と verify-cli だけを比べる
  it(
    'reject the same files with the same violations in the SDK and verify-cli',
    async () => {
      const submission = await zipSubmission(frozenEntries());
      const policy = { requireRootAnchor: true, requireSignedCheckpoints: true };

      const sdk = await runSdk(submission, { ...CONDITIONS, mode: 'fast', policy });
      const cli = await runCli(submission, { ...CONDITIONS, mode: 'fast', policy });

      expect(cliView(cli)).toEqual(sdkView(sdk));
      const violations = {
        sdk: readable(sdk).files.map((file) => (file as ReadableFileResult).proof.acceptance.violations.map(codeOf)),
        cli: cli.outputs.map((output) => output.policy?.violations.map(codeOf)),
      };
      expect(violations.cli).toEqual(violations.sdk);
      expect(new Set(violations.sdk.flat()).size).toBe(2);
    },
    TIMEOUT
  );
});

const codeOf = ({ code }: { code: string }): string => code;

function readable(result: SubmissionResult): ReadableSubmissionResult {
  if (result.status !== 'readable') throw new Error(`unreadable submission: ${result.code}`);
  return result;
}

describe('the comparison', () => {
  let runs: Runs;

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    runs = await run(await zipSubmission(MIXED[1]));
  }, TIMEOUT);

  const HONEST = 'honest_proof.json';
  const FUTURE = 'future_proof.json';
  const sdkFile = ({ sdk }: Runs, path: string) =>
    readable(sdk).files.find((file) => file.path === path) as ReadableFileResult;
  const cliEntry = ({ cli }: Runs, path: string) => cli.records.results.find(({ filename }) => filename === path)!;
  const cliOutput = ({ cli }: Runs, path: string) =>
    cli.outputs[
      cli.records.results
        .filter(({ failedCheck }) => failedCheck !== 'unreadable')
        .indexOf(cliEntry({ cli } as Runs, path))
    ]!;
  const webTab = ({ web }: Runs, path: string) => web.rows.find((row) => row.path === path)!.tab;
  const otherCode = { status: 'unsupported', declared: { version: '9.9.9' }, code: 'kind-not-registered' } as const;

  type Party = keyof Runs;
  it.each<[item: string, party: Party, alter: (runs: Runs) => unknown]>([
    ['files', 'sdk', (r) => readable(r.sdk).files.pop()],
    ['files', 'cli', (r) => r.cli.records.results.pop()],
    ['files', 'web', (r) => r.web.rows.pop()],
    ['conclusions', 'sdk', (r) => Object.assign(sdkFile(r, HONEST), { decision: 'rejected' })],
    ['conclusions', 'cli', (r) => Object.assign(cliEntry(r, HONEST), { valid: false })],
    ['conclusions', 'web', (r) => Object.assign(webTab(r, HONEST), { status: 'error' })],
    ['items', 'sdk', (r) => Object.assign(sdkFile(r, HONEST).proof.checks.chain, { status: 'fail' })],
    ['items', 'cli', (r) => Object.assign(cliOutput(r, HONEST), { chainValid: false })],
    ['items', 'web', (r) => Object.assign(webTab(r, HONEST).verificationResult!, { chainValid: false })],
    ['the reason in items', 'sdk', (r) => Object.assign(sdkFile(r, FUTURE).proof, { support: otherCode })],
    ['the reason in items', 'cli', (r) => Object.assign(cliOutput(r, FUTURE), { support: otherCode })],
    ['the reason in items', 'web', (r) => Object.assign(webTab(r, FUTURE).verificationResult!, { support: otherCode })],
    ['accepted', 'sdk', (r) => Object.assign(readable(r.sdk), { decision: 'accepted' })],
    ['accepted', 'cli', (r) => r.cli.records.summary.map((entry) => Object.assign(entry, { valid: true }))],
    ['accepted', 'web', (r) => Object.assign(r.web.summary, { passed: r.web.summary.total })],
  ])('goes red when only the %s of the %s output differ', (item, party, alter) => {
    const altered = structuredClone(runs);
    alter(altered);

    const before = viewsOf(runs);
    const after = viewsOf(altered);

    expect(before[party]).toEqual(before[party === 'sdk' ? 'cli' : 'sdk']);
    expect(after[party]).not.toEqual(before[party]);
    const key = item.split(' ').pop() as keyof View;
    expect(after[party][key]).not.toEqual(before[party][key]);
  });
});

describe('opening a ZIP in the verify web app (#1264)', () => {
  it(
    'loads the ZIP once through listing its files and verifying all of its proofs',
    async () => {
      const submission = await zipSubmission({
        ...HONEST_TAB,
        'second_proof.json': validProof('second'),
        'second.js': 'ok',
        'README.md': '#',
      });
      const load = vi.spyOn(JSZip, 'loadAsync');

      const web = await runWeb(submission, CONDITIONS);

      expect({ loads: load.mock.calls.length, verdicts: verdictsOf(webView(web)) }).toEqual({
        loads: 1,
        verdicts: { 'honest_proof.json': true, 'second_proof.json': true },
      });
    },
    TIMEOUT
  );
});
