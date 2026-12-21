#!/usr/bin/env node
/**
 * 並行作業の重なりの一覧 (#1120) — open な PR が触っているファイルと、`status: in progress` の付いた
 * open な Issue を出す。着手する Issue を選ぶ前に打ち、触るファイルが in-flight の PR と重なる Issue を
 * 後回しにする (docs/issue-workflow.md の「進め方」)。
 *
 * 背景: 2026-12-17 の並行 PR で、同じファイルを複数の PR が触り、後から入る PR が衝突を手で解いた (#1117)。
 * 「in-flight の PR が触っているファイルを避けて選ぶ」手順はメンテナの個人プラグインにしか無く、
 * クラウドのセッション・Codex・別の人の Claude Code では働かなかった。どのエージェントでも打てるよう
 * リポジトリに置く。**見えるようにするだけで、重なっても止めない** (止めるのは #1120 のスコープ外)。
 *
 * **読むだけで、何も書き換えない**。`gh` には固定の引数しか渡さない (`--paths` の値は照合にだけ使う)。
 * 呼ぶのは REST の GET (`gh api repos/{owner}/{repo}/…`) だけで、次の 4 つ:
 *   - `pulls?state=open` — open な PR
 *   - `pulls/<N>` — その PR の変更ファイルの数 (`changed_files`。一覧の応答には無い)
 *   - `pulls/<N>/files` — その PR の変更ファイル
 *   - `issues?state=open&labels=status: in progress` — 着手中の Issue
 *
 * 罠:
 *   - **`gh pr` / `gh issue` / `gh api graphql` を使わない**。どれも GraphQL で、クラウドの Claude Code の
 *     セッションでは 403 で断られる (#1134)
 *   - ページは `page=N` で回す。`gh api --paginate` は 1 ページ目で黙って止まることがある (#1134)
 *   - REST の変更ファイルは 1 PR あたり 3,000 件で切れる。`changed_files` に足りない PR は「全部は
 *     読めていない」と出し、`--paths` で当たらなくても「重なりなし」とは言わない
 *   - REST の Issue の一覧には PR が混ざる (`pull_request` を持つものを除く)
 *   - PR・Issue の件数が上限 (LIST_LIMIT) に届いたら、取りこぼしとして失敗にする (黙って欠けた一覧を出さない)
 *   - 変更ファイルは変更後のパスだけ (リネームの移動元 `previous_filename` は見ない)
 *   - `--paths` の照合は**パスの区切りで**前方一致する。`packages/verify` は `packages/verify/…` に当たり、
 *     `packages/verify-cli/…` には当たらない (文字の前方一致だと名前の重なるパッケージを誤って拾う)
 *
 * 使い方:
 *   node scripts/inflight.mjs                                  # open な PR ごとの変更ファイルと、着手中の Issue
 *   node scripts/inflight.mjs --paths packages/verify/src/charts packages/editor/src/main.ts
 *                                                              # そのパスに触っている open な PR (無ければ「重なりなし」)
 *
 * パスはリポジトリの根からの相対パスで渡す (先頭の `./` と末尾の `/` は落とす)。リポジトリは `gh` が決める
 * (作業ツリーの remote。`GH_REPO` で上書きできる)。
 * exit 0 = 一覧できた (重なりの有無によらない) / 1 = 読めなかった (`gh` が無い・認証されていない・失敗した・
 * 取りこぼした) / 2 = 引数の誤り。
 */

import { execFileSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAIM_LABEL } from './claim-stall.mjs';

/** 1 回で引く PR・Issue の上限。届いたら取りこぼしとして失敗にする。 */
export const LIST_LIMIT = 500;
/** 1 PR あたりの変更ファイルの上限。REST はこれより先を返さない。 */
const FILE_LIMIT = 3000;
/** 1 ページの件数 (REST の上限)。 */
const PER_PAGE = 100;
/** `gh` の出力の上限 (execFileSync の既定 1 MiB では、PR が多いと JSON が切れる)。 */
const MAX_BUFFER = 64 * 1024 * 1024;

export const USAGE = `使い方:
  node scripts/inflight.mjs                     open な PR ごとの変更ファイルと、着手中 (${CLAIM_LABEL}) の Issue を出す
  node scripts/inflight.mjs --paths <パス>...   そのパスに触っている open な PR を出す (無ければ「重なりなし」)

パスはリポジトリの根からの相対パス。パスの区切りで前方一致する (packages/verify は packages/verify-cli に当たらない)。`;

