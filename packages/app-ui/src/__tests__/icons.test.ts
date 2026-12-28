// @vitest-environment happy-dom
/** 共有する部品が出すアイコン (#1446 / #1556) */
import { afterEach, expect, it } from 'vitest';
import { openAboutDialog } from '../aboutDialog.js';
import { FileTree } from '../fileTree.js';
import { showModal } from '../modal.js';

afterEach(() => {
  document.body.innerHTML = '';
});

/** ダイアログ・About・ファイルの木を出し、部品が自分で選んだアイコンのクラスを並べる */
function drawnIcons(): string[] {
  void showModal({ title: 'T', content: '' });
  openAboutDialog({
    appName: 'A',
    version: '1',
    author: { name: 'a', url: '#' },
    rows: [],
    repository: { label: 'r', url: '#' },
    licenses: { label: 'l', url: '#' },
    closeLabel: 'c',
  });
  const container = document.body.appendChild(document.createElement('div'));
  const folder = { label: 'f', icon: { src: 'f.svg' }, children: [] };
  new FileTree({ container, label: 't', onSelect: () => {} }).render([
    { ...folder, id: '1' },
    { ...folder, id: '2', startsCollapsed: true },
  ]);
  return [...document.querySelectorAll('i')].map(({ className }) => className);
}

it('the shared parts draw their own icons as codicons', () => {
  expect(drawnIcons()).toEqual([
    'codicon codicon-info',
    'codicon codicon-close',
    'codicon codicon-github',
    'codicon codicon-github',
    'codicon codicon-law',
    'codicon codicon-chevron-down file-tree-chevron',
    'codicon codicon-chevron-right file-tree-chevron',
  ]);
});

it('a dialog draws the icons of its caller as the classes it was given', () => {
  const icon = 'codicon codicon-edit';
  void showModal({ title: 'T', content: '', icon, buttons: [{ text: 'OK', type: 'primary', icon }] });
  expect([...document.querySelectorAll('i')].map(({ className }) => className)).toEqual([icon, icon]);
});
