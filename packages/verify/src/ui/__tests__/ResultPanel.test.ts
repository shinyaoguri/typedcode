/**
 * ResultPanel の三層保証バッジ列 (ADR-0020) を組み立てる純関数のテスト。
 *
 * ここで返る文字列は `#assurance-strip` の innerHTML にそのまま入る。proof.json 由来の
 * 値 (自己申告 mode) が未エスケープで混ざると、検証ツール自身が乗っ取られて
 * 「検証失敗」を「検証成功」に見せられる (#210)。エスケープを仕様として固定する。
 */

import { describe, expect, it } from 'vitest';
import {
  escapeHtml,
  type AssuranceResult,
  type MonitoringEvidence,
  type SignedCheckpointsVerificationResult,
} from '@typedcode/shared';
import {
  anchoringUnsignedTailWarning,
  buildAnchoringCoverageText,
  buildAssuranceStripHtml,
  buildExamIdentifierLabel,
  examBindingCardStatus,
  buildScreenshotVerificationHtml,
  buildMonitoringEvidenceHtml,
  buildMonitoringObservationHtml,
  type ResultData,
} from '../ResultPanel.js';
import type { ScreenshotVerificationSummary } from '../../types.js';
import { t } from '../../i18n/index.js';

/** 健全な anchored proof の保証導出結果。 */
function assurance(): AssuranceResult {
  return {
    integrity: 'proven',
    temporal: 'anchored',
    provenance: { pureTyping: true, notableSignals: 0, reviewPriority: 0 },
  };
}

/**
 * 実行時の `mode` は `JSON.parse` の結果を union に cast しただけなので任意文字列が入りうる。
 * 型では表現できない実行時の現実を再現するためのキャスト。
 */
function asMode(raw: string): ResultData['mode'] {
  return raw as ResultData['mode'];
}

describe('buildAssuranceStripHtml', () => {
  it('escapes a malicious mode so no element is injected into the assurance strip', () => {
    const payload = '<img src=x onerror=alert(1)>';
    const html = buildAssuranceStripHtml(assurance(), asMode(payload));

    expect(html).not.toContain(payload);
    expect(html).not.toContain('<img');
    expect(html).toContain(escapeHtml(payload));
  });

  it('escapes a mode that would break out of the chip attribute quoting', () => {
    const payload = '" onmouseover="alert(1)';
    const html = buildAssuranceStripHtml(assurance(), asMode(payload));

    expect(html).not.toContain(payload);
    expect(html).toContain(escapeHtml(payload));
  });

  it('renders the localized label for a known mode', () => {
    const html = buildAssuranceStripHtml(assurance(), 'exam');

    // i18n キーがそのまま漏れていないこと (未登録キーは t() がキー文字列を返すため)
    expect(html).not.toContain('assurance.mode.exam');
    expect(html).toContain('assurance-chip-value');
  });

  it('omits the mode chip entirely when no mode is given', () => {
    const html = buildAssuranceStripHtml(assurance(), undefined);

    expect(html).not.toContain('assurance-chip neutral');
  });

  it('still renders the three deterministic chips', () => {
    const html = buildAssuranceStripHtml(assurance(), 'casual');

    expect(html).toContain('assurance-chip success');
    expect(html).toContain('assurance-chip advisory');
  });

  // #214: fast モードの整合性は proven ではない。緑の「証明済み」で出すと overclaim になる。
  it('renders the integrity chip in the neutral colour (not success) when PoSW was not recomputed', () => {
    const html = buildAssuranceStripHtml({ ...assurance(), integrity: 'partial' }, 'casual');

    expect(html).toContain('assurance-chip neutral" data-axis="integrity"');
    // i18n 未登録キーが漏れていないこと (t() は未登録キーをそのまま返す)。
    expect(html).not.toContain('assurance.integrityPartial');
  });

  it.each([
    ['unanchored', 'neutral'],
    ['partial', 'warning'],
  ] as const)('draws a temporal level of %s in the %s colour', (temporal, colour) => {
    const html = buildAssuranceStripHtml({ ...assurance(), temporal });

    expect(html).toContain(`assurance-chip ${colour}" data-axis="temporal"`);
  });
});

