/**
 * scripts/drop-apt-sources.mjs (E2E が使わない apt の配信元を外す。#993) の検証。
 * 実行: `node --test scripts/drop-apt-sources.test.mjs` (CI は deploy.yml の check job が scripts/*.test.mjs を回す)。
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { disableHostsInSource, dropAptSources } from './drop-apt-sources.mjs';

const SCRIPT = fileURLToPath(new URL('./drop-apt-sources.mjs', import.meta.url));

const base = mkdtempSync(join(tmpdir(), 'drop-apt-sources-'));
after(() => rmSync(base, { recursive: true, force: true }));

let seq = 0;
/** files ({ 相対パス: 本文 }) を置いたダミーの /etc/apt を作る。 */
function aptDir(files) {
  const dir = join(base, String(seq++));
  mkdirSync(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const quiet = { log: () => {}, warn: () => {} };

const UBUNTU_DEB822 = `## URIs: A URL to the repository (you may add multiple URLs)
Types: deb
URIs: http://azure.archive.ubuntu.com/ubuntu/
Suites: noble noble-updates noble-backports
Components: main restricted universe multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
`;

const MICROSOFT_DEB822 = `Types: deb
URIs: https://packages.microsoft.com/ubuntu/26.04/prod
Suites: resolute
Components: main
Signed-By: /usr/share/keyrings/microsoft-prod.gpg
`;

const MICROSOFT_LIST =
  'deb [arch=amd64,arm64,armhf signed-by=/usr/share/keyrings/microsoft-prod.gpg] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n';

describe('disableHostsInSource', () => {
  it('comments out a one-line entry that reads packages.microsoft.com and keeps the others', () => {
    const text = `${MICROSOFT_LIST}deb http://archive.ubuntu.com/ubuntu noble main\n`;
    const result = disableHostsInSource(text);
    assert.equal(result.disabled, 1);
    assert.equal(result.text, `# ${MICROSOFT_LIST}deb http://archive.ubuntu.com/ubuntu noble main\n`);
  });

  it('adds Enabled: no only to the deb822 stanza whose URIs read packages.microsoft.com', () => {
    const result = disableHostsInSource(`${UBUNTU_DEB822}\n${MICROSOFT_DEB822}`);
    assert.equal(result.disabled, 1);
    assert.equal(result.text, `${UBUNTU_DEB822}\n${MICROSOFT_DEB822.trimEnd()}\nEnabled: no\n`);
  });

  it('overwrites an existing Enabled field of the matching deb822 stanza instead of adding a second one', () => {
    const result = disableHostsInSource(`Enabled: yes\n${MICROSOFT_DEB822}`);
    assert.equal(result.text, `Enabled: no\n${MICROSOFT_DEB822}`);
  });

  it('finds the host in a deb822 URIs continuation line', () => {
    const text =
      'Types: deb\nURIs: http://archive.ubuntu.com/ubuntu\n https://packages.microsoft.com/repos/code\nSuites: stable\n';
    assert.equal(disableHostsInSource(text).text, `${text.trimEnd()}\nEnabled: no\n`);
  });

  it('leaves text unchanged when the host only appears in comments, in another host, or not at all', () => {
    for (const text of [
      UBUNTU_DEB822,
      '# deb https://packages.microsoft.com/ubuntu/24.04/prod noble main\n',
      '# URIs: https://packages.microsoft.com/x\nTypes: deb\nURIs: http://archive.ubuntu.com/ubuntu\n',
      'deb https://packages.microsoft.com.example.org/ubuntu noble main\n',
      'not an apt source at all: https://packages.microsoft.com/\n',
      '',
    ]) {
      assert.deepEqual(disableHostsInSource(text), { text, disabled: 0 }, text);
    }
  });
});

describe('dropAptSources', () => {
  it('disables Microsoft sources in .list, .sources and sources.list alike, judged by content not file name', () => {
    const dir = aptDir({
      'sources.list': `deb http://archive.ubuntu.com/ubuntu noble main\n${MICROSOFT_LIST}`,
      'sources.list.d/ubuntu.sources': UBUNTU_DEB822,
      'sources.list.d/microsoft-prod.list': MICROSOFT_LIST,
      'sources.list.d/renamed-by-image.sources': MICROSOFT_DEB822,
    });
    const changed = dropAptSources({ dir, ...quiet });
    assert.deepEqual(changed, [
      join(dir, 'sources.list'),
      join(dir, 'sources.list.d/microsoft-prod.list'),
      join(dir, 'sources.list.d/renamed-by-image.sources'),
    ]);
    assert.equal(readFileSync(join(dir, 'sources.list.d/ubuntu.sources'), 'utf8'), UBUNTU_DEB822);
    for (const path of changed) {
      assert.equal(disableHostsInSource(readFileSync(path, 'utf8')).disabled, 0, `${path} still reads the host`);
    }
  });

  it('is idempotent: a second run changes nothing', () => {
    const dir = aptDir({ 'sources.list.d/a.list': MICROSOFT_LIST, 'sources.list.d/b.sources': MICROSOFT_DEB822 });
    dropAptSources({ dir, ...quiet });
    assert.deepEqual(dropAptSources({ dir, ...quiet }), []);
  });

  it('returns no changes without throwing when the directory, sources.list or sources.list.d is missing', () => {
    assert.deepEqual(dropAptSources({ dir: join(base, 'does-not-exist'), ...quiet }), []);
    assert.deepEqual(dropAptSources({ dir: aptDir({}), ...quiet }), []);
    assert.deepEqual(dropAptSources({ dir: aptDir({ 'sources.list.d/ubuntu.sources': UBUNTU_DEB822 }), ...quiet }), []);
  });

  it('skips an entry of sources.list.d that is not a regular file and still handles the rest', () => {
    const dir = aptDir({
      'sources.list.d/a-directory.list/inner': MICROSOFT_LIST,
      'sources.list.d/z.list': MICROSOFT_LIST,
    });
    const warnings = [];
    assert.deepEqual(dropAptSources({ dir, log: () => {}, warn: (msg) => warnings.push(msg) }), [
      join(dir, 'sources.list.d/z.list'),
    ]);
    assert.deepEqual(warnings, []);
  });

  it('exits 0 as a CLI whether the --dir has Microsoft sources or none', () => {
    const dir = aptDir({ 'sources.list.d/microsoft-prod.list': MICROSOFT_LIST });
    execFileSync(process.execPath, [SCRIPT, '--dir', dir], { stdio: 'pipe' });
    assert.equal(readFileSync(join(dir, 'sources.list.d/microsoft-prod.list'), 'utf8'), `# ${MICROSOFT_LIST}`);
    execFileSync(process.execPath, [SCRIPT, '--dir', join(base, 'does-not-exist')], { stdio: 'pipe' });
  });
});
