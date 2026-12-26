/**
 * 提出物の一覧 (#1443) の 1 行に出す値を作る純関数。
 *
 * 記録と時刻は、1 件の画面と同じ結果 (`tabTrust.ts` の issue・`verdictHeadline.ts` の見出し・shared の三層保証) から選ぶだけで、
 * 判定を導出し直さない。検査していないもの (対応していない版・読めない・取り消した・待っている) は、別の種類にして、改変が見つから
 * なかったものに数えない。proof 1 件の値 (`ProofFacts`) は検証が終わったときに 1 度だけ作り、イベント列を持たない。
 */

import { typingDurationMs, type IntegrityLevel, type TemporalLevel } from '@typedcode/shared';
import { buildProcessLanes, overlayTextLanes, type TextLane } from '../charts/processLanes.js';
import type { ContentMismatchInfo, TrustIssue, VerificationStatus, VerifyTabState } from '../types.js';
import { readableContent, readableEvents } from './proofEvents.js';
import { deriveAssuranceForResult } from './proofVerification.js';
import { summarizeTabScreenshots } from './screenshotSummary.js';
import type { SubmissionGroup } from './submissionGroups.js';
import { calculateTabTrust } from './tabTrust.js';
import {
  integrityHeadline,
  integrityHeadlineText,
  temporalHeadlineText,
  type IntegrityFinding,
} from './verdictHeadline.js';

/**
 * 印の区分。色は 1 件の画面と同じ使い分け: `fail` = 検査に落ちた、`warn` = 証拠があるのに合わない・足りない、`unknown` = 確かめていない、
 * `plain` = 事実 (良し悪しではない)、`checking` = 検証の途中
 */
export type MarkTone = 'fail' | 'warn' | 'unknown' | 'checking' | 'plain' | 'ok';

/** 複数の proof から、行に出す 1 つを選ぶ順 (重いものが先) */
const TONE_ORDER: readonly MarkTone[] = ['fail', 'warn', 'unknown', 'checking', 'plain', 'ok'];

/** 「記録」の列の種類。`IntegrityFinding` のほかは、記録は通ったが提出物に合わない所があるものと、確かめていないもの */
export type RecordKind =
  | Exclude<IntegrityFinding, 'not-evaluated'>
  | 'source-mismatch'
  | 'source-missing'
  | 'source-unchecked'
  | 'screenshots-missing'
  | 'other-issue'
  | 'unsupported'
  | 'malformed'
  | 'unreadable'
  | 'check-failed'
  | 'cancelled'
  | 'pending'
  | 'verifying';

/** 「時刻」の列の種類。`unconfirmed` = 署名の検査に落ちた、`not-checked` = 記録を検査していない */
export type TimeKind = TemporalLevel | 'unconfirmed' | 'not-checked' | 'pending';

export interface RecordMark {
  kind: RecordKind;
  tone: MarkTone;
  /** 三層保証の整合性の生の値。結果が無ければ無い */
  integrity?: IntegrityLevel;
  /** `broken-chain` のとき、確かめられなくなる最初のイベントの番号 */
  brokenAt?: number;
}

export interface TimeMark {
  kind: TimeKind;
  tone: MarkTone;
  /** 三層保証の時刻の生の値。検査していなければ無い */
  temporal?: TemporalLevel;
}

/** 書いた過程の値。1 件の画面と同じ定義 (帯の図・時間・最後の本文の文字数) */
interface WritingFacts {
  lane: TextLane;
  typingMs: number | null;
  chars: number;
}

/** proof 1 件から、行に要る値だけを取り出したもの */
export interface ProofFacts {
  id: string;
  filename: string;
  status: VerificationStatus;
  record: RecordMark;
  time: TimeMark;
  /** 読めない proof と、検証の終わっていない proof では null */
  writing: WritingFacts | null;
  /** 1 件の画面に出る文 (見出し・時刻・気づいたこと)。行の印の説明にする */
  notes: string[];
}

export interface SubmissionRow {
  key: string;
  name: string;
  /** 合わない・確かめていないものを先に並べる。行を開くと、先頭のファイルが開く */
  files: Array<Pick<ProofFacts, 'id' | 'filename'>>;
  /** 中の proof の status のうち、いちばん重いもの */
  status: VerificationStatus;
  /** `count` は、同じ種類の印の proof の数 */
  record: RecordMark & { count: number };
  time: TimeMark & { count: number };
  /** 記録か時刻に、合わない・足りない・確かめていない印があるか */
  attention: boolean;
  /** 検証が終わっていない proof があるか */
  checking: boolean;
  /** 書いた過程の値を、検査した記録から取ったか */
  checked: boolean;
  /** 複数の proof では、書いた過程は重ね、時間はいちばん長いもの、長さは合計 */
  lane: TextLane | null;
  typingMs: number | null;
  chars: number | null;
  notes: string[];
}

