/**
 * scripts/require-visual-evidence.mjs (見た目の証跡ゲート / ADR-0036) の判定ロジックの検証。
 *
 * ルートに vitest の設定が無いので node:test で書く。実行: `node --test 'scripts/*.test.mjs'`
 * (CI は deploy.yml の check job)。CLI 部分は入出力の配線だけなので、最後に子プロセスで
 * exit code を見る。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  evaluate,
  findImageLinks,
  findNamedShots,
  formatFailure,
  hasImage,
  isVisualFile,
} from './require-visual-evidence.mjs';

const SCRIPT = fileURLToPath(new URL('./require-visual-evidence.mjs', import.meta.url));

const CSS = 'packages/verify/src/styles/components/_result-panel.css';
const IMAGE_BODY =
  '## 見た目の証跡\n\n| before | after |\n|---|---|\n| ![before](https://i.gyazo.com/a.png) | ![after](https://i.gyazo.com/b.png) |\n';

const HEAD = 'a'.repeat(40);
const OLD_HEAD = 'b'.repeat(40);
/** visual-evidence.yml が書くコメントの形 (実物との一致は visual-evidence-workflow.test.mjs が見る)。 */
function capture(shots, { login = 'github-actions[bot]', head = HEAD, before = '' } = {}) {
  const image = '| <img src="https://i.gyazo.com/a.png"> | <img src="https://i.gyazo.com/b.png"> |';
  const data = JSON.stringify({ head, shots });
  return { login, body: `${before}<!-- visual-evidence -->\n<!-- visual-evidence-data: ${data} -->\n${image}` };
}

function feat(overrides = {}) {
  return { title: 'feat(verify): foo', labels: [], body: '', author: 'someone', ...overrides };
}

describe('isVisualFile', () => {
  it('counts the page entry HTML, CSS under src, editor ui components / dialogs, verify ui parts and charts', () => {
    for (const file of [
      'packages/editor/index.html',
      'packages/author/index.html',
      'packages/author/src/styles/author.css',
      'packages/author/src/ui/ExplorerView.ts',
      'packages/author/src/AuthorPage.ts',
      'packages/verify/index.html',
      'packages/editor/src/styles/components/_tabs.css',
      'packages/app-ui/styles/components/_modals.css',
      'packages/app-ui/src/modal.ts',
      'packages/app-ui/src/aboutDialog.ts',
      'packages/app-ui/src/betaNotice.ts',
      'packages/app-ui/src/tabDragReorder.ts',
      CSS,
      'packages/editor/src/ui/components/ProofStatusDisplay.ts',
      'packages/editor/src/ui/dialogs/SomeDialog.ts',
      'packages/verify/src/ui/ResultPanel.ts',
      'packages/verify/src/charts/TimelineChart.ts',
    ]) {
      assert.equal(isVisualFile(file), true, file);
    }
  });

  it('does not count the verify ui wiring files AppController.ts and fileInput.ts', () => {
    for (const file of ['packages/verify/src/ui/AppController.ts', 'packages/verify/src/ui/fileInput.ts']) {
      assert.equal(isVisualFile(file), false, file);
    }
  });

  it('counts only files directly under verify/src/ui, not those in its subdirectories', () => {
    for (const file of ['packages/verify/src/ui/controllers/TabController.ts', 'packages/verify/src/ui/sub/x.ts']) {
      assert.equal(isVisualFile(file), false, file);
    }
  });

  it('does not count tests, translations, editor ui/tabs or other packages', () => {
    for (const file of [
      'packages/verify/src/ui/__tests__/ResultPanel.test.ts',
      'packages/verify/src/ui/ResultPanel.test.ts',
      'packages/editor/src/ui/components/__tests__/fixtures/x.html',
      'packages/e2e/tests/shots.spec.ts',
      'packages/author/src/ui/__tests__/messages.test.ts',
      'packages/author/src/workspace/authorWorkspace.ts',
      'packages/author/src/i18n/translations/ja.ts',
      'packages/verify/src/i18n/translations/ja.ts',
      'packages/editor/src/i18n/types.ts',
      'packages/editor/src/ui/tabs/TabManager.ts',
      'packages/editor/src/services/TurnstileService.ts',
      'packages/shared/src/styles.css',
      'packages/workers/index.html',
    ]) {
      assert.equal(isVisualFile(file), false, file);
    }
  });
});

