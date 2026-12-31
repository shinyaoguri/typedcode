import { expect, test, type Locator, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { editorGroup, explorerItem, openAuthorFolder, openFromExplorer, tab, TWO_PROBLEMS } from './helpers/author.js';
import { setBuildVersion } from './helpers/buildVersion.js';
import { writeFrozenProof } from './helpers/frozenProofs.js';
import { startRun, waitOutcome } from './helpers/cExecution.js';
import { openRunArgsDialog, showTerminal } from './helpers/runArgs.js';
import { dropFileOnWorkbench, loadClassPackage, openSelfReviewForExport, templateYaml } from './helpers/scenario.js';
import { settle } from './helpers/uiTour.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 左端のバーと設定メニューが、editor・作問画面・検証 Web で同じ見た目と動きであること (#1551。下の `readBar` と `readMenu`)。
 *
 * 検証 Web と作問画面 (`/author`) の枠の色が、VS Code の標準テーマ (Dark Modern / Light Modern) の値と一致すること (#1432)。
 *
 * - アクティビティバー・サイドバー・エディタの地・選ばれたタブとその上端の線・ステータスバーの、計算後の色 (明暗の両方)
 * - ステータスバーの左端に、アプリの名前が青い項目で出る
 * - アイコンが VS Code の Codicons で、大きさが 16px (左端のバーだけ 24px)。動きを減らす設定では、回る印が止まる (#1446)
 * - 画面の上端の色の線と、色の付いた札 (`.feature-badge`) が無い
 *
 * エディタの日時とアプリの名前が下のバーにあること (#1554)。上端のバーは titlebar.spec.ts (#1636)。
 *
 * ボタンと入力欄の高さ・角丸・文字・色と、キーボードのフォーカスの枠が、3 つのアプリで同じであること (#1558。下の `readControls`)。
 *
 * サイドバーの見出し・ファイルのタブ・下のパネルのタブ・件数の印が、3 つのアプリで同じであること (#1561。下の
 * `expectSharedPanes`)。
 *
 * ダイアログの枠 (幕・箱・見出し・中身・ボタンの列) が、3 つのアプリで同じで、低い画面でもボタンに届くこと (#1563。下の
 * `expectSharedDialog`)。
 *
 * 練習・授業・課題のエディタの枠も同じ色で、赤い線とステータスバーは試験だけにあること。上端の帯 (知らせ・規約の通知・beta の
 * 印) が同じ枠であること (#1565)。
 *
 * ターミナルがテーマに従い、ハッシュと版の値が等幅で出ること (#1567)。CSS に直接書いた色と、定義の無い変数は、app-ui の
 * ユニットテスト (styleVariables.test.ts) が見る。
 *
 * 色の決まりと出典は packages/app-ui/docs/workbench-look.md。ここの値は CSS から読まずに書き写す (同じ間違いを両側に作らない)。
 * 見た目そのものは比べない (ADR-0034)。目で見る証跡は shots.spec.ts。
 */

const THEMES = {
  dark: { bar: '#181818', editor: '#1f1f1f', border: '#2b2b2b', accent: '#0078d4', statusText: '#cccccc' },
  light: { bar: '#f8f8f8', editor: '#ffffff', border: '#e5e5e5', accent: '#005fb8', statusText: '#3b3b3b' },
} as const;

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;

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

/** 左端のバーの決まり。色のほかは明暗で同じ */
const BAR = {
  dark: { icon: '#868686', active: '#d7d7d7' },
  light: { icon: '#616161', active: '#1f1f1f' },
} as const;

/** 左端のバーの、見えている項目ごとの見た目と、選ばれた項目の線・フォーカスの枠・名前の札 */
async function readBar(page: Page) {
  await page.mouse.move(640, 500);
  await settle(page);
  const items = page.locator('.activitybar-item:visible');
  const looks = [];
  for (const item of await items.all()) {
    const box = await item.boundingBox();
    const icon = await item.locator('i').evaluate((el) => {
      const { fontFamily, fontSize } = getComputedStyle(el);
      return `${fontFamily} ${fontSize}`;
    });
    looks.push({ size: `${box?.width}x${box?.height}`, icon, color: await color(item, 'color') });
  }
  const active = page.locator('.activitybar-item.active');
  const line = await active.evaluate((el) => getComputedStyle(el, '::before').width);

  const settings = page.locator('#settings-btn');
  await settings.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(settings).toBeFocused();
  const focus = await settings.evaluate((el) => {
    const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(el);
    return `${outlineStyle} ${outlineWidth} ${outlineOffset}`;
  });

  await active.hover();
  const label = () =>
    active.evaluate((el) => {
      const { content, opacity } = getComputedStyle(el, '::after');
      return { opacity, named: content === JSON.stringify(el.getAttribute('title')) };
    });
  await expect.poll(label, 'label of the hovered item').toEqual({ opacity: '1', named: true });

  return {
    activeLook: looks[0],
    otherLooks: [...new Set(looks.slice(1).map((look) => JSON.stringify(look)))].map((look) => JSON.parse(look)),
    line: { width: line, color: await color(active, 'background-color', '::before') },
    focus,
    bottom: await page
      .locator('.activitybar-bottom .activitybar-item:visible')
      .evaluateAll((els) => els.map((e) => e.id)),
  };
}

/** 設定メニューの位置と寸法、開閉の伝え方。Escape で閉じ、フォーカスが歯車に戻る */
async function readMenu(page: Page) {
  const settings = page.locator('#settings-btn');
  const menu = page.locator('#settings-dropdown');
  await expect(settings).toHaveAttribute('aria-expanded', 'false');
  await settings.click();
  await expect(menu).toBeVisible();
  await expect(settings).toHaveAttribute('aria-expanded', 'true');
  await settle(page);
  const [button, box] = [await settings.boundingBox(), await menu.boundingBox()];
  const look = await menu.evaluate((el) => {
    const { padding, borderRadius, boxShadow, fontFamily } = getComputedStyle(el);
    const items = [...el.querySelectorAll('.dropdown-item')].filter((item) => item.getClientRects().length > 0);
    const [first] = items;
    return {
      padding,
      borderRadius,
      boxShadow,
      heights: [...new Set(items.map((item) => item.getBoundingClientRect().height))],
      sameFont: items.every((item) => getComputedStyle(item).fontFamily === fontFamily),
      fontSize: first && getComputedStyle(first).fontSize,
      // 並びの初めの 2 つは、どのアプリでも表示言語とテーマ
      first: items.slice(0, 2).map((item) => item.querySelector('i')?.className),
    };
  });
  await menu.locator('.dropdown-item').first().focus();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(settings).toHaveAttribute('aria-expanded', 'false');
  await expect(settings).toBeFocused();
  return {
    ...look,
    fromButton: button &&
      box && { left: box.x - (button.x + button.width), bottom: box.y + box.height - (button.y + button.height) },
  };
}

async function expectSharedBar(page: Page, theme: keyof typeof THEMES): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  const look = { size: '48x48', icon: 'codicon 24px' };
  expect(await readBar(page)).toEqual({
    activeLook: { ...look, color: BAR[theme].active },
    otherLooks: [{ ...look, color: BAR[theme].icon }],
    line: { width: '2px', color: THEMES[theme].accent },
    focus: 'solid 1px -1px',
    bottom: ['settings-btn'],
  });
  expect(await readMenu(page)).toEqual({
    padding: '4px',
    borderRadius: '5px',
    boxShadow: `rgba(0, 0, 0, ${theme === 'dark' ? '0.5' : '0.15'}) 0px 2px 8px 0px`,
    heights: [24],
    sameFont: true,
    fontSize: '13px',
    first: ['codicon codicon-globe', 'codicon codicon-color-mode'],
    fromButton: { left: 0, bottom: 0 },
  });
}

/** ボタンと入力欄の決まり (#1558) */
const CONTROLS = {
  dark: {
    primary: { background: '#0078d4', color: '#ffffff', border: 'transparent' },
    secondary: { background: '#313131', color: '#cccccc', border: '#3c3c3c' },
    danger: { background: '#d13b3b', color: '#ffffff', border: 'transparent' },
    icon: { color: '#9d9d9d', on: '#cccccc' },
    input: { background: '#313131', color: '#cccccc', border: '#3c3c3c' },
  },
  light: {
    primary: { background: '#005fb8', color: '#ffffff', border: 'transparent' },
    secondary: { background: '#e5e5e5', color: '#3b3b3b', border: '#cecece' },
    danger: { background: '#d13b3b', color: '#ffffff', border: 'transparent' },
    icon: { color: '#616161', on: '#3b3b3b' },
    input: { background: '#ffffff', color: '#3b3b3b', border: '#cecece' },
  },
} as const;

type ControlKind = 'primary' | 'secondary' | 'danger' | 'icon' | 'input';

/** 見えているボタンと入力欄。等幅にするのは、コードを書く欄 (`.text-input-mono`) と時刻の並び (`.process-moment-jump`) だけ。コードを書く部品 (Monaco・ターミナル) が持つものと、見た目の無いファイル選択は除く */
const ANY_CONTROL = 'button:visible, input:not([type="file"]):visible, select:visible, textarea:visible';
const EMBEDDED = '.monaco-editor, .xterm';

/** 見えている共通の部品の見た目が決まりどおりで、どのボタンと入力欄も本文の書体とフォーカスの枠を持つ。見つけた種類を返す */
async function expectSharedControls(page: Page, theme: keyof typeof THEMES): Promise<ControlKind[]> {
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.mouse.move(0, 0);
  // フォーカスの枠は、最後の操作がキーボードのときだけ付く
  await page.keyboard.press('Shift');
  await settle(page);
  const controls = await page.locator(ANY_CONTROL).evaluateAll((elements, embedded) => {
    const hex = (value: string) => {
      const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value)?.slice(1);
      return rgb ? `#${rgb.map((part) => Number(part).toString(16).padStart(2, '0')).join('')}` : 'transparent';
    };
    const kindOf = (list: DOMTokenList) =>
      list.contains('icon-btn')
        ? 'icon'
        : list.contains('text-input')
          ? 'input'
          : ['primary', 'secondary', 'danger'].find((kind) => list.contains(`btn-${kind}`));
    const body = getComputedStyle(document.body).fontFamily;
    const before = document.activeElement;
    const read = (elements as HTMLElement[])
      .filter((el) => !el.closest(embedded))
      .map((el) => {
        const style = getComputedStyle(el);
        const { width, height } = el.getBoundingClientRect();
        const look = {
          name: `${el.tagName.toLowerCase()}#${el.id}.${el.className}`,
          kind: kindOf(el.classList) ?? null,
          text: el.matches('.icon-btn-text, textarea'),
          on: el.matches('.active, .icon-btn-primary, .layout-toggle, [aria-pressed="true"], [aria-expanded="true"]'),
          disabled: el.matches(':disabled, [aria-disabled="true"]'),
          width,
          height,
          radius: style.borderRadius,
          fontSize: style.fontSize,
          background: hex(style.backgroundColor),
          color: hex(style.color),
          border: hex(style.borderTopColor),
          sameFont: style.fontFamily === body || el.matches('.text-input-mono, .process-moment-jump'),
        };
        el.focus({ preventScroll: true });
        const focused = document.activeElement === el;
        const ring = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 1;
        const outline = `${style.outlineStyle} ${style.outlineWidth} ${style.outlineOffset} ${hex(style.outlineColor)}`;
        return { ...look, focused, ring, outline };
      });
    if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    return read;
  }, EMBEDDED);

  expect(controls.length).toBeGreaterThan(3);
  expect
    .soft(
      controls.filter((it) => !it.sameFont).map((it) => it.name),
      'font other than the body'
    )
    .toEqual([]);
  expect
    .soft(
      controls.filter((it) => it.focused && !it.ring).map((it) => it.name),
      'no focus ring'
    )
    .toEqual([]);

  const colors = CONTROLS[theme];
  const focusColor = THEMES[theme].accent;
  for (const it of controls) {
    if (it.kind === null || it.text || it.disabled) continue;
    const found = {
      height: it.height,
      radius: it.radius,
      fontSize: it.fontSize,
      color: it.color,
      ...(it.focused ? { focus: it.outline } : {}),
    };
    if (it.kind === 'icon') {
      const color = it.on ? colors.icon.on : colors.icon.color;
      const focus = `solid 1px -1px ${focusColor}`;
      expect
        .soft({ ...found, width: it.width }, it.name)
        .toEqual({ width: 22, height: 22, radius: '4px', fontSize: '12px', color, ...(it.focused ? { focus } : {}) });
      continue;
    }
    const kind = it.kind as Exclude<ControlKind, 'icon'>;
    // 入になっている切り替えのボタンは、primary と同じ色
    const look =
      kind === 'secondary' && it.on ? { ...colors.primary, border: colors.primary.background } : colors[kind];
    const focus = `solid 1px ${kind === 'input' ? '-1px' : '2px'} ${focusColor}`;
    expect
      .soft({ ...found, background: it.background, border: it.border }, it.name)
      .toEqual({ height: 26, radius: '4px', fontSize: '13px', ...look, ...(it.focused ? { focus } : {}) });
  }
  return [...new Set(controls.map((it) => it.kind as ControlKind | null))].filter((kind) => kind !== null).sort();
}

/** 見出し・ファイルのタブ・下のパネルのタブ・件数の印の、文字と地の色 */
const PANES = {
  dark: { text: '#cccccc', activeTab: '#ffffff', badge: '#616161 #f8f8f8' },
  light: { text: '#3b3b3b', activeTab: '#3b3b3b', badge: '#cccccc #3b3b3b' },
} as const;

/** 見えている見出しとタブが、どの画面でも決まりどおり。`parts` は、その画面に出ているはずの部品 */
async function expectSharedPanes(
  page: Page,
  theme: keyof typeof THEMES,
  parts: { title: number; tab: number; panelTab: number; badge: number }
): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.mouse.move(0, 0);
  await settle(page);
  const found = await page.evaluate(() => {
    const hex = (value: string) => {
      const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value)?.slice(1);
      return rgb ? `#${rgb.map((part) => Number(part).toString(16).padStart(2, '0')).join('')}` : 'transparent';
    };
    const read = (selector: string, look: (el: HTMLElement, style: CSSStyleDeclaration) => string) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((el) => el.checkVisibility() && el.getBoundingClientRect().height > 0)
        .map((el) => look(el, getComputedStyle(el)));
    const text = (style: CSSStyleDeclaration) => `${style.fontSize} ${style.fontWeight} ${hex(style.color)}`;
    const size = (el: Element) => el.getBoundingClientRect().height;
    return {
      title: read('.pane-title', (el, style) => {
        const header = el.closest('.pane-header')!;
        return `${size(header)} ${el.getBoundingClientRect().left - header.getBoundingClientRect().left} ${text(style)} ${getComputedStyle(header).borderBottomWidth}`;
      }),
      tab: read('.editor-tab.active', (el, style) => {
        const close = el.querySelector('.tab-close-btn')!;
        const right = el.getBoundingClientRect().right - close.getBoundingClientRect().right;
        return `${size(el)} ${text(style)} ${size(close)} ${right} ${getComputedStyle(close).opacity}`;
      }),
      panelTab: read(
        '.panel-tab:is(.active, [aria-selected="true"])',
        (el, style) => `${size(el)} ${text(style)} ${style.textTransform} ${hex(style.borderBottomColor)}`
      ),
      badge: read(
        '.count-badge',
        (el, style) => `${size(el)} ${style.fontSize} ${hex(style.backgroundColor)} ${hex(style.color)}`
      ),
    };
  });
  const { text, activeTab, badge } = PANES[theme];
  const { accent } = THEMES[theme];
  const same = (count: number, look: string) => Array.from({ length: count }, () => look);
  expect(found).toEqual({
    title: same(parts.title, `35 12 11px 400 ${text} 0px`),
    tab: same(parts.tab, `35 13px 400 ${activeTab} 22 7 1`),
    panelTab: same(parts.panelTab, `35 11px 400 ${text} uppercase ${accent}`),
    badge: same(parts.badge, `16 11px ${badge}`),
  });
}

/**
 * 開いているダイアログ `name` の枠が、どの画面でも決まりどおり。`blocking` は、後ろを見せずに止める画面。
 * 高さ 480px の画面でも、見出しとボタンの列が画面の中にある
 */
async function expectSharedDialog(
  page: Page,
  theme: keyof typeof THEMES,
  name: string,
  { blocking = false, footer = true } = {}
): Promise<void> {
  const overlay = page.locator(`[data-dialog="${name}"]:not(.hidden)`);
  await expect(overlay).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  const { width, height } = page.viewportSize()!;
  await page.setViewportSize({ width, height: 480 });
  await settle(page);
  const found = await overlay.evaluate((overlay) => {
    const style = (el: Element) => getComputedStyle(el);
    const inScreen = (el: Element) => {
      const { top, bottom, height } = el.getBoundingClientRect();
      return height > 0 && top >= 0 && bottom <= window.innerHeight;
    };
    const box = overlay.querySelector('[role="dialog"]')!;
    const header = box.querySelector('.modal-header')!;
    const title = style(header.querySelector('h2, h3')!);
    const body = style(box.querySelector('.modal-body')!);
    const footer = box.querySelector('.modal-footer');
    const last = footer && [...footer.querySelectorAll('button')].at(-1)!;
    const { backgroundColor, borderColor, borderWidth, borderRadius } = style(box);
    return {
      backdrop: style(overlay).backgroundColor,
      box: `${backgroundColor} ${borderWidth} ${borderColor} ${borderRadius}`,
      header: `${style(header).padding} ${style(header).borderBottomWidth} ${style(header.querySelector('i')!).fontSize}`,
      title: `${title.fontSize} ${title.fontWeight} ${title.color}`,
      body: `${body.padding} ${body.fontSize} ${body.color}`,
      // ボタンの列は箱の右下から 20px 内側 (枠の線を除く) で終わり、右端のボタンが進む操作
      footer: last && {
        right: Math.round(box.getBoundingClientRect().right - last.getBoundingClientRect().right),
        bottom: Math.round(box.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom),
        proceeds: last.matches('.btn-primary, .btn-danger'),
      },
      reachable: [header, ...(footer?.querySelectorAll('button') ?? [])].every(inScreen),
    };
  });
  const { bar, border, editor } = THEMES[theme];
  const text = rgb(PANES[theme].text);
  expect.soft(found, name).toEqual({
    backdrop: blocking ? rgb(editor) : 'rgba(0, 0, 0, 0.4)',
    box: `${rgb(bar)} 1px ${rgb(border)} 8px`,
    header: '20px 20px 0px 0px 24px',
    title: `16px 600 ${text}`,
    body: `12px 20px 20px 13px ${text}`,
    footer: footer ? { right: 21, bottom: 21, proceeds: true } : null,
    reachable: true,
  });
  await page.setViewportSize({ width, height });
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
        activeTab: page.locator('#tabbar .editor-tab[data-active="true"]'),
        name: 'TypedCode Verify',
      });
      await expectCodicons(page);
    });

    for (const mode of ['casual', 'class'] as const) {
      test(`editor (${mode}, ${theme}): the workbench has the colors of VS Code and no color of its own (#1565)`, async ({
        page,
      }) => {
        await page.addInitScript((theme) => localStorage.setItem('typedcode-theme', theme), theme);
        const app = new EditorApp(page);
        await app.openModeFresh(mode, mode === 'class' ? { screenShare: 'share', waitReady: false } : {});
        if (mode === 'class') await loadClassPackage(app);
        if ((await page.locator('#explorer').getAttribute('data-open')) !== 'true') {
          await page.locator('#toggle-explorer-btn').click();
        }
        await expectStandardLook(page, theme, {
          sidebar: page.locator('#explorer'),
          editor: page.locator('.monaco-editor-background').first(),
          activeTab: page.locator('.editor-tab.active'),
          name: 'TypedCode',
        });
      });
    }

    test(`editor and verify (${theme}): the strips on the top share one frame (#1565)`, async ({ page }) => {
      await page.addInitScript((theme) => localStorage.setItem('typedcode-theme', theme), theme);
      await setBuildVersion(page, '2027.2.0-beta.1');
      await new EditorApp(page).openCasualFresh();
      const strip = (target: string) =>
        page.locator(target).evaluate((el) => {
          const { fontSize, backgroundColor, color } = getComputedStyle(el);
          const { height } = el.getBoundingClientRect();
          return { height, left: el.children[0]!.getBoundingClientRect().left, fontSize, backgroundColor, color };
        });
      const { bar, statusText } = THEMES[theme];
      const plain = { height: 34, left: 12, fontSize: '13px', backgroundColor: rgb(bar), color: rgb(statusText) };
      const warning = { ...plain, backgroundColor: 'rgb(107, 74, 0)', color: 'rgb(255, 232, 163)' };
      const beta = '[data-release-channel="beta"]';
      expect.soft(await strip(beta), 'beta').toEqual(plain);
      expect.soft(await strip('[data-banner="terms"]'), 'terms').toEqual(plain);
      expect.soft(await strip('#notice-bar'), 'notice').toEqual(warning);

      await new VerifyWebApp(page).open('fast');
      expect.soft(await strip(beta), 'beta in verify').toEqual(plain);
    });

    test(`editor, /author and verify (${theme}): the activity bar and its settings menu look and act the same (#1551)`, async ({
      page,
    }) => {
      await page.addInitScript((theme) => localStorage.setItem('typedcode-theme', theme), theme);
      await new EditorApp(page).openCasualFresh();
      if ((await page.locator('#explorer').getAttribute('data-open')) !== 'true') {
        await page.locator('#toggle-explorer-btn').click();
      }
      await expectSharedBar(page, theme);

      await openAuthorFolder(page, 'activity-bar', TWO_PROBLEMS);
      await expectSharedBar(page, theme);

      await new VerifyWebApp(page).open('fast');
      await expectSharedBar(page, theme);
    });

    test(`editor, /author and verify (${theme}): the buttons and the text fields look the same and show the keyboard focus (#1558)`, async ({
      page,
    }) => {
      await page.addInitScript((theme) => localStorage.setItem('typedcode-theme', theme), theme);
      const kinds: Record<string, ControlKind[]> = {};
      await new EditorApp(page).openCasualFresh();
      if ((await page.locator('#explorer').getAttribute('data-open')) !== 'true') {
        await page.locator('#toggle-explorer-btn').click();
      }
      await showTerminal(page);
      kinds.editor = await expectSharedControls(page, theme);
      await openRunArgsDialog(page);
      await page.locator('[data-dialog="run-args"] [data-action="add"]').click();
      kinds['editor: dialog'] = await expectSharedControls(page, theme);

      await openAuthorFolder(page, 'controls', TWO_PROBLEMS);
      await openFromExplorer(page, 'p1.md');
      kinds.author = await expectSharedControls(page, theme);
      await page.locator('#author-view-search').click();
      kinds['author: search'] = await expectSharedControls(page, theme);
      await page.locator('#author-view-export').click();
      kinds['author: export'] = await expectSharedControls(page, theme);

      const web = new VerifyWebApp(page);
      await web.open('fast');
      kinds['verify: empty'] = await expectSharedControls(page, theme);
      await web.load([writeFrozenProof('casual', test.info().outputPath('frozen'), 'v2_proof.json')]);
      await web.readVerdict('v2_proof.json');
      kinds.verify = await expectSharedControls(page, theme);
      await page.locator('.file-item').first().hover();
      await page.locator('.file-item-remove').first().click();
      await expect(page.locator('[data-dialog="remove-file"]')).toBeVisible();
      kinds['verify: dialog'] = await expectSharedControls(page, theme);

      // どの画面でも、比べる部品が実際に出ている (クラスの付け忘れで素通りさせない)
      expect(kinds).toEqual({
        editor: ['icon', 'primary', 'secondary'],
        'editor: dialog': ['icon', 'input', 'primary', 'secondary'],
        author: ['icon'],
        'author: search': ['icon', 'input'],
        'author: export': ['icon', 'secondary'],
        'verify: empty': ['icon', 'primary'],
        verify: ['icon'],
        'verify: dialog': ['danger', 'icon', 'secondary'],
      });
    });

    test(`editor, /author and verify (${theme}): the pane headers, the file tabs and the panel tabs look the same (#1561)`, async ({
      page,
    }) => {
      await page.addInitScript((theme) => localStorage.setItem('typedcode-theme', theme), theme);
      await new EditorApp(page).openCasualFresh();
      if ((await page.locator('#explorer').getAttribute('data-open')) !== 'true') {
        await page.locator('#toggle-explorer-btn').click();
      }
      await showTerminal(page);
      await openRunArgsDialog(page);
      await page.locator('[data-dialog="run-args"] [data-action="add"]').click();
      await page.locator('[data-dialog="run-args"] input').fill('1');
      await page.locator('[data-dialog="run-args"] .btn-primary').click();
      await page.locator('#toggle-log-btn').click();
      // エクスプローラーとログ、引数の数
      await expectSharedPanes(page, theme, { title: 2, tab: 1, panelTab: 1, badge: 1 });

      await openAuthorFolder(page, 'panes', TWO_PROBLEMS);
      await openFromExplorer(page, 'p1.md');
      await page.keyboard.press('ControlOrMeta+j');
      await expectSharedPanes(page, theme, { title: 1, tab: 1, panelTab: 1, badge: 1 });

      const web = new VerifyWebApp(page);
      await web.open('fast');
      await web.load([writeFrozenProof('casual', test.info().outputPath('frozen'), 'v2_proof.json')]);
      await web.readVerdict('v2_proof.json');
      await expectSharedPanes(page, theme, { title: 1, tab: 1, panelTab: 1, badge: 0 });
    });

    test(`editor, /author and verify (${theme}): the dialogs share one frame and stay usable on a low screen (#1563)`, async ({
      page,
    }) => {
      await page.addInitScript((theme) => localStorage.setItem('typedcode-theme', theme), theme);
      const app = new EditorApp(page);
      await app.openExamEntry();
      await expectSharedDialog(page, theme, 'exam-gate', { blocking: true, footer: false });

      await app.openCasualFresh();
      await dropFileOnWorkbench(page, {
        name: 'template.yaml',
        mimeType: 'application/x-yaml',
        // 一覧が 480px の画面に収まらない数 (中身だけが送られ、ボタンは残る)
        text: templateYaml(
          'frame',
          Array.from({ length: 20 }, (_, i) => ({ filename: `f${i}.c`, language: 'c', content: 'int x;\n' }))
        ),
      });
      await expectSharedDialog(page, theme, 'template-import');
      await page.locator('#template-cancel-btn').click();
      await openSelfReviewForExport(app);
      await expectSharedDialog(page, theme, 'self-review');

      await openAuthorFolder(page, 'dialogs', TWO_PROBLEMS);
      await explorerItem(page, 'p1.problem.yaml', 'problem').focus();
      await page.keyboard.press('Delete');
      await expectSharedDialog(page, theme, 'delete-files');

      const web = new VerifyWebApp(page);
      await web.open('fast');
      await web.load([writeFrozenProof('casual', test.info().outputPath('frozen'), 'v2_proof.json')]);
      await web.readVerdict('v2_proof.json');
      await page.locator('.file-item').first().hover();
      await page.locator('.file-item-remove').first().click();
      await expectSharedDialog(page, theme, 'remove-file');
    });

    test(`editor and /author (${theme}): the terminal follows the theme, and hashes and keys are in the code font (#1567)`, async ({
      page,
    }) => {
      const other = theme === 'dark' ? 'light' : 'dark';
      const font = (target: Locator) => target.evaluate((el) => getComputedStyle(el).fontFamily);
      await page.addInitScript((theme) => localStorage.setItem('typedcode-theme', theme), theme);
      await new EditorApp(page).openCasualFresh();
      await showTerminal(page);
      const terminal = page.locator('#xterm-container');
      const look = async () => [
        await color(terminal.locator('.xterm-scrollable-element'), 'background-color'),
        await color(terminal.locator('.xterm-rows'), 'color'),
        // 行の後ろ。行の高さで割り切れない下端に見える
        await color(terminal.locator('.xterm-viewport'), 'background-color'),
      ];
      const expected = (theme: keyof typeof THEMES) => [THEMES[theme].bar, THEMES[theme].statusText, THEMES[theme].bar];
      await expect.poll(look).toEqual(expected(theme));
      expect(await font(page.locator('.hash-status'))).toContain('monospace');

      await page.locator('#settings-btn').click();
      await page.locator('#theme-toggle-btn').click();
      await expect.poll(look, 'after switching the theme').toEqual(expected(other));

      await page.locator('#settings-btn').click();
      await page.locator('#about-btn').click();
      expect(await font(page.locator('.about-info-value').first())).toContain('monospace');

      await page.evaluate((theme) => localStorage.setItem('typedcode-theme', theme), theme);
      await openAuthorFolder(page, 'terminal', TWO_PROBLEMS);
      await page.keyboard.press('ControlOrMeta+j');
      await page.locator('#author-bottom [data-action="bottom-terminal"]').click();
      expect(await color(page.locator('#author-terminal-wrap'), 'background-color')).toBe(THEMES[theme].bar);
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

/** 要素が画面の中にあり、別の要素に覆われていない */
function isUncovered(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    if (width === 0 || height === 0) return false;
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    return hit !== null && element.contains(hit);
  });
}