/**
 * スクリーンショット検証行 (#213)。CLI の `Screenshots:` セクションと同じ 3 状態を出す:
 * 未検査を明示する / 剥ぎ取り (chainOnly) を警告する / それ以外は内訳を出す。
 */
describe('buildScreenshotVerificationHtml', () => {
  function summary(overrides: Partial<ScreenshotVerificationSummary> = {}): ScreenshotVerificationSummary {
    return { total: 0, verified: 0, missing: 0, tampered: 0, chainOnly: 0, ...overrides };
  }

  it('warns when the chain records screenshots that the manifest does not list', () => {
    const html = buildScreenshotVerificationHtml(summary({ total: 1, verified: 1, chainOnly: 2 }));

    expect(html).toContain('warning');
    expect(html).toContain('2');
    expect(html).not.toContain('result.screenshotsChainOnly');
  });

  it('warns even when the manifest is gone entirely (screenshots stripped)', () => {
    const html = buildScreenshotVerificationHtml(summary({ chainOnly: 3 }));

    expect(html).not.toBeNull();
    expect(html).toContain('warning');
  });

  it.each([
    ['missing', summary({ total: 2, verified: 1, missing: 1 }), 'warning'],
    ['different from the record', summary({ total: 2, verified: 1, tampered: 1 }), 'error'],
  ])('colours images that are %s like the issue of the same finding', (_label, input, colour) => {
    expect(buildScreenshotVerificationHtml(input)).toContain(`<span class="${colour}">`);
  });

  it.each([
    ['all matching', summary({ total: 2, verified: 2 })],
    ['not listed in the manifest', summary({ chainOnly: 3 })],
  ])('makes no claim about images that are %s when the proof was not evaluated (#1442)', (_label, input) => {
    const html = buildScreenshotVerificationHtml(input, false);

    expect(html).toBe(`<span class="muted">${t('assurance.notEvaluated')}</span>`);
  });

  it('states that screenshots were not checked instead of hiding the row', () => {
    const html = buildScreenshotVerificationHtml(undefined);

    expect(html).not.toBeNull();
    expect(html).toContain('muted');
    expect(html).not.toContain('result.screenshotsNotChecked');
  });

  it('hides the row only for a checked session that has no screenshots at all', () => {
    expect(buildScreenshotVerificationHtml(summary())).toBeNull();
  });

  it('reports an intact export as verified', () => {
    const html = buildScreenshotVerificationHtml(summary({ total: 2, verified: 2 }));

    expect(html).toContain('success');
    expect(html).not.toContain('warning');
  });

  it('escapes nothing unescaped into the row (counts only, no proof-derived strings)', () => {
    const html = buildScreenshotVerificationHtml(summary({ total: 2, verified: 0, missing: 1, tampered: 1 }));

    expect(html).toContain('error');
  });
});

describe('buildExamIdentifierLabel (#273)', () => {
  type ExamBinding = NonNullable<ResultData['examBinding']>;
  type Binding = NonNullable<ExamBinding['binding']>;

  const binding = (overrides: Partial<Binding> = {}): Binding => ({
    valid: true,
    packageSignatureValid: true,
    packageHashMatches: true,
    rootMatches: true,
    problemContentHashMatches: true,
    identifiersMatch: true,
    verifiedIds: { examId: 'exam-1', problemId: 'p1', variant: 'A' },
    timeBox: null,
    ...overrides,
  });
  const selfClaimed = (b?: Binding): ExamBinding => ({
    examId: 'claimed-exam',
    problemId: 'claimed-p',
    variant: 'Z',
    rootValid: true,
    packageProvided: b !== undefined,
    withoutProctorCode: false,
    binding: b,
  });

  it('shows the manifest identifiers, without a self-reported label, when the binding passed', () => {
    expect(buildExamIdentifierLabel(selfClaimed(binding()))).toBe('exam-1 / p1 / A');
  });

  it('labels the proof-side identifiers as self-reported when no package is provided', () => {
    const label = buildExamIdentifierLabel(selfClaimed());
    expect(label).toContain('claimed-exam / claimed-p / Z');
    expect(label).toContain(t('result.examSelfReported'));
  });

  it('labels the proof-side identifiers as self-reported when the binding failed', () => {
    const label = buildExamIdentifierLabel(
      selfClaimed(binding({ valid: false, identifiersMatch: false, verifiedIds: undefined }))
    );
    expect(label).toContain('claimed-exam');
    expect(label).toContain(t('result.examSelfReported'));
  });
});

