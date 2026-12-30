import { fileURLToPath } from 'node:url';
import { basename } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { EditorApp } from './app.js';
import {
  CHECK_PROBLEMS,
  CHECK_RESULTS,
  checkedCase,
  checksView,
  examField,
  exportReasons,
  findings,
  openAuthorFolder,
  openChecksView,
  openExamSettings,
  openExportView,
  openFromExplorer as openAuthorFile,
  setFakeVerification,
  verifyPanel,
} from './author.js';
import { closeClosedTabs, openClosedTabsUntilListed } from './closedTabs.js';
import { loadExamFixture } from './examFixture.js';
import { EXPLORER, openExplorer, openFromExplorer, requestDeleteFile } from './explorer.js';
import {
  loadClassPackage,
  openClassLoader,
  openSelfReviewForExport,
  submitClassPackage,
  waitClassWorkspace,
  waitDialogClosed,
  waitDialogOpen,
} from './scenario.js';
import { writeClassSubmission } from './classSubmission.js';
import { closeRunArgsDialog, openRunArgsDialog, saveRunArgs } from './runArgs.js';
import { writeFrozenProof } from './frozenProofs.js';
import { openScreenshotLightbox, writeScreenshotSubmission } from './screenshotSubmission.js';
import { closeRunFiles, openRunFiles, pickRunFiles, textFile } from './runFiles.js';
import { MIXED_SUBMISSIONS, writeSubmissionZips } from './submissionSet.js';
import { VerifyWebApp } from './verifyWeb.js';

/**
 * a11y (axe)・i18n の漏れ・レイアウトの退行検査 (#728) が共通に回る「画面の巡回」。
 *
 * 対象の画面をここで固定する: 各モード (casual / class / assignment / exam) の ready、About、
 * エクスプローラー (#1394)、開いているタブが無い画面 (#1311)、共通のダイアログ (セルフレビュー・ファイルの削除 (#1311)・閉じたタブ (#317)・プログラムの引数 (#712)・実行で使うファイル (#705)・画面共有の選択・ウェルカム・問題の読み込み・試験ゲートの 2 つの段 (#889))、
 * 検証 Web の初期 / 結果表示 / 再生して見る場所の候補 (#1019) / 下のパネルの操作の記録・確かめた根拠・画面の記録 (#1442) / 授業の教材の照合 / 提出物の一覧 (#1443) / About とスクリーンショットの拡大表示 (#1340)、
 * 作問画面の教材のツリー・解答例の確認とテスト結果・指摘 (#1444)。巡回は 7 本の流れ (`TourFlow`) に分け、各画面に着いたら `visit(screen)` を呼ぶ。
 * 検査の中身 (axe / キー名の漏れ / はみ出し) は呼び出し側の spec が決める。
 *
 * どの画面も export を伴わない (export 前の Turnstile 認証に入らない) ので、外部に届かない手元でも開ける。
 * 検証 Web の結果表示は verify-cli の有効な fixture の proof (`valid.json`) を入れて開く。教材の照合のカード (#1258) は、同じ proof で
 * 組んだ授業の提出 ZIP (`classSubmission.ts`) と配布物の原本を入れて開く。
 */

export type ScreenId =
  | 'casual-ready'
  | 'casual-explorer'
  | 'casual-explorer-menu'
  | 'casual-about'
  | 'casual-self-review'
  | 'casual-delete-file'
  | 'casual-closed-tabs'
  | 'casual-no-open-file'
  | 'casual-run-args'
  | 'casual-run-files'
  | 'help'
  | 'class-screen-share-choice'
  | 'class-welcome'
  | 'class-problem-loader'
  | 'class-ready'
  | 'assignment-welcome'
  | 'assignment-ready'
  | 'exam-file-step'
  | 'exam-gate'
  | 'exam-ready'
  | 'verify-initial'
  | 'verify-result'
  | 'verify-replay-candidates'
  | 'verify-operations'
  | 'verify-evidence'
  | 'verify-class-materials'
  | 'verify-submissions'
  | 'verify-about'
  | 'verify-screens'
  | 'verify-screenshot'
  | 'author-workspace'
  | 'author-checks'
  | 'author-findings'
  | 'author-exam-settings'
  | 'author-export';

export type TourFlow = 'casual' | 'class' | 'assignment' | 'exam' | 'verify' | 'verify-dialogs' | 'author';

export const TOUR_FLOWS: readonly TourFlow[] = [
  'casual',
  'class',
  'assignment',
  'exam',
  'verify',
  'verify-dialogs',
  'author',
];

