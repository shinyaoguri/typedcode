/**
 * 監視証拠の要約と、その opt-in の受理要件 (#722 / ADR-0061)。
 *
 * 画面共有と撮影の記録は、今まで warning (CLI) と表示 (Web) にしか効かなかった。採点者が
 * verify-cli の `--require-screenshots` / `--require-screen-share` を立てたときだけ、不足を ADR-0043 の
 * 受理ポリシーの違反 (`policy.violations`) として返す。既定は従来どおり warning だけで、Web は表示だけ。
 *
 * 守ること:
 * - **材料はその proof の検証済みチェーンだけ**: 画像の真正な記録は `screenshotCapture.imageHash`、共有の記録は
 *   `screenShareStart` / `screenShareStop` / `screenShareOptOut`。manifest や画像そのもの、自己申告の `proof.mode` は
 *   チェーンへの帰属が確かめられる範囲でしか数えない。呼び出し側は整合性が通った proof だけを渡す
 * - **帰属は proof ごと**: ZIP の画像はセッション単位で proof 横断なので、別の proof のチェーンにしか無い画像を
 *   この proof の証拠に数えない。画像 1 枚の存在で試験全体を監視済みとしない
 * - **JSON 単体は「検査できない」**: 画像を伴わない入力を「撮影 0 件」と混同しない (`inspectable: false`)
 * - **共有の空白は報告だけ**: どこまで許すかは、まだ決めていない (#724 の実測を材料に、別に決める)。それまでは、共有の
 *   記録が 1 件も無い proof だけを違反にし、途中の停止・再開までの空白・途中の optOut は `gaps` に理由つきで並べる
 * - **離脱と撮影の間隔は数えるだけ** (#724): `observation` は記録の有無を数えた中立の値で、違反にも reviewPriority にも
 *   使わない。離脱は資料の確認やウィンドウの操作でも起きる。撮影が付いていても、離脱先の画面が写っているとは限らない
 * - **不足は不正の認定ではない**: 違反は「要求された証拠水準に届かない」という検証結果で、受領・保存・救出を
 *   止める意味は持たない (#300 / ADR-0043)
 */

import type { AcceptancePolicyResult, AcceptancePolicyViolation, MonitoringPolicy } from './acceptancePolicy.js';
import { collectChainImageHashes, type ScreenshotEntryCheck } from './screenshotVerification.js';
import type { StoredEvent } from './types.js';

/** 共有していない区間の理由。 */
export type MonitoringGapReason =
  /** 区間の始まりから最初の共有の開始まで (共有を始めていない) */
  | 'before-start'
  /** 共有が止まってから、次の開始 (または区間の終わり) まで */
  | 'stopped'
  /** 共有なしを選んでから、次の開始 (または区間の終わり) まで */
  | 'opted-out';

/** `screenShareStop` の理由。チェーン由来の値を allowlist に落としたもの (shared 不変条件 11)。 */
export type MonitoringStopReason = 'user_stopped' | 'stream_ended' | 'error' | 'unknown';

/** 共有していない区間 1 つ。 */
export interface MonitoringGap {
  reason: MonitoringGapReason;
  /** `reason: 'stopped'` のときだけ: 停止の理由 */
  stopReason?: MonitoringStopReason;
  /** 空白の始まりのイベント番号 */
  fromEventIndex: number;
  /** 空白を閉じた共有の開始のイベント番号。区間の終わりまで共有が戻らなかったときは null */
  toEventIndex: number | null;
  /** 空白の長さ (ms。イベントの記録時刻の差) */
  durationMs: number;
}

/**
 * 「短い離脱」の上限 (ms)。復帰までがこれより短い離脱を短い離脱と数える (ちょうどは含まない)。editor の離脱中の
 * 繰り返し撮影が始まる 5 秒 (`ScreenCaptureService` の `focusLostDelayMs`) に合わせ、その撮影が届かない離脱を数える。
 * 分析器 focus-burst の 15 秒とは別の値で、そちらは変えない。
 */
export const SHORT_ABSENCE_MS = 5_000;

/**
 * 復帰の後に記録された撮影を、その離脱に付いたものと数える猶予 (ms)。復帰時の撮影は、最小間隔 (2 秒)・画像の変換と
 * 保存のぶん復帰より後に記録される。
 */
