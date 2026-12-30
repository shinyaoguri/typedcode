/**
 * CLI 出力の overclaim 抑止 (#214)。
 *
 * `--mode fast` は PoSW の反復再計算をスキップする (spec §8.2)。それでもヘッダが
 * `✓ Verification PASSED` / `Integrity: PROVEN` のままだと、採点者は「10,000 回の逐次作業まで
 * 検証済み」と読む。**主張する保証と実際に提供する保証を一致させる**のがこのテストの守備範囲。
 */

import { describe, expect, it } from 'vitest';
import {
  normalizeAcceptancePolicy,
  runAnalysis,
  summarizeProcess,
  type AcceptancePolicyResult,
  type AnalysisCoverage,
  type CoverageIntervalSummary,
  type AnalysisReport,
  type AssuranceResult,
  type EvaluatedSebEvidence,
  type KeystrokeSampleStatus,
  type MonitoringEvidence,
  type PoswCheckStatus,
  type PoswCheckSummary,
  type ProcessSummary,
  type ScreenshotVerificationSummary,
  type SebEvidence,
  type InputConditionsEvidence,
  type SebMatchCode,
  type SignedCheckpointsVerificationResult,
  type SubmissionPair,
} from '@typedcode/shared';
import {
  formatMultiSummary,
  formatOrphanSources,
  formatProofHeader,
  formatResult,
  printError,
  printUsage,
  safe,
  type VerificationOutput,
} from '../output.js';
import type { CLIExamResult } from '../verify.js';

/** 色付けは TTY 依存 (module load 時に決まる) なので、比較前に ANSI を落とす。 */
function plain(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI エスケープの除去そのものが目的
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function assurance(overrides: Partial<AssuranceResult> = {}): AssuranceResult {
  return {
    integrity: 'proven',
    temporal: 'anchored',
    provenance: { pureTyping: true, notableSignals: 0, reviewPriority: 0 },
    ...overrides,
  };
}

function output(overrides: Partial<VerificationOutput> = {}): VerificationOutput {
  return {
    valid: true,
    support: { status: 'supported', spec: 'legacy-typing-proof@1.2.0', declared: { version: '1.2.0' } },
    metadataValid: true,
    chainValid: true,
    isPureTyping: true,
    eventCount: 42,
    duration: 0.1,
    pasteEvents: 0,
    dropEvents: 0,
    mode: 'full',
    poswSkipped: false,
    poswCheck: { status: 'pass', specIterations: 10000 },
    assurance: assurance(),
    ...overrides,
  };
}

function screenshots(overrides: Partial<ScreenshotVerificationSummary> = {}): ScreenshotVerificationSummary {
  return { total: 8, verified: 7, missing: 0, tampered: 1, chainOnly: 0, ...overrides };
}

/** exam 束縛だけが落ちた proof (チェーンは健全)。 */
function examBindingFailed(): Extract<CLIExamResult, { present: true }> {
  return {
    present: true,
    examId: 'exam-1',
    problemId: 'p1',
    variant: null,
    identifiersVerified: false,
    packageProvided: true,
    withoutProctorCode: false,
    rootBindingValid: true,
    binding: {
      valid: false,
      packageSignatureValid: true,
      packageHashMatches: false,
      rootMatches: true,
      problemContentHashMatches: true,
      identifiersMatch: false,
      timeBox: null,
      reason: 'packageHash mismatch',
    },
  };
}

/** 束縛は全て通っているが提出が窓の外だった proof (time-box は advisory / ADR-0013)。 */
function examBindingLate(): CLIExamResult {
  return {
    present: true,
    examId: 'exam-1',
    problemId: 'p1',
    variant: null,
    identifiersVerified: true,
    packageProvided: true,
    withoutProctorCode: false,
    rootBindingValid: true,
    binding: {
      valid: true,
      packageSignatureValid: true,
      packageHashMatches: true,
      rootMatches: true,
      problemContentHashMatches: true,
      identifiersMatch: true,
      verifiedIds: { examId: 'exam-1', problemId: 'p1', variant: null },
      timeBox: {
        releaseTime: '2026-06-06T00:00:00.000Z',
        deadline: '2026-06-06T03:00:00.000Z',
        windowCoherent: true,
        withinWindow: false,
      },
    },
  };
}

/** exam ブロックが無い proof に `--exam-package` を渡したとき (#218: ゲートの誤用)。 */
function examPackageNotApplicable(): CLIExamResult {
  return {
    present: false,
    packageProvided: true,
    rootBindingValid: false,
    binding: {
      valid: false,
      packageSignatureValid: false,
      packageHashMatches: false,
      rootMatches: false,
      problemContentHashMatches: false,
      identifiersMatch: false,
      timeBox: null,
      reason: 'Proof has no exam block',
    },
  };
}

/** チェーン検証が通ったときに shared が返す (成功) メッセージ。 */
const CHAIN_SUCCESS_MESSAGE = 'All hashes verified successfully (including PoSW)';

/** FAILED ヘッダから Assurance セクションまで = 「なぜ落ちたか」を述べる領域。 */
function failureHeader(text: string): string {
  return text.slice(text.indexOf('Verification FAILED'), text.indexOf('--- Assurance'));
}

describe('formatResult — 総合 FAILED の理由表示 (#217)', () => {
  it('reports the chain failure reason when the chain itself is broken', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          chainValid: false,
          errorMessage: 'Hash mismatch at event 3',
          errorAt: 3,
          assurance: assurance({ integrity: 'failed' }),
        })
      )
    );

    expect(failureHeader(text)).toContain('Error: Hash mismatch at event 3');
  });

  it('reports the exam binding reason when only the exam binding failed', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          errorMessage: CHAIN_SUCCESS_MESSAGE,
          exam: examBindingFailed(),
        })
      )
    );

    expect(failureHeader(text)).toContain('Exam binding failed: packageHash mismatch');
    expect(failureHeader(text)).not.toContain(CHAIN_SUCCESS_MESSAGE);
  });

  it('never presents the chain success message as the error when only screenshots were tampered', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          errorMessage: CHAIN_SUCCESS_MESSAGE,
          screenshots: screenshots({ tampered: 1 }),
        })
      )
    );

    expect(failureHeader(text)).not.toContain(CHAIN_SUCCESS_MESSAGE);
  });

  it('names the tampered screenshots as the failure reason when only screenshots were tampered', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          errorMessage: CHAIN_SUCCESS_MESSAGE,
          screenshots: screenshots({ tampered: 2, verified: 6 }),
        })
      )
    );

    expect(failureHeader(text)).toContain('Screenshots failed: 2/8 tampered');
  });

  it('reports both reasons when the exam binding and the screenshots failed together', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          errorMessage: CHAIN_SUCCESS_MESSAGE,
          exam: examBindingFailed(),
          screenshots: screenshots({ tampered: 1 }),
        })
      )
    );

    const header = failureHeader(text);
    expect(header).toContain('Exam binding failed: packageHash mismatch');
    expect(header).toContain('Screenshots failed: 1/8 tampered');
  });
});

