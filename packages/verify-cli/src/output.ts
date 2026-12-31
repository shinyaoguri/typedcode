/**
 * Result formatting and terminal output
 */

const COLORS = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
} as const;

const useColors = process.stdout.isTTY && !process.env['NO_COLOR'];

function c(color: keyof typeof COLORS, text: string): string {
  return useColors ? `${COLORS[color]}${text}${COLORS.reset}` : text;
}

/** 未信頼値を 1 行に収めるための表示上限。超えた分は切り詰めて `(sanitized)` を付ける。 */
const MAX_UNTRUSTED_LENGTH = 200;

/**
 * proof / ZIP 由来の**未信頼**文字列を stdout へ出す前に無害化する (#266)。
 *
 * CLI の stdout はパイプして grep される (不変条件 4)。生値のままだと改行で任意の行を、
 * ANSI エスケープで色と既存行の上書きを注入でき、`✓ main_proof.json` のような
 * **偽の合格行を採点スクリプトに読ませられる** (ZIP エントリ名で実際に再現済み)。
 *
 * - C0 / C1 制御文字 (ESC・CR・LF を含む) を除去する
 * - `MAX_UNTRUSTED_LENGTH` で切り詰める
 * - **除去か切り詰めが起きたときだけ `(sanitized)` を付ける**。黙って消すと「元からその名前
 *   だった」と読めてしまい、採点者が異常に気づけない
 *
 * 保証するのは「**未信頼値が 1 行に収まり、行頭を乗っ取れない**」ところまで。`Error:` 行の中に
 * `Hash Chain:  PASS` という**文字列**が残ることは防げない (正当な本文と区別できない) ので、
 * 採点スクリプトは `^Hash Chain:` のように**行頭を固定して** grep すること。
 *
 * 注意: `c()` による着色は `safe()` の**外側**で行うこと。内側に入れると CLI 自身の ANSI まで
 * 落ちる。また非文字列も受ける — 未検証の proof には数値であるべき欄に文字列が入りうる。
 */
export function safe(value: unknown): string {
  const raw = typeof value === 'string' ? value : String(value);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字の除去そのものが目的
  const stripped = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
  const truncated = stripped.slice(0, MAX_UNTRUSTED_LENGTH);
  return truncated === raw ? truncated : `${truncated} (sanitized)`;
}

import {
  SHORT_ABSENCE_MS,
  TYPING_ASSIST_ITEMS,
  displayedIssueIntervals,
  hasAcceptancePolicy,
  inputOriginOf,
  proofLanguageLabel,
} from '@typedcode/shared';
import type {
  AcceptancePolicy,
  TypingAssistCheck,
  TypingAssistItem,
  MonitoringEvidence,
  MonitoringPolicy,
  ExamStarterCheck,
  ExamLanguageCheck,
  AcceptancePolicyResult,
  VerificationMode,
  SignedCheckpointsVerificationResult,
  AnalysisCoverage,
  AnalysisReport,
  AssuranceResult,
  AvailableRecordedOperations,
  CharacterCount,
  ClassAttachmentCheck,
  ClassSebEvidence,
  CharacterOrigin,
  CharacterOriginCounts,
  CheckpointIssueInterval,
  CheckpointReceiptSummary,
  CoverageIntervalSummary,
  InputOrigin,
  KeystrokeSampleStatus,
  PoswCheckSummary,
  ProcessSummary,
  RecordedAssistState,
  RecordedOperations,
  RecordedReplacement,
  RecordedSearch,
  RecordedText,
  ProcessKeyMoment,
  ScreenshotVerificationSummary,
  SebEvidence,
  EvaluatedInputConditions,
  InputConditionsEvidence,
  InputConditionsNotApplicableCode,
  ProofExtractionFailureReason,
  RootAnchorFailure,
  UntrustedEnvironmentKey,
  SubmissionPair,
  SubmissionSeverity,
  SpecId,
  SpecSupport,
} from '@typedcode/shared';
import type { LanguageHistoryEntry } from './specResult.js';
import type { CLIExamResult } from './verify.js';

export interface VerificationOutput {
  valid: boolean;
  metadataValid: boolean;
  chainValid: boolean;
  isPureTyping: boolean;
  eventCount: number;
  duration: number;
  pasteEvents: number;
  dropEvents: number;
  errorAt?: number;
  errorMessage?: string;
  language?: string;
  mode?: VerificationMode;
  poswSkipped?: boolean;
  /** PoSW の検査の区分と、仕様が定める反復数 (#1185)。検査していない proof では無い */
  poswCheck?: PoswCheckSummary;
  signedCheckpoints?: SignedCheckpointsVerificationResult;
  /** root がサーバアンカーされているか (ADR-0017) */
  rootAnchored?: boolean;
  /** token はあるが検証できなかった理由 (#329)。`Root anchor:` 行を UNTRUSTED にする。`keyId` は proof 由来。 */
  rootAnchorFailure?: RootAnchorFailure;
  /**
   * token は検証できたが、鍵の環境 (既定では staging) を信頼しなかった (#321)。`Root anchor:` 行を
   * unanchored にして理由を出す (失敗ではないので UNTRUSTED にしない)。
   */
  rootAnchorUntrustedKey?: UntrustedEnvironmentKey;
  /**
   * 受理ポリシー (#296 / ADR-0043)。要件を 1 つでも立てたときだけ `--- Acceptance policy ---` 節を出す
   * (立てなければ出力は変えない)。
   */
  policy?: AcceptancePolicyResult;
  /**
   * 監視証拠の要約 (#722 / ADR-0061)。`--require-screenshots` / `--require-screen-share` を立て、整合性が通った
   * proof のときだけ付き、`--- Monitoring ---` 節を出す。
   */
  monitoring?: MonitoringEvidence;
  /**
   * SEB の記録と問題パッケージの Config Key の照合 (#1053 / ADR-0064)。`--require-seb` を立て、整合性が通った proof のときだけ付き、
   * `--- SEB ---` 節を出す。
   */
  seb?: SebEvidence;
  /** 問題パッケージの入力条件と記録の照合 (#1324 / ADR-1017)。`--- Input conditions ---` 節を出す。 */
  inputConditions?: InputConditionsEvidence;
  /** 分析層 (ADR-0009) の advisory レポート。判定ではない。 */
  analysis?: AnalysisReport;
  /** 三層保証語彙 (ADR-0020)。 */
  assurance?: AssuranceResult;
  /** プロセス要約 (Phase 8 W3)。 */
  processSummary?: ProcessSummary;
  /** typing-proof@2 で増えた記録の要約 (#1145)。検査を実施していない proof には無い */
  recordedOperations?: RecordedOperations;
  /** 署名 cp を受け取った記録から読める時刻の範囲 (#1147)。検査を実施していない proof には無い */
  checkpointReceipts?: CheckpointReceiptSummary;
  /** 区間ごとの分析の材料 (#1019)。中身は `--analysis-json` に出し、ここには集計の失敗だけを書く */
  coverageIntervals?: CoverageIntervalSummary;
  /** 試験モードの束縛検証 (ADR-0006)。exam proof でないときは undefined。 */
  exam?: CLIExamResult;
  /** 仕様への対応の判定 (#995)。`supported` 以外は検査を実施していないので、各検査を FAIL でなく NOT EVALUATED と出す。 */
  support: SpecSupport;
  /** スクリーンショット検証 (#147)。undefined = 未検査 (JSON 単体入力)。 */
  screenshots?: ScreenshotVerificationSummary;
  /** 検証に使った仕様 (#933)。legacy 1.2.0 のときは出力に出さない (legacy の出力は変えない) */
  spec?: SpecId | null;
  /** 新仕様 (typing-proof@N) の言語の履歴 (#933)。導けなければ null */
  languageHistory?: LanguageHistoryEntry[] | null;
  /** 時刻アンカー層を `anchored` に上げなかった (#933)。理由を 1 行出す */
  temporalCapped?: boolean;
  /**
   * 提出物 (同梱ソースと `proof.content`) の照合 (#293)。undefined = 未検査 (JSON 単体入力は同梱ソースが無い)。
   * `severity` は shared の `submissionSeverity` の結論で、`failure` なら呼び出し側が `valid` を false にする。
   */
  submission?: { pair: SubmissionPair; severity: SubmissionSeverity };
}

/** 照合の失敗を 1 行に。内容は出さず、名前と食い違いの位置だけ (名前は ZIP / proof 由来なので `safe()`)。 */
function describeSubmissionFailure(pair: SubmissionPair): string {
  const name = pair.expectedSource === undefined ? '' : ` (${safe(pair.expectedSource)})`;
  switch (pair.status) {
    case 'mismatch':
      return `bundled source differs from the verified proof content${name}`;
    case 'ambiguous':
      return `cannot determine which source file belongs to this proof${name}`;
    case 'uncheckable':
      return 'proof has no filename/content, so the bundled source cannot be compared';
    default:
      return `source check failed${name}`;
  }
}

/** `--- Submission ---` 節の行 (1 proof 分)。未検査は JSON 単体入力。 */
function formatSubmission(submission: VerificationOutput['submission']): string[] {
  if (!submission) {
    return [c('dim', 'Submission: not checked (provide the export ZIP to compare the bundled sources)')];
  }
  const { pair, severity } = submission;
  const lines = [c('cyan', '--- Submission ---')];
  const expected = pair.expectedSource === undefined ? '' : safe(pair.expectedSource);
  switch (pair.status) {
    case 'match':
      lines.push(`Source:      ${expected}  ${c('green', 'MATCH')} (identical to proof.content)`);
      break;
    case 'mismatch': {
      const m = pair.mismatch!;
      lines.push(`Source:      ${expected}  ${c('red', 'MISMATCH')} (differs from proof.content)`);
      lines.push(
        `  source ${m.sourceBytes} bytes, proof.content ${m.proofContentBytes} bytes, first difference at byte ${m.firstDifferenceOffset}`
      );
      lines.push(
        c('dim', '  Grade proof.content, not the bundled file. Byte-exact comparison: CRLF / BOM are not normalized.')
      );
      break;
    }
    case 'missing-source':
      lines.push(`Source:      ${c('yellow', 'MISSING')} (expected ${expected}; no bundled source to compare)`);
      break;
    case 'ambiguous':
      lines.push(
        `Source:      ${c('red', 'AMBIGUOUS')} (${expected === '' ? '' : `${expected}: `}${pair.reason ?? 'cannot determine the source file'})`
      );
      break;
    case 'uncheckable':
      lines.push(`Source:      ${c(severity === 'failure' ? 'red' : 'yellow', 'UNCHECKABLE')} (${pair.reason ?? ''})`);
      break;
  }
  return lines;
}

/** ZIP の孤立ソース (どの proof の期待名にも当たらないファイル) の警告。exit code には影響しない。 */
export function formatOrphanSources(orphans: readonly string[]): string {
  const lines = ['', c('cyan', '--- Submission (ZIP) ---')];
  for (const path of orphans) {
    lines.push(c('yellow', `  ! Source file not matched to any proof: ${safe(path)}`));
  }
  return lines.join('\n');
}

/** `--extract-sources` で書き出したディレクトリの 1 行表示 (パスは proof / ZIP 由来を含みうるので `safe()`)。 */
export function formatExtractedSources(dir: string, files: readonly string[]): string {
  return `Extracted: ${safe(dir)}${files.length > 0 ? ` (${files.map(safe).join(', ')})` : ''}`;
}

/** 受理ポリシーの要件と CLI フラグの対応 (表示順もこの順)。 */
const POLICY_FLAGS: ReadonlyArray<readonly [keyof AcceptancePolicy, string]> = [
  ['requireRootAnchor', '--require-root-anchor'],
  ['requireAnchorDensity', '--require-anchor-density'],
  ['requireSignedCheckpoints', '--require-signed-checkpoints'],
  ['requireTerminalAnchor', '--require-final-anchor'],
];

