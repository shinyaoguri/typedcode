/**
 * scripts/inflight.mjs (並行作業の重なりの一覧 / #1120) の検証。
 *
 * ルートに vitest の設定が無いので node:test で書く。実行: `node --test scripts/inflight.test.mjs`
 * (`npm run check:fast` の `node --test 'scripts/*.test.mjs'` に自動で乗る)。
 * CLI は PATH の先頭に置いた偽の `gh` (fixture を返し、呼ばれた引数を記録するだけ) に対して走らせる
 * (nightly-gate.test.mjs と同じ型)。`gh` が無いときは、PATH を空のディレクトリだけにする。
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

/** 偽の gh: 引数の前方一致で fixture の規則を選んで返し、呼ばれた引数を 1 行ずつ記録する。 */
const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(process.env.INFLIGHT_GH_LOG, JSON.stringify(args) + '\\n');
const rules = JSON.parse(readFileSync(process.env.INFLIGHT_GH_FIXTURE, 'utf8'));
const rule = rules.find((r) => r.match.every((m, i) => args[i] === m));
if (!rule) {
  process.stderr.write('fake gh: no rule for ' + args.join(' '));
  process.exitCode = 99;
} else {
  if (rule.stderr) process.stderr.write(rule.stderr);
  if (rule.stdout) process.stdout.write(rule.stdout);
  process.exitCode = rule.status ?? 0;
}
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

/** gh pr list の 1 件。files は変更後のパスの配列。 */
function pr(number, files, extra = {}) {
  return {
    number,
    title: `title ${number}`,
    headRefName: `feat/pr-${number}`,
    isDraft: false,
    changedFiles: files.length,
    files: files.map((path) => ({ path, additions: 1, deletions: 0 })),
    ...extra,
  };
}

/** `n` 個の連番のファイル (dir/f000.ts …)。 */
function manyFiles(dir, n) {
  return Array.from({ length: n }, (_, i) => `${dir}/f${String(i).padStart(4, '0')}.ts`);
}

/**
 * fixture の規則を作る。
 *
 * @param {{ prs?: object[], issues?: object[], api?: Record<number, string[]>, rules?: object[] }} spec
 */
function rules({ prs = [], issues = [], api = {}, rules: extra = [] }) {
  return [
    ...extra,
    { match: ['pr', 'list'], stdout: JSON.stringify(prs) },
    { match: ['issue', 'list'], stdout: JSON.stringify(issues) },
    ...Object.entries(api).map(([number, files]) => ({
      match: ['api', '--paginate', `repos/{owner}/{repo}/pulls/${number}/files?per_page=100`],
      stdout: `${files.join('\n')}\n`,
    })),
  ];
}

let runCount = 0;
/**
 * CLI を走らせる。
 *
 * @param {string[]} args
 * @param {object[] | null} fixture null なら gh を PATH に置かない
 */