describe('hasImage', () => {
  it('detects a Markdown image', () => {
    assert.equal(hasImage('before ![shot](https://i.gyazo.com/a.png) after'), true);
  });

  it('detects an <img> tag with a src attribute in any quoting', () => {
    for (const body of [
      '<img width="400" alt="after" src="https://github.com/user-attachments/assets/x">',
      "<IMG src='https://i.gyazo.com/a.png'>",
      '<img src=https://i.gyazo.com/a.png />',
    ]) {
      assert.equal(hasImage(body), true, body);
    }
  });

  it('does not count an <img> without src or a Markdown image without a URL', () => {
    assert.equal(hasImage('<img alt="todo">\n![todo]()'), false);
  });

  it('does not count a plain link that is not an image', () => {
    assert.equal(hasImage('[screenshot](https://i.gyazo.com/a.png)'), false);
  });

  it('ignores images inside HTML comments, including multi-line and unterminated ones', () => {
    assert.equal(hasImage('<!--\n![before](https://i.gyazo.com/a.png)\n-->\n'), false);
    assert.equal(hasImage('text\r\n<!-- <img src="https://i.gyazo.com/a.png">'), false);
  });

  it('ignores images inside fenced code blocks of either fence character', () => {
    assert.equal(hasImage('```markdown\n![before](https://i.gyazo.com/a.png)\n```\n'), false);
    assert.equal(hasImage('~~~\n<img src="https://i.gyazo.com/a.png">\n~~~\n'), false);
  });

  it('keeps a fenced block open until a closing fence of the same character and at least the same length', () => {
    assert.equal(hasImage('```\n~~~\n![x](https://i.gyazo.com/a.png)\n```\n'), false);
    assert.equal(hasImage('````\n```\n![x](https://i.gyazo.com/a.png)\n````\n'), false);
  });

  it('counts an image that follows a closed fenced code block', () => {
    assert.equal(hasImage('```\ncode\n```\n![after](https://i.gyazo.com/b.png)\n'), true);
  });

  it('ignores images inside inline code spans', () => {
    assert.equal(hasImage('書き方は `![alt](https://i.gyazo.com/a.png)` か ``<img src="u">``'), false);
  });
});

describe('findImageLinks', () => {
  it('picks plain links to an image file or to i.gyazo.com, in the order they appear', () => {
    const body = [
      '| [before](https://i.gyazo.com/a.png) | [after](<https://example.com/shots/b.WEBP?raw=1#x>) |',
      '[gyazo](https://i.gyazo.com/0123abcd)',
      '[photo](https://example.com/p.jpeg "title")',
      '[angle](<https://i.gyazo.com/4567cdef>)',
    ].join('\n');
    assert.deepEqual(findImageLinks(body), [
      '[before](https://i.gyazo.com/a.png)',
      '[after](<https://example.com/shots/b.WEBP?raw=1#x>)',
      '[gyazo](https://i.gyazo.com/0123abcd)',
      '[photo](https://example.com/p.jpeg "title")',
      '[angle](<https://i.gyazo.com/4567cdef>)',
    ]);
  });

  it('does not pick links to non-image targets, including the gyazo page (not the image) and a png in a path segment', () => {
    const body = [
      '[ADR](docs/adr/0036-visual-evidence-on-prs.md)',
      '[page](https://gyazo.com/0123abcd)',
      '[dir](https://example.com/a.png/view)',
      '[fake](https://i.gyazo.com.evil.example/a)',
    ].join('\n');
    assert.deepEqual(findImageLinks(body), []);
  });

  it('does not pick Markdown images, which already count', () => {
    assert.deepEqual(findImageLinks('![before](https://i.gyazo.com/a.png)'), []);
  });

  it('ignores links inside HTML comments, fenced code blocks and inline code', () => {
    const body = [
      '<!-- [a](https://i.gyazo.com/a.png) -->',
      '```',
      '[b](https://i.gyazo.com/b.png)',
      '```',
      '例: `[c](https://i.gyazo.com/c.png)`',
    ].join('\n');
    assert.deepEqual(findImageLinks(body), []);
  });
});