/** 監視証拠の要件と CLI フラグの対応 (#722)。 */
const MONITORING_FLAGS: ReadonlyArray<readonly [keyof MonitoringPolicy, string]> = [
  ['requireScreenshots', '--require-screenshots'],
  ['requireScreenShare', '--require-screen-share'],
];

/** 監視証拠の違反の code。違反が不正の認定ではないことを 1 行添えるために使う。 */
const MONITORING_CODES: ReadonlySet<string> = new Set([
  'screenshots-not-inspectable',
  'screenshots-not-recorded',
  'screenshots-missing',
  'screenshots-tampered',
  'screen-share-not-recorded',
  'screen-share-opted-out',
]);

/** SEB の記録を照合して落ちた違反の code (#1053)。照合の対象外 (パッケージの渡し忘れなど) は受験者の記録の話ではないので含めない。 */
const SEB_RECORD_CODES: ReadonlySet<string> = new Set([
  'seb-opened-outside',
  'seb-config-key-mismatch',
  'seb-not-recorded',
]);

/** 入力条件を照合して落ちた違反の code (#1324)。照合できなかったことは受験者の記録の話ではないので含めない。 */
const INPUT_RECORD_CODES: ReadonlySet<string> = new Set([
  'external-input-recorded',
  'assist-differs',
  'assist-declaration-missing',
]);

/** 違反の行の末尾に添える件数 (shared が数えた数値。出力の契約をそろえるため `safe()` を通す)。 */
function violationTail(v: AcceptancePolicyResult['violations'][number]): string {
  if (v.unsignedTailEvents !== undefined) return ` (${safe(v.unsignedTailEvents)} unsigned trailing events)`;
  if (v.missingImages !== undefined) {
    return ` (${safe(v.missingImages)} image(s) missing${v.manifestPresent === false ? '; screenshots/manifest.json is missing or empty' : ''})`;
  }
  if (v.tamperedImages !== undefined) return ` (${safe(v.tamperedImages)} image(s) do not match)`;
  return '';
}

/**
 * `--- Acceptance policy ---` 節 (#296)。要件を 1 つも立てていなければ空 (出力を変えない)。
 * 違反の code と message は shared の固定値、件数は数値だが、出力の契約をそろえるため `safe()` を通す。
 */
function formatAcceptancePolicy(policy: AcceptancePolicyResult | undefined): string[] {
  if (!policy) return [];
  const monitoring = policy.monitoringApplied;
  const anyMonitoring = !!monitoring && (monitoring.requireScreenshots || monitoring.requireScreenShare);
  const requireSeb = policy.sebApplied?.requireSeb === true;
  const requireInput = policy.inputConditionsApplied?.requireInputConditions === true;
  if (!hasAcceptancePolicy(policy.applied) && !anyMonitoring && !requireSeb && !requireInput) return [];
  const applied = [
    ...POLICY_FLAGS.filter(([key]) => policy.applied[key]).map(([, flag]) => flag),
    ...MONITORING_FLAGS.filter(([key]) => monitoring?.[key]).map(([, flag]) => flag),
    ...(requireSeb ? ['--require-seb'] : []),
    ...(requireInput ? ['--require-input-conditions'] : []),
  ];
  const lines = ['', c('cyan', '--- Acceptance policy ---'), `Applied:     ${applied.join(', ')}`];
  if (!policy.evaluated) {
    lines.push(`Result:      ${c('yellow', 'not evaluated (verification failed)')}`);
    return lines;
  }
  if (policy.violations.length === 0) {
    lines.push(`Result:      ${c('green', 'all requirements met')}`);
    return lines;
  }
  lines.push(`Result:      ${c('red', `${policy.violations.length} requirement(s) not met`)}`);
  for (const v of policy.violations) {
    lines.push(`  ${c('red', 'FAIL')} ${safe(v.code)}: ${safe(v.message)}${violationTail(v)}`);
  }
  // #722: 監視証拠の不足は「要求した証拠水準に届かない」という結果であって、不正の認定ではない (ADR-0043 / #300)
  if (policy.violations.some((v) => MONITORING_CODES.has(v.code))) {
    lines.push(
      c(
        'dim',
        '  Note: missing monitoring evidence is not by itself a finding of misconduct. The submission was still saved and verified; review it with the student (capture or network failures can cause this).'
      )
    );
  }
  if (policy.violations.some((v) => SEB_RECORD_CODES.has(v.code))) {
    lines.push(
      c(
        'dim',
        '  Note: this is not by itself a finding of misconduct. Opening another .seb file without quitting SEB first, or a network failure, can cause it; review it with the student.'
      )
    );
  }
  if (policy.violations.some((v) => INPUT_RECORD_CODES.has(v.code))) {
    lines.push(
      c(
        'dim',
        '  Note: this is not by itself a finding of misconduct. It says what the proof records; review it with the student.'
      )
    );
  }
  return lines;
}

/** 空白の理由の表示。停止の理由は shared が allowlist に落とした値。 */
function describeGap(gap: MonitoringEvidence['screenShare']['gaps'][number]): string {
  switch (gap.reason) {
    case 'before-start':
      return 'before sharing started';
    case 'opted-out':
      return 'opted out of sharing';
    case 'stopped':
      return `sharing stopped (${safe(gap.stopReason ?? 'unknown')})`;
  }
}

function formatSeconds(ms: number): string {
  // 短い区間 (10 秒未満) は小数 1 桁まで出す (丸めて 0s / 1s と出すと空白の長さが読めない)
  return ms < 10_000 ? `${safe((ms / 1000).toFixed(1))}s` : `${safe(Math.round(ms / 1000))}s`;
}

/**
 * `--- Monitoring ---` 節 (#722)。監視の要件を立て、整合性が通った proof のときだけ出す。共有の空白は報告だけで、
 * 合否に効かない (許容値は #724 の実測の後に決める)。値は shared が数えた数値と固定の語彙だけ。
 */
function formatMonitoring(monitoring: MonitoringEvidence | undefined): string[] {
  if (!monitoring) return [];
  const lines = ['', c('cyan', '--- Monitoring ---')];
  const shots = monitoring.screenshots;
  if (!shots.inspectable) {
    lines.push(`Screenshots: not inspectable (proof JSON only; ${safe(shots.chainRecorded)} recorded in the chain)`);
  } else if (shots.chainRecorded === 0) {
    lines.push(`Screenshots: none recorded in this proof's chain`);
  } else {
    lines.push(
      `Screenshots: ${safe(shots.verified)}/${safe(shots.chainRecorded)} recorded in this proof's chain are present and match` +
        (shots.manifestPresent ? '' : ' (screenshots/manifest.json is missing or empty)')
    );
    const missing = shots.missingFromManifest + shots.missingImages;
    if (missing > 0) lines.push(c('yellow', `  ! ${safe(missing)} missing`));
    if (shots.tampered > 0) lines.push(c('yellow', `  ! ${safe(shots.tampered)} do not match their recorded hash`));
  }
  const share = monitoring.screenShare;
  if (share.starts === 0) {
    lines.push(
      `Screen share: ${share.optOuts > 0 ? 'opted out, never started' : 'never started'} (no screen share start in this proof's chain)`
    );
  } else {
    lines.push(
      `Screen share: shared ${formatSeconds(share.sharedMs)} of ${formatSeconds(share.windowDurationMs)} (${safe(share.starts)} start(s), ${safe(share.stops)} stop(s))`
    );
  }
  if (share.gaps.length > 0) {
    lines.push(`  Gaps (reported only; no threshold is applied yet): ${safe(share.gaps.length)}`);
    for (const gap of share.gaps) {
      const until = gap.toEventIndex === null ? 'end' : `event ${safe(gap.toEventIndex)}`;
      lines.push(
        `    - ${describeGap(gap)}: event ${safe(gap.fromEventIndex)} → ${until}, ${formatSeconds(gap.durationMs)}`
      );
    }
  }
  lines.push(...formatObservation(monitoring.observation));
  return lines;
}

/** 照合の結果の説明。固定の英文で、proof の値は入れない。 */
const SEB_EVIDENCE_TEXT: Readonly<Record<SebEvidence['code'], string>> = {
  'seb-match': 'every SEB record that counts matches a Config Key of the exam package',
  'seb-opened-outside': 'the proof records that the exam was opened outside SEB',
  'seb-config-key-mismatch': 'a SEB record does not match any Config Key of the exam package',
  'seb-not-recorded': 'the proof has no SEB record that counts',
  'seb-unsupported-spec': 'the spec of this proof does not record SEB',
  'seb-package-not-provided': 'no exam package was provided (--exam-package)',
  'seb-binding-not-verified': 'the proof is not verified to be bound to the exam package',
  'seb-not-specified': 'the exam package does not specify SEB',
};

/**
 * `--- SEB ---` 節 (#1053)。`--require-seb` を立て、整合性が通った proof のときだけ出す。記録の URL とハッシュは shared が
 * 返さない (受験者が書ける値を端末に出さない) ので、code・件数・固定の文だけを出す。
 */
function formatSeb(seb: SebEvidence | undefined): string[] {
  if (!seb) return [];
  const color = seb.code === 'seb-match' ? 'green' : seb.status === 'evaluated' ? 'red' : 'yellow';
  const result = seb.status === 'evaluated' ? safe(seb.code) : `not compared (${safe(seb.code)})`;
  const lines = ['', c('cyan', '--- SEB ---'), `Config Key:  ${c(color, result)}: ${SEB_EVIDENCE_TEXT[seb.code]}`];
  if (seb.status !== 'evaluated') return lines;
  lines.push(
    `Records:     ${safe(seb.matchedEventIndexes.length)} match, ${safe(seb.mismatchedEventIndexes.length)} do not match, ${safe(seb.absentEventIndexes.length)} opened outside SEB`
  );
  const uncounted = seb.untrustedEnvironmentEventIndexes.length;
  if (uncounted > 0) {
    lines.push(
      c('yellow', `  ! ${safe(uncounted)} record(s) not counted (signed by a key of an untrusted environment)`)
    );
  }
  if (seb.code === 'seb-match') {
    lines.push(
      c(
        'dim',
        '  Note: a match does not prove that SEB was used. Anyone who has the .seb file can compute its Config Key.'
      )
    );
  }
  return lines;
}

/**
 * 授業の配布物の Config Key と SEB の記録の照合 (#1639)。「合わない」「外で開いた」「記録が無い」を別の言葉で出す。どれも参考で、
 * 対象外は知らせることではないので色を付けない。記録の URL とハッシュは shared が結果に入れない
 */
const CLASS_SEB_TEXT: Readonly<
  Record<ClassSebEvidence['code'], { label: string; color: keyof typeof COLORS; text: string }>
> = {
  'seb-match': {
    label: 'MATCH',
    color: 'green',
    text: 'every SEB record that counts matches a Config Key of the class package',
  },
  'seb-config-key-mismatch': {
    label: 'MISMATCH',
    color: 'yellow',
    text: 'a SEB record does not match any Config Key of the class package',
  },
  'seb-opened-outside': {
    label: 'OPENED OUTSIDE SEB',
    color: 'yellow',
    text: 'the proof records that it was opened outside SEB',
  },
  'seb-not-recorded': {
    label: 'NO RECORD',
    color: 'yellow',
    text: 'the class package asks for SEB, but the proof has no SEB record that counts',
  },
  'seb-not-specified': { label: 'NOT SPECIFIED', color: 'dim', text: 'the class package does not ask for SEB' },
  'seb-unsupported-spec': {
    label: 'NOT COMPARED',
    color: 'dim',
    text: 'the spec of this proof does not record SEB',
  },
  'seb-other-package': {
    label: 'NOT COMPARED',
    color: 'dim',
    text: 'the proof is not confirmed as an answer to this class package',
  },
};

