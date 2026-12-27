/**
 * scripts/version-file.mjs (配信中の版を返す `version.json`。#1506) の検証。
 * 実行: `node --test scripts/version-file.test.mjs` (CI は check job が scripts/*.test.mjs を回す)。
 *
 * 実際のビルドの dist に出ること、配信のヘッダが付くことは e2e の `production-build.spec.ts` が見る。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { versionFileHeaderRule } from './pages-headers.mjs';
import { VERSION_FILE_NAME, versionFile } from './version-file.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const buildInfo = {
  appVersion: '2027.2.0-beta.24',
  gitCommit: '53593f6',
  gitCommitDate: '2026-12-27T16:00:00+09:00',
  buildDate: '2026-12-27T08:31:08.000Z',
};

/** プラグインをビルドと同じ順に呼び、出したファイルを返す */
function emitted(options, mode = 'production') {
  const files = [];
  const plugin = versionFile(options);
  plugin.configResolved({ mode });
  plugin.generateBundle.call({ emitFile: (file) => files.push(file) });
  assert.equal(files.length, 1);
  return { fileName: files[0].fileName, content: JSON.parse(files[0].source) };
}

describe('versionFile', () => {
  it('writes the same values as About to version.json at the root of the dist', () => {
    assert.deepEqual(emitted({ app: 'verify', buildInfo }), {
      fileName: 'version.json',
      content: {
        app: 'verify',
        version: '2027.2.0-beta.24',
        gitCommit: '53593f6',
        gitCommitDate: '2026-12-27T16:00:00+09:00',
        buildDate: '2026-12-27T08:31:08.000Z',
      },
    });
  });

  it('adds the API origin resolved for the build mode, and null when the build has no API', () => {
    const origins = { staging: 'https://api.example.test', production: null };
    const options = { app: 'editor', buildInfo, apiOrigin: (mode) => origins[mode] };
    assert.equal(emitted(options, 'staging').content.apiOrigin, 'https://api.example.test');
    assert.equal(emitted(options, 'production').content.apiOrigin, null);
  });

  it('has a delivery rule for the path it is written to', () => {
    assert.equal(versionFileHeaderRule().path, `/${VERSION_FILE_NAME}`);
  });

  for (const app of ['editor', 'verify', 'author']) {
    it(`is part of the ${app} build with the build info that About uses`, () => {
      const source = readFileSync(join(REPO_ROOT, 'packages', app, 'vite.config.ts'), 'utf8');
      assert.match(source, new RegExp(`versionFile\\(\\{\\s*app: '${app}',\\s*buildInfo\\b`));
      assert.match(source, /__APP_VERSION__: JSON\.stringify\(buildInfo\.appVersion\)/);
    });
  }
});
