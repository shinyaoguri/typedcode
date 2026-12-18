/**
 * scripts/session-start.mjs (クラウドのセッションのロケール・依存・chromium をそろえる SessionStart フック / #1119) の検証。
 *
 * 実行: `node --test scripts/session-start.test.mjs`
 * (`npm run check:fast` と check job の `node --test 'scripts/*.test.mjs'` に自動で乗る)。
 * 環境変数と実行器 (run) を差し替え、root には一時ディレクトリを渡すので、実際には npm も playwright も起動しない。
 * 実リポジトリは読むだけ (settings.json がこのスクリプトを呼ぶ・ローカルの環境で CLI を起動すると何もしない)。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  dependencyProblem,
  engineRange,
  findNodeCandidates,
  INSTALL_CHROMIUM,
  LOCALE_LINE,
  lockMismatch,
  NPM_CI,
  nodeBinDirs,
  satisfiesEngine,
  sessionStart,
} from './session-start.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./session-start.mjs', import.meta.url));

const base = mkdtempSync(join(tmpdir(), 'session-start-'));
after(() => rmSync(base, { recursive: true, force: true }));

/** lock の packages (ルートの "" を含む)。 */
const LOCK = {
  packages: {
    '': { name: 'typedcode' },
    'node_modules/a': { version: '1.0.0' },
    'node_modules/b': { version: '2.0.0', dev: true },
    'node_modules/@esbuild/win32-x64': { version: '0.28.2', optional: true },
    'node_modules/fsevents': { version: '2.3.3', devOptional: true },
    'packages/shared': { version: '1.0.0' },
    'node_modules/@typedcode/shared': { resolved: 'packages/shared', link: true },
  },
};

/** npm が node_modules に書く隠しロックファイル (ルートと、この OS に入らない optional を含まない)。 */
function installedOf(lock) {
  const packages = {};
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === '' || entry.optional || entry.devOptional) continue;
    packages[path] = { ...entry };
  }
  return { packages };
}

let seq = 0;
/**
 * 一時ディレクトリに、package-lock.json と (指定があれば) node_modules とその隠しロックファイルを置く。
 * engines を与えると、`engines.node` を持つ package.json も置く (無ければ Node の版を比べない)。
 * @param {{ nodeModules?: boolean, installed?: object | string | null, engines?: string }} [options]
 */
function repo({ nodeModules = true, installed = installedOf(LOCK), engines } = {}) {
  const root = join(base, `repo-${seq++}`);
  mkdirSync(root);
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify(LOCK));
  if (engines !== undefined) {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'typedcode', engines: { node: engines } }));
  }
  if (nodeModules) {
    mkdirSync(join(root, 'node_modules'));
    if (installed !== null) {
      const text = typeof installed === 'string' ? installed : JSON.stringify(installed);
      writeFileSync(join(root, 'node_modules/.package-lock.json'), text);
    }
  }
  return root;
}

/** 呼ばれたコマンドを記録し、results の順に結果を返す実行器 (足りなければ成功を返す)。 */
function recorder(results = []) {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    const result = results[calls.length - 1] ?? { status: 0, output: '' };
    if (result instanceof Error) throw result;
    return result;
  };
  return { run, calls };
}

/** 出力を集める log。 */
function logger() {
  const lines = [];
  return { log: (msg) => lines.push(msg), lines, text: () => lines.join('\n') };
}

/** 呼ばれたコマンドを `npm ci ...` の形の文字列で返す。 */
function commandsOf(calls) {
  return calls.map(({ command, args }) => [command, ...args].join(' '));
}

const NPM_CI_LINE = [NPM_CI.command, ...NPM_CI.args].join(' ');
const CHROMIUM_LINE = [INSTALL_CHROMIUM.command, ...INSTALL_CHROMIUM.args].join(' ');

/** クラウドの環境変数 (ロケールは既に設定済み)。 */
function remoteEnv(extra = {}) {
  return { CLAUDE_CODE_REMOTE: 'true', LANG: 'C.UTF-8', ...extra };
}