/** 位置を並べる件数。開き直すたびに 1 件残るので、多くなりうる */
const MAX_SEB_EVENTS = 5;

function formatClassSeb(seb: ClassSebEvidence): string[] {
  const { label, color, text } = CLASS_SEB_TEXT[seb.code];
  const lines = [`SEB:         ${c(color, label)}: ${text}`];
  if (seb.status !== 'evaluated') return lines;
  const at = (name: string, indexes: readonly number[]): void => {
    if (indexes.length === 0) return;
    const shown = indexes.slice(0, MAX_SEB_EVENTS).join(', ');
    const more = indexes.length > MAX_SEB_EVENTS ? ` (+${indexes.length - MAX_SEB_EVENTS} more)` : '';
    lines.push(`  ${name} @ event ${shown}${more}`);
  };
  at('match:         ', seb.matchedEventIndexes);
  at('does not match:', seb.mismatchedEventIndexes);
  at('opened outside:', seb.absentEventIndexes);
  at('not counted (key of an untrusted environment):', seb.untrustedEnvironmentEventIndexes);
  lines.push(
    c(
      'dim',
      seb.code === 'seb-match'
        ? '  Note: a match does not prove that SEB was used. Anyone who has the .seb file can compute its Config Key.'
        : '  Note: this is not a finding of misconduct. Opening another .seb file without quitting SEB first, or a network failure, can cause it.'
    )
  );
  return lines;
}

/** 教材の照合のコードの表示 (#1258)。色と、固定の 1 文 */
const CLASS_MATERIALS_TEXT: Readonly<
  Record<ClassAttachmentCheck['code'], { label: string; color: keyof typeof COLORS; text: string }>
> = {
  match: { label: 'MATCH', color: 'green', text: 'the listed materials match the class package' },
  mismatch: { label: 'MISMATCH', color: 'red', text: 'the listed materials differ from the class package' },
  unlisted: {
    label: 'UNLISTED',
    color: 'yellow',
    text: 'the problem has materials, but the submission does not list them for this proof',
  },
  'problem-mismatch': {
    label: 'PROBLEM MISMATCH',
    color: 'red',
    text: 'the listed problem differs from the starter record, or is not in the class package',
  },
  'not-applicable': { label: 'NOT APPLICABLE', color: 'dim', text: 'the problem has no materials' },
  unidentified: {
    label: 'UNIDENTIFIED',
    color: 'yellow',
    text: 'neither the list nor the proof names a problem of a class package',
  },
};

/** `unlisted` の理由 (一覧と proof の関係) */
const CLASS_LISTING_TEXT: Readonly<Record<ClassAttachmentCheck['listing'], string>> = {
  listed: 'listed',
  'not-listed': 'attachments.json does not list this proof',
  'no-list': 'no attachments.json next to this proof',
  'invalid-list': 'attachments.json cannot be read',
};

/** 入力の補助の項目 (#1315)。editor の画面の言い方にそろえる */
const TYPING_ASSIST_LABELS: Record<TypingAssistItem, string> = {
  completion: 'completion',
  brackets: 'auto-closing brackets',
  indent: 'auto-indent',
};

const typingAssistNames = (items: readonly TypingAssistItem[]): string =>
  items.map((item) => TYPING_ASSIST_LABELS[item]).join(', ');

/**
 * 入力の補助の指定と、proof の宣言の照合 (#1315・#1324)。`source` は指定を書いた配布物。食い違いは事実だけを書く (理由は記録
 * からは決められない)
 */
function formatTypingAssistCheck(
  { code, turnedOff, differences }: TypingAssistCheck,
  source: 'class package' | 'exam package'
): string[] {
  const label = 'Typing aids:';
  const off = typingAssistNames(turnedOff);
  switch (code) {
    case 'assist-not-specified':
      return [`${label} ${c('dim', 'NOT SPECIFIED')}: the ${source} turns nothing off`];
    case 'assist-allowed':
      return [`${label} ${c('dim', 'ALLOWED')}: the ${source} keeps all of them`];
    case 'assist-as-specified':
      return [`${label} ${c('green', 'AS SPECIFIED')}: turned off in every record (${off})`];
    case 'assist-declaration-missing':
      return [
        `${label} ${c('yellow', 'NOT CONFIRMED')}: the ${source} turns off ${off}, but the proof does not record it in every check`,
      ];
    case 'assist-differs':
      return [
        `${label} ${c('yellow', 'DIFFERS')}: the ${source} turns off ${off}, but the proof records them as on`,
        ...differences
          .slice(0, MAX_ASSIST_DIFFERENCES)
          .map(({ eventIndex, items }) => `  on:        ${typingAssistNames(items)} @ event ${eventIndex}`),
        ...(differences.length > MAX_ASSIST_DIFFERENCES
          ? [`  (+${differences.length - MAX_ASSIST_DIFFERENCES} more)`]
          : []),
      ];
  }
}

/** 入力条件を照合できない理由 (#1324) */
const INPUT_NOT_COMPARED_TEXT: Readonly<Record<InputConditionsNotApplicableCode, string>> = {
  'input-unsupported-spec': 'the spec of this proof does not record them',
  'input-package-not-provided': 'no exam package was provided (--exam-package)',
  'input-binding-not-verified': 'the proof is not verified to be bound to the exam package',
};

/** 外部入力の記録を並べる件数 */
const MAX_EXTERNAL_INPUTS = 10;

function formatExternalInputCheck(check: EvaluatedInputConditions['externalInput']): string[] {
  const label = 'Pasting and dropping from outside:';
  const lines: string[] = [];
  switch (check.code) {
    case 'external-input-not-specified':
      return [`${label} ${c('dim', 'NOT SPECIFIED')}: the exam package does not say`];
    case 'external-input-allowed':
      return [`${label} ${c('dim', 'ALLOWED')}: the exam package allows it`];
    case 'external-input-none':
      lines.push(`${label} ${c('green', 'NO RECORD')}: not allowed, and the proof has no record of it`);
      break;
    case 'external-input-recorded': {
      const count = check.eventIndexes.length;
      const shown = check.eventIndexes.slice(0, MAX_EXTERNAL_INPUTS).join(', ');
      const more = count > MAX_EXTERNAL_INPUTS ? ` (+${count - MAX_EXTERNAL_INPUTS} more)` : '';
      lines.push(
        `${label} ${c('yellow', 'RECORDED')}: not allowed, but the proof records it ${count} time(s)`,
        `  at event:  ${shown}${more}`
      );
      break;
    }
  }
  const unconfirmed = check.unconfirmedInternalPastes.length;
  if (unconfirmed > 0) {
    lines.push(
      `  ${unconfirmed} more paste(s) recorded as copied inside the editor, whose copy is not in this proof (copying from another tab looks like this; not counted above)`
    );
  }
  return lines;
}

/**
 * `--- Input conditions ---` 節 (#1324 / ADR-1017 決定 5)。問題パッケージと照合できたときと、`--require-input-conditions` を
 * 立てたときに出す。要件を立てなければ参考で、合否に効かない。
 */
function formatInputConditions(input: InputConditionsEvidence | undefined, required: boolean): string[] {
  if (!input) return [];
  const lines = ['', c('cyan', `--- Input conditions${required ? '' : ' (advisory)'} ---`)];
  if (input.status === 'not-applicable') {
    lines.push(`Not compared (${safe(input.code)}): ${INPUT_NOT_COMPARED_TEXT[input.code]}`);
    return lines;
  }
  lines.push(
    ...formatExternalInputCheck(input.externalInput),
    ...formatTypingAssistCheck(input.assist, 'exam package')
  );
  return lines;
}

/** 食い違った宣言を並べる件数。タブへ戻るたびに 1 件残るので、多いと画面が埋まる */
const MAX_ASSIST_DIFFERENCES = 5;

/** 名前の列を 1 行に (提出物の自己申告なので `safe()`。多ければ先頭だけ) */
function formatNames(names: readonly string[], limit = 10): string {
  const shown = names.slice(0, limit).map(safe).join(', ');
  return names.length > limit ? `${shown} (+${names.length - limit} more)` : shown;
}

/**
 * `--- Class materials ---` 節 (ADR-0715 / #1258)。`--class-package` を渡したときだけ、proof の合否の後に出す。一覧は学生の
 * エディタの自己申告で、照合は参考 (合否と終了コードに効かない)。問題の ID・教材と生成物の名前は未信頼なので `safe()` を通す
 */
export function formatClassMaterials(check: ClassAttachmentCheck): string {
  const { label, color, text } = CLASS_MATERIALS_TEXT[check.code];
  const lines = ['', c('cyan', '--- Class materials (advisory) ---')];
  if (check.problemId !== undefined) {
    lines.push(`Problem:     ${safe(check.classId ?? '')} / ${safe(check.problemId)}`);
  }
  const reason = check.code === 'unlisted' ? ` (${CLASS_LISTING_TEXT[check.listing]})` : '';
  lines.push(`Materials:   ${c(color, label)}: ${text}${reason}`);
  if (check.differences) {
    const { missing, extra, changed } = check.differences;
    if (missing.length > 0) lines.push(`  missing:   ${formatNames(missing)}`);
    if (extra.length > 0) lines.push(`  extra:     ${formatNames(extra)}`);
    if (changed.length > 0) lines.push(`  changed:   ${formatNames(changed)}`);
  }
  if (check.outputs) {
    const { status, files, source } = check.outputs;
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    const count = `${safe(files.length)} file(s), ${safe(bytes)} bytes`;
    if (status === 'none') lines.push('Outputs:     none');
    else if (status === 'included')
      lines.push(`Outputs:     included in the submission (${count}): ${formatNames(files.map((f) => f.path))}`);
    else lines.push(`Outputs:     ${c('yellow', 'omitted')} (over the size limit of the submission; ${count})`);
    if (source === 'other') {
      lines.push(c('yellow', '  ! produced by a run of another version of the source than the submitted one'));
    }
  }
  if (check.assist) lines.push(...formatTypingAssistCheck(check.assist, 'class package'));
  if (check.seb) lines.push(...formatClassSeb(check.seb));
  lines.push(
    c('dim', '  Note: self-reported by the editor of the student, outside the proof. It does not change the verdict.')
  );
  return lines.join('\n');
}

/**
 * 離脱と撮影の間隔 (#724)。検証 Web の「離脱と撮影」の行と同じ値で、合否には効かない。共有の記録が無い proof では
 * 出さない (共有していないのを「撮れなかった」と見せない)。
 */
function formatObservation(observation: MonitoringEvidence['observation']): string[] {
  if (observation.longestCaptureIntervalMs === null) return [];
  return [
    'Absences and captures while sharing (reported only, not a verdict):',
    `  Absences: ${safe(observation.absences)} (${safe(observation.shortAbsences)} returned within ${formatSeconds(SHORT_ABSENCE_MS)}, ${formatSeconds(observation.shortAbsenceTotalMs)} in total)`,
    `  Absences without a recorded capture: ${safe(observation.absencesWithoutCapture)}`,
    `  Longest interval between captures: ${formatSeconds(observation.longestCaptureIntervalMs)}`,
    '  Captures show the shared screen only, not other devices or anything outside the share.',
  ];
}

function passFail(ok: boolean): string {
  return ok ? c('green', 'PASS') : c('red', 'FAIL');
}

/** 検査を実施していない項目の値 (#995)。FAIL (検査が落ちた) とも PARTIAL (一部だけ実施した) とも区別する */
const NOT_EVALUATED = 'NOT EVALUATED';

const UNVERIFIED_INTERNAL_PASTE = 'internal paste recorded, origin cannot be verified from this proof alone';

/** 入力の出どころの言い方。外部の入力の記録と、出所を確認できない内部貼り付けの記録を、別の言葉で出す */
const INPUT_ORIGIN_LABELS: Record<InputOrigin, string> = {
  'pure-typing': 'pure typing',
  external: 'external input present',
  'unverified-internal-paste': UNVERIFIED_INTERNAL_PASTE,
  mixed: `external input present, ${UNVERIFIED_INTERNAL_PASTE}`,
};