export const ABSENCE_CAPTURE_GRACE_MS = 5_000;

/**
 * 共有の記録がある間の、離脱と撮影の数え上げ (#724)。共有していない時間は `screenShare.gaps` が持つので、ここでは
 * 数えない (「共有していない」と「共有していたのに撮影が無い」を混ぜない)。評価する区間は `screenShare` と同じ。
 */
export interface MonitoringObservation {
  /** 共有中に始まった離脱 (`focusChange` の focused: false) の数 */
  absences: number;
  /** そのうち、共有中に復帰し、復帰までが `SHORT_ABSENCE_MS` 未満のもの。復帰の記録が無い離脱は含めない */
  shortAbsences: number;
  /** 短い離脱の長さの合計 (ms) */
  shortAbsenceTotalMs: number;
  /**
   * 離脱のうち、撮影の記録が 1 件も付いていないもの。付いたと数えるのは、離脱から復帰の `ABSENCE_CAPTURE_GRACE_MS` 後
   * まで (次の離脱・共有の終わりが先ならそこまで) に記録された撮影。契機の種類は問わない
   */
  absencesWithoutCapture: number;
  /**
   * 共有中に撮影の記録が無かった最長の時間 (ms)。共有の始まり・終わりと撮影の間も数える。共有の記録が無ければ null。
   * アイドル停止・リロードの間 (どちらも停止としては記録されない) も入る
   */
  longestCaptureIntervalMs: number | null;
}

/** proof 1 件分の監視証拠の要約。CLI と Web が同じこの値を出す (パリティ)。 */
export interface MonitoringEvidence {
  screenshots: {
    /** 画像を検査できたか。JSON 単体の入力 (画像が無い) は false */
    inspectable: boolean;
    /** ZIP の `screenshots/manifest.json` が 1 件以上の entry を挙げていたか (無い・空は false)。検査できないときは null */
    manifestPresent: boolean | null;
    /** その proof のチェーンが記録した撮影の数 (異なる imageHash の数) */
    chainRecorded: number;
    /** そのうち、画像がそろいハッシュが合ったもの */
    verified: number;
    /** そのうち、manifest に entry が無いもの (剥ぎ取り・manifest 欠損) */
    missingFromManifest: number;
    /** そのうち、manifest に entry はあるが画像が無いもの */
    missingImages: number;
    /** そのうち、画像のハッシュが合わないもの */
    tampered: number;
  };
  screenShare: {
    /** `screenShareStart` の数 (再開を含む) */
    starts: number;
    /** `screenShareStop` の数 */
    stops: number;
    /** `screenShareOptOut` の数 */
    optOuts: number;
    /** 評価した区間の始まりのイベント番号 (`examOpened` があればそこ、無ければ 0) */
    windowFromEventIndex: number;
    /** 評価した区間の終わりのイベント番号 (最後のイベント)。イベントが無ければ null */
    windowToEventIndex: number | null;
    /** 評価した区間の長さ (ms) */
    windowDurationMs: number;
    /** 区間のうち共有の記録があった長さ (ms) */
    sharedMs: number;
    /** 共有していない区間。長さ 0 の区間は含めない */
    gaps: MonitoringGap[];
  };
  /** 共有の記録がある間の離脱と撮影の間隔 (#724) */
  observation: MonitoringObservation;
}

/**
 * 画像の検査結果。`undefined` は「検査できない」(JSON 単体の入力)。ZIP / フォルダは、manifest が無くても
 * `{ entries: [], manifestPresent: false }` で渡す (チェーンが記録した画像が全部欠けている、と数える)。
 */
export interface MonitoringScreenshotInput {
  entries: readonly ScreenshotEntryCheck[];
  /**
   * manifest が 1 件以上の entry を挙げていたか。manifest が無い ZIP と、entry が 0 件の manifest は区別しない
   * (Web は読み込んだ画像の一覧しか持たず、両者を見分けられない。CLI と Web で値を揃えるため。#722)。
   * 組み立ては `toMonitoringScreenshotInput` で行う。
   */
  manifestPresent: boolean;
}

