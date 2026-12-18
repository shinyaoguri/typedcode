/**
 * E2E の終了の見張り (#1068)。`npm run test` / `test:build` (e2e) が `playwright test` をこの見張りの子として起こす。
 *
 * #1068 では、CI の shard が `21 passed` を出した後、`playwright test` のランナー (node) だけが残って 28 分終わらず、
 * ジョブの上限で取り消された (Web サーバ・ワーカー・ブラウザは止まっていた)。Playwright は summary を出す前に
 * Web サーバとワーカーを片付け、その後に残るのはレポーターの onEnd / onExit と `process.exit` だけなので、
 * 待っていたのはランナー自身の終了処理になる。手元では再現しないので、次に起きたときに待機箇所が分かる診断を
 * キャンセルより前に採り、テストが通っていても非ゼロで止める (未完了を成功扱いにしない)。
 *
 * 段階は exit-watch-reporter.mjs (config の reporter の先頭) が `E2E_EXIT_WATCH_FILE` に 1 行 1 件の JSON で書く:
 *   - `end`: そのレポーターの onEnd。テストと Web サーバの片付けは済み、他のレポーターの onEnd はまだ (status を持つ)
 *   - `heartbeat`: end の後、`E2E_EXIT_WATCH_HEARTBEAT_MS` ごと。イベントループが回っている間だけ書かれる
 *   - `exit`: そのレポーターの onExit。全レポーターの onEnd (json と .last-run.json の書き込みを含む) が返った後
 *   - `process-exit`: process の `exit` イベント (`process.exit` が呼ばれた)
 * どの記録にも、その時点でイベントループを生かしていたリソース (`process.getActiveResourcesInfo()` の種類ごとの数) を添える。
 *
 * 見張りは `end` から `E2E_EXIT_WATCH_GRACE_MS` (既定 120 秒) たっても子が終わらなければ、診断を stderr に出し、
 * 子とその子孫を SIGKILL で止めて exit 1 で終える。子が自分で終われば、その exit code をそのまま返す。
 * `--reporter` を CLI で渡すと config の reporter が置き換わって段階が書かれないので、そのときは何もせず子を待つだけになる。
 *
 * 診断は、止まった段・イベントループが回っていたか・生きていたリソース・子孫の ps・スレッドごとの wchan / syscall・fd。
 * 読み方は docs/running.md。
 *
 * 判定と整形は副作用の無い関数に分け、テストは exit-watch.test.mjs (node --test) が持つ
 * (`exit-watch-fixture/` の模擬のランナーと、ブラウザを使わない小さな Playwright の config を使う)。
 */

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { constants as osConstants, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 段階を書くファイル。見張りが子に渡し、レポーターはこれがあるときだけ書く。 */
export const WATCH_FILE_ENV = 'E2E_EXIT_WATCH_FILE';
/** heartbeat の間隔 (ms)。見張りが子に渡す。 */
export const HEARTBEAT_ENV = 'E2E_EXIT_WATCH_HEARTBEAT_MS';
/** `end` から何 ms 待って諦めるか。CI の成功時は summary から終了まで 0.1 秒未満 (#1068 の調べ)。 */
export const GRACE_ENV = 'E2E_EXIT_WATCH_GRACE_MS';

export const DEFAULT_GRACE_MS = 120_000;
export const DEFAULT_HEARTBEAT_MS = 5_000;
/** 最後の記録がこの回数ぶんの heartbeat より古ければ、イベントループが回っていないとみなす。 */
export const STALE_HEARTBEATS = 3;
/** 止めたときの exit code。 */
export const STUCK_EXIT_CODE = 1;

/**
 * @typedef {'end' | 'heartbeat' | 'exit' | 'process-exit'} Phase
 * @typedef {{ phase: string, atMs: number, pid?: number, status?: string,
 *   resources?: Record<string, number>, exitCode?: number }} WatchRecord
 * @typedef {'before-end' | 'in-reporters' | 'after-reporters' | 'in-process-exit'} StallPlace
 *   `before-end` はまだ end が無い、`in-reporters` は end の後で他のレポーターの onEnd が返っていない、
 *   `after-reporters` は exit の後 (onExit・stdout の flush・Playwright の終了)、`in-process-exit` は `process.exit` の中。
 * @typedef {{ place: StallPlace, status: string | null, endAtMs: number | null, exitAtMs: number | null,
 *   processExitAtMs: number | null, lastRecord: WatchRecord | null, lastRecordAgeMs: number | null,
 *   loopResponsive: boolean, resources: Record<string, number> | null }} Stall
 */

/**
 * 段階のファイルの中身を記録の列にする。書きかけの行・壊れた行は読み飛ばす。
 * @param {string} text
 * @returns {WatchRecord[]}
 */
export function parseRecords(text) {
  /** @type {WatchRecord[]} */
  const records = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record && typeof record.phase === 'string' && typeof record.atMs === 'number') records.push(record);
    } catch {
      // 書きかけの最後の行
    }
  }
  return records;
}