/**
 * 三層保証語彙 (ADR-0020) の 1 行サマリ。
 * 整合性 / 時刻アンカーは決定的、著述性は常に advisory (判定ではない) として併記する。
 */
function formatAssurance(a: AssuranceResult, processSummary: ProcessSummary | undefined): string[] {
  // #214: fast モードは PoSW を再計算していない = PROVEN ではない。PARTIAL は「改ざんの疑い」
  // ではなく「実施していない検査がある」の意なので、色も赤ではなく黄にする。
  const integrity =
    a.integrity === 'proven'
      ? c('green', 'PROVEN')
      : a.integrity === 'partial'
        ? c('yellow', 'PARTIAL')
        : a.integrity === 'not-evaluated'
          ? c('yellow', NOT_EVALUATED)
          : c('red', 'FAILED');

  // #995: 検査していない proof の行に、改ざんの検査をした結果と読める説明を付けない
  const integrityNote =
    a.integrity === 'not-evaluated' ? '(no check was run)' : '(tamper evidence — cryptographic, deterministic)';

  let temporal: string;
  switch (a.temporal) {
    case 'anchored':
      temporal = c('green', 'ANCHORED');
      break;
    case 'partial':
      temporal = c('yellow', 'PARTIAL');
      break;
    case 'exam-t0':
      temporal = c('green', 'EXAM-T0');
      break;
    default:
      temporal = c('yellow', 'UNANCHORED');
  }

  const parts: string[] = [
    a.integrity === 'not-evaluated'
      ? 'input origin not evaluated'
      : INPUT_ORIGIN_LABELS[inputOriginOf(a.provenance.pureTyping, processSummary)],
  ];
  // #1320: 検査していない proof の「0 signal(s)」は、手掛かりが無いという意味にならないので出さない
  const nothingToSay = a.integrity === 'not-evaluated' && a.provenance.notableSignals === 0;
  if (a.provenance.notableSignals !== null && !nothingToSay) {
    parts.push(`${a.provenance.notableSignals} signal(s)`);
  }
  if (a.provenance.reviewPriority !== null && !nothingToSay) {
    parts.push(`review ${(a.provenance.reviewPriority * 100).toFixed(0)}%`);
  }

  const lines = [c('cyan', '--- Assurance (ADR-0020) ---'), `Integrity:  ${integrity}  ${c('dim', integrityNote)}`];
  if (a.integrity === 'partial') {
    lines.push(c('dim', '            PoSW was not recomputed — the declared values are consistent with the proof,'));
    lines.push(c('dim', '            but the sequential work itself is unverified (see --mode full).'));
  }
  if (a.integrity === 'not-evaluated') {
    lines.push(
      c(
        'dim',
        '            This verifier does not support the proof version, or the proof does not have its structure.'
      )
    );
  }
  lines.push(
    `Timeline:   ${temporal}  ${c('dim', '(when it existed — server-signed / exam T0)')}`,
    `Authorship: ${c('yellow', 'ADVISORY')}  ${c('dim', `(${parts.join(', ')} — human judgment required)`)}`
  );
  return lines;
}

/** starter 照合 (#718) の 1 行。not-evaluated は PASS / FAIL と区別し、保証を増やさないことを明示する。 */
function formatStarterStatus(status: ExamStarterCheck['status']): string {
  switch (status) {
    case 'matched':
      return `${c('green', 'PASS')}  ${c('dim', '(template injections match the sealed starter)')}`;
    case 'mismatch':
      return `${c('red', 'FAIL')}  ${c('dim', '(a template injection is not the sealed starter)')}`;
    case 'not-evaluated':
      return `${c('yellow', 'NOT EVALUATED')}  ${c('dim', '(legacy package has no machine-readable starter)')}`;
  }
}

/**
 * 許可言語の照合 (#727) の 1 行。proof.language は提出時のタブの言語の自己申告なので、PASS でも
 * 試験中に実行した言語の全履歴を保証するとは書かない。not-evaluated は PASS / FAIL と区別する。
 * 旧形式 (1.2.0) の proof の language はハッシュ・署名の対象外の申告なので、照合が申告値に対する
 * ものだと PASS / FAIL のどちらにも明示する (#911)。新仕様で言語を束縛したら (#731 の残り、#810 の後)
 * ここで出し分ける。
 */
function formatLanguageStatus(status: ExamLanguageCheck['status']): string {
  switch (status) {
    case 'allowed':
      return `${c('green', 'PASS')}  ${c('dim', "(self-reported proof language is one of the package's allowed languages)")}`;
    case 'not-allowed':
      return `${c('red', 'FAIL')}  ${c('dim', "(self-reported proof language is not one of the package's allowed languages)")}`;
    case 'not-evaluated':
      return `${c('yellow', 'NOT EVALUATED')}  ${c('dim', '(package declares no allowed languages)')}`;
  }
}

/** 試験モード (ADR-0006) の束縛検証セクションを描画する。 */
function formatExamSection(exam: CLIExamResult): string[] {
  const lines = ['', c('cyan', '--- Exam binding (ADR-0006) ---')];

  // #218: package を渡したのに exam ブロックが無い = 採点ゲートの誤用。exam 情報も root 束縛も
  // 存在しないので描画せず、ゲートが対象外の proof に当たったことだけを明示する。
  if (!exam.present) {
    lines.push(c('red', '  ! --exam-package was provided but this proof has no exam block'));
    lines.push(c('dim', '    This submission is not an exam proof — the exam binding gate does not apply to it.'));
    if (exam.binding?.reason) {
      lines.push(c('red', `  Reason: ${safe(exam.binding.reason)}`));
    }
    return lines;
  }

  // examId / problemId / variant: 束縛検証に合格したときだけ検証済み manifest の値 (#273)。
  // package 未提供・束縛失敗のときは proof の自己申告なので、検証済みに見せないよう明示する。
  // 値は境界で safe() を通す (#266)。
  const variant = exam.variant ? ` / ${safe(exam.variant)}` : '';
  const selfReported = exam.identifiersVerified ? '' : `  ${c('yellow', '(self-reported)')}`;
  lines.push(`Exam:         ${safe(exam.examId)} / ${safe(exam.problemId)}${variant}${selfReported}`);
  // root 束縛は proof 自己完結 (package 不要)。
  // 監督コードなしの試験 (#1624) の root は、開始の合図 (T0) の証拠にならない。
  lines.push(
    `Root binding: ${passFail(exam.rootBindingValid)}  ${c('dim', exam.withoutProctorCode ? '(answer bound to package)' : '(answer bound to package + T0)')}`
  );
  if (exam.withoutProctorCode) {
    lines.push(
      `Proctor code: ${c('yellow', 'none')}  ${c('dim', '(this proof does not show when the exam was started)')}`,
      c(
        'dim',
        '    Check the start time in the records of whoever distributed the exam (such as the Moodle attempt start).'
      )
    );
  }

  const b = exam.binding;
  if (!b) {
    lines.push(c('yellow', '  ! Package not provided — signature/content checks skipped'));
    lines.push(c('dim', '    Pass --exam-package <file.tcexam> to fully verify authenticity.'));
    return lines;
  }

  if (exam.bindingSummary) {
    // 段ごとの合否が無い束縛 (typing-proof@N の exam-package@N。legacy の proof に渡した場合も)。作らずに 1 行で出す (#933)
    lines.push(
      `Binding:      ${passFail(exam.bindingSummary.valid)}  ${c('dim', '(signature / package hash / identifiers / problem hash / languages)')}`
    );
  } else {
    lines.push(`Signature:    ${passFail(b.packageSignatureValid)}`);
    lines.push(`Package hash: ${passFail(b.packageHashMatches)}`);
    lines.push(`Content hash: ${passFail(b.problemContentHashMatches)}`);
    lines.push(
      `Identifiers:  ${passFail(b.identifiersMatch)}  ${c('dim', '(examId / variant / problemId match the package)')}`
    );
  }
  // 封印 starter と templateInjection の照合 (#718)。束縛の前段で落ちた proof には載らないので出さない。
  if (b.starter) {
    lines.push(`Starter:      ${formatStarterStatus(b.starter.status)}`);
  }
  // 許可言語の照合 (#727)。starter と同じく、束縛の前段で落ちた proof には載らないので出さない。
  if (b.language) {
    lines.push(`Languages:    ${formatLanguageStatus(b.language.status)}`);
  }
  if (b.timeBox) {
    const tb = b.timeBox;
    lines.push(`Time-box:     ${safe(tb.releaseTime)} … ${safe(tb.deadline)}`);
    if (tb.withinWindow === null) {
      lines.push(c('dim', '    (submission time not provided — pass --submitted-at to check the window)'));
    } else if (tb.withinWindow) {
      lines.push('  Submitted within window: yes');
    } else {
      // time-box は advisory (ADR-0013)。束縛検証の合否ではないので PASS/FAIL の語彙を使わない
      // (総合 PASS の下に FAIL と出ると、採点者が失格条件と読み違える)。
      lines.push(
        `  Submitted within window: ${c('yellow', 'no')}  ${c('dim', '(advisory — the submission window is managed by Moodle, not by this proof)')}`
      );
    }
  }
  if (!b.valid && b.reason) {
    lines.push(c('red', `  Reason: ${safe(b.reason)}`));
  }
  return lines;
}

/**
 * 新仕様 (typing-proof@N) の言語の履歴 (チェーンの `languageSet` から導いた値。#933)。言語は shared が文字種を縛った値だが、
 * proof 由来なので `safe()` を通す。導けなければ (規則違反) その旨を出す。
 */
function formatLanguageHistory(history: LanguageHistoryEntry[] | null): string[] {
  if (history === null) return ['Language history: unavailable (the chain does not record a valid language history)'];
  const lines = [`Language history: ${history.length} entr${history.length === 1 ? 'y' : 'ies'}`];
  for (const entry of history) {
    lines.push(`  event #${safe(entry.sequence)}: ${safe(proofLanguageLabel(entry.language))}`);
  }
  return lines;
}

