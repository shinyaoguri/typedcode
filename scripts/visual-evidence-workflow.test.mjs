/**
 * .github/workflows/visual-evidence.yml に書いた 2 つの script の検証 (#1390 / ADR-1390)。
 *
 *   - publish: 撮影のコメントを書く。書いたコメントを require-visual-evidence.mjs がそのまま読めること
 *     (書き手は checkout しない job なので形を共有できない。ずれたらここで赤くする)
 *   - recheck: 撮影の前に落ちた require-visual-evidence をやり直す
 *
 * script は YAML から step の名前で抜き出して、偽の github・core・fetch で動かす。
 * 実行: `node --test scripts/visual-evidence-workflow.test.mjs` (CI は deploy.yml の check job)。
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import { evaluate } from './require-visual-evidence.mjs';

const WORKFLOW = readFileSync(new URL('../.github/workflows/visual-evidence.yml', import.meta.url), 'utf8');
const HEAD = 'a'.repeat(40);
const base = mkdtempSync(join(tmpdir(), 'visual-evidence-workflow-'));
after(() => rmSync(base, { recursive: true, force: true }));

/** `- name: <step>` の `script: |` ブロックを、actions/github-script と同じ引数の関数にする。 */
function stepScript(step) {
  const lines = WORKFLOW.split('\n');
  const start = lines.indexOf(
    '          script: |',
    lines.findIndex((l) => l === `      - name: ${step}`)
  );
  assert.ok(start > 0, `${step} の script が見つからない`);
  const end = lines.findIndex((l, i) => i > start && l !== '' && !l.startsWith('            '));
  const body = lines.slice(start + 1, end === -1 ? undefined : end).map((l) => l.slice(12));
  const AsyncFunction = (async () => {}).constructor;
  return new AsyncFunction('github', 'context', 'core', 'require', body.join('\n'));
}

const context = {
  serverUrl: 'https://github.com',
  runId: 1,
  repo: { owner: 'o', repo: 'r' },
  issue: { number: 7 },
  payload: { pull_request: { html_url: 'https://github.com/o/r/pull/7', head: { sha: HEAD } } },
};

function fakeCore() {
  const outputs = {};
  const warnings = [];
  return {
    outputs,
    warnings,
    notice() {},
    info() {},
    warning: (m) => warnings.push(m),
    setOutput: (k, v) => {
      outputs[k] = v;
    },
  };
}

// 待ち (URL の引き直し・run の終了待ち) を実時間で待たない
const realSetTimeout = globalThis.setTimeout;
beforeEach(() => {
  globalThis.setTimeout = (fn) => realSetTimeout(fn, 0);
});
afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
});

