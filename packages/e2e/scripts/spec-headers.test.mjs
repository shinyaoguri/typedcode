/**
 * spec-headers.mjs のテスト (#1118)。`tests/` 以下のすべての `*.spec.ts` が、import の次に何を確かめるかの doc コメントを
 * 持つことを確かめる (spec ごとの説明は docs/layout.md の一覧ではなく spec の先頭に書く)。あわせて、判定が doc コメントの
 * 無い spec・空の doc コメント・定数や関数に付けた doc コメントを落とすことを、文字列だけで確かめる。
 *
 * 実行: `node --test packages/e2e/scripts/spec-headers.test.mjs` (CI は deploy.yml の check job が回す)。
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { specHeaderProblem } from './spec-headers.mjs';

const TESTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests');

const IMPORTS = "import { test, expect } from '@playwright/test';\nimport { EditorApp } from './helpers/app.js';\n";
const DOC = '/**\n * 打鍵して export した proof が verify-cli (fast) を通る (#1)。\n */\n';
const TEST = "test('a', async ({ page }) => {\n  await page.goto('/');\n});\n";

test('a doc comment right after the imports is a header', () => {
  assert.equal(specHeaderProblem(IMPORTS + DOC + TEST), null);
  assert.equal(specHeaderProblem(`${IMPORTS}\n${DOC}\n${TEST}`), null);
});

test('a doc comment before the imports, a one-line doc comment and line comments in between are headers', () => {
  assert.equal(specHeaderProblem(DOC + IMPORTS + TEST), null);
  assert.equal(
    specHeaderProblem(`${IMPORTS}// biome-ignore-all lint: x\n\n/** 何かを確かめる (#1)。 */\n${TEST}`),
    null
  );
  assert.equal(specHeaderProblem(`\uFEFF${IMPORTS}${DOC}${TEST}`.replaceAll('\n', '\r\n')), null);
});

test('a multi-line import is skipped up to its from clause', () => {
  const imports =
    "import {\n  test,\n  expect,\n  type Page,\n} from '@playwright/test';\nimport './side-effect.js';\n";
  assert.equal(specHeaderProblem(imports + DOC + TEST), null);
});

test('a header attached to a test, a describe or a loop also describes the spec', () => {
  assert.equal(specHeaderProblem(`${IMPORTS}${DOC}test.describe('a', () => {});\n`), null);
  assert.equal(specHeaderProblem(`${IMPORTS}${DOC}test.use({ locale: 'ja-JP' });\n${TEST}`), null);
  assert.equal(specHeaderProblem(`${IMPORTS}${DOC}for (const size of [480, 768]) {\n  ${TEST}}\n`), null);
});

test('a header followed by a blank line and then a declaration is a header', () => {
  assert.equal(specHeaderProblem(`${IMPORTS}${DOC}\nconst CODE = 'x';\n${TEST}`), null);
  assert.equal(specHeaderProblem(`${IMPORTS}${DOC}\n/** 打つコード */\nconst CODE = 'x';\n${TEST}`), null);
});

test('a spec without a doc comment is reported', () => {
  assert.match(specHeaderProblem(IMPORTS + TEST), /import の次に doc コメントが無い \(3 行目が `test\('a'/);
  assert.equal(specHeaderProblem(IMPORTS), 'doc コメントが無い');
  assert.equal(specHeaderProblem(''), 'doc コメントが無い');
});

test('a line comment or a plain block comment is not a doc comment', () => {
  assert.match(specHeaderProblem(`${IMPORTS}// 打鍵して export する (#1)。\n${TEST}`), /4 行目が `test/);
  assert.equal(
    specHeaderProblem(`${IMPORTS}/*\n * 打鍵して export する (#1)。\n */\n${TEST}`),
    '3 行目のコメントが doc コメント (`/**`) でない'
  );
  assert.equal(specHeaderProblem(`${IMPORTS}/**/\n${TEST}`), '3 行目のコメントが doc コメント (`/**`) でない');
});

test('an empty or unclosed doc comment is reported', () => {
  assert.equal(specHeaderProblem(`${IMPORTS}/** */\n${TEST}`), '3 行目の doc コメントが空');
  assert.equal(specHeaderProblem(`${IMPORTS}/**\n *\n */\n${TEST}`), '3 行目の doc コメントが空');
  assert.equal(specHeaderProblem(`${IMPORTS}/**\n * 打鍵する\n${TEST}`), '3 行目の doc コメントが閉じていない');
});

test('a doc comment after a statement documents that statement, not the spec', () => {
  // 最初の test より前でも、文の後の doc コメントはファイルの説明ではない
  assert.match(specHeaderProblem(`${IMPORTS}const CODE = 'x';\n\n${DOC}${TEST}`), /3 行目が `const CODE = 'x';`/);
  assert.match(specHeaderProblem(`${IMPORTS}${TEST}${DOC}${TEST}`), /3 行目が `test\('a'/);
  assert.match(
    specHeaderProblem(`${IMPORTS}test.describe.configure({ mode: 'serial' });\n${DOC}${TEST}`),
    /3 行目が `test\.describe\.configure/
  );
});

test('a doc comment attached to a declaration documents the declaration, not the spec', () => {
  for (const declaration of [
    "const CODE = 'x';",
    'let count = 0;',
    'function helper() {}',
    'async function helper() {}',
    'export const CODE = 1;',
    'type Proof = Record<string, unknown>;',
    'interface Tp {}',
    'class Driver {}',
    'enum Mode {}',
  ]) {
    assert.match(
      specHeaderProblem(`${IMPORTS}${DOC}${declaration}\n${TEST}`),
      /^3 行目の doc コメントが宣言 `.+` に付いている/,
      declaration
    );
  }
  assert.match(specHeaderProblem(`${IMPORTS}/** 打つコード */ const CODE = 'x';\n${TEST}`), /宣言 `const CODE = 'x';`/);
});

test('an import that never reaches its from clause is reported', () => {
  assert.equal(specHeaderProblem('import {\n  test,\n  expect,\n'), 'import 文が閉じていない');
});

test('every spec under tests/ starts with a doc comment after its imports', () => {
  const specs = readdirSync(TESTS_DIR, { recursive: true })
    .map(String)
    .filter((path) => path.endsWith('.spec.ts'))
    .sort();
  // 置き場を取り違えて 0 本を緑にしないよう、入れ子 (scenarios/・model/) も含めて拾えていることを見る
  assert.ok(specs.includes('happy-path.spec.ts'), `tests/ の spec を拾えていない: ${specs.join(', ')}`);
  assert.ok(
    specs.some((path) => path.startsWith(`scenarios`)),
    'tests/scenarios/ の spec を拾えていない'
  );

  const problems = specs.flatMap((path) => {
    const problem = specHeaderProblem(readFileSync(join(TESTS_DIR, path), 'utf8'));
    return problem === null ? [] : [`tests/${path}: ${problem}`];
  });
  assert.deepEqual(
    problems,
    [],
    'spec の先頭 (import の次) に、何を確かめるかを書いた doc コメント `/** ... */` を置く (packages/e2e/docs/layout.md):\n' +
      problems.join('\n')
  );
});
