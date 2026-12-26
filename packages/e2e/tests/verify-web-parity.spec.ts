import { test, expect, type Page } from '@playwright/test';
import { EditorApp, tamperFirstContentChange, writeZipVariant } from './helpers/app.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import {
  writeFrozenExamPackage,
  writeFrozenLegacyExam,
  writeFrozenProof,
  writeRetiredProof,
} from './helpers/frozenProofs.js';
import { SAMPLE_CODE, VerifyWebApp, expectWebCliParity, proofNames, typeAndExport } from './helpers/verifyWeb.js';

/**
 * verify Web を通す往復 E2E (#346 PR 3 / 分割は #533): editor で打鍵 → export した ZIP を検証 Web に入れ、
 * 判定を **data-* の状態契約** (verify/AGENTS.md) で読む。翻訳テキスト・色クラスは見ない。
 *
 * このファイルは Web↔CLI パリティの系統。オラクルは verify-cli (不変条件 1): 同じ ZIP に対する CLI の判定と Web の判定が一致すること
 * (Web↔CLI パリティ) を軸にし、改ざんで両方が拒否する負のオラクルと対にする (不変条件 2)。
 * 検証はすべて fast (`?mode=fast` / `--mode fast`)。PoSW full は happy-path の 1 本だけ (不変条件 4)。
 * 同じ系統の兄弟: verify-web-parity / verify-web-submission / verify-web-ui (1 ファイルが CI で Slow Test の閾値 5 分を超えたため分割。共通の手順は helpers/verifyWeb.ts)。
 *
 * typing-proof@2 の凍結 proof の、仕様・時刻層の上限・改ざん (#934) と、読むのをやめた typing-proof@1 (#1403)。
 * 試験と exam-package@2 の束縛 (別の package・`.tcexam`・legacy の proof への誤用は Web と CLI の両方が拒否する。#941)。
 * 3 ファイルに分けた理由は、1 ファイル 10 本が CI で Playwright の Slow Test の閾値 5 分を超えたため (#533)。
 */

test('verify Web の判定が同じ ZIP に対する verify-cli の判定と一致する (無改ざん)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode(SAMPLE_CODE);
  await app.setLanguage('python');
  await app.typeCode('b = 2\n');
  const zipPath = await app.exportAllTabs();
  const names = await proofNames(zipPath);
  expect(names.length).toBeGreaterThan(0);

  const cli = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  const verdicts = await web.readVerdicts(names);

  expectWebCliParity(verdicts, cli);
  // CLI と一致するだけでなく、値そのものも期待どおり (両方が同じ向きに壊れても緑にしない)。
  for (const v of verdicts) {
    expect(v.status, JSON.stringify(v)).not.toBe('error');
    expect(v.integrity, 'PoSW の無い typing-proof@2 は fast でも整合性をすべて検証する').toBe('proven');
    expect(v.temporal, '署名 cp が最終イベントまで届き、post-hoc の疑いも無い (#939)').toBe('anchored');
    expect(v.pureTyping, '打鍵だけのセッション').toBe('true');
    expect(v.level).not.toBe('failed');
  }
  // 既定の proof は typing-proof@2 (#1386): 「仕様と言語の履歴」カードに、CLI の `--result-json` と同じ仕様・同じ履歴が出る
  const specInfo = await web.specInfo();
  expect(specInfo.spec).toBe('typing-proof@2');
  expect(specInfo.languageHistory.map((h) => h.language)).toEqual(['c', 'python']);
  expect(cli.verdicts[0]!.spec).toBe(specInfo.spec);
  expect(cli.verdicts[0]!.languageHistory).toEqual(specInfo.languageHistory);
});

test('改ざんした ZIP を verify Web が error として出し、verify-cli と同じく拒否する', async ({ page }) => {
  await expectTamperedZipRejected(page, { legacy: false });
});

test('改ざんした legacy 1.2.0 の ZIP は、対応していない版ではなく整合性の失敗として両方が拒否する (#995)', async ({
  page,
}) => {
  await expectTamperedZipRejected(page, { legacy: true });
});