describe('formatResult — 監督コードなしの試験 (#1624)', () => {
  const examSection = (exam: CLIExamResult): string => {
    const text = plain(formatResult(output({ exam })));
    return text.slice(text.indexOf('--- Exam binding'));
  };

  it('says that the start time has to be checked elsewhere, with or without the package', () => {
    const withPackage = examSection({ ...examBindingLate(), withoutProctorCode: true } as CLIExamResult);
    const withoutPackage = examSection({
      ...examBindingLate(),
      withoutProctorCode: true,
      packageProvided: false,
      binding: undefined,
    } as CLIExamResult);
    for (const section of [withPackage, withoutPackage]) {
      expect(section).toContain('Proctor code: none');
      expect(section).toContain('Check the start time in the records of whoever distributed the exam');
      expect(section).not.toContain('+ T0');
    }
  });

  it('does not mention the proctor code for an exam that uses one', () => {
    const section = examSection(examBindingLate());
    expect(section).not.toContain('Proctor code');
    expect(section).toContain('(answer bound to package + T0)');
  });
});

describe('formatResult — exam ブロックの無い proof に package を渡したとき (#218)', () => {
  it('names the missing exam block as the failure reason instead of the chain success message', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          errorMessage: CHAIN_SUCCESS_MESSAGE,
          exam: examPackageNotApplicable(),
        })
      )
    );

    const header = failureHeader(text);
    expect(header).toContain('Exam binding failed: Proof has no exam block');
    expect(header).not.toContain(CHAIN_SUCCESS_MESSAGE);
  });

  it('states that the gate does not apply instead of printing empty exam fields', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          errorMessage: CHAIN_SUCCESS_MESSAGE,
          exam: examPackageNotApplicable(),
        })
      )
    );

    const section = text.slice(text.indexOf('--- Exam binding'));
    expect(section).toContain('--exam-package was provided but this proof has no exam block');
    expect(section).toContain('Reason: Proof has no exam block');
    // 存在しない値を空欄や undefined で見せない (採点者が「exam proof だ」と読み違える)。
    expect(section).not.toContain('Exam:');
    expect(section).not.toContain('Root binding:');
    expect(section).not.toContain('undefined');
  });
});

describe('formatResult — time-box は advisory (ADR-0013 / #220)', () => {
  it('does not print FAIL on the time-box line of a late submission', () => {
    const text = plain(formatResult(output({ exam: examBindingLate() })));

    const windowLine = text.split('\n').find((line) => line.includes('Submitted within window'));
    expect(windowLine).toBeDefined();
    expect(windowLine).not.toContain('FAIL');
  });

  it('marks a missed submission window as advisory rather than a verification failure', () => {
    const text = plain(formatResult(output({ exam: examBindingLate() })));

    const windowLine = text.split('\n').find((line) => line.includes('Submitted within window')) ?? '';
    expect(windowLine).toMatch(/advisory/i);
  });
});

describe('formatResult — PoSW が再計算されなかったとき (fast モード)', () => {
  it('states next to the PASSED header that the PoSW was not recomputed', () => {
    const text = plain(
      formatResult(output({ mode: 'fast', poswSkipped: true, assurance: assurance({ integrity: 'partial' }) }))
    );

    const header = text.slice(text.indexOf('Verification PASSED'), text.indexOf('--- Assurance'));
    expect(header).toMatch(/fast mode/i);
    expect(header).toMatch(/PoSW/);
  });

  it('does not print Integrity: PROVEN when the PoSW was not recomputed', () => {
    const text = plain(
      formatResult(output({ mode: 'fast', poswSkipped: true, assurance: assurance({ integrity: 'partial' }) }))
    );

    expect(text).not.toMatch(/Integrity: +PROVEN/);
    expect(text).toMatch(/Integrity: +PARTIAL/);
  });

  it('keeps printing Integrity: PROVEN when the PoSW was actually recomputed', () => {
    const text = plain(formatResult(output()));

    expect(text).toMatch(/Integrity: +PROVEN/);
    expect(text).not.toMatch(/fast mode/i);
  });

  it('keeps printing Integrity: FAILED when verification actually failed in fast mode', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          chainValid: false,
          mode: 'fast',
          poswSkipped: true,
          errorMessage: 'Hash mismatch at event 3',
          assurance: assurance({ integrity: 'failed' }),
        })
      )
    );

    expect(text).toMatch(/Integrity: +FAILED/);
    expect(text).toContain('Verification FAILED');
  });
});

describe('formatResult — the PoSW line (#1185)', () => {
  const poswLines = (poswCheck: PoswCheckSummary): string[] =>
    plain(formatResult(output({ poswCheck })))
      .split('\n')
      .filter((line) => /PoSW/.test(line));

  it.each<[PoswCheckStatus, string]>([
    ['pass', 'VERIFIED'],
    ['fail', 'FAILED'],
    ['skipped', 'SKIPPED (fast mode)'],
    ['not-reached', 'NOT CHECKED (an earlier check failed)'],
  ])('says for "%s" only what the verifier found', (status, label) => {
    expect(poswLines({ status, specIterations: 10000 })).toEqual([`PoSW:        10,000 iterations/event — ${label}`]);
  });

  it('prints no line for a spec without PoSW, so that nothing reads as a success or a failure', () => {
    expect(poswLines({ status: 'not-applicable', specIterations: null })).toEqual([]);
  });
});

/**
 * 出力境界のサニタイズ (#266)。
 *
 * proof / ZIP 由来の文字列を生値のまま stdout に流すと、改行と ANSI エスケープで**任意の行を
 * 偽造できる**。実 CLI で「ZIP エントリ名から Summary に緑の `✓ main_proof.json` を生やす」
 * ところまで再現済み。exit code は守られるので、守るのは **stdout を grep する採点運用**。
 */
const ESC = String.fromCharCode(27);

/** Summary の合格行を偽造しにくる ZIP エントリ名。 */
const FORGED_ENTRY_NAME = `evil_proof.json\n  ${ESC}[32m✓${ESC}[0m main_proof.json`;

describe('safe — 未信頼文字列の無害化 (#266)', () => {
  it('leaves an ordinary value untouched (no noisy suffix on the happy path)', () => {
    expect(safe('main_proof.json')).toBe('main_proof.json');
  });

  it('strips control characters and says so', () => {
    const result = safe(FORGED_ENTRY_NAME);
    expect(result).not.toContain('\n');
    expect(result).not.toContain(ESC);
    expect(result).toContain('(sanitized)');
  });

  it('truncates an over-long value and says so', () => {
    const result = safe('a'.repeat(500));
    expect(result).toBe(`${'a'.repeat(200)} (sanitized)`);
  });

  it('accepts non-strings (proof fields are self-asserted, not type-checked)', () => {
    expect(safe(10000)).toBe('10000');
    expect(safe(undefined)).toBe('undefined');
  });
});

describe('formatMultiSummary — ZIP エントリ名による合格行の偽造 (#266)', () => {
  it('keeps one line per proof even when an entry name carries a newline', () => {
    const text = plain(
      formatMultiSummary([
        { filename: FORGED_ENTRY_NAME, valid: false },
        { filename: 'main_proof.json', valid: false },
      ])
    );

    // 見出し 1 行 + proof 2 行。偽造行が混ざれば 4 行になる。
    expect(text.trim().split('\n')).toHaveLength(3);
    expect(text).not.toContain(ESC);
    // 合格印は行頭にしか立たない。名前の中に残る `✓` の文字そのものは無害。
    expect(text.split('\n').filter((l) => /^ {2}✓/.test(l))).toHaveLength(0);
    expect(text).toContain('0/2 proofs passed');
  });

  it('still marks genuinely passing proofs', () => {
    const text = plain(formatMultiSummary([{ filename: 'ok_proof.json', valid: true }]));
    expect(text).toContain('1/1 proofs passed');
    expect(text).toContain(`✓ ok_proof.json`);
  });
});

