// @vitest-environment happy-dom
/** ターミナルの配色が画面のテーマに従う (#1567) */

import { afterEach, expect, it, vi } from 'vitest';
import { currentTerminalTheme, watchTerminalTheme } from '../terminalThemes.js';

afterEach(() => document.documentElement.removeAttribute('data-theme'));

it('picks the palette of the page theme, dark until a theme is set', () => {
  expect(currentTerminalTheme()).toMatchObject({ background: '#181818', foreground: '#cccccc' });
  document.documentElement.dataset.theme = 'light';
  expect(currentTerminalTheme()).toMatchObject({ background: '#f8f8f8', foreground: '#3b3b3b' });
  document.documentElement.dataset.theme = 'dark';
  expect(currentTerminalTheme()).toMatchObject({ background: '#181818', foreground: '#cccccc' });
});

it('hands over the new palette when the page theme changes, until it is stopped', async () => {
  const apply = vi.fn();
  const stop = watchTerminalTheme(apply);
  document.documentElement.dataset.theme = 'light';
  await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ background: '#f8f8f8' }));

  stop();
  document.documentElement.dataset.theme = 'dark';
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(apply).toHaveBeenCalledTimes(1);
});