async function expectTamperedZipRejected(page: Page, { legacy }: { legacy: boolean }): Promise<void> {
  const zipPath = await typeAndExport(new EditorApp(page), { legacy });
  const tamperedZip = await writeZipVariant(zipPath, {
    mutateProof: tamperFirstContentChange,
    outName: 'tampered.zip',
  });
  const names = await proofNames(tamperedZip);

  const cli = runVerifyCliWithVerdicts(tamperedZip, ['--mode', 'fast']);
  expect(cli.exitCode, 'tampered proof must be rejected\n' + cli.stdout).toBe(1);

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([tamperedZip]);
  const verdicts = await web.readVerdicts(names);

  expectWebCliParity(verdicts, cli);
  for (const v of verdicts) {
    expect(v.status, JSON.stringify(v)).toBe('error');
    expect(v.tabStatus).toBe('error');
    // 判定を出すなら failed、出さないなら属性なし (null)。proven / partial は改ざんの見逃し。
    expect([null, 'failed'], JSON.stringify(v)).toContain(v.integrity);
    expect([null, 'failed'], JSON.stringify(v)).toContain(v.level);
  }
  expect(cli.verdicts.map((v) => v.assurance.integrity)).toEqual(names.map(() => 'failed'));
}

test('検証規則を持たない version の proof は、verify Web も verify-cli も「対応していない版」として拒否し、改ざんとは扱わない (#995)', async ({
  page,
}) => {
  // version を持つのは legacy 1.2.0 の proof だけ (typing-proof@2 の識別子 kind / specVersion は束縛される。#810)
  const zipPath = await typeAndExport(new EditorApp(page), { legacy: true });
  const web = new VerifyWebApp(page);
  // 1.0.0 / 1.1.0 は当時の規則を固定できていない旧版、2.0.0 は未知の新版、0.1.0 は下限未満だった旧版 (#223)。
  // version は typingProofHash の入力ではないので、書き換えても他の検査は無傷 (差は version だけから生じる)。
  for (const version of ['1.0.0', '1.1.0', '2.0.0', '0.1.0']) {
    const zip = await writeZipVariant(zipPath, {
      mutateProof: (proof) => {
        proof.version = version;
      },
      outName: `version-${version}.zip`,
    });
    const names = await proofNames(zip);

    const cli = runVerifyCliWithVerdicts(zip, ['--mode', 'fast']);
    expect(cli.exitCode, cli.stdout).toBe(1);
    for (const v of cli.verdicts) {
      expect(v.failedCheck, version).toBe('version');
      expect(v.support, version).toEqual({
        status: 'unsupported',
        code: 'version-not-registered',
        declared: { version },
      });
      expect(v.assurance.integrity, version).toBe('not-evaluated');
    }

    await web.open('fast');
    await web.load([zip]);
    const verdicts = await web.readVerdicts(names);

    expectWebCliParity(verdicts, cli);
    for (const v of verdicts) {
      expect(v.status, JSON.stringify(v)).toBe('error');
      // 検査していないので改ざん告発 (integrity failed) にはしない。
      expect(v.integrity, JSON.stringify(v)).toBe('not-evaluated');
      await web.selectFile(v.filename);
      // 理由は version の error 1 件で、proof の検査ごとの issue (chain・anchoring など) は並ばない。E2E は画面共有を
      // オプトアウトして記録するので、proof の検査ではない screenshots の warning だけは残る。
      const issues = await web.trustIssues();
      expect(
        issues.filter((issue) => issue.component !== 'screenshots'),
        v.filename
      ).toEqual([{ component: 'version', severity: 'error' }]);
      expect(
        issues.filter((issue) => issue.severity === 'error'),
        v.filename
      ).toHaveLength(1);
    }
  }
});

/*
 * shared の凍結 proof (`helpers/frozenProofs.ts`) を検証 Web に入れ、verify-cli と同じ判定になることを見る (#934)。署名の鍵は
 * registry に無いので、検証 Web の dev サーバと verify-cli にテスト鍵だけを足してある (`frozenCheckpointKey: true`。本番ビルドは信頼しない)。
 */

test('typing-proof@2 の凍結 proof を verify Web が verify-cli と同じ判定で検証し、署名の有無で時刻の層を分ける (#934)', async ({
  page,
}) => {
  const outDir = test.info().outputPath('frozen');
  const casual = writeFrozenProof('casual', outDir, 'casual_proof.json');
  const exam = writeFrozenProof('exam', outDir, 'exam_proof.json');

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([casual, exam]);

  for (const { name, path, temporal, history } of [
    { name: 'casual', path: casual, temporal: 'unanchored', history: [{ sequence: 2, language: 'python' }] },
    // 署名 cp と token を持つが、最初の署名までの間が空いているので partial (anchored の対照は 1 本目)
    { name: 'exam', path: exam, temporal: 'partial', history: [{ sequence: 2, language: 'c' }] },
  ]) {
    const cli = runVerifyCliWithVerdicts(path, ['--mode', 'fast'], { frozenCheckpointKey: true });
    expect(cli.passed, cli.stdout + cli.stderr).toBe(true);

    const [verdict] = await web.readVerdicts([`${name}_proof.json`]);
    expectWebCliParity([verdict!], cli);
    expect(verdict!.status, JSON.stringify(verdict)).not.toBe('error');
    expect(verdict!.integrity, name).toBe('proven');
    expect(verdict!.temporal, name).toBe(temporal);

    const specInfo = await web.specInfo();
    expect(specInfo.spec).toBe('typing-proof@2');
    expect(specInfo.languageHistory, `${name}: チェーンから導いた履歴`).toEqual(history);
    // Web の表示は CLI の `--result-json` と同じ仕様・同じ履歴
    expect(cli.verdicts[0]!.spec).toBe(specInfo.spec);
    expect(cli.verdicts[0]!.languageHistory).toEqual(specInfo.languageHistory);
  }
});