/**
 * `process.getActiveResourcesInfo()` の種類の列を、種類ごとの数にする。
 * @param {readonly string[]} names
 * @returns {Record<string, number>}
 */
export function countResources(names) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const name of names) counts[name] = (counts[name] ?? 0) + 1;
  return counts;
}

/**
 * まだ走っているか (`running`)、終わるのを待っているか (`finishing`)、諦めるか (`stuck`)。
 * 猶予は end の記録の時刻から数える。
 * @param {readonly WatchRecord[]} records
 * @param {{ nowMs: number, graceMs: number }} options
 * @returns {'running' | 'finishing' | 'stuck'}
 */
export function judgeExit(records, { nowMs, graceMs }) {
  const end = records.find((record) => record.phase === 'end');
  if (!end) return 'running';
  return nowMs - end.atMs >= graceMs ? 'stuck' : 'finishing';
}

/**
 * 記録の列から、どこで止まっているかを読む。
 * @param {readonly WatchRecord[]} records
 * @param {{ nowMs: number, heartbeatMs: number }} options
 * @returns {Stall}
 */
export function locateStall(records, { nowMs, heartbeatMs }) {
  /** @param {Phase} phase */
  const firstOf = (phase) => records.find((record) => record.phase === phase) ?? null;
  const end = firstOf('end');
  const exit = firstOf('exit');
  const processExit = firstOf('process-exit');
  /** @type {StallPlace} */
  let place = 'before-end';
  if (processExit) place = 'in-process-exit';
  else if (exit) place = 'after-reporters';
  else if (end) place = 'in-reporters';
  const lastRecord = records.at(-1) ?? null;
  const lastRecordAgeMs = lastRecord ? nowMs - lastRecord.atMs : null;
  return {
    place,
    status: end?.status ?? null,
    endAtMs: end?.atMs ?? null,
    exitAtMs: exit?.atMs ?? null,
    processExitAtMs: processExit?.atMs ?? null,
    lastRecord,
    lastRecordAgeMs,
    // process.exit の中ではタイマーが回らないので、heartbeat の新しさは見ない
    loopResponsive:
      place !== 'in-process-exit' && lastRecordAgeMs !== null && lastRecordAgeMs <= heartbeatMs * STALE_HEARTBEATS,
    resources: [...records].reverse().find((record) => record.resources)?.resources ?? null,
  };
}

/** @type {Record<StallPlace, string>} */
const PLACE_TEXT = {
  'before-end': 'テストの終わり (end) の記録が無い',
  'in-reporters':
    '他のレポーター (list / html / github / json) の onEnd か .last-run.json の書き込みが返っていない (end の後、exit の前)',
  'after-reporters':
    '全レポーターの onEnd は返った。onExit・stdout / stderr の flush・Playwright の終了 (30 秒で process.exit を呼ぶ) のどこかで止まっている',
  'in-process-exit':
    'process.exit は呼ばれたが終わっていない。exit のリスナーか Node の終了処理 (libuv のスレッドプールのスレッドが syscall の中で止まっていると、その join で終わらない)',
};

