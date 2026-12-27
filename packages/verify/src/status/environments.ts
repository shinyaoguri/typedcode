/** 状況ページ (#1506) が読む先の一覧。beta と production の URL の正本は `scripts/app-origins.mjs` */

import { APP_ORIGINS } from '../../../../scripts/app-origins.mjs';
import type { EnvironmentId, PagesApp } from './model.js';

export interface EnvironmentTarget {
  readonly id: EnvironmentId;
  /** アプリの origin (末尾の `/` なし) */
  readonly origins: Readonly<Record<PagesApp, string>>;
  /**
   * 配信の記録で補ってよい環境でだけ、記録の版のアプリを開く URL。production の v1.x の verify と author は editor の origin の
   * 下にあり、いまの正規の origin はまだ無い
   */
  readonly recordedUrls: Readonly<Record<PagesApp, string>> | null;
}

/** `dev` は、このページを配っている環境の origin (verify は自分の origin、editor と author はビルドに渡した値) */
export function environmentTargets(dev: Readonly<Record<PagesApp, string>>): EnvironmentTarget[] {
  const channel = (id: 'beta' | 'production') => ({
    editor: APP_ORIGINS.editor[id],
    verify: APP_ORIGINS.verify[id],
    author: APP_ORIGINS.author[id],
  });
  const [beta, production] = [channel('beta'), channel('production')];
  return [
    { id: 'dev', origins: dev, recordedUrls: null },
    {
      id: 'beta',
      origins: beta,
      recordedUrls: { editor: `${beta.editor}/`, verify: `${beta.verify}/`, author: `${beta.author}/` },
    },
    {
      id: 'production',
      origins: production,
      recordedUrls: {
        editor: `${production.editor}/`,
        verify: `${production.editor}/verify`,
        author: `${production.editor}/author`,
      },
    },
  ];
}