test('読むのをやめた typing-proof@1 の proof は、verify Web も verify-cli も「対応していない版」として拒否し、改ざんとは扱わない (#1403)', async ({
  page,
}) => {
  const path = writeRetiredProof(test.info().outputPath('frozen'), 'retired_proof.json');

  const cli = runVerifyCliWithVerdicts(path, ['--mode', 'fast']);
  expect(cli.exitCode, cli.stdout).toBe(1);
  expect(cli.verdicts.map((v) => [v.failedCheck, v.support])).toEqual([
    [
      'version',
      {
        status: 'unsupported',
        code: 'kind-not-registered',
        declared: { kind: 'typing-proof', specVersion: 1 },
      },
    ],
  ]);

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([path]);
  const verdict = await web.readVerdict('retired_proof.json');
  expectWebCliParity([verdict], cli);
  expect(verdict.status).toBe('error');
  expect(verdict.integrity, '検査していないので改ざん告発にしない').toBe('not-evaluated');
  expect(await web.trustIssues()).toEqual([{ component: 'version', severity: 'error' }]);
});

test('改ざんした typing-proof@2 の proof を verify Web が error として出し、verify-cli と同じく拒否する (#934)', async ({
  page,
}) => {
  const outDir = test.info().outputPath('frozen');
  // 宣言 (language) だけを書き換える: チェーンの言語の履歴 (python) と合わなくなる。content の書き換えは別の検査で落ちる。
  const wrongLanguage = writeFrozenProof('casual', outDir, 'wrong-language_proof.json', (proof) => {
    proof.language = 'ruby';
  });
  const wrongContent = writeFrozenProof('casual', outDir, 'wrong-content_proof.json', (proof) => {
    proof.content += 'x';
  });
  // typing-proof@2 のイベントは posw を持たない
  const withPosw = writeFrozenProof('casual', outDir, 'with-posw_proof.json', (proof) => {
    proof.proof.events[0]!.posw = { iterations: 1000 };
  });

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([wrongLanguage, wrongContent, withPosw]);

  for (const path of [wrongLanguage, wrongContent, withPosw]) {
    const name = path.split('/').pop()!;
    const cli = runVerifyCliWithVerdicts(path, ['--mode', 'fast'], { frozenCheckpointKey: true });
    expect(cli.exitCode, `${name} must be rejected\n${cli.stdout}`).toBe(1);

    const [verdict] = await web.readVerdicts([name]);
    expectWebCliParity([verdict!], cli);
    expect(verdict!.status, JSON.stringify(verdict)).toBe('error');
    expect([null, 'failed', 'not-evaluated'], JSON.stringify(verdict)).toContain(verdict!.integrity);
  }
});

/*
 * 試験 (#916 D2b / #941): 凍結 proof の試験 (`exam`) を、問題パッケージ exam-package@2 に束縛して検証する。
 * 検証 Web は試験束縛カードの「問題パッケージを読み込む」から、verify-cli は `--exam-package` から同じファイルを受ける。
 * 出題者鍵は registry に無いので、dev サーバ (`vite.verify.config.mjs`) と verify-cli (`examAuthorityKeys: true`) に
 * テスト鍵だけを足してある (`exam-keys/`。本番ビルドは信頼しない)。
 */

const FROZEN_KEYS = { frozenCheckpointKey: true, examAuthorityKeys: true } as const;

