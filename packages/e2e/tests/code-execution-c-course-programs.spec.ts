import { test, type Page } from '@playwright/test';
import type { EditorApp } from './helpers/app.js';
import { C_COURSE_PROGRAMS, expectCourseProgram, openCourseEditor } from './helpers/cCoursePrograms.js';

/**
 * C の代表教材 (再帰・構造体・malloc / realloc / free・文字列・標準入力・数値計算・printf の書式・qsort) が、実物の
 * clang で警告なしにコンパイル・実行され、期待する表示と success になることの nightly 検査 (#1291。#717 の条件 3)。
 *
 * ほかの `code-execution-c-*` は実行の仕組みを 1 つずつ見る。ここは演習で書く形のプログラムを通しで動かし、コンパイラの
 * 配信物・フラグ・SDK を更新して演習が動かなくなったら赤くする。教材の表と手順は `helpers/cCoursePrograms.ts` にあり、
 * 本番ビルド (`production-build.spec.ts` の `@nightly`) も同じ表を回す。確かめた関数と書式の一覧は
 * `packages/code-runtime/docs/c-course-programs.md`。
 *
 * clang を外部の配信物 (assets.typedcode.dev) から取るので `@nightly`。取得と初期化を 1 回で済ませるため、1 つのページで
 * 続けて実行する (落ちたテストの次だけは、Playwright が worker を作り直すので取り直す)。
 */

test.describe.configure({ timeout: 360_000 });

let page: Page;
let app: EditorApp;

test.beforeAll(async ({ browser }) => {
  ({ page, app } = await openCourseEditor(browser));
});

test.afterAll(async () => {
  await page.close();
});

for (const program of C_COURSE_PROGRAMS) {
  test(`c: @nightly 代表教材「${program.name}」が警告なしにコンパイルされ、期待する表示で終わる (#1291)`, async () => {
    await expectCourseProgram(app, program);
  });
}