/** proof のタブから値を作る。検証が終わったとき (と、終わる前の印を出すとき) に呼ぶ */
export function proofFacts(tab: VerifyTabState): ProofFacts {
  const { id, filename, status, proofData } = tab;
  if (status === 'pending' || status === 'verifying') {
    return {
      id,
      filename,
      status,
      record: { kind: status, tone: 'checking' },
      time: { kind: 'pending', tone: 'checking' },
      writing: null,
      notes: [],
    };
  }
  return { id, filename, status, ...verdictMarks(tab), writing: proofData ? writingFacts(proofData) : null };
}

/** 検証の後に照合の結果が付くなど、同じ proof の印を作り直すことがある。イベント列をたどるのは proof 1 件につき 1 度にする */
const writingOf = new WeakMap<object, WritingFacts>();

function writingFacts(proof: NonNullable<VerifyTabState['proofData']>): WritingFacts {
  const known = writingOf.get(proof);
  if (known) return known;
  const events = readableEvents(proof);
  const { durationMs, inserted, deleted } = buildProcessLanes(events);
  const facts = {
    lane: { durationMs, inserted, deleted },
    typingMs: typingDurationMs(events),
    chars: readableContent(proof).length,
  };
  writingOf.set(proof, facts);
  return facts;
}

function verdictMarks(tab: VerifyTabState): Pick<ProofFacts, 'record' | 'time' | 'notes'> {
  const { status, verificationResult: result } = tab;
  const notChecked: TimeMark = { kind: 'not-checked', tone: 'unknown' };
  if (!result || status === 'cancelled') {
    const kind = status === 'cancelled' ? 'cancelled' : tab.proofData ? 'check-failed' : 'unreadable';
    return { record: { kind, tone: 'unknown' }, time: notChecked, notes: tab.error ? [tab.error] : [] };
  }

  const { issues } = calculateTabTrust(tab, result);
  const screenshots = summarizeTabScreenshots({
    screenshots: tab.screenshots,
    events: readableEvents(tab.proofData),
  });
  const { integrity, temporal } = deriveAssuranceForResult(result, { screenshotsTampered: screenshots?.tampered });
  const headline = integrityHeadline(integrity, { ...result, screenshotsTampered: screenshots?.tampered });
  const notes = [
    integrityHeadlineText(headline),
    temporalHeadlineText(temporal, integrity) ?? '',
    ...issues.map(({ message }) => message),
  ].filter(Boolean);

  if (headline.finding === 'not-evaluated') {
    const { code } = result.support;
    const unsupported = code === 'version-not-registered' || code === 'kind-not-registered';
    const kind = unsupported ? 'unsupported' : 'malformed';
    return { record: { kind, tone: 'unknown', integrity }, time: notChecked, notes };
  }
  const { finding, brokenAt } = headline;
  const record: RecordMark =
    finding === 'intact'
      ? { ...intactRecord(issues, integrity, tab.associatedSourceMismatch), integrity }
      : { kind: finding, tone: 'fail', integrity, ...(brokenAt === undefined ? {} : { brokenAt }) };
  return { record, time: timeMark(issues, temporal), notes };
}

/** 提出されたソースとの照合の結果。候補が決まらない・読めないものは、入っていないものと分ける */
const SOURCE_KIND = {
  mismatch: 'source-mismatch',
  'missing-source': 'source-missing',
  ambiguous: 'source-unchecked',
  uncheckable: 'source-unchecked',
} as const satisfies Record<ContentMismatchInfo['kind'], RecordKind>;

/** 記録の検査は通った proof。提出物の合わない所 (時刻は隣の列) があれば、そちらを出す */
function intactRecord(
  issues: readonly TrustIssue[],
  integrity: IntegrityLevel,
  source: VerifyTabState['associatedSourceMismatch']
): RecordMark {
  const issue = issues.find(({ component, severity }) => component !== 'anchoring' && severity !== 'note');
  // `partial` (検証を省いた所がある) は、改変が見つからないことは同じでも、確かめ終えた印を付けない (1 件の画面と同じ)
  if (!issue) return { kind: 'intact', tone: integrity === 'proven' ? 'ok' : 'plain' };
  const tone = issue.severity === 'error' ? 'fail' : 'warn';
  if (source && issue.component === 'source') return { kind: SOURCE_KIND[source.kind], tone };
  if (issue.component === 'screenshots') return { kind: 'screenshots-missing', tone };
  return { kind: 'other-issue', tone };
}

function timeMark(issues: readonly TrustIssue[], temporal: TemporalLevel): TimeMark {
  const severities = issues.filter(({ component }) => component === 'anchoring').map(({ severity }) => severity);
  if (severities.includes('error')) return { kind: 'unconfirmed', tone: 'fail', temporal };
  if (severities.includes('warning') || temporal === 'partial') return { kind: temporal, tone: 'warn', temporal };
  return { kind: temporal, tone: temporal === 'unanchored' ? 'plain' : 'ok', temporal };
}