for (const mode of ['casual', 'class', 'assignment', 'exam'] as const) {
  test(`editor (${mode}): the red line is on the top only in an exam, the strips and the title bar start right below it, and the app name and the clock are in the status bar (#1554)`, async ({
    page,
  }) => {
    const app = new EditorApp(page);
    await app.openModeFresh(mode, { waitReady: false });
    await page.locator('#init-overlay').waitFor({ state: 'hidden' });

    // 上端の赤い線 (3px) と赤いステータスバーは試験だけ (#1565)。線は、最初の部品を覆わない
    const strip = mode === 'exam' ? 3 : 0;
    if (mode === 'exam') {
      const line = page.locator('body');
      expect(await line.evaluate((body) => getComputedStyle(body, '::before').height)).toBe('3px');
      expect(await color(line, 'background-color', '::before')).toBe('#cf222e');
      expect(await color(page.locator('.statusbar'), 'background-color')).toBe('#cf222e');
      expect(await color(page.locator('.statusbar .mode-badge'), 'background-color')).toBe('#ffffff');
    } else {
      const bar = await color(page.locator('.activitybar'), 'background-color');
      expect(await color(page.locator('.statusbar'), 'background-color')).toBe(bar);
    }
    const firstTop = () =>
      page.locator('#app').evaluate((root) => {
        const inFlow = [...root.children].filter(
          (child) => !['fixed', 'absolute'].includes(getComputedStyle(child).position)
        );
        const boxes = inFlow.map((child) => child.getBoundingClientRect()).filter((box) => box.height > 0);
        return Math.min(...boxes.map((box) => box.top));
      });
    await expect.poll(firstTop).toBe(strip);
    // 帯は、どれもタイトルバーより上 (#1636)
    expect(await page.locator('.titlebar ~ :is(.strip, #notice-bar)').count()).toBe(0);

    await expect(page.locator('.statusbar-left > :first-child')).toHaveText(
      mode === 'exam' ? /^TypedCode \S+$/ : /^\s*TypedCode\s*$/
    );
    await expect(page.locator('.statusbar-right > :last-child')).toHaveId('statusbar-clock');
  });
}