/** 流れごとに訪れる画面 (表示順)。spec のタイトルと、基準の画面名の値域に使う。 */
export const FLOW_SCREENS: Readonly<Record<TourFlow, readonly ScreenId[]>> = {
  casual: [
    'casual-ready',
    'casual-explorer',
    'casual-explorer-menu',
    'casual-about',
    'casual-self-review',
    'casual-delete-file',
    'casual-closed-tabs',
    'casual-no-open-file',
    'casual-run-args',
    'casual-run-files',
    'help',
  ],
  class: ['class-screen-share-choice', 'class-welcome', 'class-problem-loader', 'class-ready'],
  assignment: ['assignment-welcome', 'assignment-ready'],
  exam: ['exam-file-step', 'exam-gate', 'exam-ready'],
  verify: [
    'verify-initial',
    'verify-result',
    'verify-replay-candidates',
    'verify-operations',
    'verify-evidence',
    'verify-class-materials',
    'verify-submissions',
  ],
  'verify-dialogs': ['verify-about', 'verify-screens', 'verify-screenshot'],
  author: ['author-workspace', 'author-checks', 'author-findings', 'author-exam-settings', 'author-export'],
};

export type ScreenVisitor = (screen: ScreenId) => Promise<void>;

/** 検証 Web の結果表示に入れる proof (verify-cli の有効な fixture。export に依存しない)。 */
const VALID_PROOF = fileURLToPath(
  new URL('../../../verify-cli/src/__tests__/fixtures/proofs/valid.json', import.meta.url)
);

/**
 * 同じ origin (dev サーバの localhost) 以外への通信を全部止める。
 *
 * 手元 (外部に届かない) と CI (Turnstile の配信元に届く) で画面を揃えるため。届くと
 * Turnstile の widget (cross-origin の iframe。製品の DOM ではない) が変わり、
 * axe の結果・表示テキストが環境で食い違う。止めたときの表示 (認証は失敗のフォールバック) は製品の
 * 正規の経路で、検査の対象として扱う。C の実行系 (Wasmer の配信元) は最初の C の実行まで取らない (#617)。
 */
export async function blockExternalRequests(page: Page): Promise<void> {
  await page.context().route(
    (url) => url.hostname !== 'localhost' && url.hostname !== '127.0.0.1',
    (route) => route.abort('blockedbyclient')
  );
}

/**
 * 画面が落ち着くまで待つ: 有限回の CSS アニメーション・トランジションが終わり、2 フレーム描画する。
 * 開いた直後のダイアログのフェードイン中に色のコントラストや位置を測ると、測るたびに結果が変わる。
 * 無限に回るもの (スピナー・点滅) は待たない。
 */
export async function settle(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document
        .getAnimations()
        .every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity),
    undefined,
    { timeout: 10_000 }
  );
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
}

