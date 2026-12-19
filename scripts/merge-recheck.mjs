#!/usr/bin/env node
// merge-recheck ワークフローの前後の段 (#1155 / ADR-1155)。shinyaoguri/p5stage の ADR 0094 から移植した。
//
// main が進むたびに、開いている PR を新しい main と合わせて検査し直し
// (`scripts/recheck-merged.sh`)、組み合わせで壊している PR の auto-merge を外してコメントする。
//
//   targets <owner/repo>
//     検査する PR を選び、matrix に渡す JSON ({ include: [{ pr, sha }] }) を標準出力へ出す。
//   act <owner/repo> <run_id> <main_sha> [--dry-run]
//     同じ実行の recheck ジョブの結論を jobs API から読み、PR のせいで落ちたものに処置する。
//
// act は PR のコードを動かしたジョブの出力 (artifact など) を読まない。読むのは GitHub が
// 記録したジョブとステップの結論と名前だけで、名前はワークフローの定義 (main の版) が決める。
// PR のコードが書き込みのトークンに触れる経路と、処置の対象を偽る経路を両方なくすため。
//
// 処置した PR があっても終了コードは 0 (処置が役目で、main のワークフローを赤くする理由ではない)。
// API の失敗は非 0 で落とす。

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** コメントのマーカー。head SHA ごとに 1 度だけ書く (main が進むたびに同じ指摘を重ねない)。 */
export const MARKER_PREFIX = '<!-- merge-recheck:';

/** recheck ジョブで recheck-merged.sh を回すステップの名前。ワークフローと揃える。 */
export const RECHECK_STEP = '新しい main と合わせて検査する';

/** recheck ジョブの名前の形。matrix の pr と sha から決まる (ワークフローの `name:`)。 */
const JOB_NAME = /^recheck \(#(\d+) @ ([0-9a-f]{40})\)$/;

/**
 * @typedef {{
 *   number: number,
 *   headRefOid: string,
 *   baseRefName: string,
 *   isDraft: boolean,
 *   isCrossRepository: boolean,
 * }} Pr  `gh pr list --json` の 1 件
 * @typedef {{
 *   name: string,
 *   conclusion: string | null,
 *   html_url: string,
 *   steps?: { name: string, conclusion: string | null }[],
 * }} Job  jobs API の 1 件 (必要な欄だけ)
 * @typedef {"blame" | "pass" | "cancelled" | "error"} Verdict
 *   blame: PR と合わせると落ち、main だけなら通る / pass: 通った・衝突で対象外 /
 *   cancelled: 新しい main が来て取り消された / error: 検査の手前で落ちた (判定できない)
 * @typedef {{ pr: number, sha: string, verdict: Verdict, url: string }} Judgement
 */

/**
 * 検査する PR を選ぶ。main 向けで、draft でなく、同じリポジトリから出たものだけ。
 * draft は auto-merge が掛からない。fork の PR のコードはこのワークフローでは動かさない。
 * @param {Pr[]} prs
 * @returns {{ pr: number, sha: string }[]}
 */
export function selectTargets(prs) {
  return prs
    .filter((p) => p.baseRefName === 'main' && !p.isDraft && !p.isCrossRepository)
    .map((p) => ({ pr: p.number, sha: p.headRefOid }))
    .sort((a, b) => a.pr - b.pr);
}

/**
 * recheck ジョブの結論を PR ごとの判定にする。recheck でないジョブは無視する。
 * PR のせいにするのは、検査のステップそのものが落ちたときだけ。checkout や setup-node のように
 * 手前のステップが落ちたときは、PR と関係なく判定できないので error にする。
 * @param {Job[]} jobs
 * @returns {Judgement[]}
 */
export function judgeJobs(jobs) {
  /** @type {Judgement[]} */
  const out = [];
  for (const job of jobs) {
    const m = JOB_NAME.exec(job.name);
    if (!m) continue;
    const pr = Number(m[1]);
    const sha = m[2];
    /** @type {Verdict} */
    let verdict;
    if (job.conclusion === 'success' || job.conclusion === 'skipped') {
      verdict = 'pass';
    } else if (job.conclusion === 'cancelled') {
      verdict = 'cancelled';
    } else if (job.conclusion === 'failure') {
      const step = (job.steps ?? []).find((s) => s.name === RECHECK_STEP);
      verdict = step?.conclusion === 'failure' ? 'blame' : 'error';
    } else {
      verdict = 'error';
    }
    out.push({ pr, sha, verdict, url: job.html_url });
  }
  return out.sort((a, b) => a.pr - b.pr);
}

/**
 * PR に書くコメントの本文。`autoMerge` は掛かっていなかった (none)・外した (disabled)・
 * 外そうとして失敗した (failed) のどれか。
 * @param {{ headSha: string, mainSha: string, jobUrl: string, autoMerge: "none" | "disabled" | "failed" }} p
 */
export function formatComment({ headSha, mainSha, jobUrl, autoMerge }) {
  return [
    `${MARKER_PREFIX}${headSha} -->`,
    '## 新しい main と合わせると検査が落ちます',
    '',
    `この PR を今の main (\`${mainSha.slice(0, 7)}\`) と合わせると落ち、main だけなら通る検査があります。この PR の CI は分岐した時点の main で走っているので、後から main に入った変更との組み合わせは見ていません。このままマージすると main が赤くなり、以後の PR も止まります。`,
    ...(autoMerge === 'disabled' ? ['', '**auto-merge を外しました。**'] : []),
    ...(autoMerge === 'failed'
      ? ['', '**auto-merge を外せませんでした。このままでは CI が通り次第マージされるので、手で外してください。**']
      : []),
    '',
    `- 落ちた検査とログ: ${jobUrl} (ジョブの summary に検査の名前がある)`,
    '',
    '直し方: main を merge で取り込み、手元で落ちた検査を回して直して push します。CI が通ったら auto-merge を掛け直してください。',
    '',
    '(#1155 / [ADR-1155](https://github.com/shinyaoguri/typedcode/blob/main/docs/adr/1155-recheck-open-prs-when-main-advances.md))',
  ].join('\n');
}

/** gh を呼んで標準出力を返す。 */
function gh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** 1 行 1 件の JSON (`gh api --paginate --jq '.x[]'` の出力) を配列にする。 */
export function parseLines(out) {
  return out
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l));
}

