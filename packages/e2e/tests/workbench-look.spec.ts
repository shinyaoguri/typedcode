import { expect, test, type Locator, type Page } from '@playwright/test';
import { editorGroup, openAuthorFolder, openFromExplorer, tab, TWO_PROBLEMS } from './helpers/author.js';
import { writeFrozenProof } from './helpers/frozenProofs.js';
import { settle } from './helpers/uiTour.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 検証 Web と作問画面 (`/author`) の枠の色が、VS Code の標準テーマ (Dark Modern / Light Modern) の値と一致すること (#1432)。
 *
 * - アクティビティバー・サイドバー・エディタの地・選ばれたタブとその上端の線・ステータスバーの、計算後の色 (明暗の両方)
 * - ステータスバーの左端に、アプリの名前が青い項目で出る
 * - アイコンが VS Code の Codicons で、大きさが 16px (左端のバーだけ 24px)。動きを減らす設定では、回る印が止まる (#1446)
 * - 画面の上端の色の線と、色の付いた札 (`.feature-badge`) が無い
 *
 * 色の決まりと出典は packages/app-ui/docs/workbench-look.md。ここの値は CSS から読まずに書き写す (同じ間違いを両側に作らない)。
 * 見た目そのものは比べない (ADR-0034)。目で見る証跡は shots.spec.ts。
 */

const THEMES = {
  dark: { bar: '#181818', editor: '#1f1f1f', border: '#2b2b2b', accent: '#0078d4', statusText: '#cccccc' },
  light: { bar: '#f8f8f8', editor: '#ffffff', border: '#e5e5e5', accent: '#005fb8', statusText: '#3b3b3b' },
} as const;

/** 要素の計算後の色を 16 進で返す。背景が透明なら、後ろに見えている祖先の色 */
function color(target: Locator, property: 'background-color' | 'color', pseudo?: '::before'): Promise<string> {
  return target.evaluate(
    (start, { property, pseudo }) => {
      const painted = (value: string) => value !== 'transparent' && value !== 'rgba(0, 0, 0, 0)';
      let element: Element | null = start;
      let value = getComputedStyle(start, pseudo).getPropertyValue(property);
      while (!pseudo && property === 'background-color' && !painted(value) && element?.parentElement) {
        element = element.parentElement;
        value = getComputedStyle(element).getPropertyValue(property);
      }
      const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
      return rgb
        ? `#${rgb
            .slice(1)
            .map((part) => Number(part).toString(16).padStart(2, '0'))
            .join('')}`
        : value;
    },
    { property, pseudo }
  );
}

interface Workbench {
  sidebar: Locator;
  editor: Locator;
  activeTab: Locator;
  name: string;
}

async function expectStandardLook(
  page: Page,
  theme: keyof typeof THEMES,
  { sidebar, editor, activeTab, name }: Workbench
): Promise<void> {
  const expected = THEMES[theme];
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  // タブの上に残ったポインタの hover と、色の transition の途中を測らない
  await page.mouse.move(640, 500);
  await settle(page);

  const statusbar = page.locator('.statusbar');
  const activitybar = page.locator('.activitybar');
  const remote = statusbar.locator('.status-remote');
  await expect(sidebar).toBeVisible();
  await expect(activeTab).toBeVisible();

  expect.soft(await color(activitybar, 'background-color'), 'activity bar').toBe(expected.bar);
  expect.soft(await color(sidebar, 'background-color'), 'side bar').toBe(expected.bar);
  expect.soft(await color(statusbar, 'background-color'), 'status bar').toBe(expected.bar);
  expect.soft(await color(statusbar, 'color'), 'status bar text').toBe(expected.statusText);
  expect.soft(await color(editor, 'background-color'), 'editor').toBe(expected.editor);
  expect.soft(await color(activeTab, 'background-color'), 'selected tab').toBe(expected.editor);
  expect
    .soft(await color(activeTab, 'background-color', '::before'), 'top line of the selected tab')
    .toBe(expected.accent);
  expect
    .soft(
      await activeTab.evaluate((el) => getComputedStyle(el, '::before').height),
      'top line of the selected tab: width'
    )
    .toBe('1px');
  for (const [bar, side] of [
    [activitybar, 'borderRightColor'],
    [sidebar, 'borderRightColor'],
  ] as const) {
    const border = await bar.evaluate((el, side) => getComputedStyle(el)[side], side);
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(expected.border.slice(at, at + 2), 16));
    expect.soft(border, 'border between the bars').toBe(`rgb(${r}, ${g}, ${b})`);
  }

  // アプリの色の線と札は無い。どのアプリかは、ステータスバーの左端の青い項目が示す
  await expect.soft(page.locator('.feature-badge')).toHaveCount(0);
  expect
    .soft(await page.locator('body').evaluate((body) => getComputedStyle(body, '::before').content), 'top strip')
    .toBe('none');
  await expect(remote).toHaveText(name);
  expect.soft(await color(remote, 'background-color'), 'app name').toBe(expected.accent);
  expect.soft(await color(remote, 'color'), 'app name: text').toBe('#ffffff');
  expect.soft((await remote.boundingBox())?.x, 'app name: at the left end').toBe(0);
  expect.soft((await remote.boundingBox())?.height, 'app name: as tall as the bar').toBe(22);
}

