// @vitest-environment happy-dom
/**
 * 授業の教材の照合の web ↔ CLI パリティ (ADR-0715 / #1258 受け入れ条件 3): 同じ提出物と同じ原本 (`.tcclass`) に、検証 Web と
 * verify-cli (`--class-package`。実プロセス) が proof ごとに同じ照合の結果を出す。どちらも shared の `checkClassAttachments` を通る。
 *
 * コードの決め方の境界は shared の `classAttachments.test.ts` が持つ。ここは、提出物の読み込みから結果までの配線 (一覧の選び方・proof の
 * パス・proof の中身) が両方で同じことを、すべてのコードについて見る。照合が status を変えないことも、同じ提出物で見る。
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EXAM_BUNDLE_SCHEMA,
  encodeClassPackage,
  planClassAttachments,
  sourceSha256,
  type ClassAttachmentCheck,
  type ClassAttachmentTabInput,
} from '@typedcode/shared';
import { templatedClassProof } from '../../../../verify-cli/src/__tests__/helpers/classProof.js';
import { t } from '../../i18n/index.js';
import { classMaterialsView } from '../classMaterials.js';
import { closeSubmissions, openSubmission, type OpenedSubmission } from '../../ui/__tests__/submissionWorkerStack.js';

// happy-dom 環境では import.meta.url が file: にならないので、パッケージルート (= cwd) から引く
const CLI_ROOT = resolve(process.cwd(), '../verify-cli');
const TSX_CLI = createRequire(join(process.cwd(), 'package.json')).resolve('tsx/cli');
/** 実 PoSW 付きの有効 proof (`content: ok`)。雛形の記録は無い */
const VALID = readFileSync(join(CLI_ROOT, 'src/__tests__/fixtures/proofs/valid.json'), 'utf-8');

const INPUT = '10\n20\n30\n';
const bytes = (text: string) => new TextEncoder().encode(text);

/** 教材のある問題 `sum` と、教材の無い問題 `plain` の授業 */
const CLASS_PACKAGE = encodeClassPackage({
  classId: 'week-5',
  allowed: { languages: ['javascript'] },
  bundle: {
    schema: EXAM_BUNDLE_SCHEMA,
    problems: [
      { problemId: 'sum', statement: '# 合計' },
      { problemId: 'plain', statement: '# 教材なし' },
    ],
  },
  materials: [{ problemId: 'sum', path: 'input.txt', bytes: bytes(INPUT) }],
});

const MATERIAL = { path: 'input.txt', size: INPUT.length, sha256: sourceSha256(INPUT) };

function listOf(overrides: Partial<ClassAttachmentTabInput> = {}): string {
  return planClassAttachments([
    {
      proof: 'valid_proof.json',
      source: 'valid.js',
      classId: 'week-5',
      problemId: 'sum',
      materials: [MATERIAL],
      run: { files: [{ path: 'output/result.txt', bytes: bytes('sum=60\n') }], source: 'ok' },
      ...overrides,
    },
  ])!.json;
}

type Comparison = Omit<ClassAttachmentCheck, 'proofPath'>;

/** verify-cli の `--result-json` の `classMaterials` (proof の名前 → 照合の結果) */
function cliComparisons(name: string, submission: Uint8Array): Record<string, Comparison> {
  const dir = mkdtempSync(join(tmpdir(), 'tc-parity-class-'));
  const [input, original, out] = [join(dir, name), join(dir, 'week-5.tcclass'), join(dir, 'result.json')];
  writeFileSync(input, submission);
  writeFileSync(original, CLASS_PACKAGE);
  const args = [input, '--mode', 'fast', '--class-package', original, '--result-json', out];
  const { stderr } = spawnSync(process.execPath, [TSX_CLI, join(CLI_ROOT, 'src/cli.ts'), ...args], {
    cwd: CLI_ROOT,
    encoding: 'utf-8',
    timeout: 60_000,
  });
  let results: Array<{ filename: string; classMaterials: Comparison }>;
  try {
    results = JSON.parse(readFileSync(out, 'utf-8'));
  } catch {
    throw new Error(`verify-cli wrote no result: ${stderr}`);
  }
  return Object.fromEntries(results.map(({ filename, classMaterials }) => [filename, classMaterials]));
}

/** 「配布物を読み込む」で開くファイル選択に、`content` のファイルを渡す */
function choosePackage(content: string): void {
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    const transfer = new DataTransfer();
    transfer.items.add(new File([content], 'week-5.tcclass'));
    this.files = transfer.files;
    this.dispatchEvent(new Event('change'));
  });
}

async function open(name: string, submission: Uint8Array): Promise<OpenedSubmission> {
  return openSubmission(new File([submission as BlobPart], name), {}, 'fast');
}

/** 検証 Web のカードに出す照合の結果 (proof の名前 → 結果)。`name` は JSON 単体のときの proof の名前 */
function webComparisons(web: OpenedSubmission, name: string): Record<string, Comparison | undefined> {
  return Object.fromEntries(
    web.proofTabs().map((tab) => {
      const view = classMaterialsView(tab);
      if (view?.state !== 'compared') return [web.pathOf(tab.id) ?? name, undefined];
      const { proofPath: _path, ...check } = view.check;
      return [web.pathOf(tab.id) ?? name, check];
    })
  );
}