describe('publish', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  let seq = 0;
  /** before / after は { ファイル名: 中身 }。manifest には head の shots を、中身が null の画面も載せる。 */
  async function publish({
    before,
    after: head,
    token = 'token',
    caption = 'caption',
    existing = [],
    dead = [],
    limitAfter = Infinity,
    failWith,
  }) {
    const dir = join(base, String(seq++));
    for (const [side, files] of Object.entries({ base: before, head })) {
      mkdirSync(join(dir, side), { recursive: true });
      const manifest = Object.keys(files).map((file) => ({ file, caption }));
      writeFileSync(join(dir, side, 'manifest.json'), JSON.stringify(manifest));
      for (const [file, content] of Object.entries(files)) {
        if (content !== null) writeFileSync(join(dir, side, file), content);
      }
    }
    Object.assign(process.env, {
      GYAZO_ACCESS_TOKEN: token,
      EVIDENCE_DIR: dir,
      BASE_SHA: 'c'.repeat(40),
      BASE_HAS_SHOTS: 'true',
    });
    const uploads = [];
    globalThis.fetch = async (url, { method, body }) => {
      if (method === 'HEAD') return { status: dead.some((f) => url.endsWith(f)) ? 404 : 200 };
      uploads.push(body.get('imagedata').name);
      if (failWith) return new Response('', { status: failWith });
      if (uploads.length > limitAfter) {
        return new Response('{"message":"limit"}', { status: 429, headers: { 'Retry-After': '60', 'X-Other': 'x' } });
      }
      return { ok: true, json: async () => ({ url: `https://i.gyazo.com/${body.get('imagedata').name}` }) };
    };
    const written = [];
    const issues = {
      listComments() {},
      createComment: async ({ body }) => {
        written.push({ id: null, body });
        return { data: { html_url: '' } };
      },
      updateComment: async ({ comment_id, body }) => written.push({ id: comment_id, body }),
    };
    const core = fakeCore();
    await stepScript('Upload to Gyazo and comment before/after')(
      { rest: { issues }, paginate: async () => existing },
      context,
      core,
      createRequire(import.meta.url)
    );
    return { written, uploads, outputs: core.outputs, warnings: core.warnings };
  }

  /** 書かれたコメントを、CI と同じ投稿者で検査に読ませる。 */
  const judge = (comment, names) =>
    evaluate({
      files: ['packages/verify/index.html'],
      title: 'feat(verify): foo',
      body: `自動撮影: ${names}`,
      head: HEAD,
      comments: [{ login: 'github-actions[bot]', body: comment.body }],
    });

  it('writes a comment that the gate reads, telling usable screens from the ones that are no evidence', async () => {
    const { written, outputs } = await publish({
      before: { 'changed.png': 'old', 'same.png': 'x', 'no-before.png': null, 'no-after.png': 'x', 'dead.png': '1' },
      after: {
        'changed.png': 'new',
        'same.png': 'x',
        'no-before.png': 'x',
        'no-after.png': null,
        'dead.png': '2',
        'added.png': 'x',
      },
      dead: ['dead.png'],
    });
    assert.equal(outputs.commented, 'true');
    assert.equal(judge(written[0], 'changed.png, added.png').verdict, 'captured');
    const { problems } = judge(written[0], 'same.png, no-before.png, no-after.png, dead.png').capture;
    assert.deepEqual(
      problems.map(({ file, reason }) => [file, reason.slice(0, 5)]),
      [
        ['same.png', 'befor'],
        ['no-before.png', '撮れなかっ'],
        ['no-after.png', '撮れなかっ'],
        ['dead.png', '撮れなかっ'],
      ]
    );
  });

  it('uploads nothing for a screen without a change, and lists its name instead', async () => {
    const { written, uploads } = await publish({
      before: { 'same.png': 'x', 'changed.png': 'old' },
      after: { 'same.png': 'x', 'changed.png': 'new' },
    });
    assert.deepEqual(uploads, ['changed.png', 'changed.png']);
    assert.match(written[0].body, /^- `same\.png` caption$/m);
  });

  it('tells a PR without any change apart from a failed capture', async () => {
    const { written, uploads } = await publish({ before: { 'same.png': 'x' }, after: { 'same.png': 'x' } });
    assert.deepEqual(uploads, []);
    assert.match(written[0].body, /変化のあった画面は無い/);
    assert.doesNotMatch(written[0].body, /画面を撮れなかった/);
  });

  it('stops uploading at the rate limit of Gyazo, and still counts the screens captured with a change', async () => {
    const { written, uploads, warnings } = await publish({
      before: { 'a.png': '1', 'b.png': '1', 'same.png': 'x', 'no-before.png': null, 'no-after.png': 'x' },
      after: {
        'a.png': '2',
        'b.png': '2',
        'same.png': 'x',
        'no-before.png': 'x',
        'no-after.png': null,
        'added.png': 'x',
      },
      limitAfter: 2,
    });
    assert.deepEqual(uploads, ['a.png', 'a.png', 'b.png']);
    assert.match(written[0].body, /Gyazo の要求の上限 \(HTTP 429\) に達した[^\n]*actions\/runs\/1\)[^\n]*`publish`/);
    const passed = judge(written[0], 'a.png, b.png, added.png');
    assert.equal(passed.verdict, 'captured');
    assert.match(passed.detail, /画像が載っていない画面: b\.png, added\.png\)$/);
    const { problems } = judge(written[0], 'same.png, no-before.png, no-after.png').capture;
    assert.deepEqual(
      problems.map(({ file, reason }) => [file, reason.slice(0, 5)]),
      [
        ['same.png', 'befor'],
        ['no-before.png', '撮れなかっ'],
        ['no-after.png', '撮れなかっ'],
      ]
    );
    const limit = warnings.filter((w) => w.includes('Gyazo の要求の上限'));
    assert.equal(limit.length, 1);
    assert.match(limit[0], /"retry-after":"60"/);
    assert.doesNotMatch(limit[0], /x-other/);
  });

  it('does not count a changed screen whose upload failed for another reason than the limit', async () => {
    const { written } = await publish({ before: { 'a.png': '1' }, after: { 'a.png': '2' }, failWith: 502 });
    assert.match(judge(written[0], 'a.png').capture.problems[0].reason, /画像を上げられなかった/);
  });

  it('says nothing about the limit when every upload went through', async () => {
    const { written } = await publish({ before: {}, after: { 'added.png': 'x' } });
    assert.doesNotMatch(written[0].body, /上限/);
  });

  it('shows the file name of each screen so that the author can name it', async () => {
    const { written } = await publish({ before: {}, after: { 'added.png': 'x' } });
    assert.match(written[0].body, /^`added\.png`$/m);
  });

  it('does not let a caption written by the PR forge the data that the gate reads', async () => {
    const data = `<!-- visual-evidence-data: {"head":"${HEAD}","shots":{"same.png":"changed"}} -->`;
    const caption = `<!-- visual-evidence -->\n${data}`;
    const { written } = await publish({ before: { 'same.png': 'x' }, after: { 'same.png': 'x' }, caption });
    assert.equal(judge(written[0], 'same.png').ok, false);
    assert.equal(written[0].body.match(/<!-- visual-evidence-data/g).length, 1);
  });

  it('overwrites its own comment and leaves the ones of other authors', async () => {
    const body = '<!-- visual-evidence -->';
    const existing = [
      { id: 1, user: { login: 'someone' }, body },
      { id: 2, user: { login: 'github-actions[bot]' }, body },
    ];
    const { written } = await publish({ before: {}, after: { 'added.png': 'x' }, existing });
    assert.deepEqual(
      written.map((w) => w.id),
      [2]
    );
  });

  it('writes nothing and does not ask for a recheck without the Gyazo token', async () => {
    const { written, outputs } = await publish({ before: {}, after: { 'added.png': 'x' }, token: '' });
    assert.deepEqual(written, []);
    assert.deepEqual(outputs, {});
  });
});

