/**
 * scripts/setup-exam-fixture.mjs の「用意済み」判定 (#718) と、それを使って fixture を読む
 * tests/helpers/examFixture.ts の検証 (#1126)。
 *
 * 封印する平文 (BUNDLE) を変えたら、古い fixture を用意済みと見なさず作り直させる。
 * starter を空から非空に変えた後に古い package のまま走ると、exam の E2E が原因から離れた所で落ちる。
 * 読む側も同じ判定で、古い fixture を無いものとして扱う。`playwright test --list` は setup を通らずに spec を
 * 読み込むので、手元に残った古い fixture が spec の読み込みを落とさないようにする。
 * 実行: `node --test packages/e2e/scripts/setup-exam-fixture.test.mjs` (CI は check job)。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { tsImport } from 'tsx/esm/api';
import { BUNDLE, FIXTURE_FORMAT, isFixtureComplete } from './setup-exam-fixture.mjs';

const { loadExamFixture } = await tsImport('../tests/helpers/examFixture.ts', import.meta.url);

/** 今の setup が書く fixture.json (problemId を除く) */
const manifest = {
  format: FIXTURE_FORMAT,
  code: 'E2ETEST1',
  package: 'p1.tcexam',
  otherPackage: 'other.tcexam',
  packageV2: 'p1.v2.json',
  otherPackageV2: 'other.v2.json',
  revisedPackageV2: 'revised.v2.json',
  packageV1: 'p1.v1.json',
  otherPackageV1: 'other.v1.json',
  keyId: 'exam-e2e-test',
  starter: BUNDLE.problems[0].starter.content,
  bundle: BUNDLE,
};

const PACKAGE_KEYS = Object.keys(manifest).filter((key) => /package/i.test(key));

let dir;

/** describe の各ケースに空の一時ディレクトリ (`dir`) を用意する。 */
function useTempDir() {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tc-exam-fixture-test-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

function writeFixture(fixtureJson) {
  for (const f of ['authority-keys.mjs', ...PACKAGE_KEYS.map((key) => manifest[key])]) writeFileSync(join(dir, f), '');
  writeFileSync(join(dir, 'fixture.json'), fixtureJson);
}

describe('isFixtureComplete', () => {
  useTempDir();

  it('treats a fixture sealed from the current bundle as complete', () => {
    writeFixture(JSON.stringify(manifest));
    assert.equal(isFixtureComplete(dir), true);
  });

  it('treats a fixture sealed from a different bundle (e.g. the old empty starter) as incomplete', () => {
    const stale = structuredClone(BUNDLE);
    stale.problems[0].starter.content = '';
    writeFixture(JSON.stringify({ ...manifest, bundle: stale }));
    assert.equal(isFixtureComplete(dir), false);
  });

  it('treats a fixture without a recorded bundle as incomplete', () => {
    const { bundle: _bundle, ...unrecorded } = manifest;
    writeFixture(JSON.stringify(unrecorded));
    assert.equal(isFixtureComplete(dir), false);
  });

  // #936: 新しい仕様のパッケージを持たない古い (印の無い) fixture を使い続けると、e2e が原因から離れた所で落ちる
  it('treats an old legacy-only fixture without the format mark as incomplete', () => {
    const { format: _format, ...unmarked } = manifest;
    writeFixture(JSON.stringify(unmarked));
    assert.equal(isFixtureComplete(dir), false);
  });

  it('treats a fixture missing its exam-package@2 files as incomplete', () => {
    writeFixture(JSON.stringify(manifest));
    rmSync(join(dir, 'p1.v2.json'));
    assert.equal(isFixtureComplete(dir), false);
  });

  // #1126: 古い fixture の作り直しが途中で止まると、新しいパッケージの隣に古い fixture.json が残る
  it('treats a fixture.json that does not name every package as incomplete even when all the files exist', () => {
    for (const key of PACKAGE_KEYS) {
      writeFixture(JSON.stringify({ ...manifest, [key]: undefined }));
      assert.equal(isFixtureComplete(dir), false, `${key} is missing`);
    }
  });

  it('treats an unreadable fixture.json as incomplete', () => {
    writeFixture('{not json');
    assert.equal(isFixtureComplete(dir), false);
  });
});

describe('loadExamFixture', () => {
  useTempDir();

  it('returns every path and value of a complete fixture', () => {
    writeFixture(JSON.stringify(manifest));
    assert.deepEqual(loadExamFixture(dir), {
      code: 'E2ETEST1',
      packagePath: join(dir, 'p1.v2.json'),
      otherPackagePath: join(dir, 'other.v2.json'),
      revisedPackagePath: join(dir, 'revised.v2.json'),
      packageV1Path: join(dir, 'p1.v1.json'),
      otherPackageV1Path: join(dir, 'other.v1.json'),
      legacyPackagePath: join(dir, 'p1.tcexam'),
      legacyOtherPackagePath: join(dir, 'other.tcexam'),
      keyId: 'exam-e2e-test',
      starter: '/* TODO */\n',
    });
  });

  // #1126: パッケージを足す前に作った fixture が手元に残っている状態
  it('returns null for an old fixture made before a package was added', () => {
    const { revisedPackageV2, ...old } = manifest;
    writeFixture(JSON.stringify(old));
    rmSync(join(dir, revisedPackageV2));
    assert.equal(loadExamFixture(dir), null);
  });

  it('returns null when an interrupted setup left an old fixture.json next to the new packages', () => {
    const { revisedPackageV2: _revised, ...old } = manifest;
    writeFixture(JSON.stringify(old));
    assert.equal(loadExamFixture(dir), null);
  });

  it('returns null for a fixture sealed from a different bundle, which the setup would rebuild', () => {
    const bundle = structuredClone(BUNDLE);
    bundle.problems[0].starter.content = '';
    writeFixture(JSON.stringify({ ...manifest, bundle }));
    assert.equal(loadExamFixture(dir), null);
  });
});
