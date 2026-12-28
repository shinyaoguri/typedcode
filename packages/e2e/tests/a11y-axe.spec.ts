import { readFileSync, writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { diffA11y, expectNoNewA11yViolations, expectReadable, scanA11y, scanContrast } from './helpers/a11y.js';
import { EditorApp } from './helpers/app.js';
import { editorGroup, openAuthorFolder, openFromExplorer } from './helpers/author.js';
import {
  type FrozenProofJson,
  writeFrozenExamPackage,
  writeFrozenLegacyCasual,
  writeFrozenProof,
} from './helpers/frozenProofs.js';
import { clickSettingsItem, waitDialogOpen } from './helpers/scenario.js';
import { writeScreenshotSubmission } from './helpers/screenshotSubmission.js';
import { statusbarStates } from './helpers/statusbarStates.js';
import { FLOW_SCREENS, TOUR_FLOWS, blockExternalRequests, settle, walkTour } from './helpers/uiTour.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * a11y の退行検査 (#728 / #346 PR 6)。対象画面 (helpers/uiTour.ts) を明暗の両方のテーマで巡り、各画面に axe をかけて、
 * 既知違反の基準 (helpers/a11yBaseline.ts) から増えていないことを見る。
 *
 * 基準は表示言語 en で取ったものなので、表示言語は en に固定する (基準の selector は title の文言に依存しない。#739)。
 * axe が通ることはスクリーンリーダーで実際に操作できることの確認ではない (#305。docs は packages/e2e/README.md)。
 *
 * `helpers/uiTour.ts` の `walkTour` が対象画面 (各モードの ready・About・共通ダイアログ・検証 Web の初期 / 結果) を巡る
 * (localhost 以外への通信は止める)。基準は rule + セレクタ + 画面 + Issue で持つ (`helpers/a11yBaseline.ts`)。
 * 負の対照を 1 本持つ (aria-label と dialog role を外すと新規違反として報告される)。
 * 基準の作り直しは README の「a11y・i18n・レイアウトの検査」。
 *
 * 巡回が通らない状態は、文字のコントラスト (color-contrast) だけを測る (#971): ステータスバーの保存と実行環境の状態
 * (帯の色が変わるモードごと。helpers/statusbarStates.ts) と、検証 Web の結果カード (バッジと、イベントへ移る番号のボタン)。
 * ほかに (#1301)、読めなかった proof の進捗画面と、検証に失敗した proof の結果カードの理由・注意、操作ログ、規約の中のリンク、`/author` のコードのコメント、
 * コードの行番号 (エディタ・`/author`・検証 Web。#1489)。
 * 下のパネルの 4 つのタブ・タイムライン・右のサイドバー (#1442) は、すべての検査を通す。
 * どれも、axe が測れずに (incomplete で) 緑になっていないことも確かめる。結果カードの見出しの順 (heading-order) は、カードをすべて
 * 開いた状態で見る。
 */

/** JSON として読めず、結果ではなくエラーの付いた進捗画面が残る proof (読めた proof は、欄を欠いていても結果画面になる。#1312) */
function writeUnreadableProof(path: string): string {
  writeFileSync(path, '{"proof":');
  return path;
}

/** ハッシュチェーンが途中で切れていて、署名の鍵の登録も無い proof。失敗の理由の表示が一度に出る */
function writeFailedProof(outDir: string): string {
  return writeFrozenLegacyCasual(outDir, 'failed_proof.json', (proof) => {
    const event = proof.proof.events[6] as unknown as { timestamp: number };
    event.timestamp += 1;
  });
}

test.use({ locale: 'en-US' });

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} theme`, () => {
    // OS の配色の設定で選ぶ (テーマを保存していない利用者と同じ経路。shared の BaseThemeManager)。ダイアログが開いていて
    // 設定メニューを押せない画面も巡るので、メニューの切替 (scenarios/theme-locale.spec.ts) は使わない
    test.use({ colorScheme: theme });

    const expectTheme = (page: Page) => expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    for (const flow of TOUR_FLOWS) {
      test(`${flow} (${theme}): no axe violation beyond the known baseline on ${FLOW_SCREENS[flow].join(', ')}`, async ({
        page,
      }) => {
        await walkTour(page, flow, async (screen) => {
          await expectTheme(page);
          await expectNoNewA11yViolations(page, screen);
        });
      });
    }

    for (const mode of ['casual', 'class', 'assignment', 'exam'] as const) {
      test(`${mode} (${theme}): the status bar text stays readable in every save and runtime state`, async ({
        page,
      }) => {
        const app = new EditorApp(page);
        if (mode === 'casual') {
          await blockExternalRequests(page);
          await app.openCasualFresh();
        } else {
          // この 3 つの流れは、編集できる画面で終わる
          await walkTour(page, mode, async () => {});
        }
        await expectTheme(page);
        await app.waitForSynced();

        for (const state of statusbarStates(app)) {
          await test.step(state.name, async () => {
            await expect(async () => {
              await state.enter();
              await settle(page);
              const { violations, measured } = await scanContrast(page, '.statusbar');
              // 測っている間にアプリが状態を書き戻していたら、測り直す
              expect(await state.holds()).toBe(true);
              expect.soft(violations, `${state.name}: too little contrast`).toEqual([]);
              expect
                .soft(
                  measured.some((html) => html.includes(`id="${state.textId}"`)),
                  `${state.name}: axe measured #${state.textId}`
                )
                .toBe(true);
            }).toPass({ timeout: 30_000 });
          });
        }
      });
    }

    test.describe('result cards', () => {
      // カードは内側でスクロールする箱の中にあり、箱の外に隠れた分を axe は測らない。すべて収まる高さにし、下のパネルも広げて見る
      test.use({ viewport: { width: 1280, height: 6000 } });

      test(`verify (${theme}): the text of the result cards stays readable in every badge state`, async ({ page }) => {
        const outDir = test.info().outputPath('frozen');
        const paths = {
          // 操作の記録の番号のボタンと、成功・未評価のバッジ
          'v2_proof.json': writeFrozenProof('casual', outDir, 'v2_proof.json'),
          // 分析の根拠へ移るボタン
          'exam_proof.json': writeFrozenProof('exam', outDir, 'exam_proof.json'),
          // 注意のバッジ (言語の切り替えの履歴を導けない)
          'language_proof.json': writeFrozenProof('casual', outDir, 'language_proof.json', (proof) => {
            const declared = proof.proof.events.find((event) => event.type === 'languageSet')!;
            declared.data = { language: 'not a language' };
          }),
          // 失敗のバッジ
          'broken_proof.json': writeFrozenProof('casual', outDir, 'broken_proof.json', (proof) => {
            const edited = proof.proof.events.find((event) => event.type === 'contentChange') as unknown as {
              edit: { kind: string };
            };
            edited.edit.kind = 'suggest';
          }),
        };
        const web = new VerifyWebApp(page);
        await web.open('fast');
        await expectTheme(page);
        await web.load(Object.values(paths));

        const badgeStates = new Set<string>();
        for (const name of Object.keys(paths)) {
          await web.readVerdict(name);
          await web.openAllCards();
          await web.growPanel();

          const badges = page.locator('.result-card-badge:visible');
          const jumps = page.locator('.process-moment-jump:visible');
          let jumpsShown = 0;
          await web.eachPanelView(async (view) => {
            await settle(page);
            const at = `${name} (${view})`;
            const { violations, measured } = await scanContrast(page);
            expect.soft(violations, `${at}: too little contrast`).toEqual([]);
            const measuredWith = (className: string) => measured.filter((html) => html.includes(`class="${className}`));
            expect.soft(measuredWith('result-card-badge'), `${at}: every badge`).toHaveLength(await badges.count());
            expect.soft(measuredWith('process-moment-jump'), `${at}: every jump`).toHaveLength(await jumps.count());
            jumpsShown += await jumps.count();
            for (const className of await badges.evaluateAll((els) => els.map((el) => el.className))) {
              badgeStates.add(className.replace('result-card-badge ', ''));
            }
          });
          expect(jumpsShown, `${name}: jump buttons are shown`).toBeGreaterThan(0);
          // 再生して見る場所の候補 (#1019) の文字も測っている
          await expect(
            page.locator('.replay-candidate-details').first(),
            `${name}: candidates are shown`
          ).toBeVisible();
        }
        expect([...badgeStates].sort()).toEqual(['error', 'pending', 'success', 'warning']);
      });

      test(`verify (${theme}): the four tabs of the panel, the timeline and the right sidebar have no axe violation`, async ({
        page,
      }) => {
        const web = new VerifyWebApp(page);
        await web.open('fast');
        await expectTheme(page);
        await web.load([
          writeFrozenProof('casual', test.info().outputPath('frozen'), 'v2_proof.json'),
          await writeScreenshotSubmission('shots', 400),
        ]);
        for (const name of ['v2_proof.json', 'shots_proof.json']) {
          await web.readVerdict(name);
          await web.openAllCards();
          await web.growPanel();
          await expect(page.locator('#result-side')).toBeVisible();
          await expect(page.locator('#timeline')).toBeVisible();
          await web.eachPanelView(async (view) => {
            await settle(page);
            expect.soft(await scanA11y(page), `${name} (${view})`).toEqual([]);
          });
          // 帯の図の行の名前・数・目盛りと、節目の文字を測っている
          await expectReadable(page, name, '#app', [
            '.lanes-label-text',
            '.lanes-count',
            '.lanes-tick',
            '.timeline-kind',
            '.timeline-time',
            '.side-section-title',
            '.side-note',
          ]);
        }
      });

      test(`verify (${theme}): the progress screen of a proof that could not be read stays readable in every step state`, async ({
        page,
      }) => {
        const web = new VerifyWebApp(page);
        await web.open('fast');
        await expectTheme(page);
        expect(
          (await web.load([writeUnreadableProof(test.info().outputPath('unreadable_proof.json'))])).map(
            (file) => file.status
          )
        ).toEqual(['error']);
        await web.selectFile('unreadable_proof.json');

        const screen = '.verification-progress';
        await expectReadable(page, 'failed', screen, [
          '#vp-title-text',
          '#vp-filename',
          '#vp-overall-percent',
          '#vp-overall-time',
          '.vp-step-label',
          '.vp-step-desc',
          '#vp-detail-text',
        ]);

        // 失敗した段階 (chain) の行は、予備の検証に進んだときだけ見える。検証中・完了は止めておけない。
        // どれも VerificationProgressView が付けるのと同じ属性を付けて作る
        for (const status of ['running', 'success', 'error']) {
          await page.locator('#vp-step-chain').evaluate((step, status) => {
            (step as HTMLElement).style.display = '';
            (step as HTMLElement).dataset.status = status;
            step.querySelector('.vp-step-status')!.textContent = status;
          }, status);
          await expectReadable(page, status, screen, ['.vp-step-label', '#vp-status-chain']);
        }
      });

      test(`verify (${theme}): the reasons, warnings and evidence in the opened result cards stay readable`, async ({
        page,
      }) => {
        const outDir = test.info().outputPath('frozen');
        const web = new VerifyWebApp(page);
        await web.open('fast');
        await expectTheme(page);
        await web.load([writeFailedProof(outDir), writeFrozenProof('exam', outDir, 'exam_proof.json')]);
        // 右のサイドバーのカードと、下のパネルの「確かめた根拠」のカードを一度に見る
        const cards = '#result-content';

        await web.selectFile('failed_proof.json');
        await web.openPanelView('evidence');
        await web.growPanel();
        await web.openAllCards();
        await expectReadable(page, 'failed proof', cards, [
          '.chain-error-header > span',
          '#chain-error-message',
          '#anchoring-reason.text-danger',
          '.anchoring-key-status.warning',
          '.anchoring-failure-item',
          '.analysis-severity.warning',
          '.analysis-analyzer',
        ]);

        // 凍結 proof では出せない注意と失敗 (失効した鍵・署名の無い末尾・事後の一括署名の疑いは新しい署名が、分析の失敗は壊れた
        // 分析器が要る)。ResultPanel と AnalysisReportCard が付けるのと同じクラスを付けて作る
        await page.locator(cards).evaluate((root) => {
          const q = (selector: string) => root.querySelector<HTMLElement>(selector)!;
          q('#anchoring-warning-row').style.display = 'flex';
          q('#anchoring-warning').textContent = 'The last 3 events are not covered by a signature';
          q('.anchoring-key-status').className = 'anchoring-key-status error';
          q('.anchoring-failure-item').className = 'anchoring-warning-item';
          q('.analysis-analyzer').className = 'analysis-analyzer unavailable';
        });
        await expectReadable(page, 'warnings', cards, [
          '#anchoring-warning.text-warning',
          '.anchoring-key-status.error',
          '.anchoring-warning-item',
          '.analysis-analyzer.unavailable',
        ]);

        await web.selectFile('exam_proof.json');
        await web.openAllCards();
        await expectReadable(page, 'signed proof', cards, [
          '.anchoring-key-status.success',
          '.anchoring-detail-note',
          '.anchoring-verdict.success',
          '.anchoring-detail-success',
        ]);
        await page.locator('.anchoring-verdict').evaluate((verdict) => {
          verdict.setAttribute('class', 'anchoring-verdict warning');
        });
        await expectReadable(page, 'post-hoc signing suspected', cards, ['.anchoring-verdict.warning']);

        // 別の問題パッケージを渡した試験の束縛
        const otherPackage = writeFrozenExamPackage(outDir, 'other.package.json', (pkg) => {
          pkg.deadline = '2099-01-01T00:00:00.000Z';
        });
        await web.selectFile('exam_proof.json');
        await web.loadExamPackage(otherPackage);
        await expect(page.locator('#exam-reason')).toBeVisible();
        await web.openAllCards();
        await expectReadable(page, 'exam binding failed', cards, [
          '#exam-root.text-success',
          '#exam-signature.text-danger',
          '#exam-reason.text-danger',
        ]);
      });
    });

    test.describe('other texts', () => {
      // 内側でスクロールする箱の外に隠れた分と、操作ログの折り返した行を axe は測らないので、すべて収まる大きさで見る
      test.use({ viewport: { width: 1920, height: 6000 } });

      test(`casual (${theme}): every kind of row in the operation log stays readable, hovered or not`, async ({
        page,
      }) => {
        await blockExternalRequests(page);
        const app = new EditorApp(page);
        await app.openCasualFresh();
        await expectTheme(page);
        await app.typeCode('int a;\n');
        await page.keyboard.press('Backspace');
        await app.simulateFocusLossAndReturn();
        await app.waitForSynced();
        await page.locator('#toggle-log-btn').click();
        await expect(page.locator('#log-viewer')).toHaveAttribute('data-open', 'true');

        // 外部入力と、画面共有の撮影 (開いたもの) の行は、LogViewer が付けるのと同じクラスで作る。フォーカスの変化の件数は、
        // axe が 1 文字の文字を測らないので 2 桁にする
        await page.locator('#log-entries').evaluate((list) => {
          const plain = list.querySelector('.log-entry:not(.log-entry-grouped)')!;
          for (const className of ['log-type-externalInput', 'log-entry-screenshot expanded']) {
            const row = plain.cloneNode(true) as HTMLElement;
            row.className = `log-entry ${className}`;
            list.append(row);
          }
          list.lastElementChild!.insertAdjacentHTML(
            'beforeend',
            '<div class="log-entry-screenshot-preview"><div class="log-entry-screenshot-info">1280x720</div></div>'
          );
          for (const count of list.querySelectorAll('.log-entry-count')) count.textContent = '12';
        });

        const log = '#log-entries';
        const texts = ['.log-entry-index', '.log-entry-time', '.log-entry-type', '.log-entry-description'];
        await expectReadable(page, 'not hovered', log, [
          ...texts,
          '.log-entry-details',
          '.log-entry-count',
          '.log-entry-screenshot-info',
        ]);
        // 行の地の色は、ポインタを載せると変わる
        for (const [row, text] of [
          ['.log-type-languageSet', '.log-entry-hash'],
          ['.log-type-externalInput', '.log-entry-hash'],
          ['.log-entry-screenshot', '.log-entry-hash'],
          ['.log-entry-keyinput', '.log-entry-subcounts'],
          ['.log-entry-enter', '.log-entry-subcounts'],
          ['.log-entry-delete', '.log-entry-subcounts'],
          ['.log-entry-mouseinput', '.log-entry-subcounts'],
          ['.log-type-focusChange', '.log-entry-type'],
        ] as const) {
          await page.locator(`${log} ${row}`).last().hover();
          await expectReadable(page, `${row} hovered`, `${log} ${row}:hover`, [text]);
        }
      });

      test(`class (${theme}): the links in the terms of use stay readable`, async ({ page }) => {
        await blockExternalRequests(page);
        const app = new EditorApp(page);
        await app.openModeFresh('class', { acceptTerms: false, waitReady: false });
        await waitDialogOpen(app, 'terms');
        await expectTheme(page);
        for (const summary of await page.locator('#terms-modal summary').all()) await summary.click();
        await expectReadable(page, 'terms', '#terms-modal .modal-dialog', [
          '.terms-accordion-content a',
          '.terms-accordion-content li',
        ]);
      });

      test(`/author (${theme}): code comments stay readable, also after switching the theme back and forth`, async ({
        page,
      }) => {
        // /author は OS の配色を見ない (main.ts。既定は暗いテーマ)
        await page.addInitScript((theme) => localStorage.setItem('typedcode-theme', theme), theme);
        await openAuthorFolder(page, 'contrast', {
          'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: comment\nstatement: p1.md\nsolutions: [p1.c]\n',
          'p1.md': '# comment\n',
          // コメントだけの 1 行にして、どの要素がコメントかを取り違えないようにする
          'p1.c': '// comment',
        });
        await openFromExplorer(page, 'p1.c');
        const expectComment = async (state: string) => {
          await expectTheme(page);
          await expect(editorGroup(page).locator('.monaco-editor').first()).toHaveClass(
            theme === 'dark' ? /(^| )vs-dark( |$)/ : /(^| )vs( |$)/
          );
          await expectReadable(page, state, '#author-groups', ['.view-line [class^="mtk"]']);
        };
        await expectComment('opened');
        await clickSettingsItem(page, 'author-theme-toggle');
        await clickSettingsItem(page, 'author-theme-toggle');
        await expectComment('switched back');
      });

      // axe は 1 文字の文字を測らないので、10 行目からの行番号を見る (#1489)
      test(`(${theme}): the line numbers of the editor, /author and verify stay readable`, async ({ page }) => {
        const lines = Array.from({ length: 12 }, (_, i) => `// ${i + 1}`);
        await blockExternalRequests(page);

        // カーソルは最後の行にあるので、選んでいる行の番号も測る
        const monacoNumbers = ['.line-numbers.active-line-number', 'div:nth-child(n + 10) > .line-numbers'];
        const app = new EditorApp(page);
        await app.openCasualFresh();
        await expectTheme(page);
        await app.typeCode(lines.join('\n'));
        await expectReadable(page, 'editor', '.monaco-editor .margin', monacoNumbers);

        await page.addInitScript((theme) => localStorage.setItem('typedcode-theme', theme), theme);
        await openAuthorFolder(page, 'line-numbers', {
          'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: lines\nstatement: p1.md\nsolutions: [p1.c]\n',
          'p1.md': '# lines\n',
          'p1.c': lines.join('\n'),
        });
        await openFromExplorer(page, 'p1.c');
        await expectTheme(page);
        await editorGroup(page).locator('.view-line').last().click();
        await expectReadable(page, '/author', '#author-groups .monaco-editor .margin', monacoNumbers);

        // コードの表示と、同梱ソースと証明の中身の違いの表示 (増えた行・減った行・同じ行)
        const zip = new JSZip();
        const proof = JSON.parse(
          readFileSync(writeFrozenProof('exam', test.info().outputPath('frozen'), 'long_proof.json'), 'utf-8')
        ) as FrozenProofJson;
        zip.file('long_proof.json', JSON.stringify({ ...proof, filename: 'long', content: lines.join('\n') }));
        zip.file('long.c', [...lines.slice(0, 11), '// changed'].join('\n'));
        const zipPath = test.info().outputPath('long.zip');
        writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }));
        const web = new VerifyWebApp(page);
        await web.open('fast');
        await expectTheme(page);
        await web.load([zipPath]);
        await web.readVerdict('long_proof.json');
        await expectReadable(page, 'verify', '#code-preview', ['.code-line:nth-child(n + 10) .line-number']);
        await web.selectFile('long.c');
        await expectReadable(page, 'verify: difference', '.diff-view', [
          '.diff-unchanged:nth-child(n + 10) .diff-line-number',
          '.diff-added .diff-line-number',
          '.diff-removed .diff-line-number',
        ]);
      });
    });
  });
}