describe('findNamedShots', () => {
  it('reads the file names on the line, in order and without duplicates', () => {
    const body = '## 見た目の証跡\n\n自動撮影: 02-editor.png, 01-editor-typing.webp、02-editor.png (メニューの色)\n';
    assert.deepEqual(findNamedShots(body), ['02-editor.png', '01-editor-typing.webp']);
  });

  it('accepts a list item, bold label, full-width colon, CRLF and file names in inline code', () => {
    for (const line of ['- 自動撮影: a.png', '**自動撮影**: a.png', '自動撮影\uFF1Aa.png\r\n', '自動撮影: `a.png`']) {
      assert.deepEqual(findNamedShots(line), ['a.png'], line);
    }
  });

  it('ignores examples in HTML comments, fenced code and inline code, and mentions in the middle of a line', () => {
    const body = [
      '<!-- 例:',
      '自動撮影: a.png',
      '-->',
      '```',
      '自動撮影: b.png',
      '```',
      '`自動撮影: c.png`',
      'ここに 自動撮影: d.png と書く',
      '自動撮影: なし',
    ].join('\n');
    assert.deepEqual(findNamedShots(body), []);
  });
});

describe('evaluate with the CI capture comment', () => {
  const judge = (body, comments, head = HEAD) => evaluate({ ...feat({ body }), files: [CSS], head, comments });
  const NAMED = '自動撮影: a.png, b.png';

  it('passes when every named screen has before/after images or is new in the comment for the current head', () => {
    const outcome = judge(NAMED, [{ login: 'someone', body: 'hi' }, capture({ 'a.png': 'changed', 'b.png': 'new' })]);
    assert.equal(outcome.verdict, 'captured');
    assert.equal(outcome.ok, true);
  });

  it('passes a named screen whose images only hit the limit of Gyazo, and names it in the detail', () => {
    const outcome = judge(NAMED, [capture({ 'a.png': 'changed', 'b.png': 'limited', 'c.png': 'limited' })]);
    assert.equal(outcome.verdict, 'captured');
    assert.match(outcome.detail, /画像が載っていない画面: b\.png\)$/);
    assert.doesNotMatch(judge('自動撮影: a.png', [capture({ 'a.png': 'changed' })]).detail, /上限/);
  });

  it('does not count the same comment written by anyone but github-actions[bot]', () => {
    for (const login of ['someone', 'github-actions', 'dependabot[bot]', 'claude[bot]']) {
      const outcome = judge(NAMED, [capture({ 'a.png': 'changed', 'b.png': 'new' }, { login })]);
      assert.equal(outcome.ok, false, login);
      assert.equal(outcome.capture.state, 'none', login);
    }
  });

  it('does not count capture data quoted further down in another comment of the bot', () => {
    const quoted = capture({ 'a.png': 'changed', 'b.png': 'new' }, { before: 'プレビュー: \n' });
    assert.equal(judge(NAMED, [quoted]).capture.state, 'none');
  });

  it('does not count a capture of an older head', () => {
    const outcome = judge(NAMED, [capture({ 'a.png': 'changed', 'b.png': 'new' }, { head: OLD_HEAD })]);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.capture.state, 'stale');
  });

  it('does not match a capture without a head when the head of the PR is unknown', () => {
    assert.equal(judge(NAMED, [capture({ 'a.png': 'changed', 'b.png': 'new' }, { head: '' })], '').ok, false);
  });

  it('fails naming each screen that is missing, not captured or unchanged, even if another one is fine', () => {
    const shots = { 'a.png': 'changed', 'same.png': 'same', 'broken.png': 'incomplete', 'odd.png': 'surprise' };
    const outcome = judge('自動撮影: a.png, same.png, broken.png, odd.png, typo.png', [capture(shots)]);
    assert.equal(outcome.ok, false);
    assert.deepEqual(
      outcome.capture.problems.map((p) => p.file),
      ['same.png', 'broken.png', 'odd.png', 'typo.png']
    );
    const message = formatFailure(outcome);
    assert.match(message, /- `same\.png`: before と after が同じ画像/);
    assert.match(message, /- `broken\.png`: 撮れなかったか/);
    assert.match(message, /- `typo\.png`: コメントに無い/);
  });

  it('fails when the body names no screen, however many images the comment has', () => {
    assert.equal(judge('## 見た目の証跡\n', [capture({ 'a.png': 'changed' })]).verdict, 'missing-image');
  });

  it('tells to wait for the capture when the named screens have no comment for the current head yet', () => {
    assert.match(formatFailure(judge(NAMED, [])), /`a\.png`, `b\.png` を、今の head で撮ったコメントがまだ無い/);
  });

  it('still passes by an image in the body or by the no-visual-change label without any comment', () => {
    assert.equal(judge(IMAGE_BODY, []).verdict, 'has-image');
    assert.equal(evaluate({ ...feat({ labels: ['no-visual-change'] }), files: [CSS], head: HEAD }).verdict, 'waived');
  });
});

