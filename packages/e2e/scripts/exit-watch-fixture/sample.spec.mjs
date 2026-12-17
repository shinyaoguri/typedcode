// exit-watch.test.mjs の本物の Playwright の実行で走る 1 本 (#1068)。`EXIT_WATCH_FIXTURE_RESULT=fail` のときだけ落ちる
import { expect, test } from '@playwright/test';

test('fixture test follows EXIT_WATCH_FIXTURE_RESULT', () => {
  expect(process.env.EXIT_WATCH_FIXTURE_RESULT ?? 'pass').toBe('pass');
});