test('editor, /author and verify: the activity bar takes the same width on a narrow screen (#1570)', async ({
  page,
}) => {
  const widths = [1280, 768, 480];
  const read = async () => {
    const sizes = [];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      await settle(page);
      sizes.push(
        await page.locator('.activitybar').evaluate((bar) => {
          const items = [...bar.querySelectorAll('.activitybar-item')].filter((el) => el.getClientRects().length > 0);
          const each = (read: (el: Element) => string) => [...new Set(items.map(read))].join(' / ');
          return {
            bar: getComputedStyle(bar).width,
            items: each((el) => `${el.getBoundingClientRect().width}x${el.getBoundingClientRect().height}`),
            icons: each((el) => getComputedStyle(el.querySelector('i') as Element).fontSize),
            labels: each((el) => (getComputedStyle(el, '::after').display === 'none' ? 'off' : 'on')),
          };
        })
      );
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    return sizes;
  };
  const narrow = { bar: '40px', items: '40x40', icons: '20px' };
  const expected = [
    { bar: '48px', items: '48x48', icons: '24px', labels: 'on' },
    { ...narrow, labels: 'on' },
    { ...narrow, labels: 'off' },
  ];

  await new EditorApp(page).openCasualFresh();
  expect.soft(await read(), 'editor').toEqual(expected);
  await openAuthorFolder(page, 'narrow-bar', TWO_PROBLEMS);
  expect.soft(await read(), '/author').toEqual(expected);
  await new VerifyWebApp(page).open('fast');
  expect.soft(await read(), 'verify').toEqual(expected);
});