/** 一時ディレクトリに CLAUDE_ENV_FILE 用のパスを作る (中身を与えればファイルも作る)。 */
function envFile(content) {
  const path = join(base, `env-${seq++}.sh`);
  if (content !== undefined) writeFileSync(path, content);
  return path;
}

describe('sessionStart outside the cloud', () => {
  for (const [name, env] of [
    ['without CLAUDE_CODE_REMOTE', {}],
    ['with CLAUDE_CODE_REMOTE=false', { CLAUDE_CODE_REMOTE: 'false' }],
  ]) {
    it(`runs nothing, writes nothing and prints nothing ${name}`, () => {
      const file = envFile();
      const { run, calls } = recorder();
      const out = logger();
      // node_modules が無く LANG も無い = クラウドなら全部やる状態でも、ローカルでは触らない
      const code = sessionStart({
        env: { ...env, CLAUDE_ENV_FILE: file },
        root: repo({ nodeModules: false }),
        run,
        log: out.log,
      });
      assert.equal(code, 0);
      assert.deepEqual(calls, []);
      assert.deepEqual(out.lines, []);
      assert.throws(() => readFileSync(file), { code: 'ENOENT' });
    });
  }
});

describe('sessionStart locale in the cloud', () => {
  it('appends LANG=C.UTF-8 to CLAUDE_ENV_FILE when neither LANG nor LC_ALL is set', () => {
    const file = envFile('export FOO=1\n');
    const { run, calls } = recorder();
    const out = logger();
    const code = sessionStart({
      env: { CLAUDE_CODE_REMOTE: 'true', CLAUDE_ENV_FILE: file },
      root: repo(),
      run,
      log: out.log,
    });
    assert.equal(code, 0);
    assert.equal(readFileSync(file, 'utf8'), `export FOO=1\n${LOCALE_LINE}\n`);
    // 子プロセスにも同じロケールを渡す
    assert.equal(calls[0].options.env.LANG, 'C.UTF-8');
    assert.match(out.text(), /LANG=C\.UTF-8 を CLAUDE_ENV_FILE に書いた/);
  });

  it('treats an empty LANG as unset and creates CLAUDE_ENV_FILE when it does not exist yet', () => {
    const file = envFile();
    const env = { CLAUDE_CODE_REMOTE: 'true', LANG: '', CLAUDE_ENV_FILE: file };
    sessionStart({ env, root: repo(), run: recorder().run, log: () => {} });
    assert.equal(readFileSync(file, 'utf8'), `${LOCALE_LINE}\n`);
    assert.equal(env.LANG, '', '呼び出し元の env は書き換えない');
  });

  it('starts a new line when CLAUDE_ENV_FILE does not end with a newline', () => {
    const file = envFile('export FOO=1');
    sessionStart({
      env: { CLAUDE_CODE_REMOTE: 'true', CLAUDE_ENV_FILE: file },
      root: repo(),
      run: recorder().run,
      log: () => {},
    });
    assert.equal(readFileSync(file, 'utf8'), `export FOO=1\n${LOCALE_LINE}\n`);
  });

  it('does not write the same line twice (resume runs the hook again)', () => {
    const file = envFile(`${LOCALE_LINE}\n`);
    sessionStart({
      env: { CLAUDE_CODE_REMOTE: 'true', CLAUDE_ENV_FILE: file },
      root: repo(),
      run: recorder().run,
      log: () => {},
    });
    assert.equal(readFileSync(file, 'utf8'), `${LOCALE_LINE}\n`);
  });

  for (const [name, locale] of [
    ['LANG', { LANG: 'en_US.UTF-8' }],
    ['only LC_ALL', { LC_ALL: 'C.UTF-8' }],
  ]) {
    it(`does not write CLAUDE_ENV_FILE when ${name} is set`, () => {
      const file = envFile('');
      const { run, calls } = recorder();
      const out = logger();
      sessionStart({
        env: { CLAUDE_CODE_REMOTE: 'true', CLAUDE_ENV_FILE: file, ...locale },
        root: repo(),
        run,
        log: out.log,
      });
      assert.equal(readFileSync(file, 'utf8'), '');
      assert.equal(calls[0].options.env.LANG, locale.LANG);
      assert.match(out.text(), /ロケールは設定済み/);
    });
  }

  it('prints how to set the locale when CLAUDE_ENV_FILE is not given', () => {
    const out = logger();
    const code = sessionStart({ env: { CLAUDE_CODE_REMOTE: 'true' }, root: repo(), run: recorder().run, log: out.log });
    assert.equal(code, 0);
    assert.match(out.text(), /CLAUDE_ENV_FILE も渡されていない/);
    assert.ok(out.text().includes(`\`${LOCALE_LINE}\` を打つ`));
  });

  it('prints how to set the locale when CLAUDE_ENV_FILE cannot be written, and goes on', () => {
    // 存在しないディレクトリの中は書けない
    const file = join(base, `missing-${seq++}`, 'env.sh');
    const { run, calls } = recorder();
    const out = logger();
    const code = sessionStart({
      env: { CLAUDE_CODE_REMOTE: 'true', CLAUDE_ENV_FILE: file },
      root: repo(),
      run,
      log: out.log,
    });
    assert.equal(code, 0);
    assert.match(out.text(), /CLAUDE_ENV_FILE に書けなかった/);
    assert.ok(out.text().includes(`\`${LOCALE_LINE}\` を打つ`));
    assert.deepEqual(commandsOf(calls), [CHROMIUM_LINE], '後の手順は続ける');
  });
});

