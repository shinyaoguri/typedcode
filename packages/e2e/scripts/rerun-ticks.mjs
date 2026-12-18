/**
 * 停止してすぐ再実行したときの出力の判定 (#1004)。`code-execution.spec.ts` の「停止してすぐ再実行しても古い run の
 * 出力が混ざらず…」が使う。副作用の無い関数だけを置き、テストは rerun-ticks.test.mjs (node --test) が持つ。
 *
 * 実行するコードは run ごとに乱数の ID を 1 つ決め、`tick <ID>` を 50 ms ごとに出し続ける。初回の ID を記録してから
 * 停止 → 再実行し、再実行の後のターミナルを繰り返し読む。以前は再実行の 600 ms 後に 1 回だけ読んで ID の種類数を
 * 数えていたので、最初の tick が遅れると 0 件で落ち、古い ID だけが残っても 1 件で通り得た (#1004)。ここでは
 * 観測の列から次を決める:
 *
 * - 合格: 初回と違う ID が 1 種類だけ出て、それを最初に見てから `settleMs` の間、古い ID も別の ID も混ざらない
 * - 落とす: 新しい ID より前に古い ID を見た (old-only)・同じ観測に新旧が並んだ (mixed)・新しい ID だけを見た後で
 *   古い ID が混ざった (old-after-new)・初回と違う ID が 2 種類以上出た (several-new)・合格の前に実行が running で
 *   なくなった (not-running)・新しい ID を見ないまま `capMs` が過ぎた (no-output)
 * - まだ待つ: どれにも当たらない (wait)
 *
 * 古い ID は見た時点で落とし、新しい ID は見てからも `settleMs` だけ見続ける (一瞬だけ新しい ID が見えた後に古い
 * 出力が混ざる形も落とすため)。待ちの上限 (`capMs`) は新しい ID を見るまでにだけ効く (見た後は `settleMs` で終わる)。
 * 失敗の報告に添える ID と実行状態の推移の整形 (`formatRerunSamples`) も持つ。
 */

/**
 * @typedef {{ atMs: number, ids: readonly string[], state: string | null, run: number }} RerunSample
 *   `atMs` は再実行が始まった (data-exec-run が進んだ) 時点からの経過、`ids` はその時のターミナルに見える tick の
 *   ID (出た順、重複なし)、`state` / `run` は実行の状態契約 (`data-exec-state` / `data-exec-run`)。
 * @typedef {'wait' | 'pass' | 'no-output' | 'old-only' | 'mixed' | 'old-after-new' | 'several-new' | 'not-running'} RerunVerdictKind
 * @typedef {{ kind: RerunVerdictKind, newId: string | null, firstNewAtMs: number | null }} RerunVerdict
 *   `newId` / `firstNewAtMs` は最初に見た新しい ID と、それを見た観測の経過 (見ていなければ null)。
 */

/** tick の行 (`tick <ID>`)。ID は英小文字と数字の 6 文字 */
const TICK_LINE = /tick ([a-z0-9]{6})\b/g;

/**
 * ターミナルの文字列から tick の ID を出た順に重複なしで取り出す。
 * @param {string} text
 * @returns {string[]}
 */
export function parseTickIds(text) {
  return [...new Set([...text.matchAll(TICK_LINE)].map((m) => m[1]))];
}

/**
 * 観測の列 (古い順) から合否を決める。
 * @param {readonly RerunSample[]} samples
 * @param {{ firstId: string, settleMs: number, capMs: number }} options
 * @returns {RerunVerdict}
 */
export function judgeRerunTicks(samples, { firstId, settleMs, capMs }) {
  /** @type {string | null} */
  let newId = null;
  /** @type {number | null} */
  let firstNewAtMs = null;
  /** @param {RerunVerdictKind} kind */
  const verdict = (kind) => ({ kind, newId, firstNewAtMs });

  for (const sample of samples) {
    const others = sample.ids.filter((id) => id !== firstId);
    const hasOld = others.length !== sample.ids.length;
    if (hasOld) {
      if (newId !== null) return verdict('old-after-new');
      if (others.length > 0) {
        newId = others[0];
        firstNewAtMs = sample.atMs;
        return verdict('mixed');
      }
      return verdict('old-only');
    }
    for (const id of others) {
      if (newId === null) {
        newId = id;
        firstNewAtMs = sample.atMs;
      } else if (id !== newId) {
        return verdict('several-new');
      }
    }
    if (firstNewAtMs !== null && sample.atMs - firstNewAtMs >= settleMs) return verdict('pass');
    if (sample.state !== 'running') return verdict('not-running');
  }

  const last = samples.at(-1);
  if (last && firstNewAtMs === null && last.atMs >= capMs) return verdict('no-output');
  return verdict('wait');
}

/**
 * 失敗の報告に添える観測の推移。ID と状態が変わった観測だけを並べ、最後の観測は必ず含める。
 * 長いときは先頭と末尾の `keep` 件ずつを残し、間を省いた件数を書く。
 * @param {readonly RerunSample[]} samples
 * @param {number} [keep]
 * @returns {string}
 */
export function formatRerunSamples(samples, keep = 10) {
  /** @param {RerunSample} s */
  const key = (s) => `${s.ids.join(',')}|${s.state}|${s.run}`;
  /** @type {RerunSample[]} */
  const changes = [];
  for (const s of samples) {
    const prev = changes.at(-1);
    if (!prev || key(prev) !== key(s)) changes.push(s);
  }
  const last = samples.at(-1);
  if (last && changes.at(-1) !== last) changes.push(last);
  /** @param {RerunSample} s */
  const fmt = (s) => `${s.atMs}ms run=${s.run} state=${s.state ?? '-'} ids=[${s.ids.join(',')}]`;
  if (changes.length <= keep * 2) return changes.map(fmt).join(' → ');
  const omitted = changes.length - keep * 2;
  return [...changes.slice(0, keep).map(fmt), `(${omitted} more)`, ...changes.slice(-keep).map(fmt)].join(' → ');
}
