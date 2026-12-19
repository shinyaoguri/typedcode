/**
 * merge-recheck (main が進むたびに開いている PR を検査し直す仕組み / #1155・ADR-1155) の検証。
 *
 * ルートに vitest の設定が無いので node:test で書く。実行: `node --test scripts/merge-recheck.test.mjs`
 * (`npm run check:fast` の `node --test 'scripts/*.test.mjs'` に自動で乗る)。
 *   - merge-recheck.mjs: gh は呼ばず、`gh pr list --json` と jobs API の形を直接渡す
 *   - recheck-merged.sh: 使い捨てのリポジトリと、PATH の先頭に置いた偽の `npm` に対して本当に走らせる
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  formatComment,
  handleBlamed,
  judgeJobs,
  MARKER_PREFIX,
  parseLines,
  RECHECK_STEP,
  selectTargets,
} from './merge-recheck.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const path = (rel) => fileURLToPath(new URL(rel, import.meta.url));

describe('selectTargets', () => {
  const pr = (number, over = {}) => ({
    number,
    headRefOid: SHA_A,
    baseRefName: 'main',
    isDraft: false,
    isCrossRepository: false,
    ...over,
  });

  it('main 向けで draft でなく同じリポジトリの PR を、番号順に選ぶ', () => {
    const got = selectTargets([
      pr(12, { headRefOid: SHA_B }),
      pr(10),
      pr(11, { isDraft: true }),
      pr(13, { isCrossRepository: true }),
      pr(14, { baseRefName: 'release/2026.8' }),
    ]);
    assert.deepEqual(got, [
      { pr: 10, sha: SHA_A },
      { pr: 12, sha: SHA_B },
    ]);
  });

  it('開いている PR が無ければ空', () => {
    assert.deepEqual(selectTargets([]), []);
  });
});

describe('judgeJobs', () => {
  const name = (n, sha = SHA_A) => `recheck (#${n} @ ${sha})`;
  const job = (jobName, conclusion, steps = []) => ({
    name: jobName,
    conclusion,
    html_url: `https://example.test/${jobName}`,
    steps,
  });

  it('検査のステップが落ちたときだけ PR のせいにする', () => {
    const got = judgeJobs([
      job(name(3), 'failure', [
        { name: 'Run actions/checkout', conclusion: 'success' },
        { name: RECHECK_STEP, conclusion: 'failure' },
      ]),
    ]);
    assert.deepEqual(got, [{ pr: 3, sha: SHA_A, verdict: 'blame', url: `https://example.test/${name(3)}` }]);
  });

  it('検査の手前で落ちたら判定できない (error) とし、PR のせいにしない', () => {
    const got = judgeJobs([
      job(name(4), 'failure', [
        { name: 'PR の head を取る', conclusion: 'failure' },
        { name: RECHECK_STEP, conclusion: 'skipped' },
      ]),
      job(name(5), 'failure'),
    ]);
    assert.deepEqual(
      got.map((j) => j.verdict),
      ['error', 'error']
    );
  });

  it('通った・skip・取り消し・判定前を分ける', () => {
    const got = judgeJobs([
      job(name(9), 'success'),
      job(name(7), 'cancelled'),
      job(name(8), 'skipped'),
      job(name(6), null),
    ]);
    assert.deepEqual(
      got.map((j) => [j.pr, j.verdict]),
      [
        [6, 'error'],
        [7, 'cancelled'],
        [8, 'pass'],
        [9, 'pass'],
      ]
    );
  });

  it('recheck でないジョブと、形の崩れた名前は無視する', () => {
    const blamed = [{ name: RECHECK_STEP, conclusion: 'failure' }];
    const got = judgeJobs([
      job('targets', 'failure'),
      job('act', 'failure'),
      job('recheck (#3 @ abc)', 'failure', blamed),
    ]);
    assert.deepEqual(got, []);
  });
});

describe('formatComment', () => {
  const base = { headSha: SHA_A, mainSha: SHA_B, jobUrl: 'https://example.test/job' };

  it('head SHA のマーカーで始まり、main の SHA とジョブを示す', () => {
    const body = formatComment({ ...base, autoMerge: 'disabled' });
    assert.ok(body.startsWith(`${MARKER_PREFIX}${SHA_A} -->`));
    assert.match(body, /`bbbbbbb`/);
    assert.match(body, /https:\/\/example\.test\/job/);
    assert.match(body, /auto-merge を外しました/);
  });

  it('auto-merge が掛かっていなければ、外した・外せなかったとは書かない', () => {
    const body = formatComment({ ...base, autoMerge: 'none' });
    assert.doesNotMatch(body, /auto-merge を外(しました|せませんでした)/);
  });

  it('auto-merge を外せなかったら、手で外すよう求める', () => {
    const body = formatComment({ ...base, autoMerge: 'failed' });
    assert.match(body, /auto-merge を外せませんでした/);
    assert.doesNotMatch(body, /auto-merge を外しました/);
  });
});

describe('handleBlamed', () => {
  const j = { pr: 7, sha: SHA_A, url: 'https://example.test/job' };

  /** gh の呼び出しを記録し、auto-merge を外す呼び出しだけ指定どおりに落とす偽物。 */
  const fakeGh = ({ disableFails = false, comments = '' } = {}) => {
    const calls = [];
    const run = (args) => {
      calls.push(args);
      if (args.includes('--disable-auto') && disableFails) {
        throw Object.assign(new Error('Command failed'), {
          stderr: 'GraphQL: Resource not accessible by integration',
        });
      }
      return args[0] === 'api' ? comments : '';
    };
    return { run, calls, comment: () => calls.find((a) => a[0] === 'pr' && a[1] === 'comment') };
  };

  it('auto-merge を外してからコメントする', () => {
    const gh = fakeGh();
    handleBlamed('o/r', j, SHA_B, true, gh.run);
    assert.ok(gh.calls[0].includes('--disable-auto'));
    assert.match(gh.comment().at(-1), /auto-merge を外しました/);
  });

  it('auto-merge を外せなくてもコメントは付け、手で外すよう求めてから失敗する', () => {
    const gh = fakeGh({ disableFails: true });
    assert.throws(() => handleBlamed('o/r', j, SHA_B, true, gh.run), /Resource not accessible by integration/);
    assert.match(gh.comment().at(-1), /auto-merge を外せませんでした/);
  });

  it('同じ head への指摘が既にあればコメントを重ねない', () => {
    const gh = fakeGh({ comments: `${MARKER_PREFIX}${SHA_A} -->\n本文` });
    handleBlamed('o/r', j, SHA_B, false, gh.run);
    assert.equal(gh.comment(), undefined);
    assert.ok(!gh.calls.some((a) => a.includes('--disable-auto')));
  });
});