describe('sessionStart dependencies and chromium in the cloud', () => {
  it('runs only the chromium install (a no-op when present) when node_modules matches the lock', () => {
    const root = repo();
    const { run, calls } = recorder();
    const out = logger();
    assert.equal(sessionStart({ env: remoteEnv(), root, run, log: out.log }), 0);
    assert.deepEqual(commandsOf(calls), [CHROMIUM_LINE]);
    assert.equal(calls[0].options.cwd, root);
    assert.equal(calls[0].options.timeoutMs, INSTALL_CHROMIUM.timeoutMs);
    assert.match(out.text(), /依存は package-lock\.json と一致 \/ Playwright の chromium あり/);
  });

  for (const [name, options, reason] of [
    ['node_modules is missing', { nodeModules: false }, /node_modules が無い/],
    ['the hidden lockfile is missing', { installed: null }, /\.package-lock\.json が無い/],
    ['the hidden lockfile is broken', { installed: '{' }, /ロックファイルを読めない/],
    [
      'an installed version differs from the lock',
      {
        installed: {
          packages: { ...installedOf(LOCK).packages, 'node_modules/a': { version: '0.9.0' } },
        },
      },
      /node_modules\/a の版が食い違う/,
    ],
  ]) {
    it(`runs npm ci and then the chromium install when ${name}`, () => {
      const { run, calls } = recorder();
      const out = logger();
      assert.equal(sessionStart({ env: remoteEnv(), root: repo(options), run, log: out.log }), 0);
      assert.deepEqual(commandsOf(calls), [NPM_CI_LINE, CHROMIUM_LINE]);
      assert.match(out.text(), /npm ci で入れ直した/);
      assert.match(out.text(), reason);
    });
  }

  it('exits 0 and prints the failure and the remedy when npm ci fails, without trying chromium', () => {
    const { run, calls } = recorder([
      { status: 1, output: 'npm error network request failed\nnpm error code ECONNREFUSED\n' },
    ]);
    const out = logger();
    assert.equal(sessionStart({ env: remoteEnv(), root: repo({ nodeModules: false }), run, log: out.log }), 0);
    assert.deepEqual(commandsOf(calls), [NPM_CI_LINE]);
    const text = out.text();
    assert.ok(text.includes(`失敗: \`${NPM_CI_LINE}\` — 終了コード 1`));
    assert.match(text, /npm error code ECONNREFUSED/, '出力の末尾を見せる');
    assert.ok(text.includes(`補い方: ${NPM_CI.hint}。その後に \`${NPM_CI_LINE}\` を打つ`));
    assert.ok(text.includes(`\`${CHROMIUM_LINE}\` を打つ`), 'chromium の入れ方も示す');
    assert.match(text, /依存は未整備 \(node_modules が無い\) \/ chromium は未確認/);
  });

  it('exits 0 and prints the remedy when the chromium install fails', () => {
    const { run } = recorder([{ status: 1, output: 'Error: getaddrinfo ENOTFOUND cdn.playwright.dev\n' }]);
    const out = logger();
    assert.equal(sessionStart({ env: remoteEnv(), root: repo(), run, log: out.log }), 0);
    const text = out.text();
    assert.ok(text.includes(`失敗: \`${CHROMIUM_LINE}\` — 終了コード 1`));
    assert.match(text, /ENOTFOUND cdn\.playwright\.dev/);
    assert.ok(text.includes(`補い方: ${INSTALL_CHROMIUM.hint}`));
    assert.match(text, /chromium は未整備/);
  });

  it('exits 0 when a command cannot be started, times out, or the runner throws', () => {
    const timeout = Object.assign(new Error('spawnSync npm ETIMEDOUT'), { code: 'ETIMEDOUT' });
    const cases = [
      [
        { status: null, output: '', error: new Error('spawnSync npm ENOENT') },
        /起動できなかった \(spawnSync npm ENOENT\)/,
      ],
      [{ status: null, signal: 'SIGTERM', output: '', error: timeout }, /480 秒で打ち切った/],
      [{ status: null, signal: 'SIGKILL', output: '' }, /シグナル SIGKILL で止まった/],
      [new Error('runner exploded'), /起動できなかった \(runner exploded\)/],
    ];
    for (const [result, reason] of cases) {
      const out = logger();
      const code = sessionStart({
        env: remoteEnv(),
        root: repo({ nodeModules: false }),
        run: recorder([result]).run,
        log: out.log,
      });
      assert.equal(code, 0);
      assert.match(out.text(), reason);
      assert.match(out.text(), /補い方:/);
    }
  });
});

