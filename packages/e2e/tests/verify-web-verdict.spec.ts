import { test, expect } from '@playwright/test';
import { EditorApp, type ProofEvent } from './helpers/app.js';
import { injectApiFault } from './helpers/faults.js';
import { writeFrozenProof } from './helpers/frozenProofs.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp, expectWebCliParity, proofNames, typeAndExport } from './helpers/verifyWeb.js';

/**
 * 検証 Web の結論の出し方 (#1441)。普通に練習で書いただけの記録に警告を出さず、改ざんした記録では「どこから確かめられないか」を言う。
 *
 * - 署名の無い練習の記録: 警告・エラーの色と印が 1 つも無く、整合性の文と時刻の文が別々に出る。status は `noted` (緑でも警告でもない)
 * - 途中のイベントを書き換えた記録: 整合性の文が、書き換えたイベントの番号を言う
 * - 結果パネル・サイドバー・タブ・ステータスバーが、同じ記録について食い違わない。合否は verify-cli と一致する
 *
 * 文の選び方の全部の組み合わせは verify の `verdictHeadline.test.ts`、issue の重さは `TrustCalculator.test.ts` が見る。
 * 検証はすべて fast (不変条件 4)。
 */

test('署名の無い練習の記録は、警告の色を使わず、改変が無いことと時刻の裏付けが無いことを別々の文で出す (#1441)', async ({
  page,
}) => {
  // サーバーにつながらずに練習した人の記録。開始のトークンも、署名チェックポイントも付かない
  await injectApiFault(page, 'session/start', '503');
  await injectApiFault(page, 'checkpoint/sign', '503');
  const zipPath = await typeAndExport(new EditorApp(page));
  const [proof] = await proofNames(zipPath);

  const web = new VerifyWebApp(page);
  await web.open('fast');
  const files = await web.load([zipPath]);
  const verdict = await web.readVerdict(proof!);

  expectWebCliParity([verdict], runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']));
  expect(verdict).toMatchObject({ status: 'noted', tabStatus: 'noted', level: 'noted', temporal: 'unanchored' });
  expect(await web.headline()).toEqual({ finding: 'intact', brokenAt: null, time: 'unanchored' });

  await web.openAllCards();
  const issues = await web.trustIssues();
  expect(issues.length, '確かめていないことは、issue として残る').toBeGreaterThan(0);
  expect([...new Set(issues.map((issue) => issue.severity))]).toEqual(['note']);
  expect(await web.alarmMarks()).toEqual([]);

  await expect.poll(() => web.proofSummary()).toEqual({ total: 1, passed: 1, failed: 0 });

  // proof の行にだけ印が付く。同梱のファイルは読み込んだだけで、何も確かめていない
  expect(await web.statusMarks(proof!)).toEqual({ row: true, tab: true });
  const others = files.filter((file) => file.filename !== proof);
  expect(others.length, JSON.stringify(files)).toBeGreaterThan(0);
  for (const { filename, status } of others) {
    expect(status, filename).toBe('success');
    await web.selectFile(filename);
    expect(await web.statusMarks(filename), filename).toEqual({ row: false, tab: false });
  }
});

test('途中を書き換えた記録は、どのイベントから確かめられないかを最上部に出し、書き換えていない記録と結論が混ざらない (#1441)', async ({
  page,
}) => {
  const REWRITTEN = 9;
  const outDir = test.info().outputPath('frozen');
  const paths = {
    'clean_proof.json': writeFrozenProof('casual', outDir, 'clean_proof.json'),
    'rewritten_proof.json': writeFrozenProof('casual', outDir, 'rewritten_proof.json', (proof) => {
      const event = proof.proof.events[REWRITTEN] as unknown as ProofEvent;
      event.timestamp = Number(event.timestamp) + 0.5;
    }),
  };
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load(Object.values(paths));
  await expect.poll(() => web.proofSummary()).toEqual({ total: 2, passed: 1, failed: 1 });

  const rewritten = await web.readVerdict('rewritten_proof.json');
  expectWebCliParity([rewritten], runVerifyCliWithVerdicts(paths['rewritten_proof.json'], ['--mode', 'fast']));
  expect(rewritten).toMatchObject({ status: 'error', tabStatus: 'error', level: 'failed', integrity: 'failed' });
  expect(await web.headline()).toMatchObject({ finding: 'broken-chain', brokenAt: REWRITTEN });
  // 並びは重い順。確かめていないことを、合わない所より前に出さない
  const severities = (await web.trustIssues()).map((issue) => issue.severity);
  expect(severities).toEqual([...severities].sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b)));
  expect(severities).toContain('error');

  // 書き換えていない方へ移ると、前の記録の文と番号が残らない
  const clean = await web.readVerdict('clean_proof.json');
  expectWebCliParity([clean], runVerifyCliWithVerdicts(paths['clean_proof.json'], ['--mode', 'fast']));
  expect(clean).toMatchObject({ status: 'noted', tabStatus: 'noted', level: 'noted' });
  expect(await web.headline()).toEqual({ finding: 'intact', brokenAt: null, time: 'unanchored' });

  // ステータスバーの失敗を押すと、合わない所のある方が開く
  await web.clickProofSummary();
  await expect.poll(() => web.displayedFilename()).toBe('rewritten_proof.json');
  expect((await web.headline()).finding).toBe('broken-chain');
});

const RANK = ['error', 'warning', 'note'];