describe('formatProofHeader — proof ごとの見出し (#266)', () => {
  it('collapses a forged entry name into a single header line', () => {
    const text = plain(formatProofHeader(FORGED_ENTRY_NAME));
    expect(text.trim().split('\n')).toHaveLength(1);
    expect(text).not.toContain(ESC);
    expect(text).toContain('(sanitized)');
  });
});

describe('formatResult — proof 由来の文字列による偽セクションの注入 (#266)', () => {
  it('does not let errorMessage open a second Checks block', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          chainValid: false,
          errorMessage: `Hash mismatch\n\n--- Checks ---\nHash Chain:  PASS`,
        })
      )
    );

    // 見出しとして立つ `--- Checks ---` は 1 つだけ。注入分は `Error:` 行の中に留まる。
    const lines = text.split('\n');
    expect(lines.filter((l) => l.trim() === '--- Checks ---')).toHaveLength(1);
    expect(lines.filter((l) => /^Hash Chain: +PASS/.test(l))).toHaveLength(0);
  });

  it('does not emit ANSI escapes carried by a self-asserted examId', () => {
    const text = formatResult(
      output({
        valid: false,
        exam: { ...examBindingFailed(), examId: `exam-1${ESC}[32m` },
      })
    );

    expect(text).not.toContain(`exam-1${ESC}[32m`);
    expect(plain(text)).toContain('(sanitized)');
  });

  it('does not let a reflection note inject a line, but keeps its newlines readable', () => {
    const text = plain(
      formatResult(
        output({
          processSummary: {
            totalEvents: 0,
            durationMs: 0,
            contentChangeCount: 0,
            insertedChars: 0,
            deletedChars: 0,
            deletionRatio: null,
            executionCount: 0,
            runSuccessCount: 0,
            runFailureCount: 0,
            hasRunResults: false,
            pauseCount: 0,
            longestPauseMs: null,
            focusLossCount: 0,
            externalInputCount: 0,
            unverifiedInternalPasteCount: 0,
            verifiedInternalPasteCount: 0,
            inputOrigin: 'pure-typing',
            reflectionNotes: [`first${ESC}[31m\nsecond`],
            moments: [],
          },
        })
      )
    );

    const reflection = text.split('\n').filter((l) => l.startsWith('Reflection:'));
    expect(reflection).toHaveLength(1);
    // 改行は ` / ` へ畳んで読めるまま、ESC だけが落ちる (`[31m` の文字は無害なので残る)。
    expect(reflection[0]).toContain(' / second');
    expect(reflection[0]).not.toContain(ESC);
    expect(reflection[0]).toContain('(sanitized)');
  });
});

describe('formatResult — the origin of the input', () => {
  const UNVERIFIED = 'internal paste recorded, origin cannot be verified from this proof alone';

  function lines(isPureTyping: boolean, summary: Partial<ProcessSummary>, overrides: Partial<VerificationOutput> = {}) {
    const text = plain(
      formatResult(
        output({
          isPureTyping,
          assurance: assurance({
            provenance: { pureTyping: isPureTyping, notableSignals: null, reviewPriority: null },
          }),
          processSummary: { ...summarizeProcess([]), ...summary },
          ...overrides,
        })
      )
    );
    const line = (prefix: string) => text.split('\n').find((l) => l.startsWith(prefix));
    return { text, pure: line('Pure Typing:'), authorship: line('Authorship:'), activity: line('Activity:') };
  }

  it('does not call an unverified internal paste external input', () => {
    const { text, pure, authorship, activity } = lines(false, {
      inputOrigin: 'unverified-internal-paste',
      externalInputCount: 1,
      unverifiedInternalPasteCount: 1,
      moments: [{ kind: 'external-input', fromEventIndex: 1, timestamp: 0, value: 13, unverifiedInternalPaste: true }],
    });
    expect(pure).toBe(`Pure Typing: NO (${UNVERIFIED})`);
    expect(authorship).toContain(`(${UNVERIFIED} —`);
    expect(activity).toContain('0 external input(s), 1 internal paste(s) of unverified origin');
    expect(text).toContain('  Internal paste, origin unverified (13 chars) @ event 1');
    expect(text).not.toContain('external input present');
  });

  it('names both when external input is recorded too', () => {
    const { pure, authorship, activity } = lines(
      false,
      { inputOrigin: 'mixed', externalInputCount: 3, unverifiedInternalPasteCount: 1 },
      { pasteEvents: 1 }
    );
    expect(pure).toBe(`Pure Typing: NO (external input present, ${UNVERIFIED})`);
    expect(authorship).toContain(`external input present, ${UNVERIFIED}`);
    expect(activity).toContain('2 external input(s), 1 internal paste(s) of unverified origin');
  });

  it('keeps the lines for external input as they were', () => {
    const { pure, authorship, activity } = lines(false, { inputOrigin: 'external', externalInputCount: 2 });
    expect(pure).toBe('Pure Typing: NO');
    expect(authorship).toContain('(external input present —');
    expect(activity).toMatch(/, 2 external input\(s\)$/);
  });

  it('reports internal pastes as verified only when their source text is in the proof', () => {
    const verified = 'Internal pastes whose source text is in this proof';
    expect(lines(true, { verifiedInternalPasteCount: 2 }).text).toContain(`  - ${verified}: 2`);
    expect(lines(true, { verifiedInternalPasteCount: 0 }).text).not.toContain(verified);
  });
});

describe('printError — エラー文言に混じる未信頼文字列の無害化 (#339)', () => {
  /** printError は console.error へ書くので、1 回分を掴む。 */
  function errorOutput(message: string): string {
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
    try {
      printError(message);
    } finally {
      console.error = original;
    }
    return lines.join('\n');
  }

  it('does not emit a raw ESC sequence carried in the message', () => {
    // ZIP エントリ名や proof 由来の文字列は Error.message に埋まって printError へ来る。
    // 端末制御文字がそのまま出ると画面の書き換え (行の偽造) ができてしまう。
    const output = errorOutput(`Failed to read ${FORGED_ENTRY_NAME}`);
    expect(output).not.toContain(`${ESC}[32m`);
    expect(output).not.toContain('\n');
    expect(output).toContain('(sanitized)');
  });

  it('keeps an ordinary message readable with no suffix', () => {
    expect(plain(errorOutput('No proof file given.'))).toBe('Error: No proof file given.');
  });
});

describe('printUsage — --mode の説明が実装と一致する (#283 c2)', () => {
  /** printUsage は console.log へ書くので、1 回分を掴む。 */
  function usageText(): string {
    const lines: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
    try {
      printUsage();
    } finally {
      console.log = original;
    }
    return plain(lines.join('\n'));
  }

  it('audit を「未実装・現状 full と同等」と説明する', () => {
    // 実装は verify の poswModeFor が audit → 'full' に落としており、spec §6.1 も
    // 「部分的 PoSW 検証 (未実装、現状 full と同等)」。help だけが
    // `fast + deterministic PoSW sampling` = fast 相当と読める文言だった。
    // 採点者が「audit なら軽くて十分」と誤読すると、実際にはフルコストを払う。
    expect(usageText()).toMatch(/audit\s+- unimplemented; currently equivalent to full/);
  });

  it('audit が fast 相当・サンプリング実施だと読める文言を含まない', () => {
    const text = usageText();
    expect(text).not.toMatch(/audit\s+- fast/);
    expect(text).not.toMatch(/deterministic PoSW sampling/);
  });
});