test('typing-proof@2 の試験は exam-package@2 を読み込むと束縛が検証され、verify Web も verify-cli も exam-t0 で一致する (#941)', async ({
  page,
}) => {
  const outDir = test.info().outputPath('frozen-exam');
  const proof = writeFrozenProof('exam', outDir, 'exam_proof.json');
  const pkg = writeFrozenExamPackage(outDir, 'exam.package.json');

  const cli = runVerifyCliWithVerdicts(proof, ['--mode', 'fast', '--exam-package', pkg], FROZEN_KEYS);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
  expect(cli.verdicts[0]!.assurance.temporal, '束縛を検証済みの CLI は exam-t0').toBe('exam-t0');

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([proof]);

  // 空振りでないことの裏取り: 問題パッケージを渡す前は束縛が未検証なので exam-t0 を名乗らない
  const before = await web.readVerdict('exam_proof.json');
  expect(before.status, JSON.stringify(before)).not.toBe('error');
  expect(before.temporal, JSON.stringify(before)).not.toBe('exam-t0');

  await web.loadExamPackage(pkg);
  await expect(async () => {
    const v = await web.readVerdict('exam_proof.json');
    expect(v.temporal, JSON.stringify(v)).toBe('exam-t0');
  }).toPass({ timeout: 60_000 });
  await web.waitSettled();

  const after = await web.readVerdict('exam_proof.json');
  expect(after.status, JSON.stringify(after)).not.toBe('error');
  expectWebCliParity([after], cli);
});

test('typing-proof@2 の試験に別の exam-package@2 (締切を変えたもの) を渡すと、verify Web も verify-cli も束縛の失敗として拒否する (#941)', async ({
  page,
}) => {
  const outDir = test.info().outputPath('frozen-exam');
  const proof = writeFrozenProof('exam', outDir, 'exam_proof.json');
  const other = writeFrozenExamPackage(outDir, 'other.package.json', (pkg) => {
    pkg.deadline = '2999-12-31T23:59:59.998Z';
  });

  const cli = runVerifyCliWithVerdicts(proof, ['--mode', 'fast', '--exam-package', other], FROZEN_KEYS);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(1);

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([proof]);
  await web.readVerdict('exam_proof.json');
  await web.loadExamPackage(other);
  await expect(async () => {
    const v = await web.readVerdict('exam_proof.json');
    expect(v.status, JSON.stringify(v)).toBe('error');
  }).toPass({ timeout: 60_000 });
  await web.waitSettled();

  const [verdict] = await web.readVerdicts(['exam_proof.json']);
  expectWebCliParity([verdict!], cli);
  expect(await web.trustIssues(), '束縛の失敗は exam の issue (error) として出る').toContainEqual({
    component: 'exam',
    severity: 'error',
  });
});

test('typing-proof@2 の試験に従来の .tcexam を渡すと、verify Web も verify-cli も形式の不一致として拒否する (#941)', async ({
  page,
}) => {
  const outDir = test.info().outputPath('frozen-exam');
  const proof = writeFrozenProof('exam', outDir, 'exam_proof.json');
  const { tcexam } = writeFrozenLegacyExam(outDir, 'legacy-exam_proof.json');

  const cli = runVerifyCliWithVerdicts(proof, ['--mode', 'fast', '--exam-package', tcexam], FROZEN_KEYS);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(1);

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([proof]);
  await web.readVerdict('exam_proof.json');
  await web.loadExamPackage(tcexam);
  await expect(async () => {
    const v = await web.readVerdict('exam_proof.json');
    expect(v.status, JSON.stringify(v)).toBe('error');
  }).toPass({ timeout: 60_000 });
  await web.waitSettled();

  const [verdict] = await web.readVerdicts(['exam_proof.json']);
  expectWebCliParity([verdict!], cli);
});

test('legacy の試験 proof に exam-package@2 を渡すと、verify Web も verify-cli も束縛できないとして拒否する (#941)', async ({
  page,
}) => {
  const outDir = test.info().outputPath('frozen-exam');
  const pkg = writeFrozenExamPackage(outDir, 'exam.package.json');
  const { proof } = writeFrozenLegacyExam(outDir, 'legacy-exam_proof.json');

  const cli = runVerifyCliWithVerdicts(proof, ['--mode', 'fast', '--exam-package', pkg], FROZEN_KEYS);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(1);

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([proof]);
  await web.readVerdict('legacy-exam_proof.json');
  await web.loadExamPackage(pkg);
  await expect(async () => {
    const v = await web.readVerdict('legacy-exam_proof.json');
    expect(v.status, JSON.stringify(v)).toBe('error');
  }).toPass({ timeout: 60_000 });
  await web.waitSettled();

  const [verdict] = await web.readVerdicts(['legacy-exam_proof.json']);
  expectWebCliParity([verdict!], cli);
});