/** ZIP / フォルダの画像の判定から、監視証拠の要約に渡す入力を作る (CLI と Web の唯一の組み立て方)。 */
export function toMonitoringScreenshotInput(entries: readonly ScreenshotEntryCheck[]): MonitoringScreenshotInput {
  return { entries, manifestPresent: entries.length > 0 };
}

export const SCREENSHOTS_NOT_INSPECTABLE_MESSAGE =
  'Screenshots are required but could not be inspected (a proof JSON alone carries no images; provide the export ZIP)';
export const SCREENSHOTS_NOT_RECORDED_MESSAGE =
  'Screenshots are required but the hash chain records no screenshot capture for this proof';
export const SCREENSHOTS_MISSING_MESSAGE =
  'Screenshots are required but some images recorded in the hash chain are not in the export';
export const SCREENSHOTS_TAMPERED_MESSAGE =
  'Screenshots are required but some images recorded in the hash chain do not match their recorded hash';
export const SCREEN_SHARE_NOT_RECORDED_MESSAGE =
  'Screen sharing is required but the hash chain records no screen share start for this proof';
export const SCREEN_SHARE_OPTED_OUT_MESSAGE =
  'Screen sharing is required but the hash chain records an opt-out and no screen share start for this proof';

/** 任意の options から監視の 2 要件だけを取り出し、未指定を false に倒す。 */
export function normalizeMonitoringPolicy(policy: MonitoringPolicy): Required<MonitoringPolicy> {
  return {
    requireScreenshots: policy.requireScreenshots === true,
    requireScreenShare: policy.requireScreenShare === true,
  };
}

/** 監視の要件を 1 つでも立てたか。 */
export function hasMonitoringPolicy(policy: MonitoringPolicy): boolean {
  return policy.requireScreenshots === true || policy.requireScreenShare === true;
}

function toStopReason(value: unknown): MonitoringStopReason {
  return value === 'user_stopped' || value === 'stream_ended' || value === 'error' ? value : 'unknown';
}

function timestampOf(event: StoredEvent | undefined): number {
  const ts = (event as { timestamp?: unknown } | undefined)?.timestamp;
  return typeof ts === 'number' && Number.isFinite(ts) ? ts : 0;
}

function summarizeScreenShare(events: readonly StoredEvent[]): MonitoringEvidence['screenShare'] {
  let starts = 0;
  let stops = 0;
  let optOuts = 0;
  const examOpenedIndex = events.findIndex((e) => e?.type === 'examOpened');
  const windowFrom = Math.max(examOpenedIndex, 0);
  const lastIndex = events.length - 1;
  const windowTo = lastIndex >= 0 ? lastIndex : null;
  const windowDurationMs =
    windowTo === null ? 0 : Math.max(0, timestampOf(events[windowTo]) - timestampOf(events[windowFrom]));

  const gaps: MonitoringGap[] = [];
  // 共有していない状態の始まり。初めは区間の始まりから「まだ始めていない」
  let inactive: { index: number; reason: MonitoringGapReason; stopReason?: MonitoringStopReason } | null = {
    index: 0,
    reason: 'before-start',
  };

  const closeGap = (toIndex: number | null): void => {
    if (!inactive || windowTo === null) return;
    const from = Math.max(inactive.index, windowFrom);
    const to = toIndex === null ? windowTo : toIndex;
    // 区間より前で閉じた空白・長さ 0 の空白は数えない
    if (to < windowFrom || to <= from) return;
    gaps.push({
      reason: inactive.reason,
      ...(inactive.stopReason !== undefined ? { stopReason: inactive.stopReason } : {}),
      fromEventIndex: from,
      toEventIndex: toIndex,
      durationMs: Math.max(0, timestampOf(events[to]) - timestampOf(events[from])),
    });
  };

  events.forEach((event, index) => {
    switch (event?.type) {
      case 'screenShareStart':
        starts++;
        closeGap(index);
        inactive = null;
        break;
      case 'screenShareStop':
        stops++;
        if (!inactive) {
          inactive = {
            index,
            reason: 'stopped',
            stopReason: toStopReason((event.data as { reason?: unknown } | null | undefined)?.reason),
          };
        }
        break;
      case 'screenShareOptOut':
        optOuts++;
        // 共有中の optOut はそこから空白。共有していない間の optOut は、その空白の理由を「共有なしを選んだ」にする
        if (!inactive) inactive = { index, reason: 'opted-out' };
        else inactive = { index: inactive.index, reason: 'opted-out' };
        break;
      default:
        break;
    }
  });
  closeGap(null);

  const gapMs = gaps.reduce((sum, g) => sum + g.durationMs, 0);
  return {
    starts,
    stops,
    optOuts,
    windowFromEventIndex: windowFrom,
    windowToEventIndex: windowTo,
    windowDurationMs,
    sharedMs: Math.max(0, windowDurationMs - gapMs),
    gaps,
  };
}