/** 呼ばれたら失敗する nodeCandidates (今の Node で足りるときは探さない)。 */
function noCandidates() {
  throw new Error('nodeCandidates should not be called');
}

const NODE24 = { bin: '/opt/node24/bin', version: '24.3.0' };
const PATH_LINE = `export PATH="${NODE24.bin}:$PATH"`;

describe('sessionStart Node version in the cloud', () => {
  it('does not compare versions when package.json has no engines', () => {
    const { run, calls } = recorder();
    const out = logger();
    const code = sessionStart({
      env: remoteEnv(),
      root: repo({ nodeModules: false }),
      run,
      log: out.log,
      nodeVersion: '1.0.0',
      nodeCandidates: noCandidates,
    });
    assert.equal(code, 0);
    assert.deepEqual(commandsOf(calls), [NPM_CI_LINE, CHROMIUM_LINE]);
    assert.doesNotMatch(out.text(), /Node/);
  });

  it('keeps the current Node when it satisfies engines', () => {
    const file = envFile('');
    const { run, calls } = recorder();
    const out = logger();
    const env = remoteEnv({ CLAUDE_ENV_FILE: file, PATH: '/usr/bin' });
    sessionStart({
      env,
      root: repo({ engines: '>=24' }),
      run,
      log: out.log,
      nodeVersion: '24.0.0',
      nodeCandidates: noCandidates,
    });
    assert.deepEqual(commandsOf(calls), [CHROMIUM_LINE]);
    assert.equal(calls[0].options.env.PATH, '/usr/bin');
    assert.equal(readFileSync(file, 'utf8'), '');
    assert.match(out.text(), /準備: ロケールは設定済み \/ Node 24\.0\.0 \/ 依存は package-lock\.json と一致/);
  });

  it('puts the newest Node that satisfies engines first on PATH for npm ci, chromium and later Bash commands', () => {
    const file = envFile('');
    const { run, calls } = recorder();
    const out = logger();
    const env = remoteEnv({ CLAUDE_ENV_FILE: file, PATH: '/opt/node22/bin:/usr/bin' });
    const code = sessionStart({
      env,
      root: repo({ nodeModules: false, engines: '>=24' }),
      run,
      log: out.log,
      nodeVersion: '22.23.5',
      // 新しい順に渡る (findNodeCandidates が並べる)
      nodeCandidates: () => [NODE24, { bin: '/opt/node22/bin', version: '22.23.5' }],
    });
    assert.equal(code, 0);
    assert.deepEqual(commandsOf(calls), [NPM_CI_LINE, CHROMIUM_LINE]);
    for (const call of calls) {
      assert.equal(call.options.env.PATH, `${NODE24.bin}${delimiter}/opt/node22/bin:/usr/bin`);
    }
    assert.equal(readFileSync(file, 'utf8'), `${PATH_LINE}\n`);
    assert.equal(env.PATH, '/opt/node22/bin:/usr/bin', '呼び出し元の env は書き換えない');
    assert.match(
      out.text(),
      /Node を 22\.23\.5 から \/opt\/node24\/bin の 24\.3\.0 に切り替えた \(CLAUDE_ENV_FILE に書いた。以後の Bash コマンドに効く\) \/ npm ci で入れ直した/
    );
  });

  it('does not write the PATH line twice (resume runs the hook again)', () => {
    const file = envFile(`${LOCALE_LINE}\n${PATH_LINE}\n`);
    sessionStart({
      env: remoteEnv({ CLAUDE_ENV_FILE: file }),
      root: repo({ engines: '>=24' }),
      run: recorder().run,
      log: () => {},
      nodeVersion: '22.23.5',
      nodeCandidates: () => [NODE24],
    });
    assert.equal(readFileSync(file, 'utf8'), `${LOCALE_LINE}\n${PATH_LINE}\n`);
  });

  it('looks for candidates in NVM_DIR by default and asks them for their version', () => {
    // 既定の候補探し (/opt/node*・NVM_DIR・/usr/local/bin) の配線を確かめる。v99 はこの nvm の偽物にしか無い
    const nvm = join(base, `nvm-${seq++}`);
    const bin = join(nvm, 'versions/node/v99.0.0/bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'node'), '#!/bin/sh\necho v99.0.0\n');
    chmodSync(join(bin, 'node'), 0o755);
    const file = envFile('');
    const { run, calls } = recorder();
    sessionStart({
      env: remoteEnv({ CLAUDE_ENV_FILE: file, NVM_DIR: nvm, PATH: '/usr/bin' }),
      root: repo({ engines: '>=99' }),
      run,
      log: () => {},
      nodeVersion: '22.23.5',
    });
    assert.equal(calls[0].options.env.PATH, `${bin}${delimiter}/usr/bin`);
    assert.equal(readFileSync(file, 'utf8'), `export PATH="${bin}:$PATH"\n`);
  });

  for (const [name, candidates] of [
    ['no Node is found', []],
    ['only older Nodes are found', [{ bin: '/opt/node20/bin', version: '20.19.0' }]],
  ]) {
    it(`skips npm ci and chromium and says that Node is too old when ${name}`, () => {
      const file = envFile('');
      const { run, calls } = recorder();
      const out = logger();
      const code = sessionStart({
        env: remoteEnv({ CLAUDE_ENV_FILE: file }),
        root: repo({ nodeModules: false, engines: '>=24' }),
        run,
        log: out.log,
        nodeVersion: '22.23.5',
        nodeCandidates: () => candidates,
      });
      assert.equal(code, 0);
      assert.deepEqual(calls, [], 'engine-strict の npm ci は必ず止まるので実行しない');
      assert.equal(readFileSync(file, 'utf8'), '');
      const text = out.text();
      assert.match(text, /Node 22\.23\.5 は package\.json の engines \(node >=24\) を満たさず/);
      assert.ok(text.includes(`\`${NPM_CI_LINE}\``) && text.includes(`\`${CHROMIUM_LINE}\``), '後で打つコマンドを示す');
      assert.doesNotMatch(text, /registry\.npmjs\.org/, 'ネットワークのせいにしない');
      assert.match(
        text,
        /準備: ロケールは設定済み \/ Node 22\.23\.5 は engines の node >=24 を満たさない \/ 依存と chromium は未確認$/
      );
    });
  }

  for (const [name, file] of [
    ['CLAUDE_ENV_FILE is not given', undefined],
    ['CLAUDE_ENV_FILE cannot be written', join(base, 'missing-node', 'env.sh')],
  ]) {
    it(`switches Node inside the hook and prints the export to type when ${name}`, () => {
      const { run, calls } = recorder();
      const out = logger();
      const code = sessionStart({
        env: remoteEnv({ CLAUDE_ENV_FILE: file, PATH: '/usr/bin' }),
        root: repo({ engines: '>=24' }),
        run,
        log: out.log,
        nodeVersion: '22.23.5',
        nodeCandidates: () => [NODE24],
      });
      assert.equal(code, 0);
      assert.equal(calls[0].options.env.PATH, `${NODE24.bin}${delimiter}/usr/bin`);
      assert.ok(out.text().includes(`以後の Bash コマンドの前に \`${PATH_LINE}\` を打つ`));
      assert.match(out.text(), /24\.3\.0 に切り替えた \(このフックの中だけ\)/);
    });
  }
});

describe('satisfiesEngine', () => {
  for (const [version, range, expected] of [
    ['24.0.0', '>=24', true],
    ['v24.1.0', '>=24', true],
    ['22.23.5', '>=24', false],
    ['25.0.0', '>=24.2', true],
    ['24.1.9', '>=24.2', false],
    ['24.2.0', '>= 24.2.0', true],
    ['24.2.0', '>=24.2.1', false],
    ['24.0.0', '^24', null],
    ['24.0.0', '>=24 <26', null],
    ['not a version', '>=24', null],
  ]) {
    it(`returns ${expected} for ${version} against "${range}"`, () => {
      assert.equal(satisfiesEngine(version, range), expected);
    });
  }
});

describe('nodeBinDirs', () => {
  it('lists the bin of every /opt/node* directory and every nvm version, then the extra bins, without duplicates', () => {
    const dir = join(base, `places-${seq++}`);
    const opt = join(dir, 'opt');
    const nvm = join(dir, 'nvm');
    // Web 版のコンテナで見えた並び (node-tools・node22・node22-stock・node24) と、node で始まらないもの
    for (const name of ['node24', 'node22-stock', 'node22', 'node-tools', 'maven'])
      mkdirSync(join(opt, name), { recursive: true });
    writeFileSync(join(opt, 'node-readme'), ''); // ディレクトリでない
    for (const version of ['v24.1.0', 'v20.19.0']) mkdirSync(join(nvm, 'versions/node', version), { recursive: true });
    assert.deepEqual(nodeBinDirs({ opt, nvm, extra: ['/usr/local/bin', join(opt, 'node24/bin')] }), [
      join(opt, 'node-tools/bin'),
      join(opt, 'node22/bin'),
      join(opt, 'node22-stock/bin'),
      join(opt, 'node24/bin'),
      join(nvm, 'versions/node/v20.19.0/bin'),
      join(nvm, 'versions/node/v24.1.0/bin'),
      '/usr/local/bin',
    ]);
  });

  it('lists only the extra bins when /opt and nvm are missing', () => {
    const missing = join(base, 'no-such-place');
    assert.deepEqual(nodeBinDirs({ opt: missing, nvm: missing, extra: ['/usr/local/bin'] }), ['/usr/local/bin']);
  });
});

describe('findNodeCandidates', () => {
  /** dir/<name>/node に、script を中身にした実行できるファイルを置き、その bin を返す。 */
  function fakeBin(dir, name, script) {
    const bin = join(dir, name);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'node'), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, 'node'), 0o755);
    return bin;
  }

  it('asks each node for its version and returns the ones that answer, newest first', () => {
    const dir = join(base, `bins-${seq++}`);
    const node22 = fakeBin(dir, 'node22', 'echo v22.23.5');
    const node24 = fakeBin(dir, 'node24', 'echo v24.3.0');
    const local = fakeBin(dir, 'local', 'echo v25.1.0');
    const bins = [
      node22,
      fakeBin(dir, 'node20', 'echo v20.19.0; exit 1'), // 起動に失敗する
      node24,
      fakeBin(dir, 'node26', 'echo nightly'), // 版を答えない
      join(dir, 'node-tools'), // node が無い
      local,
    ];
    assert.deepEqual(findNodeCandidates(bins), [
      { bin: local, version: '25.1.0' },
      { bin: node24, version: '24.3.0' },
      { bin: node22, version: '22.23.5' },
    ]);
  });

  it('returns nothing when no bin has a node', () => {
    assert.deepEqual(findNodeCandidates([join(base, 'no-such-bin')]), []);
  });
});