describe('formatResult — a proof that was not evaluated (#223 / #995)', () => {
  const VERSION_ERROR = 'Unsupported proof version 2.0.0 (this verify-cli has no verification rules for it)';

  /** 対応していない版の proof の出力 (検査は 1 つも実施していないので、どの欄も成功していない) */
  function unevaluated(overrides: Partial<VerificationOutput> = {}): string {
    return plain(
      formatResult(
        output({
          valid: false,
          support: { status: 'unsupported', declared: { version: '2.0.0' }, code: 'version-not-registered' },
          metadataValid: false,
          chainValid: false,
          isPureTyping: false,
          rootAnchored: false,
          poswCheck: undefined,
          errorMessage: VERSION_ERROR,
          assurance: assurance({
            integrity: 'not-evaluated',
            temporal: 'unanchored',
            provenance: { pureTyping: false, notableSignals: 0, reviewPriority: 0 },
          }),
          ...overrides,
        })
      )
    );
  }

  it('prints NOT EVALUATED instead of FAILED or FAIL for the integrity and every check', () => {
    const text = unevaluated();
    for (const label of ['Integrity', 'Metadata', 'Hash Chain', 'Pure Typing', 'Root anchor', 'Anchoring']) {
      expect(text).toMatch(new RegExp(`^${label}:\\s+NOT EVALUATED`, 'm'));
    }
    expect(text).not.toMatch(/\bFAIL\b/);
  });

  it('does not mention tampering, because an unsupported version is not evidence of it', () => {
    expect(unevaluated()).not.toMatch(/tamper/i);
  });

  it('says the analysis was not evaluated instead of claiming there are no signals (#1320)', () => {
    const text = unevaluated({
      analysis: {
        analyzerVersions: { quiet: '1' },
        analyzerStatus: { quiet: { version: '1', status: 'ok' } },
        signals: [],
        reviewPriority: 0,
      },
    });
    expect(text).not.toContain('No analysis signals');
    expect(text).toMatch(/^Analysis:\s+NOT EVALUATED/m);
  });

  it('still lists the signals found in the unchecked events (#1320)', () => {
    const text = unevaluated({
      analysis: {
        analyzerVersions: { quiet: '1' },
        analyzerStatus: { quiet: { version: '1', status: 'ok' } },
        signals: [
          {
            analyzerId: 'quiet',
            dimension: 'automation',
            score: 1,
            confidence: 1,
            severity: 'notice',
            evidence: [],
            summary: 'something to look at',
          },
        ],
        reviewPriority: 0.5,
      },
    });
    expect(text).toMatch(/^Analysis:\s+NOT EVALUATED/m);
    expect(text).toContain('something to look at');
  });

  it('does not count zero signals in the authorship line (#1320)', () => {
    expect(unevaluated()).toMatch(/^Authorship:.*input origin not evaluated — /m);
  });

  it('claims no PoSW recomputation even in full mode', () => {
    expect(unevaluated({ mode: 'full' })).not.toContain('PoSW');
  });

  it('prints the version as the failure reason right under the FAILED header', () => {
    expect(failureHeader(unevaluated())).toContain(`Error: ${VERSION_ERROR}`);
  });

  it('does not print the version error line twice when nothing else failed', () => {
    expect(unevaluated().split(VERSION_ERROR).length - 1).toBe(1);
  });

  it('keeps FAILED for a supported proof whose chain is broken', () => {
    const text = plain(
      formatResult(output({ valid: false, chainValid: false, assurance: assurance({ integrity: 'failed' }) }))
    );
    expect(text).toMatch(/^Integrity:\s+FAILED/m);
    expect(text).toMatch(/^Hash Chain:\s+FAIL$/m);
    expect(text).not.toContain('NOT EVALUATED');
  });
});

describe('formatResult — Submission section (#293)', () => {
  const pair = (overrides: Partial<SubmissionPair>): SubmissionPair => ({
    proofPath: 'valid_proof.json',
    status: 'match',
    expectedSource: 'valid.js',
    ...overrides,
  });

  it('says a lone JSON input was not checked', () => {
    expect(plain(formatResult(output()))).toMatch(/^Submission: not checked/m);
  });

  it('shows MATCH for an identical source without any failure line', () => {
    const text = plain(formatResult(output({ submission: { pair: pair({}), severity: 'ok' } })));

    expect(text).toMatch(/^--- Submission ---$/m);
    expect(text).toMatch(/^Source:\s+valid\.js\s+MATCH/m);
    expect(text).not.toContain('Submission failed');
  });

  it('shows MISMATCH with sizes and the first difference, and a failure line under FAILED', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          submission: {
            pair: pair({
              status: 'mismatch',
              mismatch: { proofContentBytes: 1, sourceBytes: 32, firstDifferenceOffset: 0 },
            }),
            severity: 'failure',
          },
        })
      )
    );

    expect(text).toContain('Verification FAILED');
    expect(text).toContain('Submission failed: bundled source differs from the verified proof content (valid.js)');
    expect(text).toMatch(/^Source:\s+valid\.js\s+MISMATCH/m);
    expect(text).toContain('source 32 bytes, proof.content 1 bytes, first difference at byte 0');
    // 提出物の不整合を、チェーンの成功メッセージの `Error:` として出さない
    expect(text).not.toMatch(/^\s*Error:/m);
  });

  it('still prints the chain error when the chain itself failed next to a submission failure', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          chainValid: false,
          errorMessage: 'Previous hash mismatch',
          submission: { pair: pair({ status: 'ambiguous', reason: 'cannot pair' }), severity: 'failure' },
        })
      )
    );

    expect(text).toContain('Error: Previous hash mismatch');
    expect(text).toContain('Submission failed: cannot determine which source file belongs to this proof');
  });

  it('shows MISSING as a warning that does not fail the run', () => {
    const text = plain(
      formatResult(output({ submission: { pair: pair({ status: 'missing-source' }), severity: 'warning' } }))
    );

    expect(text).toContain('Verification PASSED');
    expect(text).toMatch(/^Source:\s+MISSING \(expected valid\.js/m);
  });

  it('shows AMBIGUOUS and UNCHECKABLE with their reasons', () => {
    const ambiguous = plain(
      formatResult(
        output({
          valid: false,
          submission: {
            pair: pair({ status: 'ambiguous', reason: 'more than one proof expects it' }),
            severity: 'failure',
          },
        })
      )
    );
    const uncheckable = plain(
      formatResult(
        output({
          valid: false,
          submission: {
            pair: { proofPath: 'a_proof.json', status: 'uncheckable', reason: 'proof has no filename or content' },
            severity: 'failure',
          },
        })
      )
    );

    expect(ambiguous).toMatch(/^Source:\s+AMBIGUOUS \(valid\.js: more than one proof expects it\)/m);
    expect(uncheckable).toMatch(/^Source:\s+UNCHECKABLE \(proof has no filename or content\)/m);
    expect(uncheckable).toContain('Submission failed: proof has no filename/content');
  });

  it('does not let a source name from the ZIP forge a line or colour (safe())', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          submission: {
            pair: pair({
              status: 'mismatch',
              expectedSource: 'x\u001b[32m\n✓ forged_proof.json',
              mismatch: { proofContentBytes: 1, sourceBytes: 2, firstDifferenceOffset: 0 },
            }),
            severity: 'failure',
          },
        })
      )
    );

    expect(text).not.toMatch(/^✓ forged_proof\.json/m);
    expect(text).toContain('(sanitized)');
  });
});

