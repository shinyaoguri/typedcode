/**
 * load/ の署名の負荷の測定 (#1013) のテスト。件数を減らし遅延を縮めた測定を実際に流し、本物のハンドラと本物の
 * 再送クライアントが数えられていること、署名と連鎖の検査が崩れを落とすことを確かめる。
 *
 * 実行: `node --test packages/e2e/scripts/signing-bench.test.mjs` (CI は deploy.yml の check job が回す)。
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const load = (name) => tsImport(`../load/${name}.ts`, import.meta.url);
const { DEFAULT_CONFIG, parseCliArgs, UsageError } = await load('benchConfig');
const { MockKv } = await load('mockKv');
const { runScenario } = await load('runScenario');
const { checkSignedRecords } = await load('chainCheck');
const { createBenchKeys } = await load('signingServer');
const { computeCheckpointLinkHashV1, signCheckpointV1 } = await tsImport(
  '@typedcode/shared/checkpoint',
  import.meta.url
);

/**
 * 実物の遅延を縮めた小さい測定。既定では失敗も拒否も起きない。
 *
 * 失敗を注入するテストは seed 3 を使う。失敗率 0.4 で、8 セッションのうち 4 つの初回の保存が 1 回ずつ失敗する
 * (2 回続けて失敗する seed だと、本物の backoff のぶんテストが長くなる)。
 */
function smallConfig({ kv = {}, ...overrides } = {}) {
  return {
    ...DEFAULT_CONFIG,
    sessions: 8,
    intervalMs: 100,
    durationMs: 300,
    outageMs: 300,
    settleMs: 20_000,
    ...overrides,
    kv: {
      readNewMs: 4,
      readExistingMs: 2,
      writeMs: 6,
      sameKeyWindowMs: 0,
      firstWriteFailureRate: 0,
      laterWriteFailureRate: 0,
      ...kv,
    },
  };
}

test('a steady run without failures signs every checkpoint with one request each and passes the chain check', async () => {
  const result = await runScenario('steady', smallConfig());
  assert.equal(result.checkpointsCreated, 8 * 3);
  assert.equal(result.checkpointsSigned, 8 * 3);
  assert.deepEqual(result.requests.outcomes, { 200: 8 * 3 });
  assert.equal(result.requests.sent, 8 * 3);
  assert.equal(result.requests.resent, 0);
  assert.equal(result.tailSignedAfterSettle, 1);
  assert.deepEqual(
    { ok: result.check.ok, records: result.check.records, envelopes: result.check.envelopes },
    { ok: true, records: 8, envelopes: 8 * 3 }
  );
});

test('an injected failure of the first save is answered 503, resent by the real client, and every tail ends up signed', async () => {
  const result = await runScenario('steady', smallConfig({ seed: 3, kv: { firstWriteFailureRate: 0.4 } }));
  const { injected, rateLimited } = result.kv.firstWriteFailures;
  assert.equal(injected, 4);
  assert.equal(rateLimited, 0);
  assert.equal(result.requests.outcomes['503 SESSION_PERSIST_FAILED'], injected);
  assert.equal(result.requests.resent, injected);
  assert.equal(result.checkpointsSigned, result.checkpointsCreated);
  assert.equal(result.tailSignedAfterSettle, 1);
  assert.equal(result.check.ok, true);
});

test('a write to the same key inside the window is counted as a refused later save while the request still succeeds', async () => {
  // 履歴の最後の書き込みは 1 間隔 (100 ms) の中にあるので、窓を十分に長くすれば全セッションの最終 cp が拒否される
  const result = await runScenario('submit', smallConfig({ kv: { sameKeyWindowMs: 60_000 } }));
  assert.deepEqual(result.kv.laterWriteFailures, { rateLimited: 8, injected: 0 });
  assert.deepEqual(result.kv.firstWriteFailures, { rateLimited: 0, injected: 0 });
  assert.deepEqual(result.requests.outcomes, { 200: 8 });
  assert.equal(result.tailSignedAfterSettle, 1);
  assert.equal(result.check.ok, true);
});

test('a submission that outlasts the wait is reported as unsigned at the timeout and signed after the resends settle', async () => {
  const result = await runScenario('submit', smallConfig({ submitTimeoutMs: 20, kv: { writeMs: 300 } }));
  assert.equal(result.submit.tailSignedWithinTimeout, 0);
  assert.equal(result.submit.outcomes.timeout, 8);
  assert.equal(result.tailSignedAfterSettle, 1);
});

