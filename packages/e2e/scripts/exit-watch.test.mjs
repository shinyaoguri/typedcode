/**
 * exit-watch.mjs と exit-watch-reporter.mjs のテスト (#1068)。E2E が成功表示の後に終わらないとき、見張りが待機箇所の
 * 診断を出して非ゼロで止めること (未完了を成功扱いにしない) と、自分で終わる実行には何もしないことを確かめる。
 * 終了が遅れる形は exit-watch-fixture/ の模擬のランナーと、ブラウザを使わない小さな Playwright の config で作る。
 *
 * 実行: `node --test packages/e2e/scripts/exit-watch.test.mjs` (CI は deploy.yml の check job が回す)。
 */

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import {
  countResources,
  descendantsOf,
  exitCodeOf,
  formatStall,
  GRACE_ENV,
  HEARTBEAT_ENV,
  judgeExit,
  locateStall,
  parseRecords,
  WATCH_FILE_ENV,
} from './exit-watch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const E2E_DIR = join(HERE, '..');
const REPO_ROOT = join(E2E_DIR, '..', '..');
const WATCH = join(HERE, 'exit-watch.mjs');
const FAKE_RUNNER = join(HERE, 'exit-watch-fixture', 'fake-runner.mjs');
const FIXTURE_CONFIG = join(HERE, 'exit-watch-fixture', 'playwright.config.mjs');
const PLAYWRIGHT = join(REPO_ROOT, 'node_modules', '.bin', 'playwright');

/**
 * 模擬の実行の猶予と heartbeat。イベントループが回っているとみなす幅 (heartbeat の 3 回ぶん = 1.2 秒) は、
 * 他のテストと CPU を分け合ってタイマーが遅れても割らない程度に取り、猶予はそれより十分長くする
 * (主スレッドが止まった子は猶予の間ずっと記録が無いので、幅を超える)。
 */
const FAST = { [GRACE_ENV]: '3000', [HEARTBEAT_ENV]: '400' };

// --- 判定 (純関数) ---

test('records are read line by line and a half-written last line is skipped', () => {
  const text = [
    JSON.stringify({ phase: 'end', atMs: 10, status: 'passed' }),
    '',
    JSON.stringify({ phase: 'heartbeat', atMs: 20 }),
    '{"phase":"exit","at',
  ].join('\n');
  assert.deepEqual(
    parseRecords(text).map((record) => record.phase),
    ['end', 'heartbeat']
  );
});

test('the watch waits while the run has not ended and gives up only once the grace has passed since the end', () => {
  const ended = [{ phase: 'end', atMs: 1_000 }];
  assert.equal(judgeExit([], { nowMs: 1_000_000, graceMs: 100 }), 'running');
  assert.equal(judgeExit(ended, { nowMs: 1_099, graceMs: 100 }), 'finishing');
  assert.equal(judgeExit(ended, { nowMs: 1_100, graceMs: 100 }), 'stuck');
});

test('the stall is placed by the last phase the watch reporter reached', () => {
  const at = { nowMs: 5_000, heartbeatMs: 1_000 };
  const end = { phase: 'end', atMs: 100, status: 'passed' };
  const heartbeat = { phase: 'heartbeat', atMs: 200 };
  const exit = { phase: 'exit', atMs: 300 };
  const processExit = { phase: 'process-exit', atMs: 400 };
  assert.equal(locateStall([], at).place, 'before-end');
  assert.equal(locateStall([end, heartbeat], at).place, 'in-reporters');
  assert.equal(locateStall([end, heartbeat, exit], at).place, 'after-reporters');
  assert.equal(locateStall([end, exit, processExit], at).place, 'in-process-exit');
});

