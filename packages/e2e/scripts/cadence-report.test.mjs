/**
 * load/ の署名の間隔の集計 (#1649) のテスト。記録はすべてここで合成する。
 *
 * 計算し直した cp が書き手の作る cp と一致すること、間隔の違いが疎の件数に出ること、答案の名前・本文・識別子が
 * 出力に出ないことを確かめる。
 *
 * 実行: `node --test packages/e2e/scripts/cadence-report.test.mjs` (CI は deploy.yml の check job が回す)。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { tsImport } from 'tsx/esm/api';

const { TypingProof } = await tsImport('@typedcode/shared', import.meta.url);
const { CADENCES, checkpointIndexes, outagesOf } = await tsImport('../load/cadenceSimulation.ts', import.meta.url);
const { collectStats } = await tsImport('../load/cadenceStats.ts', import.meta.url);
const { formatCadenceReport } = await tsImport('../load/cadenceReport.ts', import.meta.url);

const SECOND = 1_000;
const REPORT = fileURLToPath(new URL('../load/cadence.report.ts', import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

/** `count` 個のイベントを `intervalMs` おきに並べる */
const evenly = (count, intervalMs) =>
  Array.from({ length: count }, (_, i) => ({ type: i % 2 ? 'keyUp' : 'keyDown', timestamp: i * intervalMs }));

let serial = 0;
/** `lost` 番目の cp だけ署名の無い、typing-proof@2 の形の記録 (集計が読む項目だけを持つ) */
async function proofOf(events, { lost = [], cadence = CADENCES.wide, ...overrides } = {}) {
  const at = (index) => new Date(Date.UTC(2026, 3, 10) + events[index].timestamp).toISOString();
  const indexes = await checkpointIndexes(events, cadence);
  return {
    kind: 'typing-proof',
    specVersion: 2,
    typingProofHash: `hash-${serial++}`,
    proof: { events },
    checkpoints: indexes.map((eventIndex, i) => ({
      eventIndex,
      timestamp: events[eventIndex].timestamp,
      ...(lost.includes(i)
        ? {}
        : { signature: { payload: { eventIndex, serverTimestamp: at(eventIndex), firstSeenAt: at(0) } } }),
    })),
    ...overrides,
  };
}

