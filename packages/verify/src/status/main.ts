/** 状況ページ (#1506) の入口。取得と描画をつなぐ。検証アプリ本体 (`src/main.ts`) とは別の入口で、互いに読み込まない */

import { ThemeManager } from '../ui/ThemeManager.js';
import { environmentTargets } from './environments.js';
import { loadStatus } from './sources.js';
import { renderProgress, renderStatus } from './view.js';

const targets = environmentTargets({
  editor: import.meta.env.VITE_EDITOR_URL,
  verify: window.location.origin,
  author: import.meta.env.VITE_AUTHOR_URL,
});

async function reload(): Promise<void> {
  renderProgress({ state: 'loading' });
  await loadStatus({ targets, onUpdate: renderStatus });
  renderProgress({ state: 'ready', fetchedAt: new Date() });
}

new ThemeManager();
// 読み込み中は押せないので、2 つの取得が同時に走ることはない (renderProgress)
document.getElementById('status-reload')?.addEventListener('click', () => void reload());
void reload();
