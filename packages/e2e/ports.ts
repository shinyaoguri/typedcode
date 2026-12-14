/**
 * e2e の dev サーバのポート。既定値は `npm run dev` の既定のセットと同じで、E2E_EDITOR_PORT /
 * E2E_VERIFY_PORT / E2E_AUTHOR_PORT / E2E_WORKERS_PORT で上書きできる。playwright.config.ts (起動) と
 * global-setup.ts (どの作業ツリーのサーバかの照合。#552) が同じ値を読む。build 設定
 * (playwright.build.config.ts) と global-setup.build.ts も workers の値を読む (#560)。
 */
export const E2E_PORTS = {
  editor: Number(process.env.E2E_EDITOR_PORT ?? 5173),
  verify: Number(process.env.E2E_VERIFY_PORT ?? 5174),
  author: Number(process.env.E2E_AUTHOR_PORT ?? 5175),
  workers: Number(process.env.E2E_WORKERS_PORT ?? 8787),
} as const;

/**
 * 本番ビルドの e2e (playwright.build.config.ts) の `vite preview` のポート。editor・verify・author は deploy と同じく
 * 別の origin で立てる (#857 / #858)。E2E_PREVIEW_PORT / E2E_VERIFY_PREVIEW_PORT / E2E_AUTHOR_PREVIEW_PORT で上書きできる。
 * 設定 (起動とビルドに渡す origin) と production-build.spec.ts (転送先とリンクの照合) が同じ値を読む。
 */
export const E2E_PREVIEW_PORTS = {
  editor: Number(process.env.E2E_PREVIEW_PORT ?? 4173),
  verify: Number(process.env.E2E_VERIFY_PREVIEW_PORT ?? 4174),
  author: Number(process.env.E2E_AUTHOR_PREVIEW_PORT ?? 4175),
} as const;

/** 本番ビルドの e2e の verify の preview の origin (editor と author のビルドに `VITE_VERIFY_URL` として渡す値) */
export const E2E_BUILD_VERIFY_ORIGIN = `http://localhost:${E2E_PREVIEW_PORTS.verify}`;

/** 本番ビルドの e2e の author の preview の origin (editor のビルドに `VITE_AUTHOR_URL` として渡す値) */
export const E2E_BUILD_AUTHOR_ORIGIN = `http://localhost:${E2E_PREVIEW_PORTS.author}`;