test('editor: the clock keeps running and stays readable on a narrow screen (#1554)', async ({ page }) => {
  await new EditorApp(page).openCasualFresh();
  await expect(page.locator('#statusbar-clock')).toHaveText(/^\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s*$/);
  const time = page.locator('#clock-time');
  const first = await time.textContent();
  await expect(time).not.toHaveText(first ?? '');
  for (const width of [1280, 768, 480]) {
    await page.setViewportSize({ width, height: 800 });
    await settle(page);
    expect.soft(await isUncovered(time), `${width}px`).toBe(true);
    const right = await time.evaluate((element) => element.getBoundingClientRect().right);
    expect.soft(right, `${width}px`).toBeLessThanOrEqual(width);
  }
});

/** 開閉のボタンが今出しているアイコンの名前 (状態を示す `-off` の有無まで) と、支援技術に伝わる状態 */
async function toggleState(button: Locator): Promise<string> {
  const icons = await button.locator('i:visible').evaluateAll((all) => all.map((icon) => icon.className));
  return `${icons.map((name) => name.replace(/^codicon codicon-/, '')).join(' ')} ${await button.getAttribute('aria-pressed')}`;
}

for (const width of [1280, 480]) {
  test(`editor: the toggles of the panels stay in the top right corner and cover nothing, at ${width}px (#1554 / #1613)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const app = new EditorApp(page);
    await app.openCasualFresh();
    for (let i = 0; i < 9; i++) await app.addTab();
    await settle(page);
    const SIDEBAR = '#toggle-sidebar-btn';
    const TERMINAL = '#toggle-terminal-btn';
    const LOG = '#toggle-log-btn';
    const boxOf = async (selector: string) => (await page.locator(selector).boundingBox())!;
    const boxes = async () => ({
      sidebar: await boxOf(SIDEBAR),
      terminal: await boxOf(TERMINAL),
      log: await boxOf(LOG),
    });
    const corner = await boxes();
    expect(corner.log.x + corner.log.width).toBeGreaterThan(width - 12);
    const run = await boxOf('#run-code-btn');
    expect(run.y).toBeGreaterThan(corner.log.y + corner.log.height);

    // 同じ場所を 2 回押すと、開いて閉じる
    for (const [box, toggle] of [
      [corner.sidebar, SIDEBAR],
      [corner.terminal, TERMINAL],
      [corner.log, LOG],
    ] as const) {
      const press = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      const pressed = (state: boolean) => expect(page.locator(toggle)).toHaveAttribute('aria-pressed', String(state));
      await pressed(false);
      await press();
      await pressed(true);
      await settle(page);
      expect(await boxes()).toEqual(corner);
      await press();
      await pressed(false);
      await settle(page);
    }

    // 見出しの閉じる印で閉じても、開閉のボタンが追う
    await page.locator(LOG).click();
    await settle(page);
    await page.locator('#close-log-btn').click();
    await expect(page.locator('#log-viewer')).not.toHaveClass(/\bvisible\b/);
    expect(await toggleState(page.locator(LOG))).toBe('layout-sidebar-right-off false');
  });
}

test('editor, /author and verify: the icon of a panel toggle is an outline while the panel is closed and filled while it is open (#1613)', async ({
  page,
}) => {
  const check = async (id: string, icon: string, open: boolean) => {
    const button = page.locator(id);
    const state = (open: boolean) => `${icon}${open ? '' : '-off'} ${open}`;
    await expect.poll(() => toggleState(button)).toBe(state(open));
    await button.click();
    await expect.poll(() => toggleState(button)).toBe(state(!open));
    await button.click();
    await expect.poll(() => toggleState(button)).toBe(state(open));
  };
  await new EditorApp(page).openCasualFresh();
  await check('#toggle-sidebar-btn', 'layout-sidebar-left', false);
  await check('#toggle-terminal-btn', 'layout-panel', false);
  await check('#toggle-log-btn', 'layout-sidebar-right', false);
  await openAuthorFolder(page, 'layout-toggles', TWO_PROBLEMS);
  await check('#author-toggle-sidebar', 'layout-sidebar-left', true);
  await check('#author-toggle-panel', 'layout-panel', false);
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await check('#sidebar-toggle', 'layout-sidebar-left', true);
  await web.load([writeFrozenProof('casual', test.info().outputPath('v2'), 'v2_proof.json')]);
  await web.readVerdict('v2_proof.json');
  await check('#result-panel-toggle', 'layout-panel', true);
  await check('#result-side-toggle', 'layout-sidebar-right', true);
});

for (const theme of ['dark', 'light'] as const) {
  test.describe(`the run button in the ${theme} theme`, () => {
    test.use({ colorScheme: theme });

    test(`editor (${theme}): run and stop have the text color, not the paler one of the other icons (#1610)`, async ({
      page,
    }) => {
      const app = new EditorApp(page);
      await app.openCasualFresh();
      await app.setLanguage('javascript');
      await app.focusEditor();
      await app.injectCodeBlock('for (;;) {}');
      await page.mouse.move(0, 0);
      await settle(page);
      const strong = CONTROLS[theme].icon.on;
      expect(await color(page.locator('#run-code-btn'), 'color')).toBe(strong);

      const run = await startRun(page);
      await page.mouse.move(0, 0);
      await expect(page.locator('#stop-code-btn')).toBeVisible();
      await expect.poll(() => color(page.locator('#stop-code-btn'), 'color')).toBe(strong);
      await page.locator('#stop-code-btn').click();
      expect(await waitOutcome(page, run, 30_000)).toBe('aborted');
    });
  });
}