/** ms を「1h 23m」「4m 05s」「12s」形式へ。 */
function formatDurationMs(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

const MOMENT_LABELS: Record<ProcessKeyMoment['kind'], string> = {
  'first-run': 'First run',
  'first-failed-run': 'First failed run',
  'first-success-after-failure': 'First success after failure',
  'longest-pause': 'Longest pause',
  'largest-deletion': 'Largest rewrite',
  'largest-insertion': 'Largest bulk insert',
  'focus-return-burst': 'Burst after refocus',
  'external-input': 'External input',
};

/** プロセス要約 (Phase 8 W3) のセクション。中立な記述であって疑い表示ではない。 */
function formatProcessSummary(p: ProcessSummary): string[] {
  const lines: string[] = [];
  lines.push('');
  lines.push(c('cyan', '--- Process summary ---'));
  const ratio = p.deletionRatio !== null ? `${(p.deletionRatio * 100).toFixed(0)}%` : '—';
  lines.push(
    `Work:        ${formatDurationMs(p.durationMs)}, +${p.insertedChars.toLocaleString()} / -${p.deletedChars.toLocaleString()} chars (deletion ratio ${ratio})`
  );
  const runs = p.hasRunResults
    ? `${p.executionCount} run(s) [${p.runSuccessCount} ok / ${p.runFailureCount} failed]`
    : `${p.executionCount} run(s)`;
  // 出所を確認できない内部貼り付けは externalInputCount の内数なので、外部入力からは引いて別に出す
  const unverified = p.unverifiedInternalPasteCount;
  const inputs =
    `${p.externalInputCount - unverified} external input(s)` +
    (unverified > 0 ? `, ${unverified} internal paste(s) of unverified origin` : '');
  lines.push(`Activity:    ${runs}, ${p.pauseCount} long pause(s), ${p.focusLossCount} focus loss(es), ${inputs}`);
  for (const note of p.reflectionNotes) {
    // 学習者が自由入力した文字列 = 未信頼 (#266)。改行は正当な入力なので ` / ` へ畳んでから
    // (捨てると文が繋がって読めなくなる)、残る制御文字を safe() で落とす。旧実装は \r と ESC を
    // 素通ししていた。
    lines.push(`Reflection:  ${safe(note.replace(/\n/g, ' / '))}`);
  }
  for (const m of p.moments) {
    const range =
      m.toEventIndex !== undefined && m.toEventIndex !== m.fromEventIndex
        ? `events ${m.fromEventIndex}–${m.toEventIndex}`
        : `event ${m.fromEventIndex}`;
    const value =
      m.value === undefined
        ? ''
        : m.kind === 'longest-pause'
          ? ` (${formatDurationMs(m.value)})`
          : ` (${m.value.toLocaleString()} chars)`;
    const label = m.unverifiedInternalPaste ? 'Internal paste, origin unverified' : MOMENT_LABELS[m.kind];
    lines.push(c('dim', `  ${label}${value} @ ${range}`));
  }
  return lines;
}

/** 答案の文字の由来の読み方 (#1146) */
const CHARACTER_ORIGIN_LABELS: Record<CharacterOrigin, string> = {
  type: 'Typing',
  composition: 'Input method (IME)',
  completion: 'Completion and snippets',
  internalCopy: "Copied from this session's own text",
  external: 'From outside (paste, drop)',
  template: 'Template',
  unknown: 'Unknown',
};

/** 編集の原因の読み方 (#1145)。`unknown` は「記録した上で、決められなかった」で、記録が無いのとは違う */
const EDIT_CAUSE_LABELS: Record<AvailableRecordedOperations['editCauses'][number]['kind'], string> = {
  type: 'Typing',
  composition: 'Input method (IME)',
  paste: 'Paste',
  cut: 'Cut',
  delete: 'Delete',
  drag: 'Drag within the editor',
  drop: 'Drop from outside the editor',
  replace: 'Replace',
  replaceAll: 'Replace all',
  suggest: 'Completion',
  snippet: 'Snippet',
  inlineCompletion: 'Inline completion',
  codeAction: 'Quick fix',
  command: 'Editing command (indent, move line, format, ...)',
  undo: 'Undo',
  redo: 'Redo',
  program: 'Programmatic change',
  unknown: 'Unknown',
};

const TEXT_SOURCE_LABELS: Record<RecordedSearch['querySource'], string> = {
  typed: 'typed',
  pasted: 'pasted or dropped from outside',
  internal: "copied from this session's own text",
  mixed: 'partly from outside',
  unknown: 'origin unknown',
};

const SCREENSHOT_FAILURE_LABELS: Record<
  AvailableRecordedOperations['screenshotFailures']['reasons'][number]['reason'],
  string
> = {
  'frame-unavailable': 'no picture from the shared screen',
  'encode-failed': 'the picture could not be converted',
  'share-ended': 'screen sharing had ended',
  other: 'other',
};

type EnvironmentProbe = NonNullable<AvailableRecordedOperations['lastEnvironmentProbe']>;

const PROBE_TRIGGER_LABELS: Record<EnvironmentProbe['trigger'], string> = {
  start: 'when recording started',
  resume: 'when recording resumed',
  visible: 'when the page was shown again',
  periodic: 'periodic check',
};

const PROBE_STATUS_LABELS: Record<EnvironmentProbe['status'], string> = {
  ok: 'completed',
  failed: 'could not be completed',
};

const ASSIST_STATE_LABELS: Record<RecordedAssistState, string> = {
  on: 'on',
  off: 'off',
  mixed: 'on in some checks, off in others',
  unknown: 'not known',
};

/**
 * 検索語・置換の文字列 (利用者が入れた値) を、引用符つきの 1 行で出す。改行・タブ・ESC などは JSON の書き方 (`\n`・
 * `\u001b`) で見せる: 落とすと別の文字列に読める。残る制御文字 (DEL・C1) と長さの上限は `safe()`。proof が先頭しか
 * 持たないとき (`truncated`) は元の長さを添える。`safe()` が表示のために切った `(sanitized)` とは別のこと。
 */
function quoteRecordedText({ text, length, truncated }: RecordedText): string {
  const quoted = safe(JSON.stringify(text));
  return truncated
    ? `${quoted} [only the first ${text.length.toLocaleString()} of ${length.toLocaleString()} chars are recorded]`
    : quoted;
}

function formatFindReplace(entry: RecordedSearch | RecordedReplacement): string {
  const options = [
    entry.regex && 'regex',
    entry.matchCase && 'match case',
    entry.wholeWord && 'whole word',
    entry.action === 'replace' && entry.preserveCase && 'preserve case',
  ].filter(Boolean);
  const suffix = `${options.length > 0 ? ` [${options.join(', ')}]` : ''} @ event ${entry.eventIndex}`;
  const query = `${quoteRecordedText(entry.query)} (${TEXT_SOURCE_LABELS[entry.querySource]})`;
  if (entry.action === 'search') return `  Find ${query}${suffix}`;
  const replacement = `${quoteRecordedText(entry.replacement)} (${TEXT_SOURCE_LABELS[entry.replacementSource]})`;
  const matches = entry.matchCount === null ? 'number of matches unknown' : `${entry.matchCount} match(es)`;
  return `  Replace ${query} with ${replacement}, ${matches}${suffix}`;
}

/** 答案に入れた文字の累計と残った文字 (#1146)。数えられなかったとき (null) は、0 文字と読めない言葉にする */
function formatCharacterOrigins(counts: CharacterOriginCounts | null): string[] {
  if (!counts) {
    return [
      'Characters by origin: could not be counted, because the characters left do not add up to the length of the answer (this does not mean zero)',
    ];
  }
  const { total, origins, internalCopySources } = counts;
  if (origins.length === 0) return ['Characters by origin: no record'];
  const counted = ({ inserted, remaining }: CharacterCount): string =>
    `${inserted.toLocaleString()} inserted, ${remaining.toLocaleString()} left in the answer`;
  const lines = ['Characters by origin:', `  Total: ${counted(total)}`];
  for (const entry of origins) {
    lines.push(`  ${CHARACTER_ORIGIN_LABELS[entry.origin]}: ${counted(entry)}`);
    if (entry.origin !== 'internalCopy') continue;
    const { external, unknown } = internalCopySources;
    lines.push(`    originally from outside: ${counted(external)}`);
    if (unknown.inserted > 0) lines.push(`    original unknown: ${counted(unknown)}`);
  }
  return lines;
}

/** 区間のイベントが、どの署名 cp の発行より後で、どの発行より前に記録されたか。時刻は proof 由来 */
function formatIssueInterval({
  fromEventIndex,
  toEventIndex,
  issuedAfter,
  issuedBefore,
}: CheckpointIssueInterval): string {
  const events =
    fromEventIndex === toEventIndex ? `Event #${fromEventIndex}` : `Events #${fromEventIndex}-#${toEventIndex}`;
  const bounds = [
    issuedAfter &&
      `after signed checkpoint #${issuedAfter.checkpointIndex} was issued (${safe(issuedAfter.serverTimestamp)})`,
    issuedBefore &&
      `before signed checkpoint #${issuedBefore.checkpointIndex} was issued (${safe(issuedBefore.serverTimestamp)})`,
  ].filter((bound) => bound !== null);
  return bounds.length > 0
    ? `  ${events}: recorded ${bounds.join(' and ')}`
    : `  ${events}: not known to be before or after any signed checkpoint was issued`;
}

/**
 * 署名 cp を受け取った記録から読める時刻の範囲 (#1147)。値は shared の `summarizeCheckpointReceipts` のものだけで、ここで
 * 数え直さない。書くのは「A の発行より後、B の発行より前」だけで、その間に何をしていたか・なぜ空いたかは書かない (分からない)。
 * 判定にも exit code にも影響しない。「この版では記録しない」「記録が無い」「検査を通らなかった」を別の言葉で出す。
 */
function formatCheckpointReceipts(receipts: CheckpointReceiptSummary): string[] {
  const label = 'Checkpoint receipts:';
  if (receipts.status === 'not-recorded-by-spec') {
    return [`${label} not recorded by this proof version (this does not mean zero)`];
  }
  if (receipts.status === 'check-failed') {
    return [`${label} not shown (the proof did not pass the hash chain check or the signed checkpoint check)`];
  }
  if (receipts.status === 'no-record') return [`${label} no record`];

  const { count, intervals, missingCheckpointEventIndexes, untrustedEnvironmentEventIndexes } = receipts;
  const shown = displayedIssueIntervals(intervals);
  const lines = [`${label} ${count}`, ...shown.map(formatIssueInterval)];
  if (shown.length < intervals.length) {
    lines.push(
      `  (only the ${shown.length} ranges with the longest time between two issues, out of ${intervals.length}; --result-json has all of them)`
    );
  }
  if (missingCheckpointEventIndexes.length > 0) {
    lines.push(
      `  ${missingCheckpointEventIndexes.length} receipt(s) not counted as a lower bound: their signed checkpoint is not in the proof`
    );
  }
  if (untrustedEnvironmentEventIndexes.length > 0) {
    lines.push(
      `  ${untrustedEnvironmentEventIndexes.length} receipt(s) not counted as a lower bound: their signed checkpoint is signed by a key of an environment that this verifier does not trust`
    );
  }
  return lines;
}

/**
 * typing-proof@2 で増えた記録のセクション (#1145)。値は shared の `summarizeRecordedOperations` のものだけで、ここで数え直さない。
 * 中立な記述で、判定にも exit code にも影響しない。「この版では記録しない」「記録が無い」「不明」「検査を通らなかった」を
 * 別の言葉で出す (ADR-0068 の決定 3: 足りない記録を、不正の証拠に見せない)。
 */
function formatRecordedOperations(operations: RecordedOperations): string[] {
  const lines = ['', c('cyan', '--- Recorded operations ---')];
  if (operations.status === 'not-recorded-by-spec') {
    lines.push(
      'Not recorded by this proof version: character origins, edit causes, find and replace, failed screenshots, environment re-checks (this does not mean zero)'
    );
    return lines;
  }
  if (operations.status === 'chain-check-failed') {
    lines.push('Not shown: the proof did not pass the hash chain check.');
    return lines;
  }

  const counted = ({ edits, insertedChars }: { edits: number; insertedChars: number }): string =>
    `${edits.toLocaleString()} edit(s), +${insertedChars.toLocaleString()} chars`;
  lines.push(...formatCharacterOrigins(operations.characterOrigins));
  lines.push(operations.editCauses.length > 0 ? 'Edits by cause:' : 'Edits by cause: no record');
  for (const cause of operations.editCauses) lines.push(`  ${EDIT_CAUSE_LABELS[cause.kind]}: ${counted(cause)}`);
  if (operations.replacementSources.length > 0) {
    lines.push('Text put in by replacing:');
    for (const entry of operations.replacementSources) {
      lines.push(`  ${TEXT_SOURCE_LABELS[entry.source]}: ${counted(entry)}`);
    }
  }

  const { findReplace, unrecordedReplacements, screenshotFailures, lastEnvironmentProbe } = operations;
  const hasFindReplace = findReplace.length > 0 || unrecordedReplacements.length > 0;
  lines.push(hasFindReplace ? 'Find and replace:' : 'Find and replace: no record');
  for (const entry of findReplace) lines.push(formatFindReplace(entry));
  for (const { eventIndexes } of unrecordedReplacements) {
    lines.push(
      `  Replace: no record of what was replaced with what (${eventIndexes.length} edit(s)) @ event ${eventIndexes[0]}`
    );
  }

  const reasons = screenshotFailures.reasons.map((r) => `${SCREENSHOT_FAILURE_LABELS[r.reason]} ${r.count}`);
  lines.push(
    `Failed screenshots: ${screenshotFailures.count > 0 ? `${screenshotFailures.count} (${reasons.join(', ')})` : 'no record'}`
  );
  lines.push(
    `Last environment check: ${
      lastEnvironmentProbe
        ? `${formatDurationMs(lastEnvironmentProbe.elapsedMs)} after the start, ${PROBE_TRIGGER_LABELS[lastEnvironmentProbe.trigger]}, ${PROBE_STATUS_LABELS[lastEnvironmentProbe.status]} @ event ${lastEnvironmentProbe.eventIndex}`
        : 'no record'
    }`
  );
  const { typingAssist } = operations;
  lines.push(
    `Typing aids: ${
      typingAssist
        ? TYPING_ASSIST_ITEMS.map(
            (item) => `${TYPING_ASSIST_LABELS[item]} ${ASSIST_STATE_LABELS[typingAssist[item]]}`
          ).join('; ')
        : 'no record'
    }`
  );
  return lines;
}

const ALLOW_STAGING_HINT = 'pass --allow-staging-keys to count staging keys';
const ALLOW_BETA_HINT = 'pass --allow-beta-keys to count beta keys';

/**
 * 信頼しない環境の鍵の証拠を数えるためのフラグの案内 (#321 / #845)。beta の鍵は `--allow-beta-keys`、それ以外は
 * `--allow-staging-keys`。両方が混じるときは両方を出す (片方のフラグではもう片方の鍵は数えない)。
 */
function allowKeysHint(keys: readonly UntrustedEnvironmentKey[]): string {
  const hints = keys.map((k) => (k.environment === 'beta' ? ALLOW_BETA_HINT : ALLOW_STAGING_HINT));
  return [...new Set(hints)].join('; ');
}

/**
 * 信頼しない環境の鍵の書き出し (#321)。例: `a staging key (tcp-202606-0e46c9)`。keyId と環境は registry の値だが、
 * 出力の流儀にそろえて `safe()` を通す。環境の無いエントリ (JSON の registry) は `an unlabeled key`。
 */
function describeUntrustedKeys(keys: readonly UntrustedEnvironmentKey[]): string {
  const environments = [...new Set(keys.map((k) => k.environment ?? 'unlabeled'))];
  const label = environments.length === 1 ? environments[0]! : environments.join('/');
  const article = /^[aeiou]/.test(label) ? 'an' : 'a';
  return `${article} ${safe(label)} key (${keys.map((k) => safe(k.keyId)).join(', ')})`;
}

/**
 * `Root anchor: UNTRUSTED` 行の括弧内 (#329)。改ざんの判定ではないので「開始時刻の根拠が無い」側の
 * 言い方にそろえる。registry が古い可能性に触れるのは未知の keyId のときだけ。
 */
function describeRootAnchorFailure(failure: RootAnchorFailure): string {
  switch (failure.code) {
    case 'token-unknown-key':
      return `session start token key ${safe(failure.keyId)} is unknown to this verifier — its registry may be outdated; update verify-cli`;
    case 'token-fingerprint-mismatch':
      return 'session start token was issued for another device fingerprint — start time not server-anchored';
    case 'token-invalid':
      return 'session start token could not be verified — start time not server-anchored';
  }
}

/** `PoSW:` の行。PoSW の無い仕様では、成功とも失敗とも読ませないよう行ごと出さない。 */
function formatPoswCheck({ status, specIterations }: PoswCheckSummary): string | null {
  if (status === 'not-applicable' || specIterations === null) return null;
  const label = {
    pass: c('green', 'VERIFIED'),
    fail: c('red', 'FAILED'),
    skipped: c('yellow', 'SKIPPED (fast mode)'),
    'not-reached': c('yellow', 'NOT CHECKED (an earlier check failed)'),
  }[status];
  return `PoSW:        ${specIterations.toLocaleString()} iterations/event — ${label}`;
}

/** 総合 FAILED の理由 */
function formatFailureReasons(result: VerificationOutput): string[] {
  const lines: string[] = [];
  // proof 自体は健全で exam 束縛だけが失敗したとき、チェーンの (成功) メッセージを
  // 「Error:」として出すと誤解を招く。その場合は exam 束縛の理由を出す。
  const examBindingFailedOnly =
    result.metadataValid && result.chainValid && !!result.exam?.binding && !result.exam.binding.valid;
  // #217: スクショ改ざんも同じ形の矛盾を起こす (チェーン健全 → errorMessage は成功文字列のまま、
  // 総合 valid だけが screenshotsValid で false になる)。改ざん枚数を失敗理由として出す。
  const tamperedShots = result.screenshots?.tampered ?? 0;
  const screenshotsFailedOnly = result.metadataValid && result.chainValid && tamperedShots > 0;
  const submissionFailure = result.submission?.severity === 'failure' ? result.submission.pair : undefined;
  const submissionFailedOnly = result.metadataValid && result.chainValid && submissionFailure !== undefined;
  if (examBindingFailedOnly || screenshotsFailedOnly || submissionFailedOnly) {
    // 両方落ちることもある (exam proof の ZIP でスクショも改ざん) ので、片方に潰さず両方出す。
    if (examBindingFailedOnly) {
      lines.push(c('red', `  Exam binding failed: ${safe(result.exam!.binding!.reason ?? 'see section below')}`));
    }
    if (screenshotsFailedOnly) {
      lines.push(
        c(
          'red',
          `  Screenshots failed: ${tamperedShots}/${result.screenshots!.total} tampered — hash mismatch or not backed by the chain`
        )
      );
    }
    if (submissionFailedOnly) {
      lines.push(c('red', `  Submission failed: ${describeSubmissionFailure(submissionFailure!)}`));
    }
  } else {
    if (result.errorMessage) {
      // 検証失敗の理由には proof 由来の値が埋め込まれる (`got ${claimed[key]}` など)。
      lines.push(c('red', `  Error: ${safe(result.errorMessage)}`));
    }
    if (result.errorAt !== undefined) {
      lines.push(c('red', `  Failed at event: ${safe(result.errorAt)}`));
    }
    if (submissionFailure) {
      lines.push(c('red', `  Submission failed: ${describeSubmissionFailure(submissionFailure)}`));
    }
  }
  return lines;
}

/** 見出しと総合の合否、保証の範囲の注記 */
function formatVerdict(result: VerificationOutput): string[] {
  const lines = ['', c('bold', '=== TypedCode Proof Verification ==='), ''];
  if (result.valid) {
    lines.push(c('green', '\u2713 Verification PASSED'));
  } else {
    lines.push(c('red', '\u2717 Verification FAILED'), ...formatFailureReasons(result));
  }

  // #214: fast モードは PoSW の反復再計算をスキップする (spec §8.2)。PoSW 行だけの注記だと
  // 「PASSED」を見た採点者が逐次作業まで検証済みと読む。合否の直下で保証の範囲を明示する。
  if (result.poswSkipped) {
    lines.push(c('yellow', '  ! fast mode: PoSW was NOT recomputed — sequential work is unverified'));
    lines.push(c('dim', '    Re-run with --mode full to verify the PoSW iterations.'));
  }
  lines.push('');
  return lines;
}

function formatDetails(result: VerificationOutput): string[] {
  const lines = [c('cyan', '--- Details ---')];
  if (result.language) {
    lines.push(`Language:        ${proofLanguageLabel(result.language)}`);
  }
  // 新仕様 (typing-proof@N。#933): 仕様と、チェーンに記録された言語の切り替えの履歴。legacy の出力は変えない
  if (result.spec && result.spec !== 'legacy-typing-proof@1.2.0') {
    lines.push(`Spec:            ${result.spec}`);
    lines.push(...formatLanguageHistory(result.languageHistory ?? null));
  }
  lines.push(`Total Events:    ${result.eventCount.toLocaleString()}`);
  lines.push(`Verify Duration: ${result.duration.toFixed(1)}s`);
  lines.push('');
  return lines;
}

/** 検査の結果。`evaluated` が false なら検査を実施していない (#995) */
function formatChecks(result: VerificationOutput, evaluated: boolean): string[] {
  const lines = [c('cyan', '--- Checks ---')];
  const check = (ok: boolean): string => (evaluated ? passFail(ok) : c('yellow', NOT_EVALUATED));
  lines.push(`Metadata:    ${check(result.metadataValid)}`);
  lines.push(`Hash Chain:  ${check(result.chainValid)}`);

  if (!evaluated) {
    lines.push(`Pure Typing: ${c('yellow', NOT_EVALUATED)}`);
  } else if (result.isPureTyping) {
    lines.push(`Pure Typing: ${c('green', 'YES')} (no paste/drop detected)`);
  } else {
    const origin = inputOriginOf(false, result.processSummary);
    const reason = origin === 'external' ? '' : ` (${INPUT_ORIGIN_LABELS[origin]})`;
    lines.push(`Pure Typing: ${c('yellow', 'NO')}${reason}`);
    if (result.pasteEvents > 0) {
      lines.push(`  - Paste events: ${result.pasteEvents}`);
    }
    if (result.dropEvents > 0) {
      lines.push(`  - Drop events: ${result.dropEvents}`);
    }
  }
  const verifiedPastes = result.processSummary?.verifiedInternalPasteCount ?? 0;
  if (evaluated && verifiedPastes > 0) {
    lines.push(`  - Internal pastes whose source text is in this proof: ${verifiedPastes}`);
  }

  const poswLine = result.poswCheck && formatPoswCheck(result.poswCheck);
  if (poswLine) lines.push(poswLine);

  if (result.mode) {
    lines.push(`Mode:        ${result.mode}`);
  }
  return lines;
}

/**
 * root のサーバアンカー (ADR-0017)。exam は独自の T0 束縛を持つため表示しない。検査していない proof (`evaluated` が false) では、
 * 署名チェックポイントの行もここで NOT EVALUATED と出す。
 */
function formatRootAnchor(result: VerificationOutput, evaluated: boolean): string[] {
  const lines: string[] = [];
  if (!evaluated) {
    lines.push(`Root anchor: ${c('yellow', NOT_EVALUATED)}`);
    lines.push(`Anchoring:   ${c('yellow', NOT_EVALUATED)}`);
  } else if (!result.exam?.present) {
    if (result.rootAnchored) {
      lines.push(`Root anchor: ${c('green', 'VERIFIED')} (server-anchored chain root)`);
    } else if (result.rootAnchorFailure) {
      // #329: token はあるが検証できない。「token が無い」と出すと事実に反する。keyId は proof 由来。
      lines.push(`Root anchor: ${c('red', 'UNTRUSTED')} (${describeRootAnchorFailure(result.rootAnchorFailure)})`);
    } else if (result.rootAnchorUntrustedKey) {
      // #321: token は正しく署名されているが、信頼しない環境 (staging / beta) の鍵。改ざんでも失敗でもない。
      lines.push(
        `Root anchor: ${c('yellow', 'unanchored')} (session start token is signed by ${describeUntrustedKeys([result.rootAnchorUntrustedKey])} — not counted as a time anchor; ${allowKeysHint([result.rootAnchorUntrustedKey])})`
      );
    } else {
      lines.push(`Root anchor: ${c('yellow', 'unanchored')} (no session start token — offline fabrication possible)`);
    }
  }
  return lines;
}

/** 署名チェックポイント (時刻のアンカー) */
function formatSignedCheckpoints(sc: SignedCheckpointsVerificationResult): string[] {
  const lines: string[] = [];
  if (!sc.anchored && sc.untrustedKeys && sc.untrustedKeys.length > 0) {
    // #321: 署名 cp は検査を通ったが、信頼しない環境 (staging / beta) の鍵。時刻証拠に数えない (失敗ではない)。
    lines.push(
      `Anchoring:   ${c('yellow', 'unavailable')} (signed checkpoints are signed by ${describeUntrustedKeys(sc.untrustedKeys)} — not counted as time anchors; ${allowKeysHint(sc.untrustedKeys)})`
    );
  } else if (!sc.anchored) {
    lines.push(`Anchoring:   ${c('yellow', 'unavailable')} (no signed checkpoints)`);
  } else if (sc.valid) {
    const cov = sc.coverage;
    const pct = (cov.coverageRatio * 100).toFixed(1);
    // 最終署名の位置 (#295)。valid 分岐なので eventIndex は検証済みの整数。
    const lastSigned = cov.lastSignedEventIndex !== null ? `, last signed event #${cov.lastSignedEventIndex}` : '';
    lines.push(
      `Anchoring:   ${c('green', 'VERIFIED')} (${cov.signedCount} signed checkpoints, ${pct}% coverage${lastSigned})`
    );
    // 未署名の末尾 (#295): 最後の署名 cp より後のイベントはサーバ時刻の上界を持たない。
    // Timeline が ANCHORED にならない理由をここで示す (判定は shared の deriveAssurance)。
    if (cov.unsignedTailEvents > 0) {
      lines.push(
        c(
          'yellow',
          `  ! ${cov.unsignedTailEvents} trailing events are not covered by a signed checkpoint (unsigned tail)`
        )
      );
    }
    // post-hoc はイベント時刻 (ハッシュ対象) とサーバ時刻の照合で判定する (#320)。
    if (sc.temporal?.postHocSuspected) {
      const leadSec = (sc.temporal.maxEventLeadMs / 1000).toFixed(0);
      lines.push(
        c(
          'yellow',
          `  ! Post-hoc batch signing suspected (event time ran ${leadSec}s ahead of server time; tolerance max(60s, 1%))`
        )
      );
    }
    // anchoring 密度 (ADR-0016): 主張イベント数/時間に対する署名 cp の間隔。サーバ時刻の空白は、
    // イベント時刻で説明できない分 (無操作は数えない) と、署名で挟まれていないイベントの時刻の幅で見る (#320)。
    if (sc.density) {
      const unexplainedSec = (sc.density.maxUnexplainedGapServerMs / 1000).toFixed(0);
      const unanchoredSec = (sc.density.maxUnanchoredEventSpanMs / 1000).toFixed(0);
      lines.push(
        c(
          'dim',
          `  Density: max gap ${sc.density.maxGapEvents} events / ${unexplainedSec}s unexplained server time / ${unanchoredSec}s unanchored event time, first anchor @ event ${sc.density.firstAnchorEventIndex}`
        )
      );
      if (sc.density.sparse) {
        lines.push(c('yellow', '  ! Anchoring is sparse for the claimed session (few/late signed checkpoints)'));
      }
    }
    if (sc.details.some((d) => d.warning === 'key-revoked-but-trusted-by-time')) {
      lines.push(c('yellow', '  ! Some envelopes signed with a key that was later revoked'));
    }
  } else {
    // reason には proof 由来の keyId / algorithm が埋め込まれる。
    lines.push(`Anchoring:   ${c('red', 'FAILED')} ${sc.reason ? safe(sc.reason) : ''}`);
  }
  return lines;
}

/**
 * スクリーンショット検証 (#147): Web と同一の shared 実装で突合した結果。未検査 (JSON 単体入力) は明示して overclaim を防ぐ。
 */
function formatScreenshots(ss: ScreenshotVerificationSummary | undefined): string[] {
  const lines: string[] = [];
  if (ss) {
    if (ss.tampered > 0) {
      lines.push(
        `Screenshots: ${c('red', 'FAILED')} (${ss.tampered}/${ss.total} tampered — hash mismatch or not backed by the chain)`
      );
    } else if (ss.total > 0 || ss.chainOnly > 0) {
      const ok = ss.missing === 0 && ss.chainOnly === 0;
      lines.push(
        `Screenshots: ${ok ? c('green', 'VERIFIED') : c('yellow', 'PARTIAL')} (${ss.verified}/${ss.total} verified)`
      );
    }
    if (ss.missing > 0) {
      lines.push(c('yellow', `  ! ${ss.missing} image(s) listed in the manifest are missing from the ZIP`));
    }
    if (ss.chainOnly > 0) {
      lines.push(
        c(
          'yellow',
          `  ! ${ss.chainOnly} screenshot hash(es) recorded in the chain have no manifest entry (screenshots may have been stripped)`
        )
      );
    }
  } else {
    lines.push(c('dim', 'Screenshots: not checked (provide the export ZIP to verify screenshots)'));
  }
  return lines;
}

/** 分析層 (ADR-0009): 検証とは別軸の advisory。判定ではないことを明示する。 */
function formatAnalysis(
  analysis: AnalysisReport,
  intervals: CoverageIntervalSummary | undefined,
  evaluated: boolean
): string[] {
  const lines: string[] = [];
  lines.push('');
  lines.push(c('cyan', '--- Analysis (advisory) ---'));
  lines.push(c('dim', 'Heuristic, not a verdict — for human review only.'));
  // #1320: 検査していない proof の記録は確かめていないので、分析器が終わっていても「手掛かりなし」と言わない
  if (!evaluated) {
    lines.push(
      `Analysis:    ${c('yellow', NOT_EVALUATED)}  ${c('dim', '(no check was run, so anything below was read from unchecked records)')}`
    );
  }
  // #301: 分析器の失敗・期限切れ・不正な出力を「手掛かりなし」と区別して出す。
  // analyzerStatus の無い旧形式は「分析できたか不明」なので、ok とは数えない。
  const statuses = Object.entries(analysis.analyzerStatus ?? {});
  const unavailable = statuses.filter(([, s]) => s.status !== 'ok');
  if (unavailable.length > 0) {
    // id と message は外部 `--analyzer` が決められる = 未信頼。
    const list = unavailable.map(([id, s]) => `${safe(id)} (${safe(s.status)})`).join(', ');
    lines.push(c('yellow', `Analysis unavailable: ${list}`));
    for (const [id, s] of unavailable) {
      if (s.message) lines.push(c('dim', `  ${safe(id)}: ${safe(s.message)}`));
    }
  }
  const allOk = statuses.length > 0 && unavailable.length === 0;
  if (analysis.signals.length === 0) {
    // 「シグナルなし」と言えるのは、検査した proof で、全分析器が契約どおり終わったときだけ。
    if (!evaluated) {
      // 上の NOT EVALUATED の行だけにする
    } else if (allOk) {
      lines.push('No analysis signals.');
    } else if (unavailable.length < statuses.length) {
      lines.push('No analysis signals from the analyzers that completed.');
    }
  } else {
    const pct = (analysis.reviewPriority * 100).toFixed(0);
    lines.push(`Review priority: ${pct}%`);
    for (const s of analysis.signals) {
      const tag =
        s.severity === 'review'
          ? c('yellow', 'REVIEW')
          : s.severity === 'notice'
            ? c('yellow', 'NOTICE')
            : c('dim', 'INFO');
      // signal の文言は proof 由来に加え、外部 `--analyzer` (ADR-0023) の出力も入る = 未信頼。
      lines.push(`  [${tag}] ${safe(s.dimension)}: ${safe(s.summary)}`);
      // 証拠リンク (ADR-0009 で必須): 人間が当該イベントを検分できるよう event index を出す。
      for (const ev of s.evidence) {
        const range =
          ev.toEventIndex !== undefined && ev.toEventIndex !== ev.fromEventIndex
            ? `events ${ev.fromEventIndex}–${ev.toEventIndex}`
            : `event ${ev.fromEventIndex}`;
        lines.push(c('dim', `      evidence: ${range}${ev.note ? ` (${safe(ev.note)})` : ''}`));
      }
    }
  }
  if (analysis.coverage) lines.push(...formatAnalysisCoverage(analysis.coverage));
  if (intervals?.status === 'failed') {
    lines.push('Input by interval: could not be counted. This does not mean there is nothing to look at.');
  }
  return lines;
}

/** proof 1 件の結果。節を順に並べるだけで、節の中身は `format*` が持つ */
export function formatResult(result: VerificationOutput): string {
  // #995: 対応していない版・仕様と構造不正は検査していない。FAIL (検査が落ちた) と読ませない
  const evaluated = result.support.status === 'supported';
  const lines = formatVerdict(result);

  // 三層保証語彙 (ADR-0020): PASS/FAIL の直下で「何がどの強さで保証されているか」を先に示す。
  if (result.assurance) lines.push(...formatAssurance(result.assurance, result.processSummary), '');

  lines.push(...formatDetails(result));
  lines.push(...formatChecks(result, evaluated));
  lines.push(...formatRootAnchor(result, evaluated));
  if (evaluated && result.signedCheckpoints) lines.push(...formatSignedCheckpoints(result.signedCheckpoints));
  // #1147: 署名 cp を受け取った記録から読める時刻の範囲。署名 cp の節の続きに、判定とは別に出す。
  if (result.checkpointReceipts) lines.push(...formatCheckpointReceipts(result.checkpointReceipts));
  // #933 / #939: 新仕様 (typing-proof@N) の結果に post-hoc (事後の一括署名) の照合が無いときだけ (安全網)、時刻アンカーは partial 止まり
  if (result.temporalCapped) {
    lines.push(c('yellow', '  ! post-hoc batch-signing check result is not available — timeline is capped at partial'));
  }
  lines.push(...formatScreenshots(result.screenshots));

  // 提出物の照合 (#293): 同梱ソースと proof.content。未検査 (JSON 単体入力) は明示して overclaim を防ぐ。
  lines.push(...formatSubmission(result.submission));

  // 受理ポリシー (#296): 整合性の Checks とは分けて、立てた要件と違反を出す。
  lines.push(...formatAcceptancePolicy(result.policy));
  lines.push(...formatMonitoring(result.monitoring));
  lines.push(...formatSeb(result.seb));
  lines.push(
    ...formatInputConditions(
      result.inputConditions,
      result.policy?.inputConditionsApplied?.requireInputConditions === true
    )
  );

  // 試験モード (ADR-0006): exam ブロックがあれば束縛検証セクションを出す。
  if (result.exam) lines.push(...formatExamSection(result.exam));

  // プロセス要約 (Phase 8 W3): 制作過程の中立な記述。採点者が 30 秒で掴むための要約。
  if (result.processSummary) lines.push(...formatProcessSummary(result.processSummary));
  if (result.recordedOperations) lines.push(...formatRecordedOperations(result.recordedOperations));
  if (result.analysis) lines.push(...formatAnalysis(result.analysis, result.coverageIntervals, evaluated));

  lines.push('');
  return lines.join('\n');
}

/** 打鍵の試料の状態の読み方 (#721)。足りないことを「見て何も無かった」と読ませない。 */
const KEYSTROKE_SAMPLE_NOTES: Record<KeystrokeSampleStatus, string> = {
  'not-evaluated': 'typing rhythm not evaluated (no keystrokes recorded, or too few events)',
  insufficient: 'too few, typing rhythm not evaluated',
  sufficient: 'enough to evaluate typing rhythm',
};

/**
 * 分析の材料がどれだけあったか (#721)。所見でも判定でもないので色を付けず、exit code にも影響しない。
 * `coverage` の無いレポートでは呼ばない (不明であって「十分」ではない)。
 */
function formatAnalysisCoverage({ keystrokeSamples, editEvidence }: AnalysisCoverage): string[] {
  const lines = [
    `Keystroke samples: ${keystrokeSamples.dwellSamples} of ${keystrokeSamples.requiredDwellSamples} needed — ${KEYSTROKE_SAMPLE_NOTES[keystrokeSamples.status]}`,
    `Inserted chars: ${editEvidence.insertedChars} — keystrokes ${editEvidence.keystrokeChars}, completion/brackets ${editEvidence.editorAssistChars}, IME ${editEvidence.imeChars}, paste/bulk/undo ${editEvidence.recordedSeparatelyChars}, not matched ${editEvidence.unattributedChars} (${editEvidence.unattributedEdits} edits)`,
  ];
  if (editEvidence.unattributedEdits > 0) {
    lines.push(
      c(
        'dim',
        '  Not matched is not misconduct: mouse-accepted completions, voice input and assistive tech land there too.'
      )
    );
  }
  return lines;
}

/**
 * ZIP 内の proof ごとの見出し (複数 proof のときだけ出る)。
 *
 * ファイル名は **ZIP エントリ名** = 攻撃者が自由に決められる文字列 (#266)。整形を `cli.ts` の
 * `console.log` に置いたままだとテストを当てられないので、出力の組み立てはここに寄せる。
 */
export function formatProofHeader(filename: string): string {
  return `\n=== ${safe(filename)} ===`;
}

/**
 * ZIP 内の `*_proof.json` が proof として読めなかったときの 1 行 (#292)。
 * 理由は shared が返すコードで、未信頼の文字列は含まないが、出力の形は他の失敗行と揃える。
 */
export function formatUnreadableProof(reason: ProofExtractionFailureReason): string {
  const text = reason === 'invalid-json' ? 'invalid JSON' : 'valid JSON but not a proof (no "proof" object)';
  return c('red', `✗ Could not read proof: ${text}`);
}

/**
 * 複数 proof の合否一覧。
 *
 * 採点運用はこの `✓` 行を grep する。エントリ名に改行を仕込まれても**行数が entries.length + 1
 * のまま**であることが不変条件で、`output.test.ts` がそれを固定する (#266)。
 */
export function formatMultiSummary(entries: ReadonlyArray<{ filename: string; valid: boolean }>): string {
  const passed = entries.filter((e) => e.valid).length;
  const lines = [`\n=== Summary: ${passed}/${entries.length} proofs passed ===`];
  for (const e of entries) {
    lines.push(`  ${e.valid ? '✓' : '✗'} ${safe(e.filename)}`);
  }
  return lines.join('\n');
}

/**
 * エラー文言は ZIP エントリ名・proof の値・例外メッセージ由来の未信頼文字列を含みうるので、
 * `safe()` を通して端末制御文字を除去する (#339)。着色は `safe()` の外側で行う。
 */
export function printError(message: string): void {
  console.error(c('red', `Error: ${safe(message)}`));
}

export function printUsage(): void {
  console.log(`
${c('bold', 'typedcode-verify')} - Verify TypedCode proof files

${c('cyan', 'Usage:')}
  typedcode-verify <file.json|file.zip>... [--mode <fast|audit|full>]
                   [--exam-package <file.tcexam>] [--submitted-at <ISO>]
                   [--class-package <file.tcclass>]
                   [--require-anchor-density] [--require-root-anchor]
                   [--require-signed-checkpoints] [--require-final-anchor]
                   [--require-input-conditions]
                   [--allow-staging-keys] [--allow-beta-keys]
                   [--analysis-json <out.json>] [--result-json <out.json>]
                   [--analysis-bundle <out.json>]
                   [--aggregate-bundle <out.json>]
                   [--analyzer <module>]... [--no-default-analyzers]
                   [--extract-sources <dir>]

${c('cyan', 'Arguments:')}
  file    Path to a proof file (.json) or exported archive (.zip). One or more
          may be given; every one is verified and options apply to all of them.
          An unreadable or invalid input counts as a failure (exit 1) without
          stopping the others.

${c('cyan', 'Options:')}
  --mode           Verification mode (default: full)
                   fast  - Skip PoSW recompute (tamper resistance only)
                   audit - unimplemented; currently equivalent to full (spec 6.1)
                   full  - Full PoSW verification
  --exam-package   Exam mode (ADR-0006): sealed problem package (.tcexam) to fully
                   verify the binding (signature, package hash, decrypted content).
                   Without it, only the self-contained exam root binding is checked.
  --submitted-at   Exam mode: submission timestamp (ISO 8601, e.g. Moodle submit time)
                   to evaluate the [releaseTime, deadline] time-box.
  --class-package  Class / assignment mode (ADR-0715, #1258): the original class package
                   (.tcclass) handed out to the students. For every proof, compares the
                   materials the export ZIP lists in attachments.json (names, sizes,
                   SHA-256) with the package and prints "--- Class materials ---":
                   match / mismatch / unlisted / problem-mismatch / not-applicable /
                   unidentified, plus the run outputs in outputs/ and whether they came
                   from the submitted source. The list is self-reported by the editor
                   and not covered by the proof: advisory, never affects the exit code.
                   If the package turns off typing aids (completion, auto-closing brackets,
                   auto-indentation), also compares that with what the proof declares.
                   If the package asks for SEB (Safe Exam Browser), also compares the SEB
                   records of the proof with its Config Keys.
  --require-anchor-density
                   Fail (exit 1) when signed checkpoints are too sparse for the claimed
                   session (ADR-0016) — e.g. a single end checkpoint anchoring a long
                   chain. Off by default (sparse anchoring is only a warning).
  --require-root-anchor
                   Fail (exit 1) when the chain root is not server-anchored (ADR-0017) —
                   i.e. no session start token (offline/degraded or old proof). Off by
                   default (unanchored root is only a warning). Exam proofs are exempt
                   ONLY when their binding is verified via --exam-package (#131); a
                   self-declared exam block alone does not bypass the gate.
  --allow-staging-keys
                   Count a session start token / signed checkpoints signed by a staging
                   key as time anchors (#321). Off by default: only production keys (and
                   local development keys) anchor the timeline, and staging-signed
                   evidence is reported as "unanchored" without failing the proof. Use it
                   only for proofs made against the staging deployment.
  --allow-beta-keys
                   The same for beta keys (#845): use it only for proofs made with the
                   beta release (https://beta.typedcode.dev). The two flags are
                   independent; neither one counts the other environment's keys.
  --require-signed-checkpoints
                   Fail (exit 1) when the proof has no signed checkpoint at all (#296).
                   Off by default (no signed checkpoint is only "Anchoring: unavailable").
  --require-final-anchor
                   Fail (exit 1) when the final event is not covered by a signed
                   checkpoint, i.e. the proof has an unsigned tail (#296). Avoid it for
                   long sessions: the editor re-acquires an expired signing token
                   (#682), but while that fails, while offline, or under clock skew an
                   honest submission may still miss its final signature.
  --require-screenshots
                   Fail (exit 1) unless every screenshot recorded in the proof's hash
                   chain is in the export ZIP with a matching hash (#722). A proof JSON
                   alone cannot be inspected and fails; so does a proof whose chain
                   records no capture. Images are attributed per proof: an image backed
                   only by another proof's chain does not count. Off by default (missing
                   or stripped screenshots are only a warning).
  --require-screen-share
                   Fail (exit 1) when the proof's hash chain records no screen share
                   start (sharing refused, never chosen, or opted out) (#722). Gaps in
                   sharing (stopped, resumed later) are listed under "--- Monitoring ---"
                   but do not fail the proof yet. Off by default. Missing monitoring
                   evidence is not a finding of misconduct; for students who need an
                   accommodation, do not use these two options.
  --require-seb    Fail (exit 1) unless the proof's SEB (Safe Exam Browser) records match a
                   Config Key of the exam package given with --exam-package (#1053).
                   Every result other than a match fails, each with its own code: no
                   record, a mismatching record, an exam opened outside SEB, and the cases
                   with nothing to compare (no exam package, a proof not bound to it, a
                   package that does not specify SEB, a spec other than typing-proof@2).
                   Off by default. A match is not proof that SEB was used: the Config Key
                   can be computed from the .seb file. A violation is not a finding of
                   misconduct either.
  --require-input-conditions
                   Fail (exit 1) unless the proof's records agree with the input conditions
                   of the exam package given with --exam-package (ADR-1017, #1324): text
                   pasted or dropped from outside although it is not allowed, a typing aid
                   recorded as on although it is turned off, and the cases that cannot be
                   confirmed (no exam package, a proof not bound to it, a spec other than
                   typing-proof@2, no record of the typing aids). A condition the package
                   does not specify, or allows, is never a violation. Off by default; the
                   comparison is then shown as advisory. A violation is not a finding of
                   misconduct.
                   The --require-* options form the acceptance policy: violations are
                   listed under "--- Acceptance policy ---", apart from tampering, and
                   are not evaluated for a proof that already failed verification.
  --analysis-json  Write the advisory analysis report (ADR-0009) for every verified
                   proof to the given file as JSON, for aggregation / evaluation
                   tooling. coverageIntervals splits the insertions by the evidence they
                   match, per interval between two signed checkpoints: places to look at
                   in the replay, not findings. Advisory only — never affects the exit code.
  --result-json    Write the verification verdict for every input to the given file as
                   JSON: { filename, valid, integrityValid, failedCheck, errorMessage,
                   rootAnchored, temporal, policyViolations }. failedCheck names the first
                   layer that failed (null when valid; 'unreadable' for inputs that could
                   not be verified, which are included). A proof whose version or spec this
                   verifier does not support fails with failedCheck 'version' and gets a
                   support field { status, code, declared }. recordedOperations carries what a
                   typing-proof@2 proof recorded about edits (the origins of the characters,
                   causes, find and replace, failed screenshots, the last environment check).
                   It contains the search terms and replacement texts the author entered, so
                   do not share the file outside the course. checkpointReceipts carries between
                   which two signed checkpoints each range of events was recorded (all ranges;
                   the text output lists only the longest ones). With --class-package,
                   classMaterials carries the comparison of the materials, the typing aids
                   (assist) and the SEB records (seb). Advisory — never affects the exit
                   code.
  --analysis-bundle
                   Write the Tier A analysis bundle (ADR-0024) for every proof:
                   content-free { processSummary, analysis, assurance } with NO
                   events / source / fingerprint. The input format for cohort
                   baselines (ADR-0025). Advisory — never affects the exit code.
                   Includes the proof filename, reflection notes and analyzer summaries:
                   for the course's own graders, do not share it outside the course.
  --aggregate-bundle
                   Write the Tier S aggregate bundle (ADR-0024, #304) for every proof:
                   numbers and categories only (allowlist) — no filename, free text,
                   analyzer id or event index. For research / cross-course aggregation;
                   also accepted by cohort baselines. Advisory — never affects the exit code.
  --analyzer       Load a custom analyzer (ADR-0009 / platform): an ES module that
                   exports a default / "analyzer" / "analyzers" Analyzer. Repeatable.
                   Runs alongside the built-in analyzers. Lets graders/researchers plug
                   their own analysis methods without forking. Advisory — never affects
                   the exit code.
  --no-default-analyzers
                   Disable the built-in analyzers and run only the --analyzer ones.
  --extract-sources
                   ZIP inputs: write, per proof, <dir>/<proof base name>/ with
                   submitted.<ext> (the bundled source, byte-for-byte), verified.<ext>
                   (proof.content, only when the hash chain verified) and report.json.
                   Written even when verification fails or the source mismatches. Never
                   overwrites an existing file (an existing directory is an error, exit
                   1) and never writes outside <dir>. Does not change the exit code.

${c('cyan', 'Examples:')}
  typedcode-verify proof.json
  typedcode-verify my-code.zip --mode fast
  typedcode-verify ALL_TC.zip --exam-package p1.tcexam
  typedcode-verify ALL_TC.zip --exam-package p1.tcexam --submitted-at 2026-06-06T01:00:00Z
  typedcode-verify ALL_TC.zip --class-package week-5.tcclass
  typedcode-verify proof.json --analyzer ./my-analyzer.mjs --analysis-json out.json

${c('cyan', 'Exit codes:')}
  0 - Verification passed
  1 - Verification failed or error
`);
}