test('the event loop counts as responsive only while records keep coming within three heartbeats', () => {
  const records = [
    { phase: 'end', atMs: 0, status: 'passed' },
    { phase: 'heartbeat', atMs: 10_000 },
  ];
  assert.equal(locateStall(records, { nowMs: 13_000, heartbeatMs: 1_000 }).loopResponsive, true);
  assert.equal(locateStall(records, { nowMs: 13_001, heartbeatMs: 1_000 }).loopResponsive, false);
  // process.exit の中ではタイマーが回らないので、記録が新しくても回っているとは言わない
  const exiting = [...records, { phase: 'process-exit', atMs: 12_900 }];
  assert.equal(locateStall(exiting, { nowMs: 13_000, heartbeatMs: 1_000 }).loopResponsive, false);
});

test('the resources reported are those of the latest record that carries them', () => {
  const records = [
    { phase: 'end', atMs: 0, resources: countResources(['Timeout', 'PipeWrap', 'Timeout']) },
    { phase: 'heartbeat', atMs: 1, resources: { FSReqPromise: 1 } },
    { phase: 'exit', atMs: 2 },
  ];
  assert.deepEqual(records[0].resources, { Timeout: 2, PipeWrap: 1 });
  assert.deepEqual(locateStall(records, { nowMs: 3, heartbeatMs: 1_000 }).resources, { FSReqPromise: 1 });
});

test('the summary carries the run status, the offsets of each phase from the end and the live resources', () => {
  const stall = locateStall(
    [
      { phase: 'end', atMs: 1_000, status: 'passed', resources: { Timeout: 1 } },
      { phase: 'exit', atMs: 3_000, resources: { FSReqPromise: 2 } },
    ],
    { nowMs: 4_000, heartbeatMs: 1_000 }
  );
  const text = formatStall(stall, { pid: 4242, graceMs: 120_000, heartbeatMs: 1_000 }).join('\n');
  assert.match(text, /status=passed/);
  assert.match(text, /pid 4242/);
  assert.match(text, /exit \+2\.0s \/ process-exit なし/);
  assert.match(text, /FSReqPromise×2/);
});

test('descendants are followed through every generation and unrelated processes are left out', () => {
  const ps = [
    '  1     0',
    ' 10     1',
    ' 11    10',
    ' 12    11',
    ' 13    10',
    ' 20     1',
    ' 21    20',
    'garbage',
  ].join('\n');
  assert.deepEqual(descendantsOf(10, ps), [10, 11, 13, 12]);
});

test('a child that ends by a signal is reported as 128 plus the signal number', () => {
  assert.equal(exitCodeOf(0, null), 0);
  assert.equal(exitCodeOf(1, null), 1);
  assert.equal(exitCodeOf(null, 'SIGKILL'), 137);
  assert.equal(exitCodeOf(null, 'SIGINT'), 130);
});

// --- 見張り + 模擬のランナー ---

/**
 * 見張りの下で `command` を走らせ、exit code と出力を返す。
 * @param {string[]} command
 * @param {NodeJS.ProcessEnv} [env]
 */
function watch(command, env = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [WATCH, ...command], {
      cwd: E2E_DIR,
      env: { ...process.env, CI: '', GITHUB_ACTIONS: '', ...FAST, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    // 見張りが止め損ねた子が出力の pipe を握ったまま残っても待ち続けないよう、close は見張りの exit から 2 秒まで
    child.on('exit', (code) => {
      const settle = () => {
        child.stdout.destroy();
        child.stderr.destroy();
        resolvePromise({ code, stdout, stderr });
      };
      const timer = setTimeout(settle, 2_000);
      child.on('close', () => {
        clearTimeout(timer);
        settle();
      });
    });
  });
}

/** 見張りが出した 1 行の JSON (`[exit-watch] stall: {...}`)。出していなければ null。 */
function stallOf(/** @type {string} */ stderr) {
  const line = stderr.split('\n').find((l) => l.startsWith('[exit-watch] stall: '));
  return line ? JSON.parse(line.slice('[exit-watch] stall: '.length)) : null;
}

/** 模擬のランナーが名乗った pid。 */
function fakePid(/** @type {string} */ stdout) {
  const match = /fake-runner pid=(\d+)/.exec(stdout);
  assert.ok(match, `fake runner did not start:\n${stdout}`);
  return Number(match[1]);
}