/** 引数の誤り (exit 2)。 */
export class UsageError extends Error {}

/**
 * @typedef {{
 *   number: number,
 *   title: string,
 *   branch: string,
 *   draft: boolean,
 *   files: string[],
 *   changedFiles: number,
 *   complete: boolean,
 * }} InflightPr
 *   changedFiles = GitHub が数えた変更ファイルの数、complete = files がその全部を持っている
 * @typedef {{ number: number, title: string }} ClaimedIssue
 */

/**
 * `--paths` に渡されたパスを照合の形にする。先頭の `./` と末尾の `/` を落とす。
 * 空・絶対パスは UsageError。
 */
export function normalizePath(raw) {
  let path = String(raw).trim();
  if (isAbsolute(path)) throw new UsageError(`パスはリポジトリの根からの相対パスで渡す: ${raw}`);
  while (path.startsWith('./')) path = path.slice(2);
  path = path.replace(/\/+$/, '');
  if (path === '' || path === '.') throw new UsageError(`空のパスは渡せない: '${raw}'`);
  return path;
}

/** `file` が `path` そのものか、その下にあるか (パスの区切りで前方一致)。 */
export function touches(file, path) {
  return file === path || file.startsWith(`${path}/`);
}

/**
 * 引数を読む。`--paths` の後ろはすべてパス。
 *
 * @param {string[]} argv
 * @returns {{ help: boolean, paths: string[] | null }} paths = null は一覧
 */
export function parseArgs(argv) {
  if (argv.includes('-h') || argv.includes('--help')) return { help: true, paths: null };
  if (argv.length === 0) return { help: false, paths: null };
  const [first, ...rest] = argv;
  if (first !== '--paths') throw new UsageError(`知らない引数: ${first}`);
  if (rest.length === 0) throw new UsageError('--paths には 1 つ以上のパスを渡す');
  const option = rest.find((arg) => arg.startsWith('-'));
  if (option !== undefined) throw new UsageError(`--paths の後ろにはパスだけを渡す: ${option}`);
  return { help: false, paths: [...new Set(rest.map(normalizePath))] };
}

/**
 * REST の一覧を `page=N` で回して引く。`limit` 件に届いたらそこで止める。
 *
 * @param {(args: string[]) => string} gh
 * @param {string} path `repos/{owner}/{repo}/` の後ろ (クエリは含めない)
 * @param {Record<string, string>} query
 * @param {number} limit
 * @returns {any[]}
 */