describe('parseLines', () => {
  it('1 行 1 件の JSON を配列にし、空行を飛ばす', () => {
    assert.deepEqual(parseLines('{"a":1}\n\n{"a":2}\n'), [{ a: 1 }, { a: 2 }]);
  });
});

describe('ワークフローとスクリプトの整合', () => {
  const workflow = readFileSync(path('../.github/workflows/merge-recheck.yml'), 'utf8');
  /** `jobs:` の下の 1 ジョブ分の定義。 */
  const jobSource = (id) => {
    const from = workflow.indexOf(`\n  ${id}:\n`);
    assert.notEqual(from, -1, `${id} ジョブが無い`);
    const rest = workflow.slice(from + 1);
    const next = rest.slice(1).search(/\n {2}[a-z-]+:\n/);
    return next === -1 ? rest : rest.slice(0, next + 1);
  };

  it('検査のステップ名とジョブ名の形が judgeJobs と揃っている', () => {
    assert.ok(workflow.includes(`- name: ${RECHECK_STEP}\n`));
    assert.ok(workflow.includes('name: recheck (#$' + '{{ matrix.pr }} @ $' + '{{ matrix.sha }})'));
  });

  it('PR のコードを動かす recheck は読み取りの権限だけで、トークンも残さない', () => {
    const recheck = jobSource('recheck');
    assert.match(recheck, /permissions:\n {6}contents: read\n/);
    assert.doesNotMatch(recheck, /: write\b/);
    assert.doesNotMatch(recheck, /GH_TOKEN|GITHUB_TOKEN|github\.token|secrets\./);
    assert.match(recheck, /persist-credentials: false/);
  });

  it('処置する act は auto-merge を外せる権限を持ち、PR のコードを取らない', () => {
    const act = jobSource('act');
    assert.match(act, /contents: write/);
    assert.match(act, /pull-requests: write/);
    assert.doesNotMatch(act, /matrix\.sha|PR_SHA|download-artifact/);
  });
});