/** 止められているはずのプロセスが残っていないこと (残っていたら後始末してから落とす)。 */
function assertStopped(/** @type {number} */ pid) {
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch {
    alive = false;
  }
  if (alive) process.kill(pid, 'SIGKILL');
  assert.equal(alive, false, `the stuck runner (pid ${pid}) must be stopped by the watch`);
}

/** 子プロセスを起こすテストの上限 (見張りが止め損ねても、テストが無限に待たない) */
const SPAWNING = { timeout: 60_000 };

test('a run that exits by itself keeps its own exit code and gets no diagnosis', SPAWNING, async () => {
  for (const [mode, expected] of /** @type {const} */ ([
    ['pass', 0],
    ['fail', 1],
    ['no-end', 3],
    ['drain', 0],
  ])) {
    const result = await watch([process.execPath, FAKE_RUNNER, mode]);
    assert.equal(result.code, expected, `${mode}: ${result.stderr}`);
    assert.equal(result.stderr, '', `${mode} should not be diagnosed`);
  }
});

test('a signal sent to the watch reaches the child, whose exit code the watch returns', SPAWNING, async () => {
  const child = spawn(process.execPath, [WATCH, process.execPath, FAKE_RUNNER, 'trap-term'], {
    cwd: E2E_DIR,
    env: { ...process.env, ...FAST },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = new Promise((resolvePromise) => child.on('exit', (code) => resolvePromise(code)));
  let out = '';
  // 子が SIGTERM の受け口を付けてから送る
  await new Promise((resolvePromise) => {
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.includes('fake-runner trapping SIGTERM')) resolvePromise(undefined);
    });
  });
  const pid = fakePid(out);
  try {
    child.kill('SIGTERM');
    assert.equal(await exited, 42);
  } finally {
    // 見張りがシグナルを渡し損ねると子が残るので、後始末する
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 既に終わっている (渡せていれば必ずここ)
    }
  }
});

test(
  'a run that ended but keeps its event loop alive is diagnosed and stopped with a non-zero code even though it passed',
  SPAWNING,
  async () => {
    const result = await watch([process.execPath, FAKE_RUNNER, 'loop-alive']);
    assert.equal(result.code, 1, result.stderr);
    const stall = stallOf(result.stderr);
    assert.ok(stall, `no diagnosis:\n${result.stderr}`);
    assert.equal(stall.pid, fakePid(result.stdout));
    assert.equal(stall.status, 'passed');
    assert.equal(stall.place, 'after-reporters');
    assert.equal(stall.loopResponsive, true);
    assert.ok(stall.resources.Timeout >= 1, JSON.stringify(stall.resources));
    assertStopped(stall.pid);
  }
);

test(
  'a run whose main thread blocks after the end is diagnosed as not responding, with its threads, and stopped',
  SPAWNING,
  async () => {
    const result = await watch([process.execPath, FAKE_RUNNER, 'main-blocked']);
    assert.equal(result.code, 1, result.stderr);
    const stall = stallOf(result.stderr);
    assert.ok(stall, `no diagnosis:\n${result.stderr}`);
    assert.equal(stall.place, 'in-reporters');
    assert.equal(stall.loopResponsive, false);
    // スレッドの名前は /proc/<pid>/task/<tid>/comm から読む (Linux だけ)。Node 24 の主スレッドは MainThread
    if (process.platform === 'linux')
      assert.match(result.stderr, new RegExp(`\\[exit-watch\\]\\s+${stall.pid} MainThread`));
    assertStopped(stall.pid);
  }
);

// --- 本物の Playwright ---

/** 本物の Playwright の小さな config を走らせる環境 (出力は一時ディレクトリへ)。 */
function fixtureEnv(/** @type {string} */ dir, /** @type {NodeJS.ProcessEnv} */ extra = {}) {
  return { EXIT_WATCH_FIXTURE_OUTPUT: join(dir, 'test-results'), ...extra };
}

