#!/usr/bin/env node
/**
 * Claude Code の SessionStart フック (`.claude/settings.json`) から呼ばれ、クラウドのセッションの
 * 環境をローカルと同じ手順で開発できる状態にそろえる (#1119)。
 *
 * クラウドのセッション (`CLAUDE_CODE_REMOTE=true`) でだけ、次の順に整える。ローカルでは何も実行も
 * 出力もせずに終わる (手元の環境は開発者のもの)。
 *   1. ロケール: `LANG` と `LC_ALL` がどちらも無ければ、`CLAUDE_ENV_FILE` に `export LANG=C.UTF-8` を
 *      追記する。以後の Bash コマンドは、実行の前にこのファイルの中身をシェルとして実行する。
 *      クラウドのコンテナは POSIX ロケールで、日本語を含むパスを使う E2E が時間切れで落ちていた (#1100)
 *   2. 依存: `node_modules` が無い、または npm の隠しロックファイル (`node_modules/.package-lock.json`)
 *      が `package-lock.json` と食い違うときに `npm ci`
 *   3. chromium: `npm run install-browsers -w @typedcode/e2e`。入っていれば Playwright が取得を飛ばす
 *
 * SessionStart の標準出力は Claude の文脈に入るので、子プロセスの出力は表示しない。結果の要約と、
 * 失敗したときの補い方だけを出す。失敗してもセッションは止めない (終了コードは常に 0)。
 *
 * 使い方: `node scripts/session-start.mjs` (フックは `"$CLAUDE_PROJECT_DIR"` からパスを組んで呼ぶ)
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** `CLAUDE_ENV_FILE` に書く行。 */
export const LOCALE_LINE = 'export LANG=C.UTF-8';

const PREFIX = '[session-start]';
/** 失敗したときに出す、子プロセスの出力の末尾の行数。 */
const TAIL_LINES = 20;

/** 依存を入れ直すコマンド (CI の deploy.yml と同じ `--include=optional`)。hint は失敗したときに出す補い方。 */
export const NPM_CI = {
  command: 'npm',
  args: ['ci', '--include=optional', '--no-audit', '--no-fund'],
  timeoutMs: 480_000,
  hint: 'claude.ai の環境設定でネットワークが registry.npmjs.org に届くか (Allow package managers) を確かめる',
};
/** chromium を入れるコマンド (e2e の install-browsers = `playwright install chromium`)。 */
export const INSTALL_CHROMIUM = {
  command: 'npm',
  args: ['run', 'install-browsers', '-w', '@typedcode/e2e'],
  timeoutMs: 300_000,
  hint: 'claude.ai の環境設定の Allowed domains に cdn.playwright.dev と playwright.download.prss.microsoft.com を足す',
};

/**
 * `package-lock.json` と、npm が `node_modules` に書く隠しロックファイルを比べる。
 * 食い違いが無ければ null、あれば理由を 1 行で返す。
 *
 * lock の各エントリは同じ version で入っていなければならない。入っていなくてよいのは optional /
 * devOptional のものだけ (別の OS・CPU 向けのものは入らない)。逆に、lock に無いエントリが入っていれば
 * 食い違い。ルートのエントリ ("") は隠しロックファイルに載らないので比べない。
 * @param {{ packages?: Record<string, { version?: string, optional?: boolean, devOptional?: boolean }> }} lock
 * @param {{ packages?: Record<string, { version?: string }> }} installed
 * @returns {string | null}
 */
export function lockMismatch(lock, installed) {
  const want = lock?.packages ?? {};
  const have = installed?.packages ?? {};
  for (const [path, entry] of Object.entries(want)) {
    if (path === '') continue;
    const got = have[path];
    if (!got) {
      if (entry.optional || entry.devOptional) continue;
      return `${path} が入っていない`;
    }
    if (got.version !== entry.version) {
      return `${path} の版が食い違う (lock は ${entry.version}、入っているのは ${got.version})`;
    }
  }
  for (const path of Object.keys(have)) {
    if (!(path in want)) return `lock に無い ${path} が入っている`;
  }
  return null;
}

/**
 * `npm ci` が要るかを判定する。要らなければ null、要るなら理由を返す。
 * @param {string} root
 * @returns {string | null}
 */
export function dependencyProblem(root) {
  if (!existsSync(join(root, 'node_modules'))) return 'node_modules が無い';
  const hidden = join(root, 'node_modules/.package-lock.json');
  if (!existsSync(hidden)) return 'node_modules/.package-lock.json が無い';
  try {
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
    return lockMismatch(lock, JSON.parse(readFileSync(hidden, 'utf8')));
  } catch (err) {
    return `ロックファイルを読めない: ${err?.message ?? err}`;
  }
}

/** 値が無いか空なら true。 */
function unset(value) {
  return value === undefined || value === '';
}

/**
 * 既定の実行器。出力は読み込むだけで表示しない。
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string, env: Record<string, string | undefined>, timeoutMs: number }} options
 * @returns {{ status: number | null, signal?: string | null, output: string, error?: Error }}
 */
function spawnQuietly(command, args, { cwd, env, timeoutMs }) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: result.status,
    signal: result.signal,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    error: result.error,
  };
}

