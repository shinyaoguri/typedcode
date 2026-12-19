/**
 * scripts/inflight.mjs (並行作業の重なりの一覧 / #1120) の検証。
 *
 * ルートに vitest の設定が無いので node:test で書く。実行: `node --test scripts/inflight.test.mjs`
 * (`npm run check:fast` の `node --test 'scripts/*.test.mjs'` に自動で乗る)。
 * CLI は PATH の先頭に置いた偽の `gh` (fixture を返し、呼ばれた引数を記録するだけ) に対して走らせる
 * (nightly-gate.test.mjs と同じ型)。偽の `gh` は、クラウドのセッションと同じく GraphQL を使う呼び出しを
 * 403 で断る (#1134)。`gh` が無いときは、PATH を空のディレクトリだけにする。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LIST_LIMIT, normalizePath, parseArgs, touches, UsageError } from './inflight.mjs';

const SCRIPT = fileURLToPath(new URL('./inflight.mjs', import.meta.url));
const CLAIM_LABEL = 'status: in progress';

/**
 * 偽の gh。呼ばれた引数を 1 行ずつ記録し、fixture を REST の応答の形で返す。実物に合わせてあるところ:
 *   - `pr` / `issue` / `api graphql` は 403 (クラウドのセッションの振る舞い)
 *   - 1 ページは per_page 件 (既定 30、上限 100) で、続きがあることは応答の本文からは分からない
 *   - PR の一覧に `changed_files` は無い (PR 1 件の応答にだけある)
 *   - 変更ファイルは 3,000 件で打ち切られる
 *   - Issue の一覧には PR が混ざる (`pull_request` を持つ)
 * `failures` は引数の前方一致で選び、fixture より先に当てる。
 */
const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(process.env.INFLIGHT_GH_LOG, JSON.stringify(args) + '\\n');
const { prs, issues, failures } = JSON.parse(readFileSync(process.env.INFLIGHT_GH_FIXTURE, 'utf8'));