/** 見えているアイコンが全部 Codicons の文字で、VS Code と同じ大きさであること */
async function expectCodicons(page: Page): Promise<void> {
  const icons = await page.locator('i:visible').evaluateAll((elements) =>
    elements.map((el) => ({
      icon: el.className,
      family: getComputedStyle(el).fontFamily,
      empty: ['none', 'normal'].includes(getComputedStyle(el, '::before').content),
      hidden: el.getAttribute('aria-hidden'),
      size: getComputedStyle(el).fontSize,
      inBar: el.closest('.activitybar') !== null,
    }))
  );
  expect(icons.length).toBeGreaterThan(10);
  const drawn = ({ inBar }: { inBar: boolean }) => ({
    family: 'codicon',
    empty: false,
    hidden: 'true',
    size: inBar ? '24px' : '16px',
  });
  expect(icons).toEqual(icons.map((icon) => ({ ...icon, ...drawn(icon) })));

  // 共有の CSS と Monaco の CSS のどちらにも負けずに止まること
  const animation = () =>
    page.locator('.statusbar').evaluate((bar) => {
      const icon = bar.appendChild(document.createElement('i'));
      icon.className = 'codicon codicon-loading codicon-modifier-spin';
      const name = getComputedStyle(icon).animationName;
      icon.remove();
      return name;
    });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await animation()).toBe('codicon-spin');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await animation()).toBe('none');
}

test.use({ locale: 'en-US' });

for (const theme of ['dark', 'light'] as const) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme });

    test(`verify (${theme}): the workbench has the colors and the icons of VS Code and no color of its own`, async ({
      page,
    }) => {
      const web = new VerifyWebApp(page);
      await web.open('fast');
      await web.load([writeFrozenProof('casual', test.info().outputPath('frozen'), 'v2_proof.json')]);
      await web.readVerdict('v2_proof.json');
      await expectStandardLook(page, theme, {
        sidebar: page.locator('#sidebar'),
        editor: page.locator('#code-preview'),
        activeTab: page.locator('#tabbar .tab[data-active="true"]'),
        name: 'TypedCode Verify',
      });
      await expectCodicons(page);
    });

    test(`/author (${theme}): the workbench has the colors and the icons of VS Code and no color of its own`, async ({
      page,
    }) => {
      // /author は OS の配色を見ない (main.ts。既定は暗いテーマ)
      await page.addInitScript((theme) => localStorage.setItem('typedcode-theme', theme), theme);
      await openAuthorFolder(page, 'workbench-look', TWO_PROBLEMS);
      await openFromExplorer(page, 'p1.md');
      await expectStandardLook(page, theme, {
        sidebar: page.locator('#author-explorer'),
        editor: editorGroup(page).locator('.monaco-editor-background').first(),
        activeTab: tab(page, 'p1.md'),
        name: 'TypedCode Author',
      });
      await expectCodicons(page);
    });
  });
}