function targets(repo) {
  /** @type {Pr[]} */
  const prs = JSON.parse(
    gh([
      'pr',
      'list',
      '--repo',
      repo,
      '--state',
      'open',
      '--limit',
      '200',
      '--json',
      'number,headRefOid,baseRefName,isDraft,isCrossRepository',
    ])
  );
  const include = selectTargets(prs);
  console.error(`開いている PR: ${prs.length} 本 / 検査する PR: ${include.length} 本`);
  process.stdout.write(JSON.stringify({ include }));
}

function act(repo, runId, mainSha, dryRun) {
  /** @type {Job[]} */
  const jobs = parseLines(
    gh([
      'api',
      '--paginate',
      `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`,
      '--jq',
      '.jobs[] | {name, conclusion, html_url, steps: [.steps[]? | {name, conclusion}]}',
    ])
  );
  let acted = 0;
  let failed = 0;
  for (const j of judgeJobs(jobs)) {
    if (j.verdict !== 'blame') {
      console.log(`${j.verdict}: #${j.pr}`);
      continue;
    }
    console.log(`blame: #${j.pr} (${j.url})`);
    /** @type {{ state: string, headRefOid: string, autoMergeRequest: unknown }} */
    const now = JSON.parse(
      gh(['pr', 'view', String(j.pr), '--repo', repo, '--json', 'state,headRefOid,autoMergeRequest'])
    );
    if (now.state !== 'OPEN' || now.headRefOid !== j.sha) {
      // 閉じた・新しく push された。新しい head は自分の CI が今の main と合わせて走る
      console.log(`  #${j.pr} は検査の後に閉じたか head が進んだので何もしない`);
      continue;
    }
    acted++;
    if (dryRun) continue;

    // 1 本の処置が落ちても、残りの PR は処置する。落ちたことはジョブの失敗で残す
    try {
      handleBlamed(repo, j, mainSha, now.autoMergeRequest != null);
    } catch (e) {
      failed++;
      console.log(`::error::#${j.pr} の処置に失敗した: ${errorText(e)}`);
    }
  }
  console.log(`組み合わせで落ちた PR: ${acted} 本${dryRun ? ' (dry-run)' : ''}`);
  if (failed > 0) process.exitCode = 1;
}

/**
 * 組み合わせで落ちた PR 1 本を処置する。auto-merge を外せなくてもコメントは付ける
 * (p5stage では、外す段階で落ちてコメントも付かず、そのままマージされたことがある)。外せなかったら最後に投げる。
 * @param {string} repo
 * @param {{ pr: number, sha: string, url: string }} j
 * @param {string} mainSha
 * @param {boolean} autoMergeOn
 * @param {(args: string[]) => string} [run] gh を呼ぶ関数 (テストで差し替える)
 */
export function handleBlamed(repo, j, mainSha, autoMergeOn, run = gh) {
  /** @type {"none" | "disabled" | "failed"} */
  let autoMerge = 'none';
  let disableError = null;
  if (autoMergeOn) {
    try {
      run(['pr', 'merge', String(j.pr), '--repo', repo, '--disable-auto']);
      autoMerge = 'disabled';
      console.log(`  #${j.pr} の auto-merge を外した`);
    } catch (e) {
      autoMerge = 'failed';
      disableError = e;
    }
  }
  const marker = `${MARKER_PREFIX}${j.sha} -->`;
  const bodies = run(['api', '--paginate', `repos/${repo}/issues/${j.pr}/comments`, '--jq', '.[].body']);
  if (bodies.includes(marker)) {
    console.log(`  #${j.pr} には同じ head への指摘が既にある`);
  } else {
    run([
      'pr',
      'comment',
      String(j.pr),
      '--repo',
      repo,
      '--body',
      formatComment({ headSha: j.sha, mainSha, jobUrl: j.url, autoMerge }),
    ]);
    console.log(`  #${j.pr} にコメントした`);
  }
  if (disableError) {
    throw new Error(`auto-merge を外せなかった: ${errorText(disableError)}`);
  }
}

/** execFileSync の失敗から、gh が標準エラーに出した理由を取り出す。 */
function errorText(e) {
  const stderr = /** @type {{ stderr?: unknown }} */ (e)?.stderr;
  if (typeof stderr === 'string' && stderr.trim() !== '') return stderr.trim();
  return e instanceof Error ? e.message : String(e);
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const [cmd, repo, runId, mainSha] = args.filter((a) => !a.startsWith('--'));
  if (cmd === 'targets' && repo) {
    targets(repo);
  } else if (cmd === 'act' && repo && runId && mainSha) {
    act(repo, runId, mainSha, dryRun);
  } else {
    console.error(
      [
        '使い方:',
        '  node scripts/merge-recheck.mjs targets <owner/repo>',
        '  node scripts/merge-recheck.mjs act <owner/repo> <run_id> <main_sha> [--dry-run]',
      ].join('\n')
    );
    process.exit(2);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