const weightOf = (mark: { tone: MarkTone }): number => TONE_ORDER.indexOf(mark.tone);

/** ここより前の印は、見てほしいもの (合わない・足りない・確かめていない) */
const QUIET = TONE_ORDER.indexOf('checking');
const needsAttention = ({ record, time }: Pick<ProofFacts, 'record' | 'time'>): boolean =>
  Math.min(weightOf(record), weightOf(time)) < QUIET;

/** 見てほしいものを重い順に先に置く。残りは足した順のまま (検証が進んでも動かない) */
function compareProofs(a: ProofFacts, b: ProofFacts): number {
  const quiet = (mark: { tone: MarkTone }): number => Math.min(weightOf(mark), QUIET);
  return quiet(a.record) - quiet(b.record) || quiet(a.time) - quiet(b.time);
}

/** status の重さ (重いものが先) */
const STATUS_ORDER: readonly VerificationStatus[] = [
  'error',
  'warning',
  'cancelled',
  'verifying',
  'pending',
  'noted',
  'success',
];

/** 1 件の提出物の値。`proofs` は `group.proofIds` の順で、1 件以上 */
export function submissionRow(group: SubmissionGroup, proofs: readonly ProofFacts[]): SubmissionRow {
  const files = [...proofs].sort(compareProofs);
  const written = proofs.flatMap(({ writing }) => writing ?? []);
  // 時刻は検証前の proof の値なので、数でないものは「無い」にする
  const spans = written.flatMap(({ typingMs }) => (typingMs !== null && Number.isFinite(typingMs) ? [typingMs] : []));
  return {
    key: group.key,
    name: group.name,
    files: files.map(({ id, filename }) => ({ id, filename })),
    status: STATUS_ORDER.find((status) => proofs.some((proof) => proof.status === status))!,
    record: heaviest(files.map(({ record }) => record)),
    time: heaviest(files.map(({ time }) => time)),
    attention: proofs.some(needsAttention),
    checking: proofs.some(({ record }) => record.tone === 'checking'),
    checked: proofs.every(({ record }) => record.integrity !== undefined && record.integrity !== 'not-evaluated'),
    lane: written.length > 0 ? overlayTextLanes(written.map(({ lane }) => lane)) : null,
    typingMs: spans.length > 0 ? Math.max(...spans) : null,
    chars: written.length > 0 ? written.reduce((total, { chars }) => total + chars, 0) : null,
    notes: proofs.length === 1 ? proofs[0]!.notes : files.map((file) => [file.filename, ...file.notes].join('\n')),
  };
}

function heaviest<Mark extends RecordMark | TimeMark>(marks: readonly Mark[]): Mark & { count: number } {
  const mark = marks.reduce((worst, next) => (weightOf(next) < weightOf(worst) ? next : worst));
  return { ...mark, count: marks.filter(({ kind }) => kind === mark.kind).length };
}

/** 一覧の件数。`intact` は、中の proof がどれも検査を通り、記録に合わない所が無い提出物 */
export interface SubmissionCounts {
  total: number;
  checking: number;
  intact: number;
}

export function countSubmissions(rows: readonly SubmissionRow[]): SubmissionCounts {
  return {
    total: rows.length,
    checking: rows.filter(({ checking }) => checking).length,
    intact: rows.filter(({ record }) => record.kind === 'intact').length,
  };
}

/** 並べ替えに使える列。書いた内容の良し悪しに見える順 (記録・時刻) は作らない */
export type SortColumn = 'name' | 'time' | 'length';
export interface SubmissionSort {
  column: SortColumn;
  descending: boolean;
}

/** 並べ替える。値の無い行 (検証中・読めない) は、どちら向きでも最後に置く。同じ値は名前の順 */
export function sortSubmissions(
  rows: readonly SubmissionRow[],
  { column, descending }: SubmissionSort
): SubmissionRow[] {
  const direction = descending ? -1 : 1;
  const byName = (a: SubmissionRow, b: SubmissionRow): number =>
    a.name.localeCompare(b.name, undefined, { numeric: true });
  if (column === 'name') return [...rows].sort((a, b) => direction * byName(a, b));
  const numberOf = (row: SubmissionRow): number | null => {
    const value = column === 'time' ? row.typingMs : row.chars;
    return Number.isFinite(value) ? value : null;
  };
  return [...rows].sort((a, b) => {
    const [left, right] = [numberOf(a), numberOf(b)];
    if (left === null || right === null) return Number(left === null) - Number(right === null) || byName(a, b);
    return direction * (left - right) || byName(a, b);
  });
}

/** 名前の絞り込み。全角と半角・大文字と小文字を区別しない */
export function matchesName(name: string, query: string): boolean {
  const fold = (text: string): string => text.normalize('NFKC').toLowerCase();
  return fold(name).includes(fold(query.trim()));
}