describe('recheck-merged.sh', () => {
  let root;
  let repo;
  let env;

  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (file, body) => writeFileSync(join(repo, file), body);
  const commit = (message, files) => {
    for (const [file, body] of Object.entries(files)) write(file, body);
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  /** base から枝を切り、files を書いたコミットの SHA を返す。 */
  const branch = (base, message, files) => {
    git('checkout', '-q', '-f', '--detach', base);
    return commit(message, files);
  };
  const recheck = (main, head) => {
    const r = spawnSync('bash', [path('./recheck-merged.sh'), main, head], {
      cwd: repo,
      env,
      encoding: 'utf8',
    });
    return { status: r.status, out: r.stdout + r.stderr };
  };

  /** a と b の和が 10 以下かを見る検査と、c が ok かを見る検査。片方が落ちても両方回る。 */
  const pkg = (extra = '') =>
    JSON.stringify({
      scripts: { 'check:fast': `node sum.cjs && node ok.cjs${extra}` },
    });
  let base;

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'merge-recheck-'));
    repo = join(root, 'repo');
    const bin = join(root, 'bin');
    mkdirSync(repo);
    mkdirSync(bin);
    // `npm ci` だけを成功させる偽物。依存の導入はここで見る対象ではない
    writeFileSync(join(bin, 'npm'), '#!/bin/sh\n[ "$1" = ci ]\n', { mode: 0o755 });
    env = {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.test',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.test',
      GITHUB_STEP_SUMMARY: '',
    };
    git('init', '-q', '-b', 'main');
    base = commit('base', {
      'package.json': pkg(),
      'package-lock.json': '{}',
      'a.txt': '1',
      'b.txt': '1',
      'c.txt': 'ok',
      'sum.cjs':
        "const r=(f)=>Number(require('node:fs').readFileSync(f,'utf8'));process.exit(r('a.txt')+r('b.txt')>10?1:0)",
      'ok.cjs': "process.exit(require('node:fs').readFileSync('c.txt','utf8').startsWith('ok')?0:1)",
    });
  });

  after(() => rmSync(root, { recursive: true, force: true }));

  it('組み合わせても通る PR は 0', () => {
    const main = branch(base, 'main: a=5', { 'a.txt': '5' });
    const pr = branch(base, 'pr: b=5', { 'b.txt': '5' });
    const r = recheck(main, pr);
    assert.equal(r.status, 0, r.out);
  });

  it('それぞれは通るのに合わせると落ちる PR は 1 で、落ちた検査だけを挙げる', () => {
    const main = branch(base, 'main: a=6', { 'a.txt': '6' });
    const pr = branch(base, 'pr: b=6', { 'b.txt': '6' });
    const r = recheck(main, pr);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /::error::.*main だけなら通る検査: node sum\.cjs$/m);
  });

  it('main だけでも落ちる検査は PR のせいにしない', () => {
    const main = branch(base, 'main: 壊れている', { 'c.txt': 'ng' });
    const pr = branch(base, 'pr: b=5', { 'b.txt': '5' });
    const r = recheck(main, pr);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /main 自身の故障/);
  });

  it('main の故障と組み合わせの事故が重なったら、組み合わせの方だけを挙げる', () => {
    const main = branch(base, 'main: 壊れていて a=6', { 'a.txt': '6', 'c.txt': 'ng' });
    const pr = branch(base, 'pr: b=6', { 'b.txt': '6' });
    const r = recheck(main, pr);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /main だけなら通る検査: node sum\.cjs$/m);
  });

  it('先に main の故障で落ちても、残りの検査を最後まで回して組み合わせの事故を見つける', () => {
    const main = branch(base, 'main: 1 つ目の検査が壊れている', { 'a.txt': '11' });
    const pr = branch(base, 'pr: 2 つ目の検査を壊す', { 'c.txt': 'ng' });
    const r = recheck(main, pr);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /main だけなら通る検査: node ok\.cjs$/m);
  });

  it('main と衝突する PR は検査しない (GitHub がマージを止める)', () => {
    const main = branch(base, 'main: a=6', { 'a.txt': '6' });
    const pr = branch(base, 'pr: a=7', { 'a.txt': '7' });
    const r = recheck(main, pr);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /衝突するので検査しない/);
  });

  it('検査の一覧は、重ねた形の package.json の check:fast から取る', () => {
    const main = branch(base, 'main: 検査を足す', { 'package.json': pkg(' && node -e 0') });
    const pr = branch(base, 'pr: b=5', { 'b.txt': '5' });
    const r = recheck(main, pr);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /::group::node -e 0/);
  });
});

describe('check:fast の形', () => {
  it('` && ` で分けた 1 つずつが単独で回せる (引用符の途中で切れない)', () => {
    const { scripts } = JSON.parse(readFileSync(path('../package.json'), 'utf8'));
    for (const check of scripts['check:fast'].split(' && ')) {
      const r = spawnSync('bash', ['-n', '-c', check], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${check}: ${r.stderr}`);
    }
  });
});