async function zipOf(files) {
  const zip = new JSZip();
  for (const [name, value] of Object.entries(files)) {
    zip.file(name, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return zip.generateAsync({ type: 'uint8array' });
}
const statsOf = async (...proofs) => {
  const zips = await Promise.all(proofs.map((proof) => zipOf({ 'main_proof.json': proof })));
  return collectStats(zips.map((bytes) => async () => bytes));
};

/** 書き手に、イベントを `gaps` (直前からの間隔。ms) で記録させ、書き出した proof を返す */
async function recordWithWriter(gaps, cadence) {
  const original = { date: Date.now, performance: performance.now };
  let clock = Date.UTC(2026, 3, 10);
  Date.now = () => clock;
  performance.now = () => clock;
  try {
    const tp = new TypingProof();
    await tp.initializeV2({
      mode: 'casual',
      fingerprintComponents: { language: 'ja' },
      anchor: { type: 'none' },
    });
    // 書き手の仕様は 1 つの間隔しか持たないので、もう片方は書き手の cp の管理へ直接渡す
    tp.checkpointManager.setCadence(cadence);
    await tp.recordLanguageSet('c');
    for (const [i, gap] of gaps.entries()) {
      clock += gap;
      await tp.recordEvent({ type: i % 2 ? 'keyUp' : 'keyDown', data: null });
    }
    return JSON.parse(JSON.stringify(await tp.exportProofV2('')));
  } finally {
    Date.now = original.date;
    performance.now = original.performance;
  }
}

for (const name of ['narrow', 'wide']) {
  test(`計算し直した cp の位置は、書き手が作る cp と一致する (${name})`, async () => {
    // 続けて打つ・ときどき考える・長く離れる、を混ぜて、件数と時間の両方の条件に当てる
    const gaps = Array.from({ length: 900 }, (_, i) => (i === 700 ? 180_000 : i % 90 === 0 ? 12_345 : 60 + (i % 7)));
    const proof = await recordWithWriter(gaps, CADENCES[name]);
    const recorded = proof.checkpoints.map((cp) => cp.eventIndex);
    assert.ok(recorded.length > 5);
    assert.deepEqual(await checkpointIndexes(proof.proof.events, CADENCES[name]), recorded);
  });
}

test('署名が 2 つ続けて欠けると、200 件 / 20 秒でだけ疎になる', async () => {
  // 1 秒に 20 イベントを休まず。cp は 200 件ごと (0, 200, …, 1400, 1499) で、600 と 800 が欠ける
  const stats = await statsOf(await proofOf(evenly(1_500, 50), { lost: [3, 4] }));
  assert.deepEqual(stats.recorded['typing-proof@2'], { records: 1, sparse: 1, unsigned: 0 });
  assert.deepEqual(stats.cadences, {
    narrow: { checkpoints: 16, sparseAllSigned: 0, sparseWithOutages: 0, sparsePositions: 0 },
    wide: { checkpoints: 9, sparseAllSigned: 0, sparseWithOutages: 1, sparsePositions: 0 },
  });
  assert.deepEqual(stats.sparseOnlyIn, { narrow: 0, wide: 1 });
  assert.equal(stats.withOutages, 1);

  const report = formatCadenceReport(stats);
  assert.match(report, /\| 項目 \| 100 件 \/ 10 秒 \| 200 件 \/ 20 秒 \|/);
  assert.match(report, /\| cp の数 \(左を 100% として\) \| 16 \(100\.0%\) \| 9 \(56\.3%\) \|/);
  assert.match(report, /\| 疎になる記録: 記録と同じ時間帯に署名が欠けたとき \| 0 \(0\.0%\) \| 1 \(100\.0%\) \|/);
  assert.match(report, /200 件 \/ 20 秒 でだけ疎になる記録: 1 \(100\.0%\)/);
  assert.match(report, /\| 1,000 以上 \| 1 \(100\.0%\) \|/);
});

test('cp が 1 つ欠けると疎になる位置を、すべての cp について数える', async () => {
  // 19 秒おきに 10 個。200 件 / 20 秒の cp は 1 つおき (0, 2, 4, 6, 8, 9) で、2・4・6 のどれが欠けても、
  // 直前の署名から 57 秒のイベントが残る
  const { cadences } = await statsOf(await proofOf(evenly(10, 19 * SECOND)));
  assert.deepEqual([cadences.narrow.checkpoints, cadences.narrow.sparsePositions], [10, 0]);
  assert.deepEqual([cadences.wide.checkpoints, cadences.wide.sparsePositions], [6, 3]);
});

test('署名の欠けた時間帯は、欠けた最初の cp から最後の cp までにする', () => {
  const cp = (timestamp, signed) => ({ timestamp, ...(signed ? { signature: {} } : {}) });
  assert.deepEqual(outagesOf([cp(0, true), cp(10, false), cp(20, false), cp(30, true), cp(40, true), cp(50, false)]), [
    { fromMs: 10, toMs: 20 },
    { fromMs: 50, toMs: 50 },
  ]);
});

test('署名の受領を除いて数える', async () => {
  const events = evenly(300, 100);
  const proof = await proofOf(events);
  const receipts = events.flatMap((event) => [event, { type: 'checkpointReceived', timestamp: event.timestamp }]);
  const withReceipts = { ...proof, typingProofHash: 'with-receipts', proof: { events: receipts }, checkpoints: [] };
  const [plain, received] = [await statsOf(proof), await statsOf(withReceipts)];
  assert.equal(received.events, 300);
  assert.deepEqual(received.cadences, plain.cadences);
});

test('署名の無い記録は、欠けた時間帯での比較から除き、件数を出す', async () => {
  const events = evenly(1_500, 50);
  const stats = await statsOf(await proofOf(events, { lost: Array.from({ length: 9 }, (_, i) => i) }));
  assert.deepEqual(stats.recorded['typing-proof@2'], { records: 1, sparse: 0, unsigned: 1 });
  assert.equal(stats.outagesNotComparable, 1);
  // cp そのものが無い記録も、欠けた時間帯が無い記録としては数えない
  assert.equal((await statsOf(await proofOf(events, { checkpoints: [] }))).outagesNotComparable, 1);
  assert.deepEqual(stats.sparseOnlyIn, { narrow: 0, wide: 0 });
});

test('記録の形式ごとに分け、1 分より短い記録は分布に入れない', async () => {
  const legacy = await proofOf(evenly(700, 100), { kind: undefined, specVersion: undefined, cadence: CADENCES.narrow });
  const stats = await statsOf(legacy, await proofOf(evenly(10, SECOND), { specVersion: 1 }));
  assert.deepEqual(
    Object.entries(stats.recorded).map(([spec, { records }]) => [spec, records]),
    [
      ['typing-proof@2', 0],
      ['typing-proof@1', 1],
      ['legacy', 1],
    ]
  );
  // 1 秒に 10 イベント = 1 分に 600
  assert.deepEqual(stats.rates, [0, 0, 0, 1, 0]);
  assert.equal(stats.tooShort, 1);
});

test('形の合わない記録と同じ記録の重複は、集計に入れず件数を出す', async () => {
  const good = await proofOf(evenly(100, SECOND));
  const withEvents = (events) => ({ ...good, typingProofHash: `bad-${serial++}`, proof: { events } });
  const withCheckpoints = (checkpoints) => ({ ...good, typingProofHash: `bad-${serial++}`, checkpoints });
  const stats = await statsOf(
    good,
    good,
    withEvents([]),
    withEvents([null]),
    withEvents([{ type: 'keyDown', timestamp: '0' }]),
    withEvents([{ type: 'keyDown', timestamp: 1e300 }]),
    withEvents([...evenly(3, SECOND)].reverse()),
    withEvents([{ type: 'checkpointReceived', timestamp: 0 }]),
    withCheckpoints([{ eventIndex: 100, timestamp: 0 }]),
    withCheckpoints([{ eventIndex: 0, timestamp: 0, signature: 'x' }]),
    { ...good, typingProofHash: 'bad-version', specVersion: 3 }
  );
  assert.deepEqual(stats.records, { counted: 1, unusable: 9, duplicate: 1 });
});

test('入口は、名前・本文・識別子をどこにも出さずに集計する', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cadence-report-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'SECRET-class');
  mkdirSync(join(folder, 'SECRET-section'), { recursive: true });
  const proof = await proofOf(evenly(200, SECOND), {
    typingProofHash: 'SECRET-hash',
    filename: 'SECRET-file.c',
    content: 'SECRET-content',
    fingerprint: { hash: 'SECRET-fp' },
  });
  writeFileSync(
    join(folder, 'SECRET-section', 'SECRET-student.ZIP'),
    await zipOf({ 'SECRET_proof.json': proof, 'SECRET_proof_1.json': '{SECRET', 'SECRET.c': 'SECRET-content' })
  );
  writeFileSync(join(folder, 'SECRET-broken.zip'), 'PK SECRET');
  writeFileSync(join(folder, 'SECRET-empty.zip'), await zipOf({ 'SECRET.txt': 'SECRET' }));
  writeFileSync(join(folder, '._SECRET-student.zip'), 'SECRET');
  const run = (...args) => {
    const env = { ...process.env, INIT_CWD: root };
    return spawnSync(process.execPath, ['--import', TSX, REPORT, ...args], { env, encoding: 'utf8' });
  };

  const ok = run('SECRET-class');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /ZIP: 読めた 1 \/ 読めない 2/);
  assert.match(ok.stdout, /記録: 集計した 1 \/ 集計できない 1 \/ 同じ記録の重複 0/);
  assert.match(ok.stdout, /公開の場所に貼らない/);
  const missing = run('SECRET-missing');
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /フォルダを読めません \(ENOENT\)/);
  assert.equal(run().status, 2);
  assert.equal(run('SECRET-class/SECRET-section/none').status, 2);
  for (const { stdout, stderr } of [ok, missing]) assert.doesNotMatch(stdout + stderr, /SECRET/);
});

test('記録が 5 件以上なら、公開の場所に貼らない注意を出さない', async () => {
  const proofs = await Promise.all(Array.from({ length: 5 }, () => proofOf(evenly(200, SECOND))));
  assert.doesNotMatch(formatCadenceReport(await statsOf(...proofs)), /公開の場所に貼らない/);
});