/** @param {number} ms */
function seconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * 診断の要約の行 (プロセスの様子を除く)。
 * @param {Stall} stall
 * @param {{ pid: number | undefined, graceMs: number, heartbeatMs: number }} options
 * @returns {string[]}
 */
export function formatStall(stall, { pid, graceMs, heartbeatMs }) {
  const lines = [
    `E2E の実行は status=${stall.status ?? '不明'} で終わったが、Playwright (pid ${pid ?? '?'}) が ${seconds(graceMs)} たっても終了しない (#1068)。診断を出して止める`,
    `止まった場所: ${PLACE_TEXT[stall.place]}`,
  ];
  if (stall.place === 'in-process-exit') {
    lines.push('イベントループ: process.exit の中なので回らない。下のスレッドの wchan / syscall を見る');
  } else if (stall.loopResponsive) {
    lines.push(
      `イベントループ: 回っている (最後の記録は ${seconds(stall.lastRecordAgeMs ?? 0)} 前)。返らない await を生かしているリソースは下の「リソース」`
    );
  } else {
    lines.push(
      `イベントループ: ${seconds(stall.lastRecordAgeMs ?? 0)} 記録が無い (heartbeat は ${seconds(heartbeatMs)} ごと)。主スレッドが同期の処理か syscall で止まっている。下のスレッドの wchan / syscall を見る`
    );
  }
  if (stall.endAtMs !== null) {
    const base = stall.endAtMs;
    /** @param {number | null} at */
    const offset = (at) => (at === null ? 'なし' : `+${seconds(at - base)}`);
    lines.push(
      `段階 (end からの経過): end +0.0s / exit ${offset(stall.exitAtMs)} / process-exit ${offset(stall.processExitAtMs)} / 最後の記録 ${stall.lastRecord?.phase} ${offset(stall.lastRecord?.atMs ?? null)}`
    );
  }
  const resources = stall.resources ? Object.entries(stall.resources) : [];
  lines.push(
    `リソース (最後の記録の時点でイベントループを生かしていたもの): ${resources.length ? resources.map(([name, n]) => `${name}×${n}`).join(', ') : 'なし'}`
  );
  return lines;
}

/**
 * `ps -A -o pid=,ppid=` の出力から、根とその子孫の pid を (根を先頭に) 返す。
 * @param {number} rootPid
 * @param {string} psOutput
 * @returns {number[]}
 */