test('sessions that noticed the outage send nothing until the online event, and the others keep spending attempts', async () => {
  const noticed = await runScenario('recovery', smallConfig({ offlineDetectedRate: 1 }));
  assert.deepEqual(noticed.requests.outcomes, { 200: 8 * 3 });
  assert.equal(noticed.requests.resent, 0);
  assert.equal(noticed.recovery.onlineEvent.catchUpMs.count, 8);

  const unnoticed = await runScenario('recovery', smallConfig({ offlineDetectedRate: 0 }));
  assert.ok(unnoticed.requests.outcomes['network-error'] >= 8);
  assert.equal(unnoticed.requests.resent, unnoticed.requests.outcomes['network-error']);
  assert.equal(unnoticed.recovery.scheduledRetry.catchUpMs.count, 8);
  for (const result of [noticed, unnoticed]) {
    assert.equal(result.tailSignedAfterSettle, 1);
    assert.equal(result.check.ok, true);
  }
});

test('the same seed reproduces the injected failures and the request counts of a run', async () => {
  const countsOf = async () => {
    const result = await runScenario('steady', smallConfig({ seed: 3, kv: { firstWriteFailureRate: 0.4 } }));
    return { failures: result.kv.firstWriteFailures, sent: result.requests.sent, resent: result.requests.resent };
  };
  assert.deepEqual(await countsOf(), await countsOf());
});

test('which first saves fail depends on the seed and the key, not on the order the writes arrive in', async () => {
  const keys = Array.from({ length: 40 }, (_, i) => `session:s${i}:tab-1`);
  const failedKeys = async (seed, order) => {
    const kv = new MockKv({ ...smallConfig().kv, writeMs: 0, firstWriteFailureRate: 0.3 }, seed);
    const failed = [];
    for (const key of order) await kv.put(key, '{}').catch(() => failed.push(key));
    return failed.sort();
  };
  const first = await failedKeys(7, keys);
  assert.ok(first.length > 0);
  assert.deepEqual(await failedKeys(7, keys.toReversed()), first);
  assert.notDeepEqual(await failedKeys(8, keys), first);
});

test('a run completes with fetch and sockets blocked', async (t) => {
  let attempts = 0;
  const blocked = () => {
    attempts++;
    throw new Error('network access is blocked in this test');
  };
  t.mock.method(globalThis, 'fetch', blocked);
  t.mock.method(Socket.prototype, 'connect', blocked);
  const result = await runScenario('submit', smallConfig());
  assert.equal(result.tailSignedAfterSettle, 1);
  assert.equal(attempts, 0);
});

/** 正しい署名の付いた 3 つの cp の連鎖。`forge` は、署名する前の入力を cp ごとに書き換える */
async function signedChain(keys, forge = (_position, parts) => parts) {
  const envelopes = [];
  for (let position = 0; position < 3; position++) {
    const { input, server } = forge(position, {
      input: {
        sessionId: 'session-a',
        tabId: 'tab-1',
        checkpointIndex: position,
        eventIndex: position * 10 + 9,
        initialEventChainHash: 'a'.repeat(64),
        chainHash: 'b'.repeat(64),
        contentHash: 'c'.repeat(64),
        previousSignedCheckpointHash: position === 0 ? null : computeCheckpointLinkHashV1(envelopes.at(-1).payload),
        totalEventsSincePrevious: 10,
        clientTimestamp: '2026-12-16T00:00:00.000Z',
      },
      server: {
        firstSeenAt: '2026-12-16T00:00:00.000Z',
        serverTimestamp: `2026-12-16T00:00:0${position}.000Z`,
      },
    });
    envelopes.push(await signCheckpointV1(input, server, keys.signer));
  }
  return { sessionId: 'session-a', tabId: 'tab-1', envelopes };
}

async function problemCodes(keys, record) {
  const { problems } = await checkSignedRecords([record], keys.registry);
  return problems.map(({ position, code }) => `${position}:${code}`);
}

test('the chain check accepts an untouched chain', async () => {
  const keys = await createBenchKeys();
  assert.deepEqual(await problemCodes(keys, await signedChain(keys)), []);
});