function fail(stderr, status) {
  process.stderr.write(stderr);
  process.exitCode = status;
}
function respond() {
  const failure = failures.find((f) => f.match.every((m, i) => (args[i] ?? '').startsWith(m)));
  if (failure) return fail(failure.stderr, failure.status);
  if (args[0] !== 'api' || args[1] === 'graphql') {
    return fail('HTTP 403: GitHub GraphQL is not available from Claude Code sessions', 1);
  }
  const [path, query] = args[1].split('?');
  const params = new URLSearchParams(query);
  const perPage = Math.min(Number(params.get('per_page') ?? 30), 100);
  const page = Number(params.get('page') ?? 1);
  const send = (body) => process.stdout.write(JSON.stringify(body));
  const sendPage = (items) => send(items.slice((page - 1) * perPage, page * perPage));
  const listed = ({ files, changed_files, ...rest }) => rest;

  const root = 'repos/{owner}/{repo}/';
  if (path === root + 'pulls' && params.get('state') === 'open') return sendPage(prs.map(listed));
  if (path === root + 'issues' && params.get('state') === 'open') {
    return sendPage(issues.filter((issue) => issue.labels.some((label) => label.name === params.get('labels'))));
  }
  const [, number, files] = path.match(/[/]pulls[/]([0-9]+)([/]files)?$/) ?? [];
  const pr = prs.find((candidate) => candidate.number === Number(number));
  if (!pr) return fail('fake gh: no response for ' + args.join(' '), 99);
  if (files) return sendPage(pr.files.slice(0, 3000).map((filename) => ({ filename, status: 'modified' })));
  const { files: _, ...detail } = pr;
  return send(detail);
}
respond();
`;

let work;
let bin;
let emptyBin;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'inflight-'));
  bin = join(work, 'bin');
  emptyBin = join(work, 'empty');
  for (const dir of [bin, emptyBin]) mkdirSync(dir);
  writeFileSync(join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
});
after(() => rmSync(work, { recursive: true, force: true }));

/** open な PR の 1 件。files は変更後のパスの配列。 */
function pr(number, files, extra = {}) {
  return {
    number,
    title: `title ${number}`,
    head: { ref: `feat/pr-${number}` },
    draft: false,
    changed_files: files.length,
    files,
    ...extra,
  };
}

/** 着手印の付いた Issue の 1 件。 */
function issue(number, title, extra = {}) {
  return { number, title, labels: [{ name: CLAIM_LABEL }], ...extra };
}

/** `n` 個の連番のファイル (dir/f000.ts …)。 */
function manyFiles(dir, n) {
  return Array.from({ length: n }, (_, i) => `${dir}/f${String(i).padStart(4, '0')}.ts`);
}

/**
 * 偽の gh の fixture を作る。
 *
 * @param {{ prs?: object[], issues?: object[], failures?: { match: string[], stderr: string, status: number }[] }} spec
 */
function fixture({ prs = [], issues = [], failures = [] }) {
  return { prs, issues, failures };
}

let runCount = 0;
/**
 * CLI を走らせる。
 *
 * @param {string[]} args
 * @param {object | null} data fixture() の値。null なら gh を PATH に置かない
 */
function run(args, data) {
  runCount += 1;
  const fixturePath = join(work, `fixture-${runCount}.json`);
  const logPath = join(work, `log-${runCount}.jsonl`);
  writeFileSync(fixturePath, JSON.stringify(data ?? {}));
  writeFileSync(logPath, '');
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: {
      PATH: data ? `${bin}${delimiter}${process.env.PATH}` : emptyBin,
      INFLIGHT_GH_FIXTURE: fixturePath,
      INFLIGHT_GH_LOG: logPath,
    },
  });
  const calls = readFileSync(logPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls };
}

/** 呼ばれた gh がすべて REST の GET (`gh api <パス>` だけで、ほかの引数が無い) か。 */
function assertReadOnly(calls) {
  assert.ok(calls.length > 0, 'gh が呼ばれていない');
  for (const call of calls) {
    assert.ok(
      call.length === 2 && call[0] === 'api' && call[1].startsWith('repos/'),
      `REST の GET でない呼び出し: ${call.join(' ')}`
    );
  }
}

/** 呼ばれた api のうち、パス (`?` の前) が `suffix` で終わるものの `page`。 */
function pagesOf(calls, suffix) {
  return calls
    .map((call) => call[1].split('?'))
    .filter(([path]) => path === `repos/{owner}/{repo}/${suffix}`)
    .map(([, query]) => Number(new URLSearchParams(query).get('page')));
}

const PRS = [
  pr(1111, ['packages/verify/src/charts/IntegratedChart.ts', 'packages/verify/src/ui/AppController.ts']),
  pr(1102, ['packages/editor/src/main.ts'], { draft: true, head: { ref: 'fix/editor-main' } }),
  pr(1093, ['packages/verify-cli/src/index.ts']),
];
const ISSUES = [issue(1120, 'inflight の一覧'), issue(1119, 'SessionStart フック')];

describe('node scripts/inflight.mjs (引数なし)', () => {
  it('open な PR の番号・ブランチ・変更ファイルと、着手中の Issue を出す', () => {
    const result = run([], fixture({ prs: PRS, issues: ISSUES }));
    assert.equal(result.status, 0, result.stderr);
    const out = result.stdout;
    assert.match(out, /^open な PR: 3 件$/m);
    assert.match(out, /^#1102 fix\/editor-main \[draft\] title 1102$/m);
    assert.match(out, /^#1111 feat\/pr-1111 title 1111$/m);
    assert.match(out, /^ {4}packages\/verify\/src\/charts\/IntegratedChart\.ts$/m);
    assert.match(out, /^ {4}packages\/verify\/src\/ui\/AppController\.ts$/m);
    assert.match(out, /^ {4}packages\/editor\/src\/main\.ts$/m);
    // PR は番号順に並ぶ
    assert.ok(out.indexOf('#1093') < out.indexOf('#1102') && out.indexOf('#1102') < out.indexOf('#1111'));
    assert.match(out, new RegExp(`^着手中の Issue \\(${CLAIM_LABEL}\\): 2 件$`, 'm'));
    assert.match(out, /^#1119 SessionStart フック$/m);
    assert.match(out, /^#1120 inflight の一覧$/m);
    assertReadOnly(result.calls);
  });

  it('着手印の無い Issue と、着手印の付いた PR は、着手中の Issue に数えない', () => {
    const issues = [
      ...ISSUES,
      issue(1001, '印の無い Issue', { labels: [{ name: 'bug' }] }),
      issue(1002, '印の付いた PR', { pull_request: { url: 'https://api.github.com/…/pulls/1002' } }),
    ];
    const result = run([], fixture({ issues }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^着手中の Issue \(status: in progress\): 2 件$/m);
    assert.doesNotMatch(result.stdout, /#1001|#1002/);
  });

  it('PR も Issue も無ければ「なし」と出す', () => {
    const result = run([], fixture({}));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^open な PR: なし$/m);
    assert.match(result.stdout, /^着手中の Issue \(status: in progress\): なし$/m);
  });
});

describe('node scripts/inflight.mjs --paths', () => {
  it('そのパスに触っている open な PR と、触っているファイルだけを出す', () => {
    const result = run(['--paths', 'packages/verify/src/charts'], fixture({ prs: PRS, issues: ISSUES }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^触っている open な PR: 1 件$/m);
    assert.match(result.stdout, /^#1111 feat\/pr-1111 title 1111$/m);
    assert.match(result.stdout, /^ {4}packages\/verify\/src\/charts\/IntegratedChart\.ts$/m);
    assert.doesNotMatch(result.stdout, /AppController/);
    assert.doesNotMatch(result.stdout, /#1102|#1093/);
    assert.doesNotMatch(result.stdout, /重なりなし/);
    assertReadOnly(result.calls);
  });

  it('複数のパスを受け取り、どれかに触っている PR を出す (ファイルそのものも当たる)', () => {
    const result = run(
      ['--paths', 'packages/editor/src/main.ts', 'packages/verify/src/ui/'],
      fixture({ prs: PRS, issues: ISSUES })
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^触っている open な PR: 2 件$/m);
    assert.match(result.stdout, /^#1102 /m);
    assert.match(result.stdout, /^#1111 /m);
    assert.doesNotMatch(result.stdout, /IntegratedChart/);
  });

  it('触っている PR が無ければ「重なりなし」と出して 0 で終わる', () => {
    const result = run(['--paths', 'packages/workers'], fixture({ prs: PRS, issues: ISSUES }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^重なりなし: 指定したパスに触っている open な PR は無い \(open な PR 3 件を見た\)$/m);
    assert.doesNotMatch(result.stdout, /#1111|#1102|#1093/);
  });

  it('パスの区切りで照合する (packages/verify は packages/verify-cli に当たらない)', () => {
    const result = run(['--paths', './packages/verify/'], fixture({ prs: PRS }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^指定したパス: packages\/verify$/m);
    assert.match(result.stdout, /^#1111 /m);
    assert.doesNotMatch(result.stdout, /#1093|verify-cli/);
  });
});

describe('100 件を超える一覧', () => {
  it('open な PR をページを回して全件引く', () => {
    const prs = Array.from({ length: 101 }, (_, i) => pr(i + 1, [`src/f${i + 1}.ts`]));
    const result = run(['--paths', 'src/f101.ts'], fixture({ prs }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^#101 feat\/pr-101 title 101$/m);
    assert.deepEqual(pagesOf(result.calls, 'pulls'), [1, 2]);
    assertReadOnly(result.calls);
  });

  it('着手中の Issue をページを回して全件引く', () => {
    const issues = Array.from({ length: 201 }, (_, i) => issue(i + 1, `issue ${i + 1}`));
    const result = run([], fixture({ issues }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^着手中の Issue \(status: in progress\): 201 件$/m);
    assert.match(result.stdout, /^#201 issue 201$/m);
    assert.deepEqual(pagesOf(result.calls, 'issues'), [1, 2, 3]);
  });

  it('1 つの PR の変更ファイルをページを回して全件引き、101 件目以降も照合する', () => {
    const files = [...manyFiles('packages/shared/src', 100), ...manyFiles('packages/author/src', 50)];
    const result = run(['--paths', 'packages/author/src/f0042.ts'], fixture({ prs: [pr(930, files), PRS[0]] }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^#930 feat\/pr-930 title 930$/m);
    assert.match(result.stdout, /^ {4}packages\/author\/src\/f0042\.ts$/m);
    assert.deepEqual(pagesOf(result.calls, 'pulls/930/files'), [1, 2]);
    assert.deepEqual(pagesOf(result.calls, 'pulls/1111/files'), [1]);
    assertReadOnly(result.calls);
  });

  it('ちょうど 100 件でも、取りこぼしも止まらなくなることも無い', () => {
    const result = run([], fixture({ prs: [pr(930, manyFiles('src', 100))] }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^ {4}src\/f0099\.ts$/m);
    assert.doesNotMatch(result.stdout, /全部は読めなかった/);
    assert.deepEqual(pagesOf(result.calls, 'pulls/930/files'), [1, 2]);
  });
});

describe('変更ファイルを全部は読めない PR', () => {
  // REST の files は 3,000 件で打ち切られる
  const huge = pr(931, manyFiles('packages/shared/src', 3500));

  it('当たらなくても「重なりなし」と言わずに名指しする', () => {
    const result = run(['--paths', 'packages/workers'], fixture({ prs: [huge] }));
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /^重なりなし:/m);
    assert.match(result.stdout, /読めた範囲では重なりなし/);
    assert.match(result.stdout, /^変更ファイルを全部は読めなかった PR: #931 /m);
    assert.equal(pagesOf(result.calls, 'pulls/931/files').length, 30, '打ち切られる件数より先のページは引かない');
  });

  it('一覧でも、読めた件数を添える', () => {
    const result = run([], fixture({ prs: [huge] }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^#931 feat\/pr-931 title 931 \(変更 3500 件のうち 3000 件だけ読めた\)$/m);
  });

  it('ページが途中で途切れて件数が足りないときも名指しする', () => {
    const short = pr(932, manyFiles('packages/shared/src', 100), { changed_files: 168 });
    const result = run(['--paths', 'packages/workers'], fixture({ prs: [short] }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^変更ファイルを全部は読めなかった PR: #932 /m);
  });
});

describe('読めなかったときは非 0 で終わる', () => {
  it('gh が無ければ、その旨を出して 1 で終わる', () => {
    const result = run([], null);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /`gh` \(GitHub CLI\) が見つからない/);
    assert.equal(result.stdout, '');
  });

  it('gh が認証されていなければ (exit 4)、gh auth login を案内して 1 で終わる', () => {
    const result = run(
      ['--paths', 'packages/verify'],
      fixture({
        failures: [
          {
            match: ['api'],
            stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
            status: 4,
          },
        ],
      })
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /`gh` が認証されていない。`gh auth login`/);
    assert.doesNotMatch(result.stdout, /重なりなし/);
  });

  it('gh のその他の失敗は stderr を添えて 1 で終わる', () => {
    const result = run(
      [],
      fixture({ failures: [{ match: ['api', 'repos/{owner}/{repo}/issues'], stderr: 'HTTP 502', status: 1 }] })
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /`gh` が失敗した: HTTP 502/);
  });

  it('PR が上限の件数に届いたら、取りこぼしとして 1 で終わる (黙って欠けた一覧を出さない)', () => {
    const prs = Array.from({ length: LIST_LIMIT }, (_, i) => pr(i + 1, []));
    const result = run(['--paths', 'packages/verify'], fixture({ prs }));
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`open な PR が上限 ${LIST_LIMIT} 件に届いた`));
    assert.doesNotMatch(result.stdout, /重なりなし/);
  });

  it('着手中の Issue が上限の件数に届いたときも、取りこぼしとして 1 で終わる', () => {
    const issues = Array.from({ length: LIST_LIMIT }, (_, i) => issue(i + 1, ''));
    const result = run([], fixture({ issues }));
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`Issue が上限 ${LIST_LIMIT} 件に届いた`));
    assert.equal(result.stdout, '');
  });
});

describe('引数の誤りは 2 で終わる', () => {
  for (const args of [['--paths'], ['packages/verify'], ['--paths', '/abs/path'], ['--paths', 'a', '--json']]) {
    it(`${JSON.stringify(args)}`, () => {
      const result = run(args, fixture({}));
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /使い方:/);
      assert.deepEqual(result.calls, [], 'gh を呼ぶ前に止まる');
    });
  }

  it('--help は使い方を出して 0 で終わる', () => {
    const result = run(['--help'], fixture({}));
    assert.equal(result.status, 0);
    assert.match(result.stdout, /使い方:/);
    assert.deepEqual(result.calls, []);
  });
});

describe('照合の部品', () => {
  it('touches はパスそのものと、その下のファイルにだけ当たる', () => {
    assert.equal(touches('packages/verify/src/a.ts', 'packages/verify'), true);
    assert.equal(touches('packages/verify', 'packages/verify'), true);
    assert.equal(touches('packages/verify-cli/src/a.ts', 'packages/verify'), false);
    assert.equal(touches('packages/verifyx', 'packages/verify'), false);
    assert.equal(touches('a/packages/verify/b.ts', 'packages/verify'), false);
  });

  it('normalizePath は先頭の ./ と末尾の / を落とし、空と絶対パスを拒む', () => {
    assert.equal(normalizePath('./packages/verify/'), 'packages/verify');
    assert.equal(normalizePath('././a//'), 'a');
    assert.equal(normalizePath('AGENTS.md'), 'AGENTS.md');
    for (const raw of ['', '.', './', '/abs']) assert.throws(() => normalizePath(raw), UsageError);
  });

  it('parseArgs は --paths の後ろをすべてパスとして受け取り、重複を畳む', () => {
    assert.deepEqual(parseArgs([]), { help: false, paths: null });
    assert.deepEqual(parseArgs(['--paths', 'a', './a/', 'b']), { help: false, paths: ['a', 'b'] });
    assert.deepEqual(parseArgs(['-h']), { help: true, paths: null });
  });
});