/** 共有中の離脱と撮影の間隔を数える (#724)。区間は共有の要約と同じ (`examOpened` があればそこから)。 */
function summarizeObservation(events: readonly StoredEvent[], windowFrom: number): MonitoringObservation {
  let absences = 0;
  let shortAbsences = 0;
  let shortAbsenceTotalMs = 0;
  let absencesWithoutCapture = 0;
  let longestCaptureIntervalMs: number | null = null;

  let sharing = false;
  /** 撮影の無い時間の始まり (共有の始まりか、直前の撮影) */
  let uncapturedSince = 0;
  let absence: { leftAt: number; returnedAt: number | null; captured: boolean } | null = null;

  const closeUncaptured = (at: number): void => {
    longestCaptureIntervalMs = Math.max(longestCaptureIntervalMs ?? 0, at - uncapturedSince);
    uncapturedSince = at;
  };
  const closeAbsence = (): void => {
    if (absence && !absence.captured) absencesWithoutCapture++;
    absence = null;
  };

  events.forEach((event, index) => {
    const at = timestampOf(event);
    if (index === windowFrom) uncapturedSince = at;
    const counted = sharing && index >= windowFrom;
    switch (event?.type) {
      case 'screenShareStart':
        // 停止の記録が無いまま始まった 2 回目 (リロード) は、共有の続きとして数える (`sharedMs` と同じ)
        if (!sharing && index >= windowFrom) uncapturedSince = at;
        sharing = true;
        break;
      case 'screenShareStop':
      case 'screenShareOptOut':
        if (counted) {
          closeUncaptured(at);
          closeAbsence();
        }
        sharing = false;
        break;
      case 'focusChange': {
        if (!counted) break;
        const focused = (event.data as { focused?: unknown } | null | undefined)?.focused;
        if (focused === false) {
          closeAbsence();
          absences++;
          absence = { leftAt: at, returnedAt: null, captured: false };
        } else if (focused === true && absence && absence.returnedAt === null) {
          absence.returnedAt = at;
          const durationMs = at - absence.leftAt;
          if (durationMs < SHORT_ABSENCE_MS) {
            shortAbsences++;
            shortAbsenceTotalMs += durationMs;
          }
        }
        break;
      }
      case 'screenshotCapture':
        if (!counted) break;
        closeUncaptured(at);
        if (absence && (absence.returnedAt === null || at - absence.returnedAt <= ABSENCE_CAPTURE_GRACE_MS)) {
          absence.captured = true;
        }
        break;
      default:
        break;
    }
  });
  if (sharing) closeUncaptured(timestampOf(events[events.length - 1]));
  closeAbsence();

  return { absences, shortAbsences, shortAbsenceTotalMs, absencesWithoutCapture, longestCaptureIntervalMs };
}

function summarizeScreenshots(
  events: readonly StoredEvent[],
  input: MonitoringScreenshotInput | undefined
): MonitoringEvidence['screenshots'] {
  // その proof のチェーンが記録した撮影だけを数える (別の proof の画像をこの proof の証拠にしない)
  const chainHashes = collectChainImageHashes([events]);
  if (!input) {
    return {
      inspectable: false,
      manifestPresent: null,
      chainRecorded: chainHashes.size,
      verified: 0,
      missingFromManifest: 0,
      missingImages: 0,
      tampered: 0,
    };
  }
  let verified = 0;
  let missingFromManifest = 0;
  let missingImages = 0;
  let tampered = 0;
  for (const hash of chainHashes) {
    const statuses = input.entries.filter((e) => e.imageHash === hash).map((e) => e.status);
    // 同じハッシュの entry が複数あれば、1 つでも検証できれば足りる
    if (statuses.includes('verified')) verified++;
    else if (statuses.includes('tampered')) tampered++;
    else if (statuses.includes('missing')) missingImages++;
    else missingFromManifest++;
  }
  return {
    inspectable: true,
    manifestPresent: input.manifestPresent,
    chainRecorded: chainHashes.size,
    verified,
    missingFromManifest,
    missingImages,
    tampered,
  };
}