describe('formatFailure', () => {
  const failed = (body) => formatFailure(evaluate({ ...feat({ body }), files: [CSS] }));

  it('names the plain links to images and tells to prefix them with "!"', () => {
    const message = failed(
      '## 見た目の証跡\n\n| [before](https://i.gyazo.com/a.png) | [after](https://i.gyazo.com/b.png) |\n'
    );
    assert.match(message, /画像記法になっていないリンク/);
    assert.match(
      message,
      /- `\[before\]\(https:\/\/i\.gyazo\.com\/a\.png\)`\n- `\[after\]\(https:\/\/i\.gyazo\.com\/b\.png\)`/
    );
    assert.match(message, /先頭に `!` を足す/);
  });

  it('wraps a link containing a backtick in a longer code span so that it stays one span', () => {
    const message = failed('[a`b](https://i.gyazo.com/a.png)');
    assert.ok(message.includes('- `` [a`b](https://i.gyazo.com/a.png) ``'), message);
  });

  it('does not add the section when the body has no link to an image', () => {
    const message = failed('## Summary\n\n[ADR](docs/adr/0036-visual-evidence-on-prs.md)');
    assert.doesNotMatch(message, /画像記法になっていないリンク|先頭に `!`/);
  });
});

describe('evaluate', () => {
  it('passes a visual change whose PR body has an image', () => {
    assert.equal(evaluate({ ...feat({ body: IMAGE_BODY }), files: [CSS] }).verdict, 'has-image');
  });

  it('passes a visual change whose PR body has an <img src> tag', () => {
    const body = '<img alt="after" src="https://github.com/user-attachments/assets/x">';
    assert.equal(evaluate({ ...feat({ body }), files: [CSS] }).verdict, 'has-image');
  });

  it('fails a visual change whose PR body has no image and reports the matched files', () => {
    const outcome = evaluate({
      ...feat({ body: '## Summary\n\nfoo' }),
      files: [CSS, 'packages/verify/src/services/x.ts'],
    });
    assert.equal(outcome.ok, false);
    assert.deepEqual(outcome.visualFiles, [CSS]);
    assert.deepEqual(outcome.imageLinks, []);
  });

  it('keeps failing a body whose only images are plain links, and reports those links', () => {
    const outcome = evaluate({ ...feat({ body: '[before](https://i.gyazo.com/a.png)' }), files: [CSS] });
    assert.equal(outcome.verdict, 'missing-image');
    assert.deepEqual(outcome.imageLinks, ['[before](https://i.gyazo.com/a.png)']);
  });

  it('fails when the only image is inside an HTML comment', () => {
    const body = '## 見た目の証跡\n\n<!-- ![before](https://i.gyazo.com/a.png) -->\n';
    assert.equal(evaluate({ ...feat({ body }), files: [CSS] }).ok, false);
  });

  it('fails when the only image is inside a fenced code block', () => {
    const body = '```\n![before](https://i.gyazo.com/a.png)\n```\n';
    assert.equal(evaluate({ ...feat({ body }), files: [CSS] }).ok, false);
  });

  it('fails when the only image is inside inline code', () => {
    const body = '例: `<img src="https://i.gyazo.com/a.png">`';
    assert.equal(evaluate({ ...feat({ body }), files: [CSS] }).ok, false);
  });

  it('passes a visual change without an image when the no-visual-change label is set', () => {
    assert.equal(evaluate({ ...feat({ labels: ['no-visual-change'] }), files: [CSS] }).verdict, 'waived');
  });

  it('passes a PR that changes only non-visual paths (tests, translations, ui/tabs, verify ui/controllers)', () => {
    const files = [
      'packages/verify/src/ui/__tests__/ResultPanel.test.ts',
      'packages/verify/src/i18n/translations/en.ts',
      'packages/editor/src/ui/tabs/TabManager.ts',
      'packages/verify/src/ui/controllers/FileController.ts',
    ];
    assert.equal(evaluate({ ...feat(), files }).verdict, 'no-visual-files');
  });

  it('does not exempt a chore PR that changes a visual path', () => {
    assert.equal(evaluate({ ...feat({ title: 'chore: foo' }), files: [CSS] }).verdict, 'missing-image');
  });

  it('does not exempt docs / ci typed titles either when visual files change', () => {
    for (const title of ['docs: foo', 'ci(repo): foo', 'chore!: foo']) {
      assert.equal(evaluate({ ...feat({ title }), files: [CSS] }).verdict, 'missing-image', title);
    }
  });

  it('exempts docs / ci / chore typed titles that change no visual path', () => {
    for (const title of ['docs: foo', 'ci(repo): foo', 'chore!: foo']) {
      const outcome = evaluate({
        ...feat({ title }),
        files: ['docs/adr/0036-x.md', 'packages/verify/src/services/x.ts'],
      });
      assert.equal(outcome.verdict, 'exempt', title);
    }
  });

  it('exempts dependency bumps and dependabot PRs', () => {
    assert.equal(evaluate({ ...feat({ title: 'fix(deps): bump foo' }), files: [CSS] }).verdict, 'exempt');
    assert.equal(evaluate({ ...feat({ title: 'chore(deps): bump foo' }), files: [CSS] }).verdict, 'exempt');
    assert.equal(evaluate({ ...feat({ author: 'dependabot[bot]' }), files: [CSS] }).verdict, 'exempt');
  });
});

