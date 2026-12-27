/** 構造の変化と実行の時系列を、人が読む文にする (試作の確認用) */

import type { ConstructKind, ConstructPart } from './cParser.js';
import type {
  EventRange,
  PartChange,
  PartText,
  ProgramRun,
  StructureChange,
  StructureHistory,
  StructureResult,
} from './history.js';

const KIND: Readonly<Record<ConstructKind, string>> = {
  function: '関数',
  if: 'if',
  else: 'else',
  for: 'for',
  while: 'while',
  do: 'do-while',
  switch: 'switch',
  case: 'case',
  return: 'return 文',
  jump: '移動の文',
  label: 'ラベル',
  declaration: '宣言',
  expression: '式の文',
  type: '型',
  directive: '前処理の行',
};

const PART: Readonly<Record<ConstructPart['name'], string>> = {
  signature: '宣言部',
  initializer: '初期化',
  condition: '条件',
  update: '更新',
  value: '値',
  text: '',
};

/** 記録の中の文字列は未信頼なので、端末を操作できる文字 (エスケープなど) を見える形にする */
function printable(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);
}

const eventsText = ({ from, to }: EventRange): string => (from === to ? `#${from}` : `#${from}–${to}`);

const labelOf = (part: { name: ConstructPart['name'] }): string => (PART[part.name] ? `${PART[part.name]} ` : '');

const contentOf = (parts: PartText[]): string => parts.map((part) => labelOf(part) + part.text).join(' / ');

const differenceOf = (parts: PartChange[]): string =>
  parts.map((part) => `${labelOf(part)}${part.before ?? '(なし)'} → ${part.after ?? '(なし)'}`).join(' / ');

function changeText(change: StructureChange, precedingRun: ProgramRun | undefined): string {
  switch (change.type) {
    case 'added': {
      // 書き始めと書き終わりの間に実行があれば、その実行の時点では未完成だった
      const spansRun = precedingRun !== undefined && change.events.from < precedingRun.startEventIndex;
      return `${change.provided ? '雛形' : spansRun ? '書き終えた' : '書いた'}: ${contentOf(change.parts)}`;
    }
    case 'modified':
      return `変えた: ${differenceOf(change.parts)}`;
    case 'repaired':
      // 括弧や `;` の欠けのように、追っている部分の外を直したときは前後が無い
      return change.parts.length > 0 ? `構文の誤りを直した: ${differenceOf(change.parts)}` : '構文の誤りを直した';
    case 'removed':
      return `${change.textRemains ? '文字を残して外した' : '消した'}: ${contentOf(change.parts)}`;
    case 'moved':
      return `#${change.removedAt} で消したものを移した: ${contentOf(change.parts)}`;
    case 'restored':
      return `#${change.removedAt} で消したものを戻した: ${contentOf(change.parts)}`;
  }
}

function runText(run: ProgramRun, index: number): string {
  const result = run.outcome === null ? '結果の記録なし' : run.outcome;
  const exitCode = run.exitCode === null ? '' : `、終了コード ${run.exitCode}`;
  const repaired = run.repairedBy ? `、${eventsText(run.repairedBy)} で解消` : '';
  const syntax = run.syntaxComplete === false ? `、構文の誤りあり${repaired}` : '';
  return `${index + 1} 回目の実行 #${run.startEventIndex} (${result}${exitCode}${syntax})`;
}

function missingStructureText(structure: Exclude<StructureResult, { status: 'analyzed' }>): string {
  switch (structure.status) {
    case 'unsupported-language':
      return `対応していない言語 (${structure.language})`;
    case 'language-not-recorded':
      return '言語の記録なし';
    case 'replay-incomplete':
      return `記録の一部を再生できない (#${structure.fromEventIndex} から)`;
    case 'analysis-failed':
      return `解析に失敗 (${structure.message})`;
  }
}

export function formatStructureHistory({ verification, runs, structure }: StructureHistory): string {
  const lines = [`検証の結論: ${verification}`];
  const recordedRuns = runs.status === 'recorded' ? runs.runs : [];
  if (runs.status === 'not-recorded') lines.push('実行の記録なし');

  if (structure.status !== 'analyzed') {
    lines.push(`構造: ${missingStructureText(structure)}`, ...recordedRuns.map(runText));
    return lines.map(printable).join('\n');
  }

  if (structure.finalSyntax === 'incomplete') lines.push('最後の本文に構文の誤りあり (読めた構造だけを示す)');
  for (let run = -1; run < recordedRuns.length; run++) {
    if (run >= 0) lines.push(runText(recordedRuns[run]!, run));
    for (const change of structure.changes) {
      if ((change.afterRun ?? -1) !== run) continue;
      const place = [...change.path, KIND[change.kind]].join(' > ');
      lines.push(`  ${eventsText(change.events)} ${place} — ${changeText(change, recordedRuns[run])}`);
    }
  }
  return lines.map(printable).join('\n');
}
