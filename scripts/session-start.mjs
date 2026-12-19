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
 *   2. Node: フックを動かしている Node (PATH の先頭の node) が `package.json` の `engines` を満たさなければ、
 *      候補 (`/opt/node*` の bin・nvm の版・`/usr/local/bin`) の node を `--version` で確かめ、満たすもののうち
 *      最も新しいものの bin を PATH の先頭に置く (子プロセスと、`CLAUDE_ENV_FILE` 経由で以後の Bash コマンドの
 *      両方)。クラウドの既定の node は 22 で、`engine-strict` の `npm ci` が `EBADENGINE` で止まっていた。
 *      見つからなければ、そう案内して以降を飛ばす
 *   3. 依存: `node_modules` が無い、または npm の隠しロックファイル (`node_modules/.package-lock.json`)
 *      が `package-lock.json` と食い違うときに `npm ci`
 *   4. chromium: `npm run install-browsers -w @typedcode/e2e`。入っていれば Playwright が取得を飛ばす
 *
 * SessionStart の標準出力は Claude の文脈に入るので、子プロセスの出力は表示しない。結果の要約と、
 * 失敗したときの補い方だけを出す。失敗してもセッションは止めない (終了コードは常に 0)。
 *
 * 使い方: `node scripts/session-start.mjs` (フックは `"$CLAUDE_PROJECT_DIR"` からパスを組んで呼ぶ)
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** `CLAUDE_ENV_FILE` に書く行。 */
export const LOCALE_LINE = 'export LANG=C.UTF-8';

/**
 * engines を満たす Node の候補を探す場所。Claude Code on the web の既定のイメージは、版ごとの Node を
 * `/opt/node<版>` に置き、22 を PATH に載せている (公式ドキュメント cloud-environments の Installed tools)。
 * 版を決め打ちせず、ここに挙げた場所の node をすべて `--version` で確かめる。
 */
export const NODE_PLACES = {
  /** この下の `node` で始まるディレクトリの `bin` */
  opt: '/opt',
  /** nvm の既定の置き場 (`NVM_DIR` があればそちら)。この下の `versions/node/*` の `bin` */
  nvm: join(homedir(), '.nvm'),
  /** そのまま候補にする bin */
  extra: ['/usr/local/bin'],
};

const PREFIX = '[session-start]';
/** 失敗したときに出す、子プロセスの出力の末尾の行数。 */
const TAIL_LINES = 20;

/** 依存を入れ直すコマンド (CI の deploy.yml と同じ `--include=optional`)。hint は失敗したときに出す補い方。 */
export const NPM_CI = {
  command: 'npm',
  args: ['ci', '--include=optional', '--no-audit', '--no-fund'],
  timeoutMs: 480_000,
  hint: '出力の末尾から原因を確かめる (registry.npmjs.org に届かないなら、claude.ai の環境設定で Allow package managers を確かめる)',
};
/** chromium を入れるコマンド (e2e の install-browsers = `playwright install chromium`)。 */
export const INSTALL_CHROMIUM = {
  command: 'npm',
  args: ['run', 'install-browsers', '-w', '@typedcode/e2e'],
  timeoutMs: 300_000,
  hint: '出力の末尾から原因を確かめる (取得先に届かないなら、claude.ai の環境設定の Allowed domains に cdn.playwright.dev と playwright.download.prss.microsoft.com を足す)',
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

/**
 * `package.json` の `engines.node` を返す。無いか読めなければ undefined (Node の版を比べない)。
 * @param {string} root
 * @returns {string | undefined}
 */
export function engineRange(root) {
  try {
    const range = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).engines?.node;
    return typeof range === 'string' && range.trim() !== '' ? range.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** `v24.1.0` / `24.1.0` を [major, minor, patch] にする。読めなければ null。 */
function versionParts(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? '').trim());
  return match ? match.slice(1).map(Number) : null;
}

