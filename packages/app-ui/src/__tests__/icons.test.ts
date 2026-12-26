// @vitest-environment happy-dom
/** 共有する部品が出すアイコンの組 (#1446)。editor は Font Awesome のまま、作問画面と検証 Web は Codicons にする */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  document.body.innerHTML = '';
});

/** ダイアログ・About・ファイルの木を出し、部品が自分で選んだアイコンのクラスを並べる */
async function drawnIcons(codicons: boolean): Promise<string[]> {
  if (codicons) (await import('../icons.js')).useCodicons();
  const { showModal } = await import('../modal.js');
  const { openAboutDialog } = await import('../aboutDialog.js');
  const { FileTree } = await import('../fileTree.js');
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

it('the shared parts draw Font Awesome icons unless the app asks for another set', async () => {
  expect(await drawnIcons(false)).toEqual([
    'fas fa-info-circle',
    'fas fa-times',
    'fab fa-github',
    'fab fa-github',
    'fas fa-scale-balanced',
    'fas fa-chevron-down file-tree-chevron',
    'fas fa-chevron-right file-tree-chevron',
  ]);
});

it('the shared parts draw only codicons after the app chose them', async () => {
  expect(await drawnIcons(true)).toEqual([
    'codicon codicon-info',
    'codicon codicon-close',
    'codicon codicon-github',
    'codicon codicon-github',
    'codicon codicon-law',
    'codicon codicon-chevron-down file-tree-chevron',
    'codicon codicon-chevron-right file-tree-chevron',
  ]);
});

it('a dialog takes the icons of its caller as a bare Font Awesome name or as full classes', async () => {
  const { showModal } = await import('../modal.js');
  for (const icon of ['fa-pen', 'codicon codicon-edit']) {
    void showModal({ title: 'T', content: '', icon, buttons: [{ text: 'OK', type: 'primary', icon }] });
  }
  expect([...document.querySelectorAll('i')].map(({ className }) => className)).toEqual([
    'fas fa-pen',
    'fas fa-pen',
    'codicon codicon-edit',
    'codicon codicon-edit',
  ]);
});