test('editor: every icon on the screen is a codicon, 16px in the workbench and 24px in a dialog header (#1556)', async ({
  page,
}) => {
  await new EditorApp(page).openCasualFresh();
  await page.locator('#toggle-explorer-btn').click();
  await page.locator('#toggle-terminal-btn').click();
  await page.locator('#toggle-log-btn').click();
  await settle(page);
  const drawn = (scope: string) =>
    page.locator(`${scope} i:visible`).evaluateAll((icons) =>
      icons.map((icon) => {
        const { fontFamily, fontSize } = getComputedStyle(icon);
        return `${icon.className.replace(/^codicon codicon-(\S+).*$/, '$1')}: ${fontFamily} ${fontSize}`;
      })
    );
  for (const scope of [
    '.editor-tabs-container',
    '.titlebar',
    '#explorer',
    '#terminal-panel',
    '#log-viewer',
    '.statusbar',
  ]) {
    const icons = await drawn(scope);
    expect.soft(icons.length, scope).toBeGreaterThan(0);
    expect
      .soft(
        icons.filter((icon) => !icon.endsWith(': codicon 16px')),
        scope
      )
      .toEqual([]);
  }

  await page.locator('#settings-btn').click();
  await page.locator('#reset-btn').click();
  await expect(page.locator('#reset-dialog')).toBeVisible();
  expect(await drawn('#reset-dialog .modal-header')).toEqual(['warning: codicon 24px']);
  expect((await drawn('#reset-dialog .modal-body')).filter((icon) => !icon.endsWith(': codicon 16px'))).toEqual([]);
});