test('the chain check rejects a validly signed envelope whose link is not the hash of the previous one', async () => {
  const keys = await createBenchKeys();
  const record = await signedChain(keys, (position, { input, server }) => ({
    input: position === 1 ? { ...input, previousSignedCheckpointHash: 'd'.repeat(64) } : input,
    server,
  }));
  assert.deepEqual(await problemCodes(keys, record), ['1:link']);
});

test('the chain check rejects a validly signed envelope with another firstSeenAt', async () => {
  const keys = await createBenchKeys();
  const record = await signedChain(keys, (position, { input, server }) => ({
    input,
    server: position === 2 ? { ...server, firstSeenAt: '2026-12-16T00:00:02.000Z' } : server,
  }));
  assert.deepEqual(await problemCodes(keys, record), ['2:first-seen-at']);
});

test('the chain check rejects a server timestamp equal to the previous one', async () => {
  const keys = await createBenchKeys();
  const record = await signedChain(keys, (position, { input, server }) => ({
    input,
    server: position === 2 ? { ...server, serverTimestamp: '2026-12-16T00:00:01.000Z' } : server,
  }));
  assert.deepEqual(await problemCodes(keys, record), ['2:server-timestamp']);
});

test('the chain check rejects a payload changed after signing', async () => {
  const keys = await createBenchKeys();
  const record = await signedChain(keys);
  record.envelopes[1] = {
    ...record.envelopes[1],
    payload: { ...record.envelopes[1].payload, contentHash: 'e'.repeat(64) },
  };
  assert.deepEqual(await problemCodes(keys, record), ['1:signature']);
});

test('the command line defaults to every scenario and rejects an unknown scenario, a rate above 1 and a window shorter than one interval', () => {
  assert.deepEqual(parseCliArgs(['--sessions', '1000']).scenarios, ['steady', 'submit', 'recovery']);
  assert.equal(parseCliArgs(['--sessions', '1000']).config.sessions, 1000);
  for (const argv of [
    ['--scenario', 'burst'],
    ['--first-write-failure-rate', '1.5'],
    ['--duration-ms', '9999'],
    ['--sessions', '0'],
    ['--unknown', '1'],
  ]) {
    assert.throws(() => parseCliArgs(argv), UsageError, argv.join(' '));
  }
});

/** 測定の CLI を子プロセスで流し、終了コードと `--out` の JSON を返す */
async function runCli(args) {
  const dir = mkdtempSync(join(tmpdir(), 'tc-signing-bench-'));
  const out = join(dir, 'report.json');
  const cli = fileURLToPath(new URL('../load/signing.bench.ts', import.meta.url));
  const tsx = createRequire(import.meta.url).resolve('tsx/cli');
  try {
    const exitCode = await new Promise((resolve) => {
      execFile(process.execPath, [tsx, cli, ...args, '--out', out], (error) => resolve(error ? error.code : 0));
    });
    return { exitCode, report: JSON.parse(readFileSync(out, 'utf8')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the command exits 0 and records the settings, the machine and the load average next to the result', async () => {
  const { exitCode, report } = await runCli(
    ['--sessions', '3', '--scenario', 'submit', '--seed', '5', '--kv-write-ms', '5'].flat()
  );
  assert.equal(exitCode, 0);
  assert.equal(report.config.sessions, 3);
  assert.equal(report.config.seed, 5);
  assert.equal(report.config.kv.writeMs, 5);
  assert.equal(report.host.node, process.version);
  assert.equal(report.host.loadAverageAtStart.length, 3);
  assert.equal(report.host.loadAverageAtEnd.length, 3);
  assert.equal(report.results[0].check.ok, true);
});

test('the command exits non-zero when no checkpoint got a signature to check', async () => {
  const { exitCode, report } = await runCli(
    [
      '--sessions',
      '3',
      '--scenario',
      'steady',
      '--interval-ms',
      '50',
      '--duration-ms',
      '50',
      '--settle-ms',
      '0',
    ].concat(['--first-write-failure-rate', '1', '--kv-write-ms', '5'])
  );
  assert.equal(exitCode, 1);
  assert.equal(report.results[0].check.ok, false);
  assert.equal(report.results[0].tailSignedAfterSettle, 0);
});