describe('examBindingCardStatus', () => {
  type ExamBinding = NonNullable<ResultData['examBinding']>;
  type Binding = NonNullable<ExamBinding['binding']>;

  const binding = (valid: boolean): Binding => ({
    valid,
    packageSignatureValid: valid,
    packageHashMatches: valid,
    rootMatches: valid,
    problemContentHashMatches: valid,
    identifiersMatch: valid,
    verifiedIds: valid ? { examId: 'exam-1', problemId: 'p1', variant: 'A' } : undefined,
    timeBox: null,
  });
  const eb = (rootValid: boolean, b?: Binding): ExamBinding => ({
    examId: 'e',
    problemId: 'p',
    variant: null,
    rootValid,
    packageProvided: b !== undefined,
    withoutProctorCode: false,
    binding: b,
  });

  it('is neither a success nor a warning when no package is provided and the root binds', () => {
    expect(examBindingCardStatus(eb(true))).toBe('pending');
  });

  it('errors when no package is provided and the root does not bind', () => {
    expect(examBindingCardStatus(eb(false))).toBe('error');
  });

  it('succeeds when the package binding passed', () => {
    expect(examBindingCardStatus(eb(true, binding(true)))).toBe('success');
  });

  it('errors when the package binding failed', () => {
    expect(examBindingCardStatus(eb(true, binding(false)))).toBe('error');
  });
});

/**
 * 時刻アンカーカードの未署名の末尾 (#295)。最後の署名 cp より後のイベントはサーバ時刻の上界を
 * 持たないので、coverage 行に最終署名の位置を、警告行に末尾の件数を出す。
 */
describe('anchoring card — unsigned tail (#295)', () => {
  function coverage(
    overrides: Partial<SignedCheckpointsVerificationResult['coverage']> = {}
  ): SignedCheckpointsVerificationResult['coverage'] {
    return {
      signedCount: 1,
      lastSignedEventIndex: 0,
      coverageRatio: 1 / 3,
      unsignedTailEvents: 2,
      terminalAnchored: false,
      ...overrides,
    };
  }

  it('shows the last signed event position next to the signed count and ratio', () => {
    expect(buildAnchoringCoverageText(coverage())).toBe(`1 (33.3%) · ${t('result.anchoringLastSigned', { index: 0 })}`);
  });

  it('omits the last signed position when no checkpoint is signed', () => {
    expect(buildAnchoringCoverageText(coverage({ signedCount: 0, lastSignedEventIndex: null, coverageRatio: 0 }))).toBe(
      '0 (0.0%)'
    );
  });

  it('warns with the trailing event count and the last signed event', () => {
    expect(anchoringUnsignedTailWarning(coverage())).toBe(t('result.anchoringUnsignedTail', { count: 2, index: 0 }));
  });

  it('does not warn when the last signed checkpoint is the final event', () => {
    expect(
      anchoringUnsignedTailWarning(
        coverage({ lastSignedEventIndex: 2, coverageRatio: 1, unsignedTailEvents: 0, terminalAnchored: true })
      )
    ).toBeNull();
  });

  it('interpolates the count and index into the translated warning', () => {
    const text = anchoringUnsignedTailWarning(coverage({ unsignedTailEvents: 7, lastSignedEventIndex: 4 }));
    expect(text).toContain('7');
    expect(text).toContain('#4');
    expect(text).not.toContain('${count}');
  });
});

