/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * editor と author の origin (末尾の `/` なし。#857 / #1506)。状況ページ (`status/`) が staging の行に使う。vite.config.ts が
   * scripts/app-origins.mjs で決めて必ず入れる (dev は手元の dev サーバ、build は環境変数か production の正規の origin)
   */
  readonly VITE_EDITOR_URL: string;
  readonly VITE_AUTHOR_URL: string;
}