test('verify: the headings of the opened result cards never skip a level', async ({ page }) => {
  const outDir = test.info().outputPath('frozen');
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([writeFrozenProof('exam', outDir, 'exam_proof.json'), writeFailedProof(outDir)]);
  for (const name of ['exam_proof.json', 'failed_proof.json']) {
    await web.selectFile(name);
    await web.openAllCards();
    await web.eachPanelView(async (view) => {
      await settle(page);
      await expect(page.locator('.analysis-coverage-title')).toBeVisible();
      if (view === 'evidence') await expect(page.locator('.anchoring-detail-heading').first()).toBeVisible();
      const skipped = (await scanA11y(page)).filter((violation) => violation.rule === 'heading-order');
      expect.soft(skipped, `${name} (${view})`).toEqual([]);
    });
  }
});

// 負の対照: 検査が効いていること。About ダイアログの閉じるボタンから名前 (aria-label) を、ダイアログから
// role を外すと、どちらも基準に無い新しい違反として拾われる。
test('the axe check reports a dropped aria-label and a dropped dialog role as new violations', async ({ page }) => {
  await blockExternalRequests(page);
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await page.locator('#settings-btn').click();
  await page.locator('#about-btn').click();
  await page.locator('.modal-about[role="dialog"]').waitFor({ state: 'visible' });
  await settle(page);
  expect(
    diffA11y('casual-about', await scanA11y(page)).unexpected,
    'the unmodified dialog is within the baseline'
  ).toEqual([]);

  const closeBtn = page.locator('.modal-about .modal-close-btn');
  const label = await closeBtn.getAttribute('aria-label');
  await closeBtn.evaluate((el) => el.removeAttribute('aria-label'));
  const unnamed = diffA11y('casual-about', await scanA11y(page)).unexpected;
  expect(unnamed.map((v) => `${v.rule} ${v.target}`)).toContain('button-name .modal-close-btn');
  await closeBtn.evaluate((el, value) => el.setAttribute('aria-label', value), label ?? '');

  // role の無い div に aria-modal / aria-labelledby が残る (= dialog として読み上げられない)
  await page.locator('.modal-about[role="dialog"]').evaluate((el) => el.removeAttribute('role'));
  const roleless = diffA11y('casual-about', await scanA11y(page)).unexpected;
  expect(roleless.map((v) => `${v.rule} ${v.target}`)).toContain('aria-allowed-attr .modal-about');
});