describe('formatOrphanSources (#293)', () => {
  it('lists every orphan as a warning line, with the name sanitized', () => {
    const text = plain(formatOrphanSources(['extra.py', 'y\n✓ forged.c']));

    expect(text).toContain('! Source file not matched to any proof: extra.py');
    expect(text.split('\n').filter((l) => l.startsWith('✓'))).toEqual([]);
  });
});

describe('formatResult — テンプレート注入量の advisory (#416)', () => {
  it('prints the template and typed character counts as an INFO line in the advisory section', async () => {
    const events = [
      { type: 'templateInjection', timestamp: 0, data: { content: 'x'.repeat(500), contentLength: 0 } },
      { type: 'contentChange', timestamp: 1000, data: 'y'.repeat(10), inputType: 'insertText' },
    ];
    const analysis = await runAnalysis({
      proof: { proof: { events } } as never,
      verification: { valid: true, metadataValid: true, chainValid: true, isPureTyping: true } as never,
    });

    const text = plain(formatResult(output({ analysis })));

    const section = text.slice(text.indexOf('--- Analysis (advisory) ---'));
    const line = section.split('\n').find((l) => l.includes('Template-injected content'));
    expect(line).toBe(
      '  [INFO] transcription-topology: Template-injected content: 500 chars from templates, 10 chars typed'
    );
  });
});

describe('formatResult — 分析できなかった分析器 (#301)', () => {
  function analysisSection(text: string): string {
    return text.slice(text.indexOf('--- Analysis (advisory) ---'));
  }

  it('names every analyzer that failed or timed out on one Analysis unavailable line', () => {
    const text = plain(
      formatResult(
        output({
          analysis: {
            analyzerVersions: { boom: '1', hang: '1' },
            analyzerStatus: {
              boom: { version: '1', status: 'failed', message: 'analyzer failure' },
              hang: { version: '1', status: 'timeout', message: 'did not settle within 10000 ms' },
            },
            signals: [],
            reviewPriority: 0,
          },
        })
      )
    );

    expect(analysisSection(text)).toContain('Analysis unavailable: boom (failed), hang (timeout)');
  });

  it('does not claim No analysis signals when every analyzer failed', () => {
    const text = plain(
      formatResult(
        output({
          analysis: {
            analyzerVersions: { boom: '1' },
            analyzerStatus: { boom: { version: '1', status: 'failed', message: 'analyzer failure' } },
            signals: [],
            reviewPriority: 0,
          },
        })
      )
    );

    expect(analysisSection(text)).not.toContain('No analysis signals.');
  });

  it('prints No analysis signals when every analyzer finished ok with nothing to report', () => {
    const text = plain(
      formatResult(
        output({
          analysis: {
            analyzerVersions: { quiet: '1' },
            analyzerStatus: { quiet: { version: '1', status: 'ok' } },
            signals: [],
            reviewPriority: 0,
          },
        })
      )
    );

    expect(analysisSection(text)).toContain('No analysis signals.');
    expect(analysisSection(text)).not.toContain('Analysis unavailable');
  });

  it('keeps the failure message of an external analyzer on one sanitized line', () => {
    const text = plain(
      formatResult(
        output({
          analysis: {
            analyzerVersions: { boom: '1' },
            analyzerStatus: { boom: { version: '1', status: 'failed', message: 'x\n✓ Verification PASSED' } },
            signals: [],
            reviewPriority: 0,
          },
        })
      )
    );

    expect(text.split('\n').filter((l) => l.startsWith('✓ Verification PASSED'))).toHaveLength(1);
    expect(analysisSection(text)).toContain('boom: x✓ Verification PASSED (sanitized)');
  });
});

describe('formatResult — 分析の材料 (#721)', () => {
  function analysisWith(coverage?: AnalysisReport['coverage']): AnalysisReport {
    return {
      analyzerVersions: { quiet: '1' },
      analyzerStatus: { quiet: { version: '1', status: 'ok' } },
      ...(coverage ? { coverage } : {}),
      signals: [],
      reviewPriority: 0,
    };
  }

  function coverage(
    status: KeystrokeSampleStatus,
    dwellSamples: number,
    unattributed = { chars: 0, edits: 0 }
  ): AnalysisCoverage {
    return {
      keystrokeSamples: { status, dwellSamples, requiredDwellSamples: 30 },
      editEvidence: {
        insertedChars: 100 + unattributed.chars,
        keystrokeChars: 80,
        editorAssistChars: 14,
        imeChars: 6,
        recordedSeparatelyChars: 0,
        unattributedChars: unattributed.chars,
        unattributedEdits: unattributed.edits,
      },
    };
  }

  /** `--- Analysis (advisory) ---` の節の行 (この出力では最後の節)。 */
  function analysisLines(analysis: AnalysisReport): string[] {
    const text = plain(formatResult(output({ analysis })));
    return text.slice(text.indexOf('--- Analysis (advisory) ---')).split('\n');
  }

  it.each([
    ['not-evaluated', 0, 'typing rhythm not evaluated (no keystrokes recorded, or too few events)'],
    ['insufficient', 29, 'too few, typing rhythm not evaluated'],
    ['sufficient', 30, 'enough to evaluate typing rhythm'],
  ] as const)('prints %s samples apart from No analysis signals', (status, samples, note) => {
    const lines = analysisLines(analysisWith(coverage(status, samples)));
    expect(lines).toContain('No analysis signals.');
    expect(lines).toContain(`Keystroke samples: ${samples} of 30 needed — ${note}`);
  });

  it('prints the inserted characters by observed basis and says not matched is not misconduct', () => {
    const lines = analysisLines(analysisWith(coverage('not-evaluated', 0, { chars: 62, edits: 8 })));
    expect(lines).toContain(
      'Inserted chars: 162 — keystrokes 80, completion/brackets 14, IME 6, paste/bulk/undo 0, not matched 62 (8 edits)'
    );
    expect(lines.some((l) => l.includes('Not matched is not misconduct'))).toBe(true);
  });

  it('says that a failed count by interval is not the same as nothing to look at (#1019)', () => {
    const failed = 'Input by interval: could not be counted. This does not mean there is nothing to look at.';
    const text = (coverageIntervals: CoverageIntervalSummary) =>
      plain(formatResult(output({ analysis: analysisWith(), coverageIntervals })));
    expect(text({ status: 'failed' })).toContain(failed);
    expect(text({ status: 'available', intervals: [] })).not.toContain(failed);
  });

  it('leaves out the not-matched note when every edit has an observed basis', () => {
    const lines = analysisLines(analysisWith(coverage('sufficient', 30)));
    expect(lines.some((l) => l.includes('Not matched is not misconduct'))).toBe(false);
  });

  it('prints no material lines for a report written before coverage existed', () => {
    const lines = analysisLines(analysisWith());
    expect(lines).toContain('No analysis signals.');
    expect(lines.some((l) => /Keystroke samples|Inserted chars/.test(l))).toBe(false);
  });
});

/**
 * 未署名の末尾 (#295): 最後の署名 cp より後のイベントはサーバ時刻の上界を持たない。Timeline が
 * ANCHORED にならない理由を、Anchoring 行の最終署名位置と警告行で読めるようにする。
 */
