/** 署名の間隔の集計を、Issue にそのまま貼れる Markdown の表にする (#1649)。`CadenceStats` の件数だけを読む */

import { CADENCES, type CadenceName } from './cadenceSimulation.js';
import { RATE_STEPS, SPEC_NAMES, type CadenceCounts, type CadenceStats } from './cadenceStats.js';

/** 記録がこれより少ないと、件数だけでも 1 人の値が読めうる */
const FEW_RECORDS = 5;

const NAMES = ['narrow', 'wide'] as const satisfies readonly CadenceName[];
const LABELS = Object.fromEntries(
  NAMES.map((name) => {
    const { maxEventsPerCheckpoint, maxIntervalMs } = CADENCES[name];
    return [name, `${maxEventsPerCheckpoint} 件 / ${maxIntervalMs / 1_000} 秒`];
  })
) as Record<CadenceName, string>;

export function formatCadenceReport(stats: CadenceStats): string {
  const { zips, records } = stats;
  const head = [
    '署名チェックポイント (cp) の間隔の集計',
    '',
    `- ZIP: 読めた ${int(zips.read)} / 読めない ${int(zips.unreadable)}`,
    `- 記録: 集計した ${int(records.counted)} / 集計できない ${int(records.unusable)} / 同じ記録の重複 ${int(records.duplicate)}`,
  ];
  if (records.counted === 0) return [...head, '', '集計できる記録がありません。'].join('\n');
  if (records.counted < FEW_RECORDS) {
    head.push(
      `- **注意**: 記録が ${FEW_RECORDS} 件より少ないので、件数だけでも 1 人の値が読めうる。公開の場所に貼らない`
    );
  }
  return [...head, '', ...rateTable(stats), '', ...cadenceTable(stats), '', ...recordedTable(stats)].join('\n');
}

function rateTable({ events, durationMs, rates, tooShort, records }: CadenceStats): string[] {
  const label = (step: number, i: number): string => {
    const next = RATE_STEPS[i + 1];
    return next === undefined ? `${int(step)} 以上` : `${int(step)} 以上 ${int(next)} 未満`;
  };
  const average = durationMs > 0 ? int(Math.round(events / (durationMs / 60_000))) : '—';
  return [
    `1 分あたりのイベント数 (全体の平均 ${average})`,
    '',
    '| 1 分あたりのイベント数 | 記録の数 |',
    '|---|---|',
    ...RATE_STEPS.map((step, i) => `| ${label(step, i)} | ${share(rates[i]!, records.counted)} |`),
    `| 1 分より短い記録 (計らない) | ${share(tooShort, records.counted)} |`,
  ];
}

function cadenceTable({ cadences, records, withOutages, outagesNotComparable, sparseOnlyIn }: CadenceStats): string[] {
  const comparable = records.counted - outagesNotComparable;
  const rows: Array<[string, (counts: CadenceCounts) => string]> = [
    ['cp の数 (左を 100% として)', (c) => share(c.checkpoints, cadences.narrow.checkpoints)],
    ['疎になる記録: すべて署名できたとき', (c) => share(c.sparseAllSigned, records.counted)],
    ['疎になる記録: 記録と同じ時間帯に署名が欠けたとき', (c) => share(c.sparseWithOutages, comparable)],
    ['cp が 1 つ欠けると疎になる位置', (c) => share(c.sparsePositions, c.checkpoints)],
  ];
  return [
    '間隔ごとの比較 (イベントの時刻から計算し直した値)',
    '',
    `| 項目 | ${NAMES.map((name) => LABELS[name]).join(' | ')} |`,
    '|---|---|---|',
    ...rows.map(([label, cell]) => `| ${label} | ${NAMES.map((name) => cell(cadences[name])).join(' | ')} |`),
    '',
    `- 署名の欠けた cp がある記録: ${share(withOutages, records.counted)}`,
    `- 署名が残らず、欠けたときの比較から除いた記録: ${share(outagesNotComparable, records.counted)}`,
    ...NAMES.map((name) => `- ${LABELS[name]} でだけ疎になる記録: ${share(sparseOnlyIn[name], comparable)}`),
  ];
}

function recordedTable({ recorded }: CadenceStats): string[] {
  return [
    '記録に実際に付いていた署名での判定',
    '',
    '| 記録の形式 | 記録の数 | 疎 | 署名が 1 つも無い |',
    '|---|---|---|---|',
    ...SPEC_NAMES.filter((spec) => recorded[spec].records > 0).map((spec) => {
      const { records, sparse, unsigned } = recorded[spec];
      return `| ${spec} | ${int(records)} | ${share(sparse, records)} | ${share(unsigned, records)} |`;
    }),
  ];
}

const int = (n: number): string => n.toLocaleString('en-US');
const share = (part: number, whole: number): string =>
  whole === 0 ? `${int(part)} (—)` : `${int(part)} (${((part / whole) * 100).toFixed(1)}%)`;