describe('lockMismatch', () => {
  it('accepts an install that lacks only optional / devOptional entries', () => {
    assert.equal(lockMismatch(LOCK, installedOf(LOCK)), null);
  });

  it('accepts an optional entry that is installed with the same version', () => {
    const installed = installedOf(LOCK);
    installed.packages['node_modules/fsevents'] = { version: '2.3.3' };
    assert.equal(lockMismatch(LOCK, installed), null);
  });

  it('reports a required entry that is not installed', () => {
    const installed = installedOf(LOCK);
    delete installed.packages['node_modules/b'];
    assert.equal(lockMismatch(LOCK, installed), 'node_modules/b が入っていない');
  });

  it('reports an optional entry installed with another version', () => {
    const installed = installedOf(LOCK);
    installed.packages['node_modules/fsevents'] = { version: '2.3.2' };
    assert.match(
      lockMismatch(LOCK, installed),
      /node_modules\/fsevents の版が食い違う \(lock は 2\.3\.3、入っているのは 2\.3\.2\)/
    );
  });

  it('reports an installed entry that the lock no longer has', () => {
    const installed = installedOf(LOCK);
    installed.packages['node_modules/removed'] = { version: '1.0.0' };
    assert.equal(lockMismatch(LOCK, installed), 'lock に無い node_modules/removed が入っている');
  });
});

