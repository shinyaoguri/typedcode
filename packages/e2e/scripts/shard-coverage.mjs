/**
 * CI の E2E の分割 (deploy.yml の job `e2e-shard`) が、分割なしの通常 E2E と同じテストを各 1 回ずつ流すことを
 * 確かめるための純関数 (#1037)。
 *
 * 分割数と Playwright に渡す引数は deploy.yml の 1 か所でだけ決まる。shard-coverage.test.mjs がここで
 * deploy.yml を読み、同じ引数で `playwright test --list` を分割なしと各 shard について回して、
 * 全 shard の和が分割なしと多重集合として一致する (欠落も重複も無い) ことを照合する。
 * YAML パーサは使わず、行とインデントで job を切り出す (依存を足さないため。読めなければ理由を添えて落とす)。
 */

/** run 行のうち、E2E を流すコマンドの接頭辞。この後ろが Playwright に渡る引数。 */
export const E2E_RUN_PREFIX = 'npm run test -w @typedcode/e2e -- ';
/** 各 shard が自分の番号と分母を受け取る引数。分母は matrix から GitHub Actions が数える。 */
export const SHARD_ARG = '--shard=${{ matrix.shard }}/${{ strategy.job-total }}';
/** 通常の実行から外れているはずのタグ (playwright.config.ts の excludedTags)。 */
export const EXCLUDED_TAGS = Object.freeze(['@nightly', '@shots', '@bench']);

/**
 * deploy.yml から job `e2e-shard` の本文 (job 名の次の行から、同じかより浅いインデントの行の手前まで) を返す。
 * @param {string} yml
 * @returns {string[]}
 */
function e2eShardJobLines(yml) {
  const lines = yml.split('\n');
  const start = lines.findIndex((line) => /^ {2}e2e-shard:\s*$/.test(line));
  if (start === -1) throw new Error('deploy.yml: job e2e-shard not found');
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && !line.trimStart().startsWith('#') && !/^ {3}/.test(line)) break;
    body.push(line);
  }
  return body;
}

/**
 * deploy.yml の job `e2e-shard` から、分割数と、--shard 以外に Playwright へ渡している引数を読む。
 * 併せて、本番ビルドのスモーク (`npm run test:build`) が shard 1 でだけ走ることを確かめる。
 * @param {string} yml deploy.yml の本文
 * @returns {{ total: number, extraArgs: string[] }}
 */
export function parseE2eShardJob(yml) {
  const body = e2eShardJobLines(yml);

  const shardLines = body.filter((line) => /^\s+shard:\s*\[/.test(line));
  if (shardLines.length !== 1) {
    throw new Error(`deploy.yml: expected one \`shard: [...]\` in e2e-shard's matrix, found ${shardLines.length}`);
  }
  const listed = shardLines[0].match(/shard:\s*\[([^\]]*)\]/);
  if (!listed) throw new Error(`deploy.yml: cannot read the shard list: ${shardLines[0].trim()}`);
  const shards = listed[1].split(',').map((value) => Number(value.trim()));
  const total = shards.length;
  const expected = Array.from({ length: total }, (_, i) => i + 1);
  if (total === 0 || shards.some((value, i) => value !== expected[i])) {
    throw new Error(`deploy.yml: the shard list must be 1..N in order, got [${listed[1].trim()}]`);
  }

  const runLines = body
    .map((line) => line.match(/^\s+run:\s*(.*)$/)?.[1].trim())
    .filter((run) => run?.startsWith(E2E_RUN_PREFIX));
  if (runLines.length !== 1) {
    throw new Error(`deploy.yml: expected one \`run: ${E2E_RUN_PREFIX}...\` in e2e-shard, found ${runLines.length}`);
  }
  const args = runLines[0].slice(E2E_RUN_PREFIX.length).trim();
  if (!args.includes(SHARD_ARG)) {
    throw new Error(`deploy.yml: the E2E run line does not pass ${SHARD_ARG}: ${runLines[0]}`);
  }
  const extraArgs = args.replace(SHARD_ARG, ' ').split(/\s+/).filter(Boolean);

  // test:build の step を、`- name:` から次の `- ` までのまとまりとして読む
  const buildRun = body.findIndex((line) => /^\s+run:\s*npm run test:build\b/.test(line));
  if (buildRun === -1)
    throw new Error('deploy.yml: the production-build smoke (npm run test:build) not found in e2e-shard');
  let stepStart = buildRun;
  while (stepStart > 0 && !/^\s+- /.test(body[stepStart])) stepStart--;
  let stepEnd = buildRun + 1;
  while (stepEnd < body.length && !/^\s+- /.test(body[stepEnd])) stepEnd++;
  const step = body.slice(stepStart, stepEnd);
  if (!step.some((line) => /^\s+if:\s*matrix\.shard == 1\s*$/.test(line))) {
    throw new Error('deploy.yml: the production-build smoke must run only on shard 1 (`if: matrix.shard == 1`)');
  }

  return { total, extraArgs };
}

/**
 * `playwright test --list --reporter=json` の出力から、テストの識別子 (project 名 + ファイル + タイトル階層) を集める。
 * 同じテストが 2 回現れれば 2 回数える (重複を検出するため)。
 * @param {{ suites?: object[] }} report
 * @returns {{ id: string, tags: string[] }[]}
 */
export function listedTests(report) {
  const out = [];
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        out.push({
          id: [t.projectName, spec.file, ...titles, spec.title].join(' › '),
          tags: spec.tags ?? [],
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
  };
  // 最上位の suite はファイル (タイトルがファイル名) なので、タイトル階層には入れない
  for (const file of report.suites ?? []) walk(file, []);
  return out;
}

/**
 * 2 つの多重集合を比べ、actual に足りないもの (missing) と多すぎるもの (extra) を回数付きで返す。
 * 両方空なら一致。
 * @param {string[]} expected
 * @param {string[]} actual
 * @returns {{ missing: { id: string, count: number }[], extra: { id: string, count: number }[] }}
 */
export function multisetDiff(expected, actual) {
  const counts = new Map();
  for (const id of expected) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const id of actual) counts.set(id, (counts.get(id) ?? 0) - 1);
  const missing = [];
  const extra = [];
  for (const [id, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
    if (count > 0) missing.push({ id, count });
    if (count < 0) extra.push({ id, count: -count });
  }
  return { missing, extra };
}