describe('CLI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'require-visual-evidence-'));
  /** `gh pr view --json title,body,labels,author` の出力の形で書き、そのパスを返す。 */
  function prFile({ body = '', labels = [], ...rest } = {}) {
    const path = join(dir, `pr-${Math.random().toString(36).slice(2)}.json`);
    const json = {
      title: 'feat(verify): foo',
      body,
      labels: labels.map((name) => ({ name })),
      author: { login: 'someone' },
      ...rest,
    };
    writeFileSync(path, JSON.stringify(json));
    return path;
  }
  function run(files, args, env = {}) {
    return spawnSync(process.execPath, [SCRIPT, ...args], {
      input: `${files.join('\n')}\n`,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env },
    });
  }

  it('exits 1 with an ::error:: annotation when the PR body has no image', () => {
    const child = run([CSS], ['--pr', prFile()]);
    assert.equal(child.status, 1);
    assert.match(child.stdout, /^::error /m);
  });

  it('names the plain links to images in the failure output', () => {
    const child = run([CSS], ['--pr', prFile({ body: '| [after](https://i.gyazo.com/b.png) |' })]);
    assert.equal(child.status, 1);
    assert.match(child.stdout, /^- `\[after\]\(https:\/\/i\.gyazo\.com\/b\.png\)`$/m);
  });

  it('exits 0 when the PR body in the PR JSON has an image', () => {
    assert.equal(run([CSS], ['--pr', prFile({ body: IMAGE_BODY })]).status, 0);
  });

  it('waives by the no-visual-change label in the PR JSON', () => {
    assert.equal(run([CSS], ['--pr', prFile({ labels: ['no-visual-change'] })]).status, 0);
  });

  it('judges by the current body and labels in the PR JSON, ignoring stale PR_BODY / PR_LABELS env', () => {
    const child = run([CSS], ['--pr', prFile()], { PR_BODY: IMAGE_BODY, PR_LABELS: '["no-visual-change"]' });
    assert.equal(child.status, 1);
  });

  it('reads the comments as JSON lines and compares them with headRefOid of the PR JSON', () => {
    const comments = join(dir, 'comments.jsonl');
    const lines = [{ login: 'someone', body: 'a\nb' }, capture({ 'a.png': 'changed' })].map((c) => JSON.stringify(c));
    writeFileSync(comments, `${lines.join('\n')}\n`);
    const body = '自動撮影: a.png';
    const status = (pr) => run([CSS], ['--pr', prFile({ body, ...pr }), '--comments', comments]).status;
    assert.equal(status({ headRefOid: HEAD }), 0);
    assert.equal(status({ headRefOid: OLD_HEAD }), 1);
    assert.equal(status({}), 2, 'headRefOid を取り忘れた');
  });

  it('exits 2 when --pr is not given', () => {
    assert.equal(run([CSS], []).status, 2);
  });
});
