/**
 * 実行のターミナルの配色 (#1567)。値は VS Code の標準の `terminal.*` で、地はパネルの地 (app-ui の `_colors.css` の
 * `--panel-bg`) と同じにする。
 */

import type { ITheme } from '@xterm/xterm';

const DARK: ITheme = {
  background: '#181818',
  foreground: '#cccccc',
  cursor: '#cccccc',
  cursorAccent: '#181818',
  selectionBackground: '#264f78',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#e5e5e5',
};

const LIGHT: ITheme = {
  background: '#f8f8f8',
  foreground: '#3b3b3b',
  cursor: '#3b3b3b',
  cursorAccent: '#f8f8f8',
  selectionBackground: '#add6ff',
  black: '#000000',
  red: '#cd3131',
  green: '#107c10',
  yellow: '#949800',
  blue: '#0451a5',
  magenta: '#bc05bc',
  cyan: '#0598bc',
  white: '#555555',
  brightBlack: '#666666',
  brightRed: '#cd3131',
  brightGreen: '#14ce14',
  brightYellow: '#b5ba00',
  brightBlue: '#0451a5',
  brightMagenta: '#bc05bc',
  brightCyan: '#0598bc',
  brightWhite: '#a5a5a5',
};

/** いまの画面のテーマ (`<html data-theme>`) に合う配色 */
export function currentTerminalTheme(): ITheme {
  return document.documentElement.dataset.theme === 'light' ? LIGHT : DARK;
}

/** 画面のテーマが変わるたびに、新しい配色で呼ぶ。返り値で止める */
export function watchTerminalTheme(apply: (theme: ITheme) => void): () => void {
  const observer = new MutationObserver(() => apply(currentTerminalTheme()));
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}