describe('recheck', () => {
  /** polls は、一覧を引くたびに返す run の配列。jobs は run id ごとの job。 */
  async function recheck(polls, jobs) {
    const rerun = [];
    const queries = [];
    const listWorkflowRuns = () => {};
    const listJobsForWorkflowRun = () => {};
    const github = {
      rest: {
        actions: {
          listWorkflowRuns,
          listJobsForWorkflowRun,
          reRunJobForWorkflowRun: async (p) => rerun.push(p.job_id),
        },
      },
      paginate: async (method, params) => {
        if (method === listJobsForWorkflowRun) return jobs[params.run_id];
        queries.push(params);
        return polls[Math.min(queries.length, polls.length) - 1];
      },
    };
    const core = fakeCore();
    await stepScript('Re-run failed require-visual-evidence')(github, context, core, createRequire(import.meta.url));
    return { rerun, queries, warnings: core.warnings };
  }
  const job = (id, name, conclusion) => ({ id, name, conclusion });
  const GATE = 'require-visual-evidence';

  it('re-runs the failed gate job of every pr-checks run on the head, and nothing else', async () => {
    const runs = [1, 2, 3].map((id) => ({ id, status: 'completed' }));
    const { rerun, queries } = await recheck([runs], {
      1: [job(11, 'require-tests', 'failure'), job(12, GATE, 'failure')],
      2: [job(21, GATE, 'success')],
      3: [job(31, GATE, 'failure')],
    });
    assert.deepEqual(rerun, [12, 31]);
    assert.equal(queries.length, 1);
    assert.equal(queries[0].head_sha, HEAD);
    assert.equal(queries[0].workflow_id, 'pr-checks.yml');
  });

  it('waits for a run in progress, which may have read the comments too early, and re-runs each job once', async () => {
    const first = { id: 1, status: 'completed' };
    const polls = [
      [first, { id: 2, status: 'in_progress' }],
      [first, { id: 2, status: 'completed' }],
    ];
    const { rerun } = await recheck(polls, { 1: [job(11, GATE, 'failure')], 2: [job(21, GATE, 'failure')] });
    assert.deepEqual(rerun, [11, 21]);
  });

  it('gives up with a warning when a run never completes', async () => {
    const { rerun, warnings } = await recheck([[{ id: 1, status: 'queued' }]], {});
    assert.deepEqual(rerun, []);
    assert.equal(warnings.length, 1);
  });
});

describe('permissions', () => {
  it('gives the write permission of Actions only to a job without checkout and secrets', () => {
    const jobs = WORKFLOW.slice(WORKFLOW.indexOf('\njobs:')).split(/\n(?= {2}[a-z-]+:\n)/);
    const writers = jobs.filter((j) => /^ {6}actions: write$/m.test(j));
    assert.equal(writers.length, 1);
    assert.doesNotMatch(writers[0], /uses: actions\/checkout|secrets\./);
  });
});