describe('formatResult — 未署名の末尾 (#295)', () => {
  function signedCheckpoints(
    coverage: Partial<SignedCheckpointsVerificationResult['coverage']>
  ): SignedCheckpointsVerificationResult {
    return {
      valid: true,
      anchored: true,
      details: [],
      coverage: {
        signedCount: 1,
        lastSignedEventIndex: 0,
        coverageRatio: 1 / 3,
        unsignedTailEvents: 2,
        terminalAnchored: false,
        ...coverage,
      },
      temporal: null,
      density: null,
    };
  }

  it('shows the position of the last signed event on the Anchoring line', () => {
    const text = plain(formatResult(output({ signedCheckpoints: signedCheckpoints({}) })));

    expect(text).toMatch(/^Anchoring: +VERIFIED \(1 signed checkpoints, 33\.3% coverage, last signed event #0\)$/m);
  });

  it('warns with the count of trailing events not covered by a signed checkpoint', () => {
    const text = plain(formatResult(output({ signedCheckpoints: signedCheckpoints({}) })));

    expect(text).toContain('  ! 2 trailing events are not covered by a signed checkpoint (unsigned tail)');
  });

  it('does not warn about an unsigned tail when the last signed checkpoint is the final event', () => {
    const text = plain(
      formatResult(
        output({
          signedCheckpoints: signedCheckpoints({
            signedCount: 3,
            lastSignedEventIndex: 2,
            coverageRatio: 1,
            unsignedTailEvents: 0,
            terminalAnchored: true,
          }),
        })
      )
    );

    expect(text).toContain('last signed event #2');
    expect(text).not.toContain('unsigned tail');
  });
});

describe('formatResult — acceptance policy (#296)', () => {
  const NONE = {
    requireRootAnchor: false,
    requireAnchorDensity: false,
    requireSignedCheckpoints: false,
    requireTerminalAnchor: false,
  };

  function policy(overrides: Partial<AcceptancePolicyResult> = {}): AcceptancePolicyResult {
    return {
      applied: { ...NONE, requireSignedCheckpoints: true, requireTerminalAnchor: true },
      evaluated: true,
      violations: [],
      ...overrides,
    };
  }

  it('prints nothing about the policy when no requirement is applied, byte for byte', () => {
    const without = formatResult(output());
    const withEmptyPolicy = formatResult(output({ policy: { applied: NONE, evaluated: true, violations: [] } }));

    expect(withEmptyPolicy).toBe(without);
    expect(plain(without)).not.toContain('Acceptance policy');
  });

  it('lists the applied requirements by their CLI flags', () => {
    const text = plain(formatResult(output({ policy: policy() })));

    expect(text).toContain('--- Acceptance policy ---');
    expect(text).toMatch(/^Applied: +--require-signed-checkpoints, --require-final-anchor$/m);
  });

  it('says all requirements are met when there is no violation', () => {
    const text = plain(formatResult(output({ policy: policy() })));

    expect(text).toMatch(/^Result: +all requirements met$/m);
    expect(text).not.toContain('FAIL signed-checkpoints-missing');
  });

  it('prints one FAIL line per violation with its code, and the unsigned tail count for the final anchor', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          errorMessage: 'Signed checkpoints are required but the proof has none',
          policy: policy({
            violations: [
              { code: 'signed-checkpoints-missing', message: 'Signed checkpoints are required but the proof has none' },
              {
                code: 'terminal-anchor-missing',
                message:
                  'A signed checkpoint on the final event is required but the last events are not covered by one',
                unsignedTailEvents: 3,
              },
            ],
          }),
        })
      )
    );

    expect(text).toMatch(/^Result: +2 requirement\(s\) not met$/m);
    expect(text).toContain('  FAIL signed-checkpoints-missing: Signed checkpoints are required but the proof has none');
    expect(text).toMatch(/^ {2}FAIL terminal-anchor-missing: .+ \(3 unsigned trailing events\)$/m);
  });

  it('says the policy was not evaluated when verification itself failed', () => {
    const text = plain(formatResult(output({ valid: false, chainValid: false, policy: policy({ evaluated: false }) })));

    expect(text).toMatch(/^Result: +not evaluated \(verification failed\)$/m);
    expect(text).not.toContain('FAIL signed-checkpoints-missing');
  });

  it('places the policy section after the checks, apart from them', () => {
    const text = plain(formatResult(output({ policy: policy() })));

    expect(text.indexOf('Submission: not checked')).toBeGreaterThan(text.indexOf('--- Checks ---'));
    expect(text.indexOf('--- Acceptance policy ---')).toBeGreaterThan(text.indexOf('Submission: not checked'));
  });

  it('keeps a violation entry on one line even if it carries control characters', () => {
    const forged = policy({
      violations: [{ code: 'signed-checkpoints-missing', message: 'x\nHash Chain:  PASS' }],
    });
    const text = plain(formatResult(output({ valid: false, policy: forged })));

    // 本物の Checks の 1 行だけが行頭に立ち、注入した行は FAIL 行の中に収まる。
    expect(text.match(/^Hash Chain: {2}PASS$/gm)).toHaveLength(1);
    expect(text).toContain('  FAIL signed-checkpoints-missing: xHash Chain:  PASS (sanitized)');
  });
});

