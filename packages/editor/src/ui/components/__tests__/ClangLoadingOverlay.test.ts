// @vitest-environment happy-dom
/**
 * C / C++ の読み込みの表示 (`index.html` の `#clang-loading-overlay`。#1069)。index.html の本文をそのまま読み、
 * 部品が書く状態契約 (data-*)・バーと aria の連動・失敗の選択・キーボード・読み上げの量を見る。文言は翻訳の関数を
 * 差し替えて、キーと引数で比べる。
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../i18n/translations/en.js';
import { ja } from '../../../i18n/translations/ja.js';
import { ClangLoadingOverlay, downloadPercent } from '../ClangLoadingOverlay.js';

const indexHtml = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../index.html'), 'utf8');
const overlayHtml = indexHtml.match(
  /<div id="clang-loading-overlay"[\s\S]*?<!-- Human Verification Loading Modal -->/
)?.[0];

const translate = (key: string, params?: Record<string, string | number>): string =>
  params ? `${key}:${JSON.stringify(params)}` : key;

const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const root = () => $('#clang-loading-overlay');
const attr = (name: string) => root().getAttribute(name);

function key(k: string, shiftKey = false): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true }));
}

const download = (receivedBytes: number, totalBytes: number | null) => ({
  stage: 'compiler' as const,
  message: 'Downloading C compiler...',
  download: { receivedBytes, totalBytes },
});

/** 圧縮後の大きさ (通信量)。100 MB の本文を 20.1 MB で配る例 */
const TRANSFER_BYTES = 20_146_441;

function setup() {
  const onRetry = vi.fn();
  const onBack = vi.fn();
  const overlay = new ClangLoadingOverlay(root(), { translate, transferBytes: TRANSFER_BYTES, onRetry, onBack });
  return { overlay, onRetry, onBack };
}