/** 流れ `flow` を新しいページで最初から巡り、各画面で `visit` を呼ぶ。 */
export async function walkTour(page: Page, flow: TourFlow, visit: ScreenVisitor): Promise<void> {
  await blockExternalRequests(page);
  const at = async (screen: ScreenId) => {
    await settle(page);
    await test.step(`screen: ${screen}`, () => visit(screen));
  };
  const app = new EditorApp(page);

  switch (flow) {
    case 'casual': {
      await app.openCasualFresh();
      await at('casual-ready');

      // エクスプローラー (#1394)。閉じてから次へ進む (他の画面は、初めの閉じた状態で巡る)
      await openExplorer(page);
      await at('casual-explorer');
      await page.locator('#explorer-more-btn').click();
      await expect(page.locator('#closed-tabs-btn')).toBeVisible();
      await at('casual-explorer-menu');
      await page.keyboard.press('Escape');
      await expect(page.locator('#closed-tabs-btn')).toBeHidden();
      await page.locator('#explorer [data-action="close"]').click();

      await page.locator('#settings-btn').click();
      await page.locator('#about-btn').click();
      await page.locator('.modal-about[role="dialog"]').waitFor({ state: 'visible' });
      await at('casual-about');
      await page.keyboard.press('Escape');
      await expect(page.locator('.modal-about')).toHaveCount(0);

      await app.typeCode('int a;');
      await openSelfReviewForExport(app);
      await at('casual-self-review');
      await page.locator('[data-dialog="self-review"] .self-review-btn-cancel').click();
      await waitDialogClosed(app, 'self-review');

      // 閉じたタブの一覧 (#317)。1 つ削除して (#1311)、行のある状態で巡る
      const closing = (await app.tabs())[0]!.id;
      await app.addTab();
      await requestDeleteFile(app, closing);
      await at('casual-delete-file');
      await page.locator('[data-dialog="delete-file"] [data-action="delete"]').click();
      await waitDialogClosed(app, 'delete-file');
      await page.locator('#explorer [data-action="close"]').click();
      await openClosedTabsUntilListed(app, closing);
      // タブを足したときの通知 (2 秒で消える) が残っていない状態で巡る (他の画面と条件を揃える)
      await expect(page.locator('#block-notification')).toHaveClass(/hidden/, { timeout: 10_000 });
      await at('casual-closed-tabs');
      await closeClosedTabs(app);
      await page.locator('#explorer [data-action="close"]').click();

      // ファイルは残っていて、開いているタブが無い (#1311)
      const left = (await app.tabs())[0]!.id;
      await app.closeTab(left);
      await at('casual-no-open-file');
      await openFromExplorer(app, left);
      await page.locator('#explorer [data-action="close"]').click();

      // プログラムの引数のダイアログ (#712)。引数のある状態 (欄が 1 つ) で巡る
      await saveRunArgs(page, ['hello world']);
      await openRunArgsDialog(page);
      await at('casual-run-args');
      await closeRunArgsDialog(page, 'cancel');

      // エクスプローラーの入力ファイル (#705 / #1395)。一覧に 1 行あり、次の追加を断った理由も出ている状態で巡る
      await openRunFiles(page);
      await pickRunFiles(page, [textFile('input.txt', '1')]);
      await expect(page.locator(`${EXPLORER} [data-explorer-item="input"]`)).toHaveCount(1);
      await pickRunFiles(page, [textFile('main.c', '')]);
      await expect(page.locator(`${EXPLORER} [data-role="error"]`)).toBeVisible();
      await at('casual-run-files');
      await closeRunFiles(page);

      // 使い方のページ (#1621)。エディタとは別の入口
      await page.goto('/help/');
      await expect(page.locator('main h1')).toBeVisible();
      await at('help');
      return;
    }
    case 'class': {
      await app.openModeFresh('class', { waitReady: false });
      await waitDialogOpen(app, 'screen-share-choice');
      await at('class-screen-share-choice');
      await page.locator('.screen-share-choice-dialog [data-choice="share"]').click();

      await waitDialogOpen(app, 'welcome');
      await at('class-welcome');

      // loadClassPackage と同じ手順を、ローダーが開いた所で一度止めて巡る。
      await openClassLoader(app);
      await at('class-problem-loader');
      await submitClassPackage(app);
      await waitClassWorkspace(app);
      await at('class-ready');
      return;
    }
    case 'assignment': {
      await app.openModeFresh('assignment', { waitReady: false });
      await waitDialogOpen(app, 'welcome');
      await at('assignment-welcome');
      await loadClassPackage(app);
      await at('assignment-ready');
      return;
    }
    case 'exam': {
      const fixture = loadExamFixture();
      // CI で fixture が無いのは setup の配線の壊れ。skip で緑にせず落とす (exam-roundtrip.spec.ts と同じ扱い)。
      if (!fixture) {
        if (process.env.CI)
          throw new Error('exam fixture is missing: `npm run setup -w @typedcode/e2e` did not generate it');
        test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
        return;
      }
      await app.openExamEntry();
      await at('exam-file-step');
      await app.chooseExamPackage(fixture.packagePath);
      await at('exam-gate');
      await app.unlockExam(fixture.code);
      await at('exam-ready');
      return;
    }
    case 'verify': {
      const web = new VerifyWebApp(page);
      await web.open('fast');
      await at('verify-initial');
      await web.load([VALID_PROOF]);
      await web.readVerdict(basename(VALID_PROOF));
      await at('verify-result');

      // プロセス要約の、再生して見る場所の候補 (#1019) が見える状態で巡る
      const sideWasOpen = await web.setSideOpen(true);
      await page.locator('.replay-candidate').first().scrollIntoViewIfNeeded();
      await at('verify-replay-candidates');
      await web.setSideOpen(sideWasOpen);

      // 下のパネルの「操作の記録」と「確かめた根拠」(#1442)。中身のある記録 (typing-proof@2) で、区画をすべて開いて巡る
      await web.load([writeFrozenProof('casual', test.info().outputPath('frozen'), 'v2_proof.json')]);
      await web.readVerdict('v2_proof.json');
      await web.openAllCards();
      for (const view of ['operations', 'evidence'] as const) {
        await web.openPanelView(view);
        await at(`verify-${view}`);
      }

      // 授業の教材の照合のカード (#1258)。別の版の生成物の知らせが出ている状態で巡る
      const { zipPath, packagePath } = await writeClassSubmission(test.info().outputPath('class-submission'));
      await web.load([zipPath]);
      await web.readVerdict('sum_proof.json');
      await web.loadClassPackage(packagePath);
      await expect(page.locator('#card-class-materials')).toHaveAttribute('data-state', 'compared');
      await at('verify-class-materials');

      // 提出物の一覧 (#1443)。印の種類がそろい、途切れた行が選ばれていて、絞り込みが押されている状態で巡る
      const submissions = await writeSubmissionZips(test.info().outputPath('submissions'), MIXED_SUBMISSIONS);
      await web.load(submissions);
      const listTab = page.locator('#tabbar .tab-submission-list');
      await listTab.click();
      await web.submissionRow('K24004').click();
      await listTab.click();
      await page.locator('#submission-attention').click();
      await expect(web.submissionRow('K24004')).toHaveAttribute('data-current', 'true');
      await at('verify-submissions');
      return;
    }
    case 'verify-dialogs': {
      const web = new VerifyWebApp(page);
      await web.open('fast');
      await page.locator('#settings-btn').click();
      await page.locator('#about-btn').click();
      await page.locator('.modal-about[role="dialog"]').waitFor({ state: 'visible' });
      await at('verify-about');
      await page.keyboard.press('Escape');
      await expect(page.locator('.modal-about')).toHaveCount(0);

      await web.load([await writeScreenshotSubmission('shots', 400)]);
      await web.readVerdict('shots_proof.json');
      await web.openPanelView('screens');
      await expect(page.locator('.screen-record').first()).toBeVisible();
      await at('verify-screens');
      await web.openPanelView('process');
      await web.clickChartTab('integrated');
      await expect.poll(() => web.chartDrawnEvents('integrated')).not.toBeNull();
      // 狭い画面ではグラフの枠が低く、点が枠の外に隠れて押せないことがある
      await web.growPanel();
      await openScreenshotLightbox(page);
      await at('verify-screenshot');
      return;
    }
    case 'author': {
      // 作問画面は OS の配色を見ない (main.ts。既定は暗いテーマ) ので、ほかの流れと同じ配色で開くように保存しておく
      await page.addInitScript(() => {
        const light = matchMedia('(prefers-color-scheme: light)').matches;
        localStorage.setItem('typedcode-theme', light ? 'light' : 'dark');
      });
      await openAuthorFolder(page, 'ui-tour', {
        ...CHECK_PROBLEMS,
        'midterm.exam.yaml':
          'format: tc-exam/2\nexamId: midterm\nkind: exam\nlanguages: [c]\nproblems: [max.problem.yaml, twice.problem.yaml]\ninput:\n  externalText: deny\n  assist: { completion: false }\nvariant: A\n',
        'week-7.exam.yaml':
          'format: tc-exam/1\nexamId: week-7\nkind: class\nlanguages: [c]\nproblems: [twice.problem.yaml]\n',
      });
      await setFakeVerification(page, CHECK_RESULTS);
      // 10 行以上のファイルを開く (axe は 1 文字の行番号のコントラストを測らない。#1489)
      await openAuthorFile(page, 'max-first.c', 'solution');
      await at('author-workspace');

      // すべて確かめ、不一致のケースの違いを下のパネルに出した状態
      await openChecksView(page);
      await checksView(page).locator('[data-action="check-all"]').click();
      await expect(checksView(page)).toHaveAttribute('data-run-state', 'done');
      await checkedCase(page, 'max.problem.yaml', 1, 1).click();
      await expect(verifyPanel(page)).toBeVisible();
      await at('author-checks');

      await page.locator('#author-bottom [data-action="bottom-issues"]').click();
      await expect(findings(page)).toHaveCount(1);
      await at('author-findings');

      // 欄がすべて出ている試験の設定
      await openExamSettings(page, 'midterm.exam.yaml');
      await at('author-exam-settings');

      // 書き出せない理由と、署名鍵・監督コードの欄が出ている配布のビュー
      await examField(page, 'exam-id').fill('midterm-2');
      await openExportView(page);
      await expect(exportReasons(page)).toHaveCount(1);
      await at('author-export');
      return;
    }
  }
}