describe('formatResult — monitoring evidence (#722)', () => {
  const NONE = {
    requireRootAnchor: false,
    requireAnchorDensity: false,
    requireSignedCheckpoints: false,
    requireTerminalAnchor: false,
  };

  function evidence(
    shots: Partial<MonitoringEvidence['screenshots']> = {},
    share: Partial<MonitoringEvidence['screenShare']> = {}
  ): MonitoringEvidence {
    return {
      screenshots: {
        inspectable: true,
        manifestPresent: true,
        chainRecorded: 2,
        verified: 2,
        missingFromManifest: 0,
        missingImages: 0,
        tampered: 0,
        ...shots,
      },
      screenShare: {
        starts: 1,
        stops: 0,
        optOuts: 0,
        windowFromEventIndex: 0,
        windowToEventIndex: 9,
        windowDurationMs: 120_000,
        sharedMs: 120_000,
        gaps: [],
        ...share,
      },
      observation: {
        absences: 3,
        shortAbsences: 2,
        shortAbsenceTotalMs: 1_250,
        absencesWithoutCapture: 1,
        longestCaptureIntervalMs: 30_040,
      },
    };
  }

  function monitoringPolicy(violations: AcceptancePolicyResult['violations'] = []): AcceptancePolicyResult {
    return {
      applied: NONE,
      evaluated: true,
      violations,
      monitoringApplied: { requireScreenshots: true, requireScreenShare: true },
    };
  }

  it('reports the absences and the capture interval as counts marked as not a verdict, without a warning mark (#724)', () => {
    const text = plain(formatResult(output({ policy: monitoringPolicy(), monitoring: evidence() })));
    const from = text.indexOf('Absences and captures while sharing');
    const section = text.slice(from, text.indexOf('outside the share.', from));

    expect(section).toContain('(reported only, not a verdict)');
    expect(section).toContain('Absences: 3 (2 returned within 5.0s, 1.3s in total)');
    expect(section).toContain('Absences without a recorded capture: 1');
    expect(section).toContain('Longest interval between captures: 30s');
    expect(section).not.toMatch(/^ *(!|FAIL)/m);
  });

  it('prints no capture counts for a proof that never shared the screen (#724)', () => {
    const never = evidence({}, { starts: 0, optOuts: 1 });
    never.observation = {
      absences: 0,
      shortAbsences: 0,
      shortAbsenceTotalMs: 0,
      absencesWithoutCapture: 0,
      longestCaptureIntervalMs: null,
    };
    const text = plain(formatResult(output({ policy: monitoringPolicy(), monitoring: never })));

    expect(text).toContain('--- Monitoring ---');
    expect(text).not.toContain('Absences');
    expect(text).not.toContain('Longest interval');
  });

  it('lists the monitoring flags under Applied even when no ADR-0043 requirement is set', () => {
    const text = plain(formatResult(output({ policy: monitoringPolicy(), monitoring: evidence() })));

    expect(text).toMatch(/^Applied: +--require-screenshots, --require-screen-share$/m);
    expect(text).toMatch(/^Result: +all requirements met$/m);
  });

  it('adds the missing count and the missing manifest to a screenshots-missing violation', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          policy: monitoringPolicy([
            { code: 'screenshots-missing', message: 'm', missingImages: 2, manifestPresent: false },
          ]),
        })
      )
    );

    expect(text).toContain(
      'FAIL screenshots-missing: m (2 image(s) missing; screenshots/manifest.json is missing or empty)'
    );
  });

  it('adds the mismatched count to a screenshots-tampered violation', () => {
    const text = plain(
      formatResult(
        output({
          valid: false,
          policy: monitoringPolicy([{ code: 'screenshots-tampered', message: 't', tamperedImages: 1 }]),
        })
      )
    );

    expect(text).toContain('FAIL screenshots-tampered: t (1 image(s) do not match)');
  });

  it('says a monitoring violation is not a finding of misconduct, and only for monitoring violations', () => {
    const monitoringText = plain(
      formatResult(
        output({ valid: false, policy: monitoringPolicy([{ code: 'screen-share-not-recorded', message: 's' }]) })
      )
    );
    const anchorText = plain(
      formatResult(
        output({
          valid: false,
          policy: {
            applied: { ...NONE, requireSignedCheckpoints: true },
            evaluated: true,
            violations: [{ code: 'signed-checkpoints-missing', message: 'x' }],
          },
        })
      )
    );

    expect(monitoringText).toContain('not by itself a finding of misconduct');
    expect(anchorText).not.toContain('finding of misconduct');
  });

  it('prints the monitoring section with the share time and each gap, reported only', () => {
    const text = plain(
      formatResult(
        output({
          policy: monitoringPolicy(),
          monitoring: evidence(
            {},
            {
              starts: 2,
              stops: 1,
              sharedMs: 95_500,
              gaps: [
                { reason: 'before-start', fromEventIndex: 0, toEventIndex: 1, durationMs: 500 },
                {
                  reason: 'stopped',
                  stopReason: 'user_stopped',
                  fromEventIndex: 4,
                  toEventIndex: 6,
                  durationMs: 24_000,
                },
                { reason: 'opted-out', fromEventIndex: 8, toEventIndex: null, durationMs: 0 },
              ],
            }
          ),
        })
      )
    );

    expect(text).toContain('--- Monitoring ---');
    expect(text).toContain("Screenshots: 2/2 recorded in this proof's chain are present and match");
    expect(text).toContain('Screen share: shared 96s of 120s (2 start(s), 1 stop(s))');
    expect(text).toContain('Gaps (reported only; no threshold is applied yet): 3');
    expect(text).toContain('- before sharing started: event 0 → event 1, 0.5s');
    expect(text).toContain('- sharing stopped (user_stopped): event 4 → event 6, 24s');
    expect(text).toContain('- opted out of sharing: event 8 → end, 0.0s');
  });

  it('prints each screenshot state in the monitoring section', () => {
    const notInspectable = plain(
      formatResult(output({ monitoring: evidence({ inspectable: false, chainRecorded: 3 }) }))
    );
    const none = plain(formatResult(output({ monitoring: evidence({ chainRecorded: 0, verified: 0 }) })));
    const partial = plain(
      formatResult(
        output({
          monitoring: evidence({
            manifestPresent: false,
            verified: 0,
            missingFromManifest: 1,
            missingImages: 0,
            tampered: 1,
          }),
        })
      )
    );

    expect(notInspectable).toContain('Screenshots: not inspectable (proof JSON only; 3 recorded in the chain)');
    expect(none).toContain("Screenshots: none recorded in this proof's chain");
    expect(partial).toContain('(screenshots/manifest.json is missing or empty)');
    expect(partial).toContain('! 1 missing');
    expect(partial).toContain('! 1 do not match their recorded hash');
  });

  it('distinguishes a share that was never started from one opted out of', () => {
    const never = plain(formatResult(output({ monitoring: evidence({}, { starts: 0 }) })));
    const optedOut = plain(formatResult(output({ monitoring: evidence({}, { starts: 0, optOuts: 1 }) })));

    expect(never).toContain('Screen share: never started');
    expect(optedOut).toContain('Screen share: opted out, never started');
  });

  it('prints no monitoring section without a summary', () => {
    expect(plain(formatResult(output()))).not.toContain('--- Monitoring ---');
  });
});

describe('printUsage — acceptance policy flags (#296)', () => {
  function usageText(): string {
    const lines: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
    try {
      printUsage();
    } finally {
      console.log = original;
    }
    return plain(lines.join('\n'));
  }

  it.each(['--require-signed-checkpoints', '--require-final-anchor'])('documents %s', (flag) => {
    expect(usageText()).toMatch(new RegExp(`^  ${flag}$`, 'm'));
  });
});

describe('formatResult — 封印 starter の照合 (#718)', () => {
  function examWithStarter(
    starter: NonNullable<NonNullable<Extract<CLIExamResult, { present: true }>['binding']>['starter']>
  ): CLIExamResult {
    const base = examBindingLate() as Extract<CLIExamResult, { present: true }>;
    const valid = starter.status !== 'mismatch';
    return {
      ...base,
      binding: {
        ...base.binding!,
        valid,
        starter,
        ...(valid ? {} : { reason: starter.reason }),
      },
    };
  }

  function starterLine(text: string): string | undefined {
    return text.split('\n').find((line) => line.startsWith('Starter:'));
  }

  it('prints PASS on the Starter line when the injections match the sealed starter', () => {
    const text = plain(formatResult(output({ exam: examWithStarter({ status: 'matched' }) })));
    expect(starterLine(text)).toContain('PASS');
  });

  it('prints FAIL on the Starter line and the starter reason when an injection differs', () => {
    const reason = 'Template injection at event 2 does not match the sealed starter';
    const text = plain(
      formatResult(output({ valid: false, exam: examWithStarter({ status: 'mismatch', reason, eventIndex: 2 }) }))
    );
    expect(starterLine(text)).toContain('FAIL');
    expect(text).toContain(`Reason: ${reason}`);
  });

  it('prints NOT EVALUATED rather than PASS or FAIL for a legacy package', () => {
    const text = plain(formatResult(output({ exam: examWithStarter({ status: 'not-evaluated', reason: 'legacy' }) })));
    const line = starterLine(text) ?? '';
    expect(line).toContain('NOT EVALUATED');
    expect(line).not.toMatch(/PASS|FAIL/);
  });

  it('omits the Starter line when the binding result carries no starter check', () => {
    const text = plain(formatResult(output({ exam: examBindingFailed() })));
    expect(starterLine(text)).toBeUndefined();
  });
});