function run(args, fixture) {
  runCount += 1;
  const fixturePath = join(work, `fixture-${runCount}.json`);
  const logPath = join(work, `log-${runCount}.jsonl`);
  writeFileSync(fixturePath, JSON.stringify(fixture ?? []));
  writeFileSync(logPath, '');
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: {
      PATH: fixture ? `${bin}${delimiter}${process.env.PATH}` : emptyBin,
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

/** 呼ばれた gh がすべて読み取り (pr list / issue list / GET の api) か。 */
function assertReadOnly(calls) {
  assert.ok(calls.length > 0, 'gh が呼ばれていない');
  for (const call of calls) {
    const [command, sub] = call;
    if (command === 'api') {
      const writes = call.filter((arg) => /^(-X|--method|-f|-F|--field|--raw-field|--input)$/.test(arg));
      assert.deepEqual(writes, [], `書き込みうる api の呼び出し: ${call.join(' ')}`);
    } else {
      assert.ok(['pr', 'issue'].includes(command) && sub === 'list', `読み取りでない呼び出し: ${call.join(' ')}`);
    }
  }
}

const PRS = [
  pr(1111, ['packages/verify/src/charts/IntegratedChart.ts', 'packages/verify/src/ui/AppController.ts']),
  pr(1102, ['packages/editor/src/main.ts'], { isDraft: true, headRefName: 'fix/editor-main' }),
  pr(1093, ['packages/verify-cli/src/index.ts']),
];
const ISSUES = [
  { number: 1120, title: 'inflight の一覧' },
  { number: 1119, title: 'SessionStart フック' },
];

describe('node scripts/inflight.mjs (引数なし)', () => {
  it('open な PR の番号・ブランチ・変更ファイルと、着手中の Issue を出す', () => {
    const result = run([], rules({ prs: PRS, issues: ISSUES }));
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
    // 着手中の Issue はラベルで絞って引く
    const issueCall = result.calls.find(([command]) => command === 'issue');
    assert.equal(issueCall[issueCall.indexOf('--label') + 1], CLAIM_LABEL);
  });

  it('PR も Issue も無ければ「なし」と出す', () => {
    const result = run([], rules({}));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^open な PR: なし$/m);
    assert.match(result.stdout, /^着手中の Issue \(status: in progress\): なし$/m);
  });
});

describe('node scripts/inflight.mjs --paths', () => {
  it('そのパスに触っている open な PR と、触っているファイルだけを出す', () => {
    const result = run(['--paths', 'packages/verify/src/charts'], rules({ prs: PRS, issues: ISSUES }));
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
      rules({ prs: PRS, issues: ISSUES })
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^触っている open な PR: 2 件$/m);
    assert.match(result.stdout, /^#1102 /m);
    assert.match(result.stdout, /^#1111 /m);
    assert.doesNotMatch(result.stdout, /IntegratedChart/);
  });

  it('触っている PR が無ければ「重なりなし」と出して 0 で終わる', () => {
    const result = run(['--paths', 'packages/workers'], rules({ prs: PRS, issues: ISSUES }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^重なりなし: 指定したパスに触っている open な PR は無い \(open な PR 3 件を見た\)$/m);
    assert.doesNotMatch(result.stdout, /#1111|#1102|#1093/);
  });

  it('パスの区切りで照合する (packages/verify は packages/verify-cli に当たらない)', () => {
    const result = run(['--paths', './packages/verify/'], rules({ prs: PRS }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^指定したパス: packages\/verify$/m);
    assert.match(result.stdout, /^#1111 /m);
    assert.doesNotMatch(result.stdout, /#1093|verify-cli/);
  });
});

describe('GraphQL の files が 100 件で切れる PR', () => {
  const first100 = manyFiles('packages/shared/src', 100);
  const all150 = [...first100, ...manyFiles('packages/author/src', 50)];
  const big = pr(930, first100, { changedFiles: 150 });

  it('changedFiles が上回る PR だけ REST で全件を引き直し、101 件目以降も照合する', () => {
    const result = run(
      ['--paths', 'packages/author/src/f0042.ts'],
      rules({ prs: [big, PRS[0]], api: { 930: all150 } })
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^#930 /m);
    assert.match(result.stdout, /^ {4}packages\/author\/src\/f0042\.ts$/m);
    const apiCalls = result.calls.filter(([command]) => command === 'api');
    assert.deepEqual(
      apiCalls.map((call) => call[2]),
      ['repos/{owner}/{repo}/pulls/930/files?per_page=100']
    );
    assertReadOnly(result.calls);
  });

  it('REST でも全部は読めない PR は、当たらなくても「重なりなし」と言わずに名指しする', () => {
    const huge = pr(931, first100, { changedFiles: 3500 });
    const result = run(['--paths', 'packages/workers'], rules({ prs: [huge], api: { 931: all150 } }));
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /^重なりなし:/m);
    assert.match(result.stdout, /読めた範囲では重なりなし/);
    assert.match(result.stdout, /^変更ファイルを全部は読めなかった PR: #931 /m);
  });

  it('一覧でも、全部は読めなかった PR に読めた件数を添える', () => {
    const huge = pr(931, first100, { changedFiles: 3500 });
    const result = run([], rules({ prs: [huge], api: { 931: all150 } }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^#931 feat\/pr-931 title 931 \(変更 3500 件のうち 150 件だけ読めた\)$/m);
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
      rules({
        rules: [
          {
            match: ['pr', 'list'],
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
    const result = run([], rules({ rules: [{ match: ['issue', 'list'], stderr: 'HTTP 502', status: 1 }] }));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /`gh` が失敗した: HTTP 502/);
  });

  it('PR が上限の件数に届いたら、取りこぼしとして 1 で終わる (黙って欠けた一覧を出さない)', () => {
    const prs = Array.from({ length: LIST_LIMIT }, (_, i) => pr(i + 1, []));
    const result = run(['--paths', 'packages/verify'], rules({ prs }));
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`上限 ${LIST_LIMIT} 件に届いた`));
    assert.doesNotMatch(result.stdout, /重なりなし/);
  });
});

describe('引数の誤りは 2 で終わる', () => {
  for (const args of [['--paths'], ['packages/verify'], ['--paths', '/abs/path'], ['--paths', 'a', '--json']]) {
    it(`${JSON.stringify(args)}`, () => {
      const result = run(args, rules({}));
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /使い方:/);
      assert.deepEqual(result.calls, [], 'gh を呼ぶ前に止まる');
    });
  }

  it('--help は使い方を出して 0 で終わる', () => {
    const result = run(['--help'], rules({}));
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