export function descendantsOf(rootPid, psOutput) {
  /** @type {Map<number, number[]>} */
  const children = new Map();
  for (const line of psOutput.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const found = [rootPid];
  for (let i = 0; i < found.length; i++) {
    for (const child of children.get(found[i]) ?? []) if (!found.includes(child)) found.push(child);
  }
  return found;
}

/** x86_64 の syscall 番号のうち、止まっているスレッドでよく見るもの (読みやすさのためだけ)。 */
const X64_SYSCALLS = {
  0: 'read',
  1: 'write',
  7: 'poll',
  35: 'nanosleep',
  61: 'wait4',
  202: 'futex',
  230: 'clock_nanosleep',
  232: 'epoll_wait',
  257: 'openat',
  271: 'ppoll',
  281: 'epoll_pwait',
  426: 'io_uring_enter',
  441: 'epoll_pwait2',
};

/** @param {string} path */
function readText(path) {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch (error) {
    return `(${/** @type {NodeJS.ErrnoException} */ (error).code ?? 'error'})`;
  }
}

/**
 * Linux の /proc から、プロセスのスレッドごとの状態と開いている fd を読む。/proc が無ければ空。
 * /proc/<pid>/task/<tid>/syscall は ptrace の許可が要り、Yama (ptrace_scope=1) の下では祖先のプロセスからしか読めない。
 * 見張りは子の祖先なので、ここ (同じプロセス) で読む (cat などを起こすと読めない)。
 * @param {number} pid
 * @returns {string[]}
 */
function describeProcessInternals(pid) {
  let tids;
  try {
    tids = readdirSync(`/proc/${pid}/task`);
  } catch {
    return [];
  }
  const lines = [`スレッド (pid ${pid}): tid 名前 状態 wchan syscall`];
  for (const tid of tids) {
    const dir = `/proc/${pid}/task/${tid}`;
    const stat = readText(`${dir}/stat`);
    const state = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
    const nr = readText(`${dir}/syscall`).split(' ')[0];
    const name =
      process.arch === 'x64' ? X64_SYSCALLS[/** @type {keyof typeof X64_SYSCALLS} */ (Number(nr))] : undefined;
    lines.push(
      `  ${tid} ${readText(`${dir}/comm`)} ${state} ${readText(`${dir}/wchan`) || '-'} ${nr}${name ? `(${name})` : ''}`
    );
  }
  let fds = [];
  try {
    fds = readdirSync(`/proc/${pid}/fd`);
  } catch {
    // 読めなければ fd は出さない
  }
  lines.push(`開いている fd (pid ${pid}): ${fds.length} 個`);
  for (const fd of fds.slice(0, 64)) {
    let target;
    try {
      target = readlinkSync(`/proc/${pid}/fd/${fd}`);
    } catch {
      target = '?';
    }
    lines.push(`  ${fd} -> ${target}`);
  }
  return lines;
}

/**
 * コマンドの出力 (失敗したらその旨)。見張りが診断の途中で止まらないよう timeout を付ける。
 * @param {string} command
 * @param {string[]} args
 */
function capture(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 10_000 });
  if (result.error) return `(${command} を実行できない: ${result.error.message})`;
  return (result.stdout ?? '').trimEnd();
}

/** ps の 1 行の長さの上限 (長い引数でログが埋まらないように)。 */
const PS_LINE_MAX = 240;

/**
 * 止まった子とその子孫の様子 (ps・スレッド・fd・全体の ps)。1 要素 = ログの 1 行。
 * @param {readonly number[]} pids 子を先頭にした子孫
 * @returns {string[]}
 */
function describeProcesses(pids) {
  const linux = process.platform === 'linux';
  const columns = linux ? 'pid,ppid,pgid,stat,etimes,wchan:32,args' : 'pid,ppid,pgid,stat,etime,args';
  /** @param {string} text */
  const psLines = (text) => text.split('\n').map((line) => line.slice(0, PS_LINE_MAX));
  const lines = ['--- 子とその子孫 ---', ...psLines(capture('ps', ['-o', columns, '-p', pids.join(',')]))];
  for (const pid of pids) lines.push(...describeProcessInternals(pid));
  if (linux) {
    // カーネルのスレッド (pid 2 とその子) は除く。子孫から外れた (init に付け替わった) プロセスもここで見える
    lines.push('--- ps (カーネルのスレッドを除く全体。先頭 150 行) ---');
    lines.push(
      ...psLines(capture('ps', ['--ppid', '2', '--pid', '2', '--deselect', '--forest', '-o', columns])).slice(0, 150)
    );
  }
  return lines;
}

/**
 * 子の終わり方を、見張り自身の exit code にする (シグナルで終わったら 128 + 番号)。
 * @param {number | null} code
 * @param {NodeJS.Signals | null} signal
 * @returns {number}
 */
export function exitCodeOf(code, signal) {
  if (code !== null) return code;
  const number = signal ? osConstants.signals[signal] : undefined;
  return number ? 128 + number : 1;
}

/** @param {string | undefined} value @param {number} fallback */
function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * `command` を子として起こし、終わるまで見張る。返り値は見張りの exit code。
 * @param {readonly string[]} command 起こすコマンドと引数 (例: `['playwright', 'test', '--shard=1/16']`)
 * @param {{ env?: NodeJS.ProcessEnv, pollMs?: number, log?: (line: string) => void }} [options]
 * @returns {Promise<number>}
 */