function fetchList(gh, path, query, limit) {
  const items = [];
  for (let page = 1; items.length < limit; page += 1) {
    const params = new URLSearchParams({ ...query, per_page: String(PER_PAGE), page: String(page) });
    const batch = JSON.parse(gh(['api', `repos/{owner}/{repo}/${path}?${params}`]));
    items.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  return items;
}

/**
 * open な PR と着手中の Issue を `gh` で引く。
 *
 * @param {(args: string[]) => string} gh `gh` を引数で呼んで stdout を返す (失敗は例外)
 * @returns {{ prs: InflightPr[], issues: ClaimedIssue[] }}
 */
export function collect(gh) {
  const rawPrs = fetchList(gh, 'pulls', { state: 'open' }, LIST_LIMIT);
  if (rawPrs.length >= LIST_LIMIT) throw new Error(`open な PR が上限 ${LIST_LIMIT} 件に届いた (取りこぼしうる)`);
  const rawIssues = fetchList(gh, 'issues', { state: 'open', labels: CLAIM_LABEL }, LIST_LIMIT);
  if (rawIssues.length >= LIST_LIMIT) {
    throw new Error(`${CLAIM_LABEL} の Issue が上限 ${LIST_LIMIT} 件に届いた (取りこぼしうる)`);
  }

  const prs = rawPrs
    .map((pr) => {
      const changedFiles = JSON.parse(gh(['api', `repos/{owner}/{repo}/pulls/${pr.number}`])).changed_files;
      const files = fetchList(gh, `pulls/${pr.number}/files`, {}, FILE_LIMIT).map((file) => file.filename);
      return {
        number: pr.number,
        title: pr.title ?? '',
        branch: pr.head?.ref ?? '',
        draft: Boolean(pr.draft),
        files,
        changedFiles,
        complete: files.length >= changedFiles,
      };
    })
    .sort((a, b) => a.number - b.number);
  const issues = rawIssues
    .filter((issue) => !issue.pull_request)
    .map((issue) => ({ number: issue.number, title: issue.title ?? '' }))
    .sort((a, b) => a.number - b.number);
  return { prs, issues };
}

/** PR の見出しの 1 行。 */
function prHeading(pr) {
  const draft = pr.draft ? ' [draft]' : '';
  const partial = pr.complete ? '' : ` (変更 ${pr.changedFiles} 件のうち ${pr.files.length} 件だけ読めた)`;
  return `#${pr.number} ${pr.branch}${draft} ${pr.title}${partial}`;
}

/** 全部は読めなかった PR の注意書き。無ければ空配列。 */
function partialNotice(prs) {
  const partial = prs.filter((pr) => !pr.complete);
  if (partial.length === 0) return [];
  return [
    '',
    `変更ファイルを全部は読めなかった PR: ${partial.map((pr) => `#${pr.number}`).join(', ')} (重なるかもしれない。PR の Files changed で確かめる)`,
  ];
}

/**
 * 引数なしの一覧。
 *
 * @param {{ prs: InflightPr[], issues: ClaimedIssue[] }} data
 */
export function formatAll({ prs, issues }) {
  const lines = [`open な PR: ${prs.length === 0 ? 'なし' : `${prs.length} 件`}`];
  for (const pr of prs) {
    lines.push(prHeading(pr), ...pr.files.map((file) => `    ${file}`));
  }
  lines.push(...partialNotice(prs));
  lines.push('', `着手中の Issue (${CLAIM_LABEL}): ${issues.length === 0 ? 'なし' : `${issues.length} 件`}`);
  for (const issue of issues) lines.push(`#${issue.number} ${issue.title}`);
  return lines.join('\n');
}

/**
 * `--paths` の結果。そのパスに触っている PR と、触っているファイルだけを出す。
 *
 * @param {InflightPr[]} prs
 * @param {string[]} paths normalizePath 済み
 */
export function formatOverlap(prs, paths) {
  const lines = [`指定したパス: ${paths.join(', ')}`];
  const hits = prs
    .map((pr) => ({ pr, files: pr.files.filter((file) => paths.some((path) => touches(file, path))) }))
    .filter((hit) => hit.files.length > 0);
  const unknown = prs.filter((pr) => !pr.complete && !hits.some((hit) => hit.pr === pr));

  if (hits.length === 0 && unknown.length === 0) {
    lines.push(`重なりなし: 指定したパスに触っている open な PR は無い (open な PR ${prs.length} 件を見た)`);
    return lines.join('\n');
  }
  if (hits.length === 0) {
    lines.push('読めた範囲では重なりなし (ただし下の PR は変更ファイルを全部は読めていない)');
  } else {
    lines.push(`触っている open な PR: ${hits.length} 件`);
    for (const { pr, files } of hits) lines.push(prHeading(pr), ...files.map((file) => `    ${file}`));
  }
  lines.push(...partialNotice(unknown));
  return lines.join('\n');
}

/** `gh` の失敗を、利用者が次にすることの分かる 1 文にする。 */
export function describeGhError(error) {
  if (error?.code === 'ENOENT') {
    return '`gh` (GitHub CLI) が見つからない。https://cli.github.com/ から入れて `gh auth login` する';
  }
  const stderr = error?.stderr ? String(error.stderr).trim() : '';
  // gh は認証が要るのに無いとき exit 4 で終わる
  if (error?.status === 4 || /gh auth login|not logged in/i.test(stderr)) {
    return `\`gh\` が認証されていない。\`gh auth login\` (または環境変数 GH_TOKEN) で認証する${stderr ? `: ${stderr}` : ''}`;
  }
  if (stderr) return `\`gh\` が失敗した: ${stderr}`;
  return error instanceof Error ? error.message : String(error);
}

/** 作業ツリーの根 (このファイルの 1 つ上)。`gh` がリポジトリを決めるのに使う。 */
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** gh を実行して stdout を返す (CLI 専用)。 */
function runGh(args) {
  return execFileSync('gh', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`inflight: ${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }

  let data;
  try {
    data = collect(runGh);
  } catch (error) {
    console.error(`inflight: 読めなかった: ${describeGhError(error)}`);
    process.exitCode = 1;
    return;
  }
  console.log(args.paths ? formatOverlap(data.prs, args.paths) : formatAll(data));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