describe('the real repository', () => {
  it('calls this script from a SessionStart hook on startup and resume in .claude/settings.json', () => {
    const settings = JSON.parse(readFileSync(join(REPO_ROOT, '.claude/settings.json'), 'utf8'));
    const groups = settings.hooks?.SessionStart ?? [];
    const hooks = groups.flatMap((group) => (group.hooks ?? []).map((hook) => ({ ...hook, matcher: group.matcher })));
    const ours = hooks.filter(
      (hook) => hook.type === 'command' && /\bnode\b.*scripts\/session-start\.mjs/.test(hook.command)
    );
    assert.equal(ours.length, 1, 'scripts/session-start.mjs を呼ぶ SessionStart フックが 1 つある');
    const [hook] = ours;
    // フックの cwd はルートとは限らないので、パスは CLAUDE_PROJECT_DIR から組む
    assert.match(hook.command, /\$CLAUDE_PROJECT_DIR/);
    assert.deepEqual(hook.matcher.split('|').sort(), ['resume', 'startup']);
    // npm ci とブラウザの取得の上限の和より長く待つ (途中で切られて案内を出せなくならない)
    assert.ok(hook.timeout * 1000 > NPM_CI.timeoutMs + INSTALL_CHROMIUM.timeoutMs, `timeout ${hook.timeout} 秒が短い`);
  });

  // engines を読めない形に変えると、Node の版の確認が黙って効かなくなる
  it('has an engines.node in package.json that the version check can read and that this Node satisfies', () => {
    const range = engineRange(REPO_ROOT);
    assert.ok(range, 'package.json に engines.node がある');
    assert.equal(satisfiesEngine(process.versions.node, range), true, `engines の node ${range} を読めて、満たす`);
  });

  // 実際の npm の隠しロックファイルで、optional の扱いが合っていることを確かめる。CI は直前に npm ci するので
  // 一致するはず。手元の node_modules は main を取り込んだ後などに古いことがあるので、CI でだけ確かめる
  it('recognises the dependencies that npm ci installed in CI as matching the lock', {
    skip: !process.env.CI && 'CI でだけ確かめる',
  }, () => {
    assert.equal(dependencyProblem(REPO_ROOT), null);
  });

  it('prints nothing and exits 0 when run as a CLI outside the cloud', () => {
    const env = { ...process.env };
    delete env.CLAUDE_CODE_REMOTE;
    const result = spawnSync(process.execPath, [SCRIPT], { cwd: REPO_ROOT, env, encoding: 'utf8' });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  });
});