/** コマンドを、打つときの形の 1 行にする。 */
function commandLine({ command, args }) {
  return [command, ...args].join(' ');
}

/** 出力の末尾の行を、字下げして返す。 */
function tail(output) {
  const lines = output.trimEnd().split('\n').slice(-TAIL_LINES);
  return lines.map((line) => `    ${line}`).join('\n');
}

/** 失敗の理由を 1 行にする。 */
function failureReason(result, timeoutMs) {
  if (result.error?.code === 'ETIMEDOUT') return `${timeoutMs / 1000} 秒で打ち切った`;
  if (result.error) return `起動できなかった (${result.error.message ?? result.error})`;
  if (result.status === null) return `シグナル ${result.signal ?? '(不明)'} で止まった`;
  return `終了コード ${result.status}`;
}

/**
 * コマンドを実行し、成否を返す。失敗したら理由・出力の末尾・補い方を log に出す。
 * 実行器が投げても失敗として扱う (セッションを止めない)。
 */
function runStep(step, { run, root, env, log }) {
  let result;
  try {
    result = run(step.command, step.args, { cwd: root, env, timeoutMs: step.timeoutMs });
  } catch (err) {
    result = { status: null, output: '', error: err };
  }
  if (result.status === 0 && !result.error) return true;
  log(`${PREFIX} 失敗: \`${commandLine(step)}\` — ${failureReason(result, step.timeoutMs)}`);
  if (result.output?.trim()) log(`${PREFIX} 出力の末尾:\n${tail(result.output)}`);
  log(`${PREFIX} 補い方: ${step.hint}。その後に \`${commandLine(step)}\` を打つ`);
  return false;
}

/**
 * ロケールをそろえ、要約の 1 項目を返す。`LANG` と `LC_ALL` がどちらも無ければ、`CLAUDE_ENV_FILE` に
 * `LOCALE_LINE` を追記し (同じ行が既にあれば足さない)、子プロセス用の childEnv にも `LANG` を入れる。
 */
function ensureLocale(env, childEnv, log) {
  if (!unset(env.LANG) || !unset(env.LC_ALL)) return 'ロケールは設定済み';
  childEnv.LANG = 'C.UTF-8';
  const envFile = env.CLAUDE_ENV_FILE;
  const remedy = `日本語のパスを扱う前に \`${LOCALE_LINE}\` を打つ`;
  if (unset(envFile)) {
    log(`${PREFIX} LANG と LC_ALL が無く、CLAUDE_ENV_FILE も渡されていない。${remedy}`);
    return 'ロケールは未設定のまま';
  }
  try {
    const current = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
    if (!current.split('\n').includes(LOCALE_LINE)) {
      const separator = current === '' || current.endsWith('\n') ? '' : '\n';
      appendFileSync(envFile, `${separator}${LOCALE_LINE}\n`);
    }
    return 'LANG=C.UTF-8 を CLAUDE_ENV_FILE に書いた (以後の Bash コマンドに効く)';
  } catch (err) {
    log(`${PREFIX} CLAUDE_ENV_FILE に書けなかった (${err?.message ?? err})。${remedy}`);
    return 'ロケールは未設定のまま';
  }
}

/**
 * SessionStart フックの本体。戻り値は終了コード (常に 0)。
 * クラウドでは最後に、ロケール・依存・chromium の状態を 1 行にまとめて出す。
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   root?: string,
 *   run?: typeof spawnQuietly,
 *   log?: (msg: string) => void,
 * }} [options]
 * @returns {number}
 */
export function sessionStart({ env = process.env, root = ROOT, run = spawnQuietly, log = console.log } = {}) {
  if (env.CLAUDE_CODE_REMOTE !== 'true') return 0;

  // 子プロセス (npm ci・playwright) にも同じロケールを渡す。呼び出し元の env は書き換えない
  const childEnv = { ...env };
  const summary = [ensureLocale(env, childEnv, log)];
  const context = { run, root, env: childEnv, log };

  const problem = dependencyProblem(root);
  let depsReady = problem === null;
  if (depsReady) {
    summary.push('依存は package-lock.json と一致');
  } else {
    depsReady = runStep(NPM_CI, context);
    summary.push(depsReady ? `npm ci で入れ直した (${problem})` : `依存は未整備 (${problem})`);
  }

  if (!depsReady) {
    log(
      `${PREFIX} 依存が入っていないので chromium は入れていない。依存の後に \`${commandLine(INSTALL_CHROMIUM)}\` を打つ`
    );
    summary.push('chromium は未確認');
  } else if (runStep(INSTALL_CHROMIUM, context)) {
    summary.push('Playwright の chromium あり');
  } else {
    summary.push('chromium は未整備');
  }

  log(`${PREFIX} クラウドのセッションの準備: ${summary.join(' / ')}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    process.exitCode = sessionStart();
  } catch (err) {
    // 想定外の失敗でもセッションは止めない
    console.log(
      `${PREFIX} 環境の準備が途中で止まった (${err?.message ?? err})。npm ci と npm run install-browsers -w @typedcode/e2e を打つ`
    );
    process.exitCode = 0;
  }
}
