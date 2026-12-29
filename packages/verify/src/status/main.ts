/** 状況ページ (#1506) の入口。取得と描画をつなぐ。検証アプリ本体 (`src/main.ts`) とは別の入口で、互いに読み込まない */

import { ThemeManager } from '../ui/ThemeManager.js';
import { environmentTargets } from './environments.js';
import { openMainHistory } from './history.js';
import { jsonReader } from './request.js';
import { revisionFinder } from './revisions.js';
import { loadStatus } from './sources.js';
import { buildTimeline } from './timeline.js';
import { renderTimeline } from './timelineView.js';
import { renderProgress, renderStatus } from './view.js';

const targets = environmentTargets({
  editor: import.meta.env.VITE_EDITOR_URL,
  verify: window.location.origin,
  author: import.meta.env.VITE_AUTHOR_URL,
});

async function reload(): Promise<void> {
  renderProgress({ state: 'loading' });
  const read = jsonReader();
  // 読み込み直すたびに開き直す (main の先頭が変わりうる)
  const history = openMainHistory(read);
  const gapSources = { readGap: history.readGap, findRevisions: revisionFinder(read) };
  await loadStatus({
    targets,
    read,
    history,
    onUpdate: (snapshot) => {
      renderStatus(snapshot);
      renderTimeline(buildTimeline(snapshot), gapSources);
    },
  });
  renderProgress({ state: 'ready', fetchedAt: new Date() });
}

new ThemeManager();
// 読み込み中は押せないので、2 つの取得が同時に走ることはない (renderProgress)
document.getElementById('status-reload')?.addEventListener('click', () => void reload());
void reload();