beforeEach(() => {
  expect(overlayHtml).toBeDefined();
  document.body.innerHTML = `<button id="run-code-btn">run</button>${overlayHtml}`;
  $('#run-code-btn').focus();
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('ClangLoadingOverlay (#1069)', () => {
  it('opens as a named modal dialog in the preparing phase, with no download figures and no choices', () => {
    const { overlay } = setup();
    overlay.show();

    const dialog = root().querySelector<HTMLElement>('.modal-dialog')!;
    expect(root().classList.contains('hidden')).toBe(false);
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('clang-title');
    // 説明は静的な 2 文だけ。段階と取得の量は変わったときに読み上げるので、つながない (#1665)
    const described = dialog.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(described.length).toBeGreaterThan(0);
    for (const id of described) expect(document.getElementById(id)?.className).toBe('clang-description');
    expect(attr('data-clang-phase')).toBe('preparing');
    expect(attr('data-clang-received')).toBeNull();
    expect(attr('data-clang-percent')).toBeNull();
    expect($('#clang-actions').hidden).toBe(true);
    expect($('#clang-progress-bar').hasAttribute('data-indeterminate')).toBe(true);
  });

  it('shows 50% with the bar and its aria value in step when 50 MB of a 100 MB uncompressed total has arrived', () => {
    const { overlay } = setup();
    overlay.show();
    overlay.update(download(50_000_000, 100_000_000));

    expect(attr('data-clang-phase')).toBe('downloading');
    expect(attr('data-clang-received')).toBe('50000000');
    expect(attr('data-clang-total')).toBe('100000000');
    expect(attr('data-clang-percent')).toBe('50');
    expect($('#clang-progress').getAttribute('aria-valuenow')).toBe('50');
    expect($('#clang-progress-bar').style.width).toBe('50%');
    expect($('#clang-progress-bar').hasAttribute('data-indeterminate')).toBe(false);
    // 量は圧縮後の大きさ (実際の通信量) で出し、展開後の 50 MB・100 MB は出さない (#1527)
    expect($('#clang-bytes').textContent).toBe(translate('downloadProgress', { size: 20, percent: 50 }));
    expect($('#clang-progress').getAttribute('aria-valuetext')).toBe($('#clang-bytes').textContent);
  });

  it('words the known total as the transferred size and share, and marks only the unknown-total figure as uncompressed (#1527)', () => {
    expect(ja.clangDialog.downloadProgress).toBe('約 ${size} MB のうち ${percent}%');
    expect(en.clangDialog.downloadProgress).toBe('${percent}% of about ${size} MB');
    expect(ja.clangDialog.downloadReceived).toContain('展開後');
    expect(en.clangDialog.downloadReceived).toContain('uncompressed');
  });

  it('shows only the bytes received, with no percentage and an indeterminate bar, when the total is unknown', () => {
    const { overlay } = setup();
    overlay.show();
    overlay.update(download(10_000_000, 100_000_000));
    overlay.update(download(12_000_000, null));

    expect(attr('data-clang-received')).toBe('12000000');
    expect(attr('data-clang-total')).toBeNull();
    expect(attr('data-clang-percent')).toBeNull();
    expect($('#clang-progress').hasAttribute('aria-valuenow')).toBe(false);
    expect($('#clang-progress-bar').hasAttribute('data-indeterminate')).toBe(true);
    expect($('#clang-progress-bar').style.width).toBe('');
    expect($('#clang-bytes').textContent).toBe(translate('downloadReceived', { received: '12.0' }));
  });

  it('rounds the percentage down and never reports more than 100%', () => {
    expect(downloadPercent(999, 1000)).toBe(99);
    expect(downloadPercent(1500, 1000)).toBe(100);
    expect(downloadPercent(5, null)).toBeNull();
  });

  it('tells loading the compiler apart from downloading it, and shows no download figures when nothing was downloaded', () => {
    const { overlay } = setup();
    overlay.show();
    overlay.update({ stage: 'sdk', message: 'Initializing Wasmer SDK...' });
    overlay.update({ stage: 'runtime', message: 'Loading C compiler...' });

    expect(attr('data-clang-phase')).toBe('loading');
    expect(attr('data-clang-received')).toBeNull();
    expect($('#clang-progress').hasAttribute('aria-valuenow')).toBe(false);
    expect($('#clang-progress-bar').hasAttribute('data-indeterminate')).toBe(true);
  });

  const steps = () =>
    [...document.querySelectorAll('#clang-steps > li')].map((step) => [
      step.getAttribute('data-step'),
      step.getAttribute('data-step-state'),
      step.getAttribute('aria-current'),
    ]);

  it('marks the download, load and check steps as each one starts and finishes (#1531)', () => {
    const { overlay } = setup();
    overlay.show();
    expect($('#clang-steps').hidden).toBe(true);

    overlay.update(download(1, 100));
    expect($('#clang-steps').hidden).toBe(false);
    expect(steps()).toEqual([
      ['download', 'active', 'step'],
      ['load', 'pending', null],
      ['check', 'pending', null],
    ]);

    overlay.update({ stage: 'runtime', message: 'Loading C compiler...' });
    expect(steps().map(([, state]) => state)).toEqual(['done', 'active', 'pending']);

    overlay.update({ stage: 'check', message: 'Checking C compiler...' });
    expect(attr('data-clang-phase')).toBe('checking');
    expect(steps()).toEqual([
      ['download', 'done', null],
      ['load', 'done', null],
      ['check', 'active', 'step'],
    ]);
    expect($('#clang-progress-bar').hasAttribute('data-indeterminate')).toBe(true);
  });

  it('shows no steps when nothing is downloaded, after a failed download, or when opened again (#1531)', () => {
    const { overlay } = setup();
    overlay.show();
    overlay.update({ stage: 'runtime', message: 'Loading C compiler...' });
    overlay.update({ stage: 'ready', message: 'C compiler ready!' });
    expect(attr('data-clang-phase')).toBe('loading');
    expect($('#clang-steps').hidden).toBe(true);

    overlay.update(download(1, 100));
    overlay.showFetchFailure({ kind: 'network' });
    expect($('#clang-steps').hidden).toBe(true);

    overlay.show();
    overlay.update(download(1, 100));
    overlay.hide();
    overlay.show();
    expect($('#clang-steps').hidden).toBe(true);
  });

  it('announces phase changes only, however many download updates arrive', async () => {
    const { overlay } = setup();
    const announced: string[] = [];
    // 書き換え 1 回ごとに、入った文字を記録する (MutationObserver はまとめて届くので、記録ごとに読む)
    const observer = new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) announced.push(node.textContent ?? '');
    });
    observer.observe($('#clang-announce'), { childList: true, characterData: true, subtree: true });

    overlay.show();
    overlay.update({ stage: 'sdk', message: 'Initializing Wasmer SDK...' });
    for (let mb = 0; mb <= 100; mb += 5) overlay.update(download(mb * 1_000_000, 100_000_000));
    overlay.update({ stage: 'runtime', message: 'Loading C compiler...' });
    await new Promise((r) => setTimeout(r, 0));
    observer.disconnect();

    expect(announced).toEqual(['preparing', 'downloading', 'loading']);
    // live region はこの要素だけ (overlay 全体や取得の量の欄は読み上げない)
    expect([
      ...document.querySelectorAll('#clang-loading-overlay [aria-live], #clang-loading-overlay[aria-live]'),
    ]).toEqual([$('#clang-announce')]);
  });

  it('offers retry and back to editing on a failed download, with the kind of failure and focus on retry', () => {
    const { overlay } = setup();
    overlay.show();
    overlay.update(download(3_000_000, 100_000_000));
    overlay.showFetchFailure({ kind: 'http', status: 503 });

    expect(attr('data-clang-phase')).toBe('failed');
    expect(attr('data-clang-failure')).toBe('http');
    expect(attr('data-clang-http-status')).toBe('503');
    expect($('#clang-actions').hidden).toBe(false);
    expect($('#clang-failure').hidden).toBe(false);
    expect($('#clang-failure-reason').textContent).toBe(translate('failedHttp', { status: 503 }));
    expect(document.activeElement).toBe($('[data-action="retry"]'));
  });

  it('keeps keyboard focus between the two choices and goes back to editing with Escape', () => {
    const { overlay, onBack, onRetry } = setup();
    overlay.show();
    overlay.showFetchFailure({ kind: 'network' });

    // 再試行 (最後) から Tab で編集に戻る (最初) へ、そこから Shift+Tab で再試行へ戻る (ダイアログの外へ出ない)
    key('Tab');
    expect(document.activeElement).toBe($('[data-action="back"]'));
    key('Tab', true);
    expect(document.activeElement).toBe($('[data-action="retry"]'));
    key('Escape');

    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
    expect(root().classList.contains('hidden')).toBe(true);
    expect(attr('data-clang-phase')).toBeNull();
    expect(attr('data-clang-failure')).toBeNull();
    // 開いたときの起点 (実行ボタン) へ戻る
    expect(document.activeElement).toBe($('#run-code-btn'));
  });

  it('does not close on Escape while the compiler is still loading', () => {
    const { overlay, onBack } = setup();
    overlay.show();
    overlay.update(download(1, 100));
    key('Escape');

    expect(onBack).not.toHaveBeenCalled();
    expect(attr('data-clang-phase')).toBe('downloading');
    expect(root().classList.contains('hidden')).toBe(false);
  });

  it('retries once on repeated presses and starts the retry without the figures or the failure of the previous attempt', () => {
    const { overlay, onRetry } = setup();
    overlay.show();
    overlay.update(download(40_000_000, 100_000_000));
    overlay.showFetchFailure({ kind: 'interrupted' });

    const retry = $<HTMLButtonElement>('[data-action="retry"]');
    retry.click();
    retry.click();

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(attr('data-clang-phase')).toBe('preparing');
    expect(attr('data-clang-failure')).toBeNull();
    expect(attr('data-clang-received')).toBeNull();
    expect(attr('data-clang-percent')).toBeNull();
    expect($('#clang-actions').hidden).toBe(true);
    expect(root().classList.contains('hidden')).toBe(false);
  });

  it('removes the whole state contract when it is hidden after loading', () => {
    const { overlay } = setup();
    overlay.show();
    overlay.update(download(100, 100));
    overlay.hide();

    expect(root().classList.contains('hidden')).toBe(true);
    for (const name of ['data-clang-phase', 'data-clang-received', 'data-clang-total', 'data-clang-percent']) {
      expect(attr(name)).toBeNull();
    }
  });
});
