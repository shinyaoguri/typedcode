import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { writeClassSubmission } from './helpers/classSubmission.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';
import { VerifyWebApp, classMaterialsFromCli } from './helpers/verifyWeb.js';

/**
 * 検証 Web で配布物の原本 (`.tcclass`) を渡し、提出物の教材の一覧と照合する (ADR-0715 / #1258)。
 *
 * カードの状態契約 (`#card-class-materials` の `data-*`) が、同じ ZIP と原本を渡した verify-cli の `--result-json` の `classMaterials` と
 * 同じになること、1 回渡せば同じ提出物の全 proof に結果が付くこと、照合が検証の判定を変えないことを見る。
 * すべてのコードについての一致は verify の `classMaterialsParity.test.ts`、実行と書き出しから CLI までの往復は
 * class-materials-submission.spec.ts (@nightly) が持つ。
 */

test('verify Web に .tcclass を渡すと、同じ提出物の全 proof に verify-cli と同じ照合の結果が付き、判定は変わらない (#1258)', async ({
  page,
}) => {
  const { zipPath, packagePath } = await writeClassSubmission(test.info().outputPath('class'));
  const names = ['sum_proof.json', 'sort_proof.json'];
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--class-package', packagePath]);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  const expected = Object.fromEntries(cli.results.map((r) => [r.filename, classMaterialsFromCli(r.classMaterials)]));

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  const before = await web.readVerdicts(names);
  await web.readVerdict('sum_proof.json');
  expect((await web.classMaterials()).state).toBe('not-compared');

  await web.loadClassPackage(packagePath);

  await expect.poll(async () => (await web.classMaterials()).state).toBe('compared');
  expect(await web.classMaterials()).toEqual(expected['sum_proof.json']);
  expect(await web.classMaterials()).toMatchObject({
    code: 'match',
    outputs: { status: 'included', source: 'other', files: ['output/result.txt'] },
  });
  // もう一方の proof には、渡し直さずに結果が付いている
  await web.readVerdict('sort_proof.json');
  expect(await web.classMaterials()).toEqual(expected['sort_proof.json']);
  expect(await web.classMaterials()).toMatchObject({
    code: 'mismatch',
    changed: ['input.txt'],
    outputs: { status: 'omitted', source: 'same', files: ['output/large.bin'] },
  });
  expect(await web.readVerdicts(names)).toEqual(before);

  // 授業の配布物でないファイルを渡しても、前の結果を残す
  const broken = test.info().outputPath('broken.tcclass');
  writeFileSync(broken, '{"schema":"tcclass/2"}');
  const status = page.locator('#queue-status');
  const statusBefore = await status.textContent();
  await web.loadClassPackage(broken);
  await expect(status).not.toHaveText(statusBefore ?? '');
  expect((await web.classMaterials()).code).toBe('mismatch');
});
