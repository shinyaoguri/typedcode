/**
 * scripts/stage-pages-dist.mjs (editor・verify・author の dist を 1 つの Pages の配信物にする。#807) の検証。
 * 実行: `node --test scripts/stage-pages-dist.test.mjs`
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { AUTHOR_ASSETS_DIR, stagePagesDist } from './stage-pages-dist.mjs';

let work;

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** 3 つのアプリの dist の代役を作る */
function makeDists() {
  const editorDist = join(work, 'editor-dist');
  const authorDist = join(work, 'author-dist');
  const verifyDist = join(work, 'verify-dist');
  write(join(editorDist, 'index.html'), 'editor');
  write(join(editorDist, '_headers'), '/*\n  Content-Security-Policy: default-src self\n');
  write(join(editorDist, 'assets', 'main-abc.js'), 'editor js');
  write(join(authorDist, 'index.html'), 'author page');
  write(join(authorDist, AUTHOR_ASSETS_DIR, 'author-123.js'), 'author js');
  write(join(verifyDist, 'index.html'), 'verify page');
  write(join(verifyDist, 'assets', 'verify-456.js'), 'verify js');
  return { editorDist, authorDist, verifyDist };
}

const text = (...parts) => readFileSync(join(...parts), 'utf8');

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'stage-pages-'));
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('stagePagesDist', () => {
  it('puts the author page at author.html and its assets next to the editor assets', () => {
    const dists = makeDists();
    const root = stagePagesDist({ ...dists, out: join(work, 'out') });
    assert.equal(text(root, 'author.html'), 'author page');
    assert.equal(text(root, AUTHOR_ASSETS_DIR, 'author-123.js'), 'author js');
    assert.equal(text(root, 'index.html'), 'editor');
    assert.equal(text(root, 'assets', 'main-abc.js'), 'editor js');
    assert.equal(existsSync(join(root, 'index.html')), true);
  });

  it('puts verify under verify/ and keeps the editor _headers at the root', () => {
    const dists = makeDists();
    const root = stagePagesDist({ ...dists, out: join(work, 'out') });
    assert.equal(text(root, 'verify', 'index.html'), 'verify page');
    assert.equal(text(root, 'verify', 'assets', 'verify-456.js'), 'verify js');
    assert.match(text(root, '_headers'), /Content-Security-Policy/);
  });

  it('leaves the source dists untouched when it stages into --out', () => {
    const dists = makeDists();
    stagePagesDist({ ...dists, out: join(work, 'out') });
    assert.deepEqual(readdirSync(dists.editorDist).sort(), ['_headers', 'assets', 'index.html']);
    assert.deepEqual(readdirSync(dists.authorDist).sort(), [AUTHOR_ASSETS_DIR, 'index.html']);
  });

  it('stages into the editor dist in place when no --out is given, and a second run leaves the same result', () => {
    const dists = makeDists();
    stagePagesDist(dists);
    stagePagesDist(dists);
    assert.equal(text(dists.editorDist, 'author.html'), 'author page');
    assert.equal(text(dists.editorDist, 'verify', 'index.html'), 'verify page');
    assert.deepEqual(readdirSync(join(dists.editorDist, AUTHOR_ASSETS_DIR)), ['author-123.js']);
  });

  it('drops files left in --out and in verify/ by an earlier staging', () => {
    const dists = makeDists();
    const out = join(work, 'out');
    write(join(out, 'stale.txt'), 'old');
    stagePagesDist({ ...dists, out });
    write(join(dists.editorDist, 'verify', 'old-only.js'), 'old');
    stagePagesDist(dists);
    assert.equal(existsSync(join(out, 'stale.txt')), false);
    assert.equal(existsSync(join(dists.editorDist, 'verify', 'old-only.js')), false);
  });

  it('refuses to overwrite an editor file with a file of the same name from the author dist', () => {
    const dists = makeDists();
    write(join(dists.authorDist, 'assets', 'clash.js'), 'author clash');
    write(join(dists.editorDist, 'assets', 'clash.js'), 'editor clash');
    // author の dist 直下の名前 (assets) が editor の配信物と同名なら、中身を混ぜずに止める
    assert.throws(() => stagePagesDist({ ...dists, out: join(work, 'out') }), /重なります/);
  });

  it('keeps a directory both dists build with the same content (the runner pages) and stops when the content differs', () => {
    const dists = makeDists();
    for (const dist of [dists.editorDist, dists.authorDist]) write(join(dist, 'runner', 'js', 'index.html'), 'runner');
    const root = stagePagesDist({ ...dists, out: join(work, 'out') });
    assert.equal(text(root, 'runner', 'js', 'index.html'), 'runner');

    write(join(dists.authorDist, 'runner', 'js', 'runner-old.js'), 'stale');
    assert.throws(() => stagePagesDist({ ...dists, out: join(work, 'out') }), /重なります/);
  });

  it('fails with the name of the missing dist when one of the apps was not built', () => {
    const dists = makeDists();
    rmSync(dists.authorDist, { recursive: true });
    assert.throws(() => stagePagesDist(dists), /author dist がありません/);
    const other = makeDists();
    rmSync(other.verifyDist, { recursive: true });
    assert.throws(() => stagePagesDist(other), /verify dist がありません/);
  });

  it('fails when the author dist has no index.html to turn into author.html', () => {
    const dists = makeDists();
    rmSync(join(dists.authorDist, 'index.html'));
    assert.throws(() => stagePagesDist(dists), /index\.html がありません/);
  });

  it('refuses --out that points at the editor dist itself', () => {
    const dists = makeDists();
    assert.throws(() => stagePagesDist({ ...dists, out: dists.editorDist }), /editor の dist 自身/);
  });
});
