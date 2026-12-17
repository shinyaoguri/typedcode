/**
 * exit-watch.test.mjs が本物の Playwright で見張りとレポーターを確かめるための小さな config (#1068)。ブラウザは使わない。
 * 出力先は呼び出し側の一時ディレクトリ (`EXIT_WATCH_FIXTURE_OUTPUT`)。
 */
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /sample\.spec\.mjs$/,
  outputDir: process.env.EXIT_WATCH_FIXTURE_OUTPUT,
  workers: 1,
  // e2e の config と同じく、見張りが渡したときだけ先頭に段階の記録を入れる。2 番目は呼ばれた順を書く手先
  reporter: [
    ...(process.env.E2E_EXIT_WATCH_FILE ? [['../exit-watch-reporter.mjs']] : []),
    ['./probe-reporter.mjs'],
    ['line'],
  ],
});
