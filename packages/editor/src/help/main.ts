/**
 * 使い方のページ (`/help/`) の入口 (#1621)。エディタ本体 (`src/main.ts`) とは別の入口で、互いに読み込まない。
 *
 * 表示言語とテーマは、エディタで選んだもの (同じ origin の localStorage) に従う。
 */

import { BaseThemeManager, createI18nInstance } from '@typedcode/shared';
import { EDITOR_THEME_OPTIONS } from '../editor/ThemeManager.js';
import { RUN_FILE_LIMITS } from '../ui/explorer/runFileLimits.js';
import type { HelpContext } from './content.js';
import { en } from './content/en.js';
import { ja } from './content/ja.js';
import { renderHelp } from './renderHelp.js';

function boot(): void {
  new BaseThemeManager(EDITOR_THEME_OPTIONS);
  const context: HelpContext = { limits: RUN_FILE_LIMITS, verifyUrl: `${import.meta.env.VITE_VERIFY_URL}/` };
  const locale = createI18nInstance({ ja: {}, en: {} }).getLocale();
  document.documentElement.lang = locale;
  renderHelp({ ja, en }[locale](context), document.getElementById('help-nav')!, document.getElementById('help-main')!);
  // 本文は後から入るので、`#files` などで開いたときの位置へ自分で動かす
  document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

boot();