describe('formatResult — 許可言語の照合 (#727)', () => {
  function examWithLanguage(
    language: NonNullable<NonNullable<Extract<CLIExamResult, { present: true }>['binding']>['language']>
  ): CLIExamResult {
    const base = examBindingLate() as Extract<CLIExamResult, { present: true }>;
    const valid = language.status !== 'not-allowed';
    return {
      ...base,
      binding: {
        ...base.binding!,
        valid,
        language,
        ...(valid ? {} : { reason: language.reason }),
      },
    };
  }

  function languagesLine(text: string): string | undefined {
    return text.split('\n').find((line) => line.startsWith('Languages:'));
  }

  it('prints PASS on the Languages line when the proof language is allowed', () => {
    const text = plain(formatResult(output({ exam: examWithLanguage({ status: 'allowed' }) })));
    expect(languagesLine(text)).toContain('PASS');
  });

  it('prints FAIL on the Languages line and the language reason when the proof language is not allowed', () => {
    const reason = "Proof language is not one of the exam package's allowed languages";
    const text = plain(
      formatResult(output({ valid: false, exam: examWithLanguage({ status: 'not-allowed', reason }) }))
    );
    expect(languagesLine(text)).toContain('FAIL');
    expect(text).toContain(`Reason: ${reason}`);
  });

  it('prints NOT EVALUATED rather than PASS or FAIL when the package lists no languages', () => {
    const text = plain(
      formatResult(output({ exam: examWithLanguage({ status: 'not-evaluated', reason: 'none declared' }) }))
    );
    const line = languagesLine(text) ?? '';
    expect(line).toContain('NOT EVALUATED');
    expect(line).not.toMatch(/PASS|FAIL/);
  });

  it('omits the Languages line when the binding result carries no language check', () => {
    const text = plain(formatResult(output({ exam: examBindingFailed() })));
    expect(languagesLine(text)).toBeUndefined();
  });

  it('does not claim the whole execution history in the PASS wording', () => {
    const text = plain(formatResult(output({ exam: examWithLanguage({ status: 'allowed' }) })));
    expect(languagesLine(text)).toContain('self-reported');
  });
});

describe('formatResult — the SEB section (#1053)', () => {
  const evaluated = (code: SebMatchCode, overrides: Partial<EvaluatedSebEvidence> = {}): SebEvidence => ({
    status: 'evaluated',
    code,
    matchedEventIndexes: [1, 5],
    mismatchedEventIndexes: [9],
    absentEventIndexes: [],
    untrustedEnvironmentEventIndexes: [],
    ...overrides,
  });

  /** `--require-seb` を立てた結果。違反は shared と同じ形で付ける */
  function required(seb: SebEvidence): string {
    const violations = seb.code === 'seb-match' ? [] : [{ code: seb.code, message: 'reason of the violation' }];
    const policy = {
      applied: normalizeAcceptancePolicy({}),
      evaluated: true,
      violations,
      sebApplied: { requireSeb: true },
    };
    return plain(formatResult(output({ valid: violations.length === 0, policy, seb })));
  }

  it('is left out, with no mention of SEB, when the requirement is not set', () => {
    expect(plain(formatResult(output()))).not.toContain('SEB');
  });

  it('shows the code and how many records matched', () => {
    const text = required(evaluated('seb-config-key-mismatch', { absentEventIndexes: [2, 3, 4] }));
    expect(text).toContain('Config Key:  seb-config-key-mismatch:');
    expect(text).toContain('Records:     2 match, 1 do not match, 3 opened outside SEB');
  });

  it('says how many records were not counted because of their key', () => {
    const text = required(evaluated('seb-not-recorded', { untrustedEnvironmentEventIndexes: [7] }));
    expect(text).toContain('1 record(s) not counted');
  });

  it('says that a match is not proof that SEB was used', () => {
    expect(required(evaluated('seb-match'))).toContain('a match does not prove that SEB was used');
  });

  it.each(['seb-opened-outside', 'seb-config-key-mismatch', 'seb-not-recorded'] as const)(
    'says that %s is not by itself a finding of misconduct',
    (code) => {
      expect(required(evaluated(code))).toContain('not by itself a finding of misconduct');
    }
  );

  it('does not present a case with nothing to compare as a result about the student', () => {
    const text = required({ status: 'not-applicable', code: 'seb-package-not-provided' });
    expect(text).toContain('Config Key:  not compared (seb-package-not-provided):');
    expect(text).not.toMatch(/Records: {5}|finding of misconduct/);
  });

  it('lists the requirement among the applied ones', () => {
    expect(required(evaluated('seb-match'))).toContain('Applied:     --require-seb');
  });
});

describe('formatResult — input conditions (#1324)', () => {
  type Evaluated = Extract<InputConditionsEvidence, { status: 'evaluated' }>;
  const evidence = (
    externalInput: Partial<Evaluated['externalInput']> = {},
    assist: Partial<Evaluated['assist']> = {}
  ): InputConditionsEvidence => ({
    status: 'evaluated',
    externalInput: { code: 'external-input-none', eventIndexes: [], unconfirmedInternalPastes: [], ...externalInput },
    assist: { code: 'assist-not-specified', turnedOff: [], differences: [], ...assist },
  });
  const advisory = (inputConditions: InputConditionsEvidence): string =>
    plain(formatResult(output({ inputConditions })));

  it('is left out when the proof was not compared', () => {
    expect(plain(formatResult(output()))).not.toMatch(/input conditions/i);
  });

  it('is marked as advisory, with no policy section, when the requirement is not set', () => {
    const text = advisory(evidence({ code: 'external-input-recorded', eventIndexes: [4, 9] }));
    expect(text).toContain('--- Input conditions (advisory) ---');
    expect(text).toContain(
      'Pasting and dropping from outside: RECORDED: not allowed, but the proof records it 2 time(s)'
    );
    expect(text).toContain('at event:  4, 9\n');
    expect(text).not.toContain('--- Acceptance policy ---');
  });

  it('shows only the first places of many records', () => {
    const eventIndexes = Array.from({ length: 12 }, (_, i) => i);
    expect(advisory(evidence({ code: 'external-input-recorded', eventIndexes }))).toContain('8, 9 (+2 more)');
  });

  it('tells pastes whose copy is not in the proof apart from external input', () => {
    const text = advisory(evidence({ unconfirmedInternalPastes: [7] }));
    expect(text).toContain('NO RECORD');
    expect(text).toContain('1 more paste(s) recorded as copied inside the editor');
  });

  it.each([
    [evidence({ code: 'external-input-allowed' }, { code: 'assist-allowed' }), ['ALLOWED', 'ALLOWED']],
    [evidence({ code: 'external-input-not-specified' }), ['NOT SPECIFIED', 'NOT SPECIFIED']],
  ])('says what the exam package specifies about both', (given, states) => {
    const text = advisory(given);
    expect([...text.matchAll(/(?:outside|aids): (ALLOWED|NOT SPECIFIED): the exam package/g)].map((m) => m[1])).toEqual(
      states
    );
  });

  it('lists the requirement and says that a violation is not a finding of misconduct', () => {
    const policy = {
      applied: normalizeAcceptancePolicy({}),
      evaluated: true,
      violations: [{ code: 'assist-differs' as const, message: 'reason of the violation' }],
      inputConditionsApplied: { requireInputConditions: true },
    };
    const inputConditions = evidence({}, { code: 'assist-differs', turnedOff: ['indent'] });
    const text = plain(formatResult(output({ valid: false, policy, inputConditions })));
    expect(text).toContain('Applied:     --require-input-conditions');
    expect(text).toContain('--- Input conditions ---');
    expect(text).toContain('FAIL assist-differs: reason of the violation');
    expect(text).toContain('not by itself a finding of misconduct');
  });
});

describe('p5.js in the human output (#1295)', () => {
  it('names the language p5.js on the Language line and in the language history', () => {
    const text = plain(
      formatResult(
        output({ language: 'p5js', spec: 'typing-proof@2', languageHistory: [{ sequence: 1, language: 'p5js' }] })
      )
    );
    expect(text).toContain('Language:        p5.js\n');
    expect(text).toContain('  event #1: p5.js\n');
  });
});
