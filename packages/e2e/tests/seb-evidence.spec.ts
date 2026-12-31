import { expect, test } from '@playwright/test';
import { writeClassSebSubmissions, writeSebSubmissions, type SebRecord } from './helpers/sebSubmission.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';
import { VerifyWebApp, type VerifyVerdict } from './helpers/verifyWeb.js';

/**
 * SEB (Safe Exam Browser) の記録と、問題パッケージの Config Key の照合 (#1053 / ADR-0064)。
 *
 * 記録が違うだけの 4 つの提出物を、検証 Web と verify-cli の実プロセスに通し、次を確かめる:
 * - 検証 Web の試験束縛カードが、verify-cli の `--require-seb` と同じ code を出す。出すのは問題パッケージを渡した後だけで、
 *   合否の表示は変えない (受理の判定は CLI だけが持つ)
 * - `--require-seb` を付けた CLI は一致だけを受理し、付けなければどれも受理する
 * - 授業の配布物 (`.tcclass`) の指定とも同じ code で照合し、どちらも合否を変えない (#1639)
 *
 * 記録だけが違う 4 つを揃えるために、提出物は shared のテスト用の記録器で作る (helpers/sebSubmission.ts)。editor の実物は、
 * SEB の中で受けた記録を seb-attestation.spec.ts が、SEB の外で開いた記録を seb-mode.spec.ts が通す。
 * 照合の規則そのものは shared の `sebEvidence.test.ts` が見る。
 */

const CODES: Record<SebRecord, string> = {
  matching: 'seb-match',
  'other-config-key': 'seb-config-key-mismatch',
  absent: 'seb-opened-outside',
  none: 'seb-not-recorded',
};
const RECORDS = Object.keys(CODES) as SebRecord[];
const nameOf = (record: SebRecord): string => `${record}_proof.json`;

test('検証 Web は SEB の記録を verify-cli と同じ code で出し、合否の表示は変えない (#1053)', async ({ page }) => {
  const { packagePath, proofs, cliTrust } = await writeSebSubmissions(page, test.info().outputPath('seb'));
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load(Object.values(proofs));

  const verdicts: Array<Omit<VerifyVerdict, 'filename'>> = [];
  for (const record of RECORDS) {
    const before = await web.readVerdict(nameOf(record));
    expect(await web.sebCheck(), '問題パッケージを渡すまでは何も出さない').toBeNull();

    await web.loadExamPackage(packagePath);
    await expect.poll(() => web.sebCheck()).toBe(CODES[record]);

    const { results } = runVerifyCliWithResult(
      proofs[record],
      ['--mode', 'fast', '--exam-package', packagePath, '--require-seb'],
      cliTrust
    );
    expect(results[0]?.seb?.code, `${record}: verify-cli`).toBe(CODES[record]);

    const { filename: _name, ...verdict } = await web.readVerdict(nameOf(record));
    expect(verdict.temporal, '問題パッケージへの束縛が通っている').toBe('exam-t0');
    expect(before.status).not.toBe('error');
    verdicts.push(verdict);
  }
  // 記録が違うだけの 4 つの提出物は、どれも一致したものと同じ判定になる
  expect(verdicts).toEqual(RECORDS.map(() => verdicts[0]));
  expect(verdicts[0]?.status).not.toBe('error');
});

test('--require-seb を付けた CLI は一致だけを受理し、付けなければ SEB の記録に依らず受理する (#1053)', async ({
  page,
}) => {
  const { packagePath, proofs, cliTrust } = await writeSebSubmissions(page, test.info().outputPath('seb'));
  const bound = ['--mode', 'fast', '--exam-package', packagePath];

  for (const record of RECORDS) {
    const plain = runVerifyCliWithResult(proofs[record], bound, cliTrust);
    expect(plain.exitCode, `${record}: 要件なし\n${plain.stdout}`).toBe(0);
    expect(plain.results[0]).not.toHaveProperty('seb');

    const required = runVerifyCliWithResult(proofs[record], [...bound, '--require-seb'], cliTrust);
    expect(required.exitCode, `${record}: --require-seb\n${required.stdout}`).toBe(record === 'matching' ? 0 : 1);
    expect(required.results[0]).toMatchObject({
      integrityValid: true,
      failedCheck: record === 'matching' ? null : 'policy',
      policyViolations: record === 'matching' ? [] : [CODES[record]],
    });
  }
});

test('授業の配布物の指定との照合は、検証 Web と verify-cli で同じ code になり、合否を変えない (#1639)', async ({
  page,
}) => {
  const { packagePath, proofs, cliTrust } = await writeClassSebSubmissions(page, test.info().outputPath('class-seb'));
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load(Object.values(proofs));

  for (const record of RECORDS) {
    const before = await web.readVerdict(nameOf(record));
    expect(await web.classSebCode(), '配布物を渡すまでは何も出さない').toBeNull();
    await web.loadClassPackage(packagePath);
    await expect.poll(() => web.classSebCode(), record).toBe(CODES[record]);
    expect(await web.readVerdict(nameOf(record))).toEqual(before);

    const plain = runVerifyCliWithResult(proofs[record], ['--mode', 'fast'], cliTrust);
    const compared = runVerifyCliWithResult(
      proofs[record],
      ['--mode', 'fast', '--class-package', packagePath],
      cliTrust
    );
    expect(compared.exitCode, compared.stdout).toBe(0);
    const [{ classMaterials, ...conclusion }] = compared.results as [(typeof compared.results)[number]];
    expect(classMaterials?.seb?.code, `${record}: verify-cli`).toBe(CODES[record]);
    expect(conclusion).toEqual(plain.results[0]);
  }
});
