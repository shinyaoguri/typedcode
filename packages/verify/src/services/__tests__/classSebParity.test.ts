// @vitest-environment happy-dom
/**
 * 授業の答案の SEB の記録と、配布物 (`.tcclass`) の Config Key の照合の web ↔ CLI パリティ (#1639 受け入れ条件 1・3): 同じ答案と
 * 同じ原本に、検証 Web のカードに渡す値と verify-cli (`--class-package`) の `classMaterials` が同じになり、どちらも結論を変えない。
 *
 * verify-cli は、署名の鍵を渡せるように同一プロセスの `verifyInput` で動かす (実プロセスは E2E の `seb-evidence.spec.ts`)。
 * 照合の規則は shared の `classSebEvidence.test.ts` が持つ。
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXAM_BUNDLE_SCHEMA, encodeClassPackage, readClassPackage } from '@typedcode/shared';
import { createTestKeys } from '../../../../shared/src/__tests__/fixtures/recordedProofFixtures.js';
import { V2Recorder } from '../../../../shared/src/__tests__/fixtures/typingProofV2Fixtures.js';
import { createDirNamer } from '../../../../verify-cli/src/extractSources.js';
import { createInputRecords, verifyInput } from '../../../../verify-cli/src/verifyInput.js';
import { closeSubmissions, openSubmission } from '../../ui/__tests__/submissionWorkerStack.js';
import { classMaterialsView, type ClassMaterialsView } from '../classMaterials.js';

const CONFIG_KEY = 'a'.repeat(64);
const SEB_URL = 'https://typedcode.dev/seb/w/class/week-5/classroom-seb?sebNonce=parity';
const PACKAGE = encodeClassPackage({
  classId: 'week-5',
  allowed: { languages: ['c'] },
  bundle: { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'sum', statement: '# 合計' }] },
  seb: { configKeys: [CONFIG_KEY] },
});

type SebRecord = 'match' | 'mismatch' | 'absent';

let keys: Awaited<ReturnType<typeof createTestKeys>>;
let logged: string[];

beforeAll(async () => {
  keys = await createTestKeys();
});

beforeEach(() => {
  logged = [];
  vi.spyOn(console, 'log').mockImplementation((message?: unknown) => void logged.push(String(message)));
});

afterEach(() => {
  closeSubmissions();
  vi.restoreAllMocks();
});

async function answer(...records: SebRecord[]) {
  const recorder = new V2Recorder({ mode: 'class' });
  recorder.language('c');
  for (const record of records) {
    if (record === 'absent') {
      recorder.record({ type: 'sebAbsent', data: {} });
      continue;
    }
    const configKey = record === 'match' ? CONFIG_KEY : 'b'.repeat(64);
    const configKeyHash = createHash('sha256').update(`${SEB_URL}${configKey}`).digest('hex');
    await recorder.attestSeb(keys.checkpoint, { url: SEB_URL, configKeyHash });
  }
  recorder.type('int a;');
  return recorder.exportProof();
}

/** 答案 1 件を開き、原本を渡す前と後のタブと、カードに渡す値を返す */
async function openInWeb(json: string) {
  const web = await openSubmission(
    new File([json], 'a_proof.json'),
    { signedCheckpointKeyRegistry: [keys.checkpointEntry] },
    'fast'
  );
  const tab = () => web.proofTabs()[0]!;
  const conclusion = () => structuredClone({ status: tab().status, result: tab().verificationResult });
  const before = conclusion();
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    const transfer = new DataTransfer();
    transfer.items.add(new File([PACKAGE], 'week-5.tcclass'));
    this.files = transfer.files;
    this.dispatchEvent(new Event('change'));
  });
  await web.files.loadClassPackageForTab(tab().id);
  return { before, after: conclusion(), view: classMaterialsView(tab()) };
}

function writeAnswer(json: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'tc-class-seb-')), 'a_proof.json');
  writeFileSync(path, json);
  return path;
}

async function runCli(path: string, withPackage = true) {
  const read = readClassPackage(JSON.parse(PACKAGE));
  if (!read.ok) throw new Error(read.reason);
  const records = createInputRecords();
  await verifyInput(
    path,
    {
      multiInput: false,
      verify: { mode: 'fast', signedCheckpointKeyRegistry: [keys.checkpointEntry] },
      dirNamer: createDirNamer(),
      analysisBundle: false,
      aggregateBundle: false,
      classPackage: withPackage ? read.package : undefined,
    },
    records
  );
  return records.results[0]!;
}

const checkOf = (view: ClassMaterialsView | undefined) => {
  if (view?.state !== 'compared') throw new Error(`not compared: ${view?.state}`);
  const { proofPath: _path, ...check } = view.check;
  return check;
};

describe('the SEB records of a class answer in the verify web app and verify-cli (#1639)', () => {
  it.each<[string, SebRecord[]]>([
    ['seb-match', ['match']],
    ['seb-config-key-mismatch', ['match', 'mismatch']],
    ['seb-opened-outside', ['absent']],
    ['seb-not-recorded', []],
  ])('are reported as %s by both, and change the conclusion of neither', async (code, records) => {
    const json = JSON.stringify(await answer(...records));
    const web = await openInWeb(json);
    const path = writeAnswer(json);
    const cli = await runCli(path);

    expect(checkOf(web.view)).toEqual(cli.classMaterials);
    expect(cli.classMaterials?.seb?.code).toBe(code);
    expect(web.after).toEqual(web.before);
    expect(web.after.result?.valid).toBe(true);
    const { classMaterials: _materials, ...rest } = cli;
    expect(rest).toEqual(await runCli(path, false));
    expect(rest).toMatchObject({ valid: true, policyViolations: [] });
  });

  it('are withheld by both for a proof whose content was replaced', async () => {
    const proof = await answer('match');
    const json = JSON.stringify({ ...proof, content: `${proof.content}x` });
    const web = await openInWeb(json);
    const cli = await runCli(writeAnswer(json));

    expect(checkOf(web.view)).toEqual(cli.classMaterials);
    expect([cli.valid, cli.classMaterials?.code]).toEqual([false, 'unidentified']);
    expect(cli.classMaterials).not.toHaveProperty('seb');
  });

  it('never put the URL of a record, which the student can write, into the output of verify-cli', async () => {
    const entry = await runCli(writeAnswer(JSON.stringify(await answer('mismatch'))));

    expect(JSON.stringify(entry)).not.toContain('sebNonce');
    expect(logged.join('\n')).not.toContain('sebNonce');
  });
});