test('editor: a dialog step and the compiler dialog show exactly the icon of their state (#1556)', async ({ page }) => {
  await new EditorApp(page).openCasualFresh();
  // Codicons の CSS は `display` も決める。隠す指定がそれに負けると、待ち・処理中・完了のアイコンが並んで出る
  const shown = await page.evaluate(() => {
    const visible = (parent: Element) =>
      [...parent.querySelectorAll('i')].filter((icon) => getComputedStyle(icon).display !== 'none');
    const names = (icons: Element[]) =>
      icons.map((icon) => /codicon-(\S+)/.exec(icon.className)?.[1] ?? icon.className).join(' ');
    const result: Record<string, string> = {};
    const step = document.querySelector('.modal-step')?.cloneNode(true) as HTMLElement;
    document.body.append(step);
    for (const status of ['pending', 'active', 'done']) {
      step.dataset.status = status;
      result[`step ${status}`] = names(visible(step));
    }
    step.remove();
    const overlay = document.querySelector('#clang-loading-overlay') as HTMLElement;
    const header = overlay.querySelector('.modal-header') as Element;
    result['clang loading'] = names(visible(header));
    overlay.dataset.clangPhase = 'failed';
    result['clang failed'] = names(visible(header));
    delete overlay.dataset.clangPhase;
    return result;
  });
  expect(shown).toEqual({
    'step pending': 'circle-large-outline',
    'step active': 'loading',
    'step done': 'check',
    'clang loading': 'loading',
    'clang failed': 'warning',
  });

  // 待っている印は回り、動きを減らす設定では止まる
  const spinner = page.locator('#clang-loading-overlay .codicon-loading');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(spinner).toHaveCSS('animation-name', 'codicon-spin');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(spinner).toHaveCSS('animation-name', 'none');
});