describe('buildMonitoringEvidenceHtml (#722)', () => {
  function evidence(
    shots: Partial<MonitoringEvidence['screenshots']> = {},
    share: Partial<MonitoringEvidence['screenShare']> = {}
  ): MonitoringEvidence {
    return {
      screenshots: {
        inspectable: true,
        manifestPresent: true,
        chainRecorded: 0,
        verified: 0,
        missingFromManifest: 0,
        missingImages: 0,
        tampered: 0,
        ...shots,
      },
      screenShare: {
        starts: 0,
        stops: 0,
        optOuts: 0,
        windowFromEventIndex: 0,
        windowToEventIndex: 0,
        windowDurationMs: 0,
        sharedMs: 0,
        gaps: [],
        ...share,
      },
      observation: {
        absences: 0,
        shortAbsences: 0,
        shortAbsenceTotalMs: 0,
        absencesWithoutCapture: 0,
        longestCaptureIntervalMs: null,
      },
    };
  }

  it('hides the row for a proof that records no monitoring at all', () => {
    expect(buildMonitoringEvidenceHtml(evidence())).toBeNull();
  });

  it('hides the row when the caller passes null for a proof whose integrity failed', () => {
    expect(buildMonitoringEvidenceHtml(null)).toBeNull();
  });

  it('shows a refused share without the warning colour and says that it is display only', () => {
    const html = buildMonitoringEvidenceHtml(evidence({}, { optOuts: 1 }));

    expect(html).toContain(escapeHtml(t('result.monitoringShareOptedOut')));
    expect(html).not.toContain('class="warning"');
    expect(html).toContain(escapeHtml(t('result.monitoringNote')));
  });

  it('shows stripped screenshots with the missing count', () => {
    const html = buildMonitoringEvidenceHtml(evidence({ chainRecorded: 2, missingFromManifest: 2 }, { starts: 1 }));

    expect(html).toContain(
      escapeHtml(t('result.monitoringScreenshotsIncomplete', { recorded: 2, missing: 2, tampered: 0 }))
    );
  });

  it('shows the gap count and total length of a share that stopped and resumed', () => {
    const gap = { reason: 'stopped' as const, fromEventIndex: 2, toEventIndex: 4, durationMs: 4_400 };
    const html = buildMonitoringEvidenceHtml(evidence({ chainRecorded: 1, verified: 1 }, { starts: 2, gaps: [gap] }));

    expect(html).toContain(escapeHtml(t('result.monitoringShareGaps', { count: 1, seconds: 4 })));
  });

  it('states that images could not be checked for a proof JSON alone', () => {
    const html = buildMonitoringEvidenceHtml(
      evidence({ inspectable: false, manifestPresent: null, chainRecorded: 3 }, { starts: 1 })
    );

    expect(html).toContain(escapeHtml(t('result.monitoringScreenshotsNotInspectable', { recorded: 3 })));
  });
});

describe('buildMonitoringObservationHtml (#724)', () => {
  function observed(observation: Partial<MonitoringEvidence['observation']>): MonitoringEvidence {
    return {
      observation: {
        absences: 3,
        shortAbsences: 2,
        shortAbsenceTotalMs: 1_250,
        absencesWithoutCapture: 1,
        longestCaptureIntervalMs: 30_040,
        ...observation,
      },
    } as MonitoringEvidence;
  }

  it('shows the absence and capture counts with the note that they are not a verdict', () => {
    const html = buildMonitoringObservationHtml(observed({}));

    expect(html).toContain(
      escapeHtml(t('result.monitoringAbsences', { absences: 3, threshold: 5, short: 2, seconds: '1.3' }))
    );
    expect(html).toContain(escapeHtml(t('result.monitoringAbsencesWithoutCapture', { count: 1 })));
    expect(html).toContain(escapeHtml(t('result.monitoringLongestCaptureInterval', { seconds: '30.0' })));
    expect(html).toContain(escapeHtml(t('result.monitoringObservationNote')));
  });

  it('never colors the counts as a success or a warning', () => {
    expect(buildMonitoringObservationHtml(observed({ absences: 500, absencesWithoutCapture: 500 }))).not.toMatch(
      /class="(success|warning|error)"/
    );
  });

  it('hides the row for a proof without a recorded share instead of showing missing captures', () => {
    expect(buildMonitoringObservationHtml(observed({ longestCaptureIntervalMs: null }))).toBeNull();
  });

  it('hides the row when the caller passes null for a proof whose integrity failed', () => {
    expect(buildMonitoringObservationHtml(null)).toBeNull();
  });
});
