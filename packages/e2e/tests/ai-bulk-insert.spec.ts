import { test, expect } from '@playwright/test';
import { EditorApp, listProofEntries, readProofEvents } from './helpers/app.js';
import { runVerifyCliWithAnalysis, runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 敵対的パック (proof-forgery / tamper-detection / ai-bulk-insert / synthetic-keystroke) のうち、AI が生成したコードの
 * 一括投入。同じコードを一括で投入した proof と 1 文字ずつ打った proof (対照) を対にして、一括投入が痕跡として残り、
 * verify-cli (fast) の分析で Pure Typing: NO・外部入力として打鍵と区別されることを確かめる。行と改行に分けた投入は
 * Pure Typing では区別できない (判定の限界) ので、対応が取れない編集量と打鍵の試料不足が CLI と検証 Web に同じ値で
 * 出ることを見る (#721)。それぞれの test の doc コメントに詳細がある。
 */

const CODE_BLOCK = 'int compute(int a, int b) {\n  int r = a * b;\n  return r;\n}\n';

/**
 * 敵対的: Copilot/Cursor のように「AI が生成したコード全体を 1 つの編集で一気に投入する」
 * 挙動 (snippet 展開も同型) を再現し、proof に痕跡が残り後から検出できることを実ブラウザで
 * 実証する。Monaco の executeEdits は複数行を単一の insertParagraph として記録するため、
 * 1 文字ずつの打鍵 (benign) とは区別される。
 */
test('複数行コードの一括投入は記録され Pure Typing: NO / 外部入力として検出される', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('// solution\n');
  await app.injectCodeBlock(CODE_BLOCK);
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();

  // 単一の contentChange に複数行コードが載っている (1 文字ずつではない)。
  const events = await readProofEvents(zipPath);
  const bulk = events.find(
    (e) => e.type === 'contentChange' && typeof e.data === 'string' && /[\r\n]/.test(e.data) && /\S/.test(e.data)
  );
  expect(bulk, 'a multi-line code contentChange should be recorded').toBeTruthy();
  expect(bulk?.data).toContain('int compute');

  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  // チェーンは valid (実際の編集なので改ざんではない) が、advisory で確実に検出される。
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.verdicts[0]!.assurance.provenance.pureTyping).toBe(false);
  expect(result.verdicts[0]!.processSummary.externalInputCount).toBeGreaterThan(0);
  // 分析シグナルに外部入力 (bulk insertion) が立つ。
  expect(result.verdicts[0]!.valid).toBe(true);
});

/**
 * 対照: 同じコードを 1 文字ずつ打鍵すると (括弧自動閉じ等を含んでも) Pure Typing: YES。
 * 「一括投入」と「正規の打鍵」を分析層が区別できることを示す。
 */
test('同じコードを打鍵した場合は Pure Typing: YES (一括投入と区別される)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int g() {\n  return 1;\n}\n');
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.verdicts[0]!.assurance.provenance.pureTyping).toBe(true);
  expect(result.verdicts[0]!.processSummary.externalInputCount).toBe(0);
});

/**
 * 敵対的 (#721): 同じコードを「1 行」と「改行」の別々の編集に分けて投入する。1 件ずつは補完・Enter と同じ形なので
 * Pure Typing は YES のまま変わらない (判定の限界)。代わりに、打鍵の記録と対応が取れない編集量と、打鍵の試料不足が、
 * 所見でも判定でもない「分析の材料」として CLI と検証 Web の両方に同じ値で出る。
 */
test('行と改行を別々の編集で投入すると、対応が取れない編集量と試料不足が CLI と検証 Web に出る (#721)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('// solution\n');
  const lines = CODE_BLOCK.trimEnd().split('\n');
  for (const line of lines) {
    await app.injectCodeBlock(line);
    await app.injectCodeBlock('\n');
  }
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const cli = runVerifyCliWithAnalysis(zipPath, ['--mode', 'fast']);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
  const { coverage, signals } = cli.analysis[0]!.analysis;
  // 投入した行と改行 (改行は CRLF で記録されることがある) が、1 件も打鍵に結び付かない
  expect(coverage?.editEvidence.unattributedEdits).toBe(lines.length * 2);
  expect(coverage?.editEvidence.unattributedChars).toBeGreaterThanOrEqual(CODE_BLOCK.length);
  expect(coverage?.keystrokeSamples.status).toBe('insufficient');
  // 材料の不足は疑いではないので、所見は増えない (automation は Playwright のブラウザそのものへの所見なので除く)
  expect(signals?.filter((s) => s.analyzerId !== 'automation')).toEqual([]);

  const [filename] = await listProofEntries(zipPath);
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  expect((await web.readVerdict(filename!)).pureTyping).toBe('true');
  expect(await web.analysisCoverage()).toEqual({
    keystrokeSamples: 'insufficient',
    dwellSamples: coverage?.keystrokeSamples.dwellSamples,
    insertedChars: coverage?.editEvidence.insertedChars,
    unattributedChars: coverage?.editEvidence.unattributedChars,
    unattributedEdits: lines.length * 2,
  });
});

/** 対照 (#721): 同じコードを 1 文字ずつ打てば、自動で閉じる括弧と字下げを含めて、すべての挿入が打鍵に結び付く。 */
test('同じコードを打鍵すると、対応が取れない編集は 0 件で打鍵の試料が足りる (#721)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode(CODE_BLOCK);
  await app.waitForSynced();

  const cli = runVerifyCliWithAnalysis(await app.exportAllTabs(), ['--mode', 'fast']);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
  const coverage = cli.analysis[0]!.analysis.coverage;
  expect(coverage?.editEvidence.keystrokeChars).toBeGreaterThan(0);
  expect(coverage?.editEvidence).toMatchObject({ unattributedChars: 0, unattributedEdits: 0 });
  expect(coverage?.keystrokeSamples.status).toBe('sufficient');
});