test(
  'Playwright calls every reporter onEnd before any onExit, the watch reporter first, and the process exit last',
  SPAWNING,
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exit-watch-test-'));
    try {
      const file = join(dir, 'records.jsonl');
      await promisify(execFile)(PLAYWRIGHT, ['test', '--config', FIXTURE_CONFIG], {
        cwd: E2E_DIR,
        env: { ...process.env, CI: '', ...fixtureEnv(dir), [WATCH_FILE_ENV]: file, [HEARTBEAT_ENV]: '60000' },
      });
      const records = parseRecords(readFileSync(file, 'utf8'));
      assert.deepEqual(
        records.map((record) => record.phase),
        ['end', 'probe-end', 'exit', 'probe-exit', 'process-exit']
      );
      assert.equal(records[0].status, 'passed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  'a real Playwright run whose reporter never finishes onEnd is stopped by the watch with a non-zero code',
  SPAWNING,
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exit-watch-test-'));
    try {
      const result = await watch(
        [PLAYWRIGHT, 'test', '--config', FIXTURE_CONFIG],
        fixtureEnv(dir, { EXIT_WATCH_FIXTURE_HANG: 'on-end' })
      );
      assert.equal(result.code, 1, result.stderr);
      const stall = stallOf(result.stderr);
      assert.ok(stall, `no diagnosis:\n${result.stdout}\n${result.stderr}`);
      assert.equal(stall.status, 'passed');
      assert.equal(stall.place, 'in-reporters');
      assert.equal(stall.loopResponsive, true);
      assertStopped(stall.pid);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  'a real Playwright run under the watch exits 0 when its test passes and non-zero when it fails, without a diagnosis',
  SPAWNING,
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exit-watch-test-'));
    try {
      const command = [PLAYWRIGHT, 'test', '--config', FIXTURE_CONFIG];
      const passed = await watch(command, fixtureEnv(dir));
      assert.equal(passed.code, 0, `${passed.stdout}\n${passed.stderr}`);
      assert.equal(stallOf(passed.stderr), null);
      const failed = await watch(command, fixtureEnv(dir, { EXIT_WATCH_FIXTURE_RESULT: 'fail' }));
      assert.equal(failed.code, 1, `${failed.stdout}\n${failed.stderr}`);
      assert.equal(stallOf(failed.stderr), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

// --- e2e の配線 ---

test('npm run test and test:build of e2e start Playwright under the watch', () => {
  const { scripts } = JSON.parse(readFileSync(join(E2E_DIR, 'package.json'), 'utf8'));
  assert.match(scripts.test, /^node scripts\/exit-watch\.mjs playwright test(\s|$)/);
  assert.match(
    scripts['test:build'],
    /^node scripts\/exit-watch\.mjs playwright test --config playwright\.build\.config\.ts$/
  );
});

test(
  'both e2e configs record the run end through the watch reporter when the watch asks for it',
  SPAWNING,
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exit-watch-test-'));
    try {
      for (const config of ['playwright.config.ts', 'playwright.build.config.ts']) {
        const file = join(dir, `${config}.jsonl`);
        // --list はサーバを起こさずにレポーターの onEnd / onExit まで通る。html の出力は一時ディレクトリへ逃がす
        await promisify(execFile)(PLAYWRIGHT, ['test', '--list', '--config', config], {
          cwd: E2E_DIR,
          env: {
            ...process.env,
            CI: '',
            PLAYWRIGHT_HTML_OUTPUT_DIR: join(dir, 'html'),
            [WATCH_FILE_ENV]: file,
            [HEARTBEAT_ENV]: '60000',
          },
          maxBuffer: 64 * 1024 * 1024,
        });
        const phases = parseRecords(readFileSync(file, 'utf8')).map((record) => record.phase);
        assert.deepEqual(phases, ['end', 'exit', 'process-exit'], config);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);