/** 2 つの [major, minor, patch] を比べる (a が新しければ正)。 */
function compareParts(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/**
 * Node の版が engines の範囲を満たすか。読めるのは `>=X`・`>=X.Y`・`>=X.Y.Z` の形だけで、それ以外の範囲や
 * 読めない版には null を返す (判定しない。`npm ci` が `engine-strict` で判定する)。
 * @param {string} version `v24.1.0` / `24.1.0`
 * @param {string} range
 * @returns {boolean | null}
 */
export function satisfiesEngine(version, range) {
  const match = /^>=\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(String(range ?? '').trim());
  const have = versionParts(version);
  if (!match || !have) return null;
  const want = match.slice(1).map((part) => Number(part ?? 0));
  return compareParts(have, want) >= 0;
}

/** dir の下のディレクトリ名 (読めなければ空)。 */
function subdirectories(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Node の候補の bin を挙げる: `<opt>/node*\/bin`・`<nvm>/versions/node/*\/bin`・extra。重複は除く。
 * node が本当にあるか・版はいくつかは findNodeCandidates が確かめる。
 * @param {{ opt?: string, nvm?: string, extra?: string[] }} [places]
 * @returns {string[]}
 */
export function nodeBinDirs({ opt = NODE_PLACES.opt, nvm = NODE_PLACES.nvm, extra = NODE_PLACES.extra } = {}) {
  const versions = join(nvm, 'versions/node');
  const dirs = [
    ...subdirectories(opt)
      .filter((name) => name.startsWith('node'))
      .map((name) => join(opt, name, 'bin')),
    ...subdirectories(versions).map((name) => join(versions, name, 'bin')),
    ...extra,
  ];
  return [...new Set(dirs)];
}

/**
 * 各 bin の `node --version` を実際に聞き、答えた版とあわせて新しい順に返す。
 * node が無いもの・起動できないもの・版を答えないものは除く。
 * @param {string[]} bins
 * @returns {{ bin: string, version: string }[]}
 */
export function findNodeCandidates(bins) {
  const found = [];
  for (const bin of bins) {
    const node = join(bin, 'node');
    if (!existsSync(node)) continue;
    const result = spawnSync(node, ['--version'], {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parts = versionParts(result.stdout);
    if (result.status === 0 && parts) found.push({ bin, version: parts.join('.'), parts });
  }
  return found.sort((a, b) => compareParts(b.parts, a.parts)).map(({ bin, version }) => ({ bin, version }));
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

/** `CLAUDE_ENV_FILE` に line を追記する (同じ行が既にあれば足さない)。書けなければ投げる。 */
function appendEnvLine(envFile, line) {
  const current = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
  if (current.split('\n').includes(line)) return;
  const separator = current === '' || current.endsWith('\n') ? '' : '\n';
  appendFileSync(envFile, `${separator}${line}\n`);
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
    appendEnvLine(envFile, LOCALE_LINE);
    return 'LANG=C.UTF-8 を CLAUDE_ENV_FILE に書いた (以後の Bash コマンドに効く)';
  } catch (err) {
    log(`${PREFIX} CLAUDE_ENV_FILE に書けなかった (${err?.message ?? err})。${remedy}`);
    return 'ロケールは未設定のまま';
  }
}

/**
 * Node を `package.json` の engines にそろえ、{ ready, summary } を返す。
 * nodeVersion (このフックを動かしている Node = PATH の先頭の node) が engines を満たさなければ、満たす候補の
 * うち最も新しいもの (nodeCandidates は新しい順に返す) の bin を childEnv の PATH の先頭に置き、
 * `CLAUDE_ENV_FILE` にも同じ export を書く。満たす候補が無ければ ready: false (`npm ci` は `engine-strict` で
 * 必ず止まるので、以降を飛ばす)。
 */
function ensureNode({ env, childEnv, root, nodeVersion, nodeCandidates, log }) {
  const range = engineRange(root);
  if (range === undefined) return { ready: true };
  if (satisfiesEngine(nodeVersion, range) !== false) return { ready: true, summary: `Node ${nodeVersion}` };

  const found = nodeCandidates().find((candidate) => satisfiesEngine(candidate.version, range) === true);
  if (!found) {
    log(
      `${PREFIX} Node ${nodeVersion} は package.json の engines (node ${range}) を満たさず、満たす Node も見つからない ` +
        `(${NODE_PLACES.opt}/node*/bin・nvm の versions/node/*/bin・${NODE_PLACES.extra.join('・')} の node を確かめた)。` +
        `node ${range} を PATH の先頭に置いてから \`${commandLine(NPM_CI)}\` と \`${commandLine(INSTALL_CHROMIUM)}\` を打つ`
    );
    return { ready: false, summary: `Node ${nodeVersion} は engines の node ${range} を満たさない` };
  }

  childEnv.PATH = unset(childEnv.PATH) ? found.bin : `${found.bin}${delimiter}${childEnv.PATH}`;
  const line = `export PATH="${found.bin}:$PATH"`;
  const switched = `Node を ${nodeVersion} から ${found.bin} の ${found.version} に切り替えた`;
  const remedy = `以後の Bash コマンドの前に \`${line}\` を打つ`;
  const envFile = env.CLAUDE_ENV_FILE;
  if (unset(envFile)) {
    log(`${PREFIX} CLAUDE_ENV_FILE が渡されていないので、Node の切り替えはこのフックの中だけ。${remedy}`);
    return { ready: true, summary: `${switched} (このフックの中だけ)` };
  }
  try {
    appendEnvLine(envFile, line);
    return { ready: true, summary: `${switched} (CLAUDE_ENV_FILE に書いた。以後の Bash コマンドに効く)` };
  } catch (err) {
    log(`${PREFIX} CLAUDE_ENV_FILE に書けなかった (${err?.message ?? err})。${remedy}`);
    return { ready: true, summary: `${switched} (このフックの中だけ)` };
  }
}

/**
 * SessionStart フックの本体。戻り値は終了コード (常に 0)。
 * クラウドでは最後に、ロケール・Node・依存・chromium の状態を 1 行にまとめて出す。
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   root?: string,
 *   run?: typeof spawnQuietly,
 *   log?: (msg: string) => void,
 *   nodeVersion?: string,
 *   nodeCandidates?: () => { bin: string, version: string }[],  新しい順
 * }} [options]
 * @returns {number}
 */
export function sessionStart({
  env = process.env,
  root = ROOT,
  run = spawnQuietly,
  log = console.log,
  nodeVersion = process.versions.node,
  nodeCandidates = () => findNodeCandidates(nodeBinDirs({ nvm: unset(env.NVM_DIR) ? undefined : env.NVM_DIR })),
} = {}) {
  if (env.CLAUDE_CODE_REMOTE !== 'true') return 0;

  // 子プロセス (npm ci・playwright) にも同じロケールと PATH を渡す。呼び出し元の env は書き換えない
  const childEnv = { ...env };
  const summary = [ensureLocale(env, childEnv, log)];
  const context = { run, root, env: childEnv, log };

  const node = ensureNode({ env, childEnv, root, nodeVersion, nodeCandidates, log });
  if (node.summary) summary.push(node.summary);
  if (!node.ready) {
    summary.push('依存と chromium は未確認');
    log(`${PREFIX} クラウドのセッションの準備: ${summary.join(' / ')}`);
    return 0;
  }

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