/**
 * proof 1 件分の監視証拠を要約する (純関数)。`events` はその proof の**検証済み**チェーン。
 * `screenshots` はその proof を含む ZIP / フォルダの画像の判定 (proof 横断) で、帰属はここで決める。
 */
export function summarizeMonitoringEvidence(input: {
  events: readonly StoredEvent[];
  screenshots: MonitoringScreenshotInput | undefined;
}): MonitoringEvidence {
  const screenShare = summarizeScreenShare(input.events);
  return {
    screenshots: summarizeScreenshots(input.events, input.screenshots),
    screenShare,
    observation: summarizeObservation(input.events, screenShare.windowFromEventIndex),
  };
}

/**
 * 監視証拠の要件の違反を列挙する (純関数)。並びは画像 → 共有。共有の空白・離脱・撮影の間隔は違反にしない。
 */
export function evaluateMonitoringPolicy(
  evidence: MonitoringEvidence,
  policy: MonitoringPolicy
): AcceptancePolicyViolation[] {
  const violations: AcceptancePolicyViolation[] = [];
  const shots = evidence.screenshots;
  if (policy.requireScreenshots) {
    if (!shots.inspectable) {
      violations.push({ code: 'screenshots-not-inspectable', message: SCREENSHOTS_NOT_INSPECTABLE_MESSAGE });
    } else if (shots.chainRecorded === 0) {
      violations.push({ code: 'screenshots-not-recorded', message: SCREENSHOTS_NOT_RECORDED_MESSAGE });
    } else {
      const missing = shots.missingFromManifest + shots.missingImages;
      if (missing > 0) {
        violations.push({
          code: 'screenshots-missing',
          message: SCREENSHOTS_MISSING_MESSAGE,
          missingImages: missing,
          manifestPresent: shots.manifestPresent === true,
        });
      }
      if (shots.tampered > 0) {
        violations.push({
          code: 'screenshots-tampered',
          message: SCREENSHOTS_TAMPERED_MESSAGE,
          tamperedImages: shots.tampered,
        });
      }
    }
  }
  if (policy.requireScreenShare && evidence.screenShare.starts === 0) {
    violations.push(
      evidence.screenShare.optOuts > 0
        ? { code: 'screen-share-opted-out', message: SCREEN_SHARE_OPTED_OUT_MESSAGE }
        : { code: 'screen-share-not-recorded', message: SCREEN_SHARE_NOT_RECORDED_MESSAGE }
    );
  }
  return violations;
}

/**
 * 受理ポリシーの結果に監視証拠の要件を合流させる。要件を 1 つも立てなければ `policy` をそのまま返す
 * (結果の形を変えない)。整合性が落ちた proof (`policy.evaluated: false`) では評価せず、違反を足さない
 * (ADR-0043 決定 3)。`evidence` は整合性が通った proof の要約で、評価するのに無ければ fail-closed で投げる。
 */
export function applyMonitoringPolicy(
  policy: AcceptancePolicyResult,
  evidence: MonitoringEvidence | undefined,
  requirements: MonitoringPolicy
): AcceptancePolicyResult {
  if (!hasMonitoringPolicy(requirements)) return policy;
  const monitoringApplied = normalizeMonitoringPolicy(requirements);
  if (!policy.evaluated) return { ...policy, monitoringApplied };
  if (!evidence) throw new Error('Monitoring evidence is required to evaluate the monitoring policy');
  return {
    ...policy,
    monitoringApplied,
    violations: [...policy.violations, ...evaluateMonitoringPolicy(evidence, monitoringApplied)],
  };
}