export function runWithExitWatch(command, { env = process.env, pollMs = 250, log = console.error } = {}) {
  const graceMs = positiveInt(env[GRACE_ENV], DEFAULT_GRACE_MS);
  const heartbeatMs = positiveInt(env[HEARTBEAT_ENV], DEFAULT_HEARTBEAT_MS);
  const dir = mkdtempSync(join(tmpdir(), 'e2e-exit-watch-'));
  const watchFile = join(dir, 'records.jsonl');
  const readRecords = () => {
    try {
      return parseRecords(readFileSync(watchFile, 'utf8'));
    } catch {
      return [];
    }
  };

  return new Promise((resolvePromise) => {
    const child = spawn(command[0], command.slice(1), {
      stdio: 'inherit',
      env: { ...env, [WATCH_FILE_ENV]: watchFile, [HEARTBEAT_ENV]: String(heartbeatMs) },
    });
    /** @type {number | null} 止めたときの exit code (自分で終わったときは null のまま) */
    let stuckCode = null;
    let finished = false;
    /** @param {NodeJS.Signals} signal */
    const forward = (signal) => child.kill(signal);
    const signals = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP']);
    for (const signal of signals) process.on(signal, forward);
    const finish = (/** @type {number} */ code) => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      for (const signal of signals) process.off(signal, forward);
      rmSync(dir, { recursive: true, force: true });
      resolvePromise(code);
    };

    const timer = setInterval(() => {
      const records = readRecords();
      if (judgeExit(records, { nowMs: Date.now(), graceMs }) !== 'stuck') return;
      clearInterval(timer);
      stuckCode = STUCK_EXIT_CODE;
      const stall = locateStall(records, { nowMs: Date.now(), heartbeatMs });
      const summary = formatStall(stall, { pid: child.pid, graceMs, heartbeatMs });
      if (env.GITHUB_ACTIONS === 'true') log(`::error title=E2E が終了しない (#1068)::${summary[0]} ${summary[1]}`);
      const pids = child.pid ? descendantsOf(child.pid, capture('ps', ['-A', '-o', 'pid=,ppid='])) : [];
      // 要約と同じ内容を 1 行の JSON でも出す (ログから機械的に拾えるように。テストもこれを読む)
      const { place, status, loopResponsive, lastRecordAgeMs, resources } = stall;
      const machine = { pid: child.pid, graceMs, place, status, loopResponsive, lastRecordAgeMs, resources };
      for (const line of [...summary, `stall: ${JSON.stringify(machine)}`, ...describeProcesses(pids)]) {
        log(`[exit-watch] ${line}`);
      }
      // 子孫を先に止める (子が先に消えると子孫は init に付け替わり、ppid で辿れなくなる)
      for (const pid of [...pids].reverse()) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // 既に終わっている
        }
      }
      log(`[exit-watch] 子とその子孫 ${pids.length} 個を止めた。exit ${STUCK_EXIT_CODE} で終える`);
      // SIGKILL でも消えない (uninterruptible な待ちなど) ときに見張りまで残らないよう、子の exit を待つのは 10 秒まで
      setTimeout(() => finish(STUCK_EXIT_CODE), 10_000).unref();
    }, pollMs);

    child.on('error', (error) => {
      log(`[exit-watch] ${command[0]} を起こせない: ${error.message}`);
      finish(127);
    });
    child.on('exit', (code, signal) => finish(stuckCode ?? exitCodeOf(code, signal)));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv.slice(2);
  if (command.length === 0) {
    console.error('使い方: node scripts/exit-watch.mjs <command> [args...]  (例: playwright test --shard=1/16)');
    process.exit(2);
  }
  // 見張り自身が残らないよう、子の結果が出たら明示的に終える
  process.exit(await runWithExitWatch(command));
}