async function zipOf(entries: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
}

let templated: string;
let templatedPlain: string;
/** 1 つのフォルダに 1 件ずつ、照合のコードと一覧との関係が違う proof を入れた提出物 */
let submission: Uint8Array;

beforeAll(async () => {
  templated = await templatedClassProof('week-5', 'sum');
  templatedPlain = await templatedClassProof('week-5', 'plain');
  const altered = `${MATERIAL.sha256.slice(0, -1)}${MATERIAL.sha256.endsWith('0') ? '1' : '0'}`;
  const folders: Record<string, { proof: string; list?: string }> = {
    match: { proof: templated, list: listOf() },
    'other-source': {
      proof: VALID,
      list: listOf({ run: { files: [{ path: 'output/a', bytes: bytes('a') }], source: 'x' } }),
    },
    mismatch: { proof: templated, list: listOf({ materials: [{ ...MATERIAL, sha256: altered }] }) },
    'no-list': { proof: templated },
    'invalid-list': { proof: templated, list: '{' },
    'not-listed': { proof: templated, list: listOf({ proof: 'another_proof.json' }) },
    'problem-mismatch': { proof: templated, list: listOf({ problemId: 'other' }) },
    'not-applicable': { proof: templatedPlain },
    unidentified: { proof: VALID },
  };
  const entries = Object.entries(folders).flatMap(([folder, { proof, list }]) => [
    [`${folder}/valid_proof.json`, proof],
    [`${folder}/valid.js`, 'ok'],
    ...(list === undefined ? [] : [[`${folder}/attachments.json`, list]]),
  ]);
  submission = await zipOf(Object.fromEntries(entries));
}, 60_000);

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  closeSubmissions();
  vi.restoreAllMocks();
});

describe('the class material comparison of the verify web app and verify-cli (#1258)', () => {
  it('is the same for every proof of a submission, for every code and every state of the list', async () => {
    const web = await open('week-5.zip', submission);
    choosePackage(CLASS_PACKAGE);
    await web.files.loadClassPackageForTab(web.proofTabs()[0]!.id);

    const comparisons = webComparisons(web, 'week-5.zip');
    expect(comparisons).toEqual(cliComparisons('week-5.zip', submission));
    expect(
      Object.fromEntries(Object.entries(comparisons).map(([path, check]) => [path.split('/')[0], check?.code]))
    ).toEqual({
      match: 'match',
      'other-source': 'match',
      mismatch: 'mismatch',
      'no-list': 'unlisted',
      'invalid-list': 'unlisted',
      'not-listed': 'unlisted',
      'problem-mismatch': 'problem-mismatch',
      'not-applicable': 'not-applicable',
      unidentified: 'unidentified',
    });
    expect(comparisons['other-source/valid_proof.json']?.outputs?.source).toBe('other');
  }, 60_000);

  it('is the same for a proof JSON on its own, which has no list', async () => {
    const web = await open('valid_proof.json', bytes(templated));
    choosePackage(CLASS_PACKAGE);
    await web.files.loadClassPackageForTab(web.proofTabs()[0]!.id);

    const comparisons = webComparisons(web, 'valid_proof.json');
    // verify-cli は JSON 単体の結果に入力のパスを付けるので、結果の中身だけを比べる
    expect(Object.values(comparisons)).toEqual(Object.values(cliComparisons('valid_proof.json', bytes(templated))));
    expect(comparisons['valid_proof.json']).toMatchObject({ code: 'unlisted', listing: 'no-list' });
  }, 60_000);
});

describe('loading a class package in the verify web app (#1258)', () => {
  it('changes neither the status nor the verification result of any tab, and announces each compared tab', async () => {
    const web = await open('week-5.zip', submission);
    // 参照を共有したままだと、その場での書き換えを見逃すので複製する
    const verdicts = () =>
      web.proofTabs().map(({ id, status, verificationResult }) => structuredClone({ id, status, verificationResult }));
    const before = verdicts();
    choosePackage(CLASS_PACKAGE);

    await web.files.loadClassPackageForTab(before[0]!.id);

    expect(before.map(({ verificationResult }) => verificationResult?.chainValid)).not.toContain(undefined);
    expect(verdicts()).toEqual(before);
    expect(web.classMaterialsChanged).toEqual(before.map(({ id }) => id));
  });

  it.each([
    ['a file that is not a class package', '{"schema":"tcclass/2"}', 'errors.classInvalidPackage'],
    ['a file that is not JSON', 'not json', 'errors.classInvalidPackage'],
    ['a class package of a newer format', '{"schema":"tcclass/5"}', 'errors.classPackageNewerFormat'],
  ])('keeps the previous comparison and says why when it is given %s', async (_label, content, errorKey) => {
    const web = await open('week-5.zip', submission);
    const [first] = web.proofTabs();
    choosePackage(CLASS_PACKAGE);
    await web.files.loadClassPackageForTab(first!.id);
    choosePackage(content);

    await web.files.loadClassPackageForTab(first!.id);

    expect(web.statusBar.setError).toHaveBeenCalledWith(t(errorKey));
    expect(web.tabManager.getTab(first!.id)?.classMaterials?.code).toBe('match');
  });
});
