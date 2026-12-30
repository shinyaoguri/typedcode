/**
 * ResultDataService (buildResultData) の入力検証のテスト。
 *
 * proof.json は攻撃者が自由に組み立てられる入力。UI へ渡す ResultData を組み立てる
 * この境界で、自己申告 mode を allowlist に落としておく (#210 の入力層の防御)。
 * 同じ契約を自己申告 language にも敷く (#248 — `ResultPanel` が className に補間するため)。
 */

import { describe, expect, it } from 'vitest';
import { buildResultData } from '../ResultDataService.js';
import type { VerifyTabState } from '../../types.js';

/** mode 以外は最小構成の検証済みタブ状態。 */
function tabState(mode: unknown): VerifyTabState {
  return {
    id: 'tab-1',
    filename: 'main.py',
    language: 'python',
    status: 'verified',
    progress: 100,
    proofData: {
      mode,
      content: '',
      proof: { events: [] },
    },
    verificationResult: {
      support: { status: 'supported', spec: 'legacy-typing-proof@1.2.0', declared: { version: '1.2.0' } },
      chainValid: true,
      isPureTyping: true,
    },
  } as unknown as VerifyTabState;
}

/** language 以外は最小構成の検証済みタブ状態。 */
function languageTabState(language: unknown): VerifyTabState {
  return {
    ...tabState('casual'),
    language,
  } as unknown as VerifyTabState;
}

describe('buildResultData — self-asserted mode', () => {
  it('passes through a known mode', () => {
    expect(buildResultData(tabState('exam'))?.mode).toBe('exam');
  });

  it('drops a mode carrying an HTML payload so the UI never renders it', () => {
    expect(buildResultData(tabState('<img src=x onerror=alert(1)>'))?.mode).toBeUndefined();
  });

  it('drops an unknown mode label', () => {
    expect(buildResultData(tabState('teacher'))?.mode).toBeUndefined();
  });

  it('leaves mode undefined for legacy proofs without the field', () => {
    expect(buildResultData(tabState(undefined))?.mode).toBeUndefined();
  });
});

describe('buildResultData — self-asserted language', () => {
  it('passes through a known language', () => {
    expect(buildResultData(languageTabState('python'))?.language).toBe('python');
  });

  it('drops a language that smuggles a CSS utility class into the code preview className', () => {
    // `language-ts hidden hljs …` になると `.hidden { display: none !important }` が勝ち、
    // <code> ごとコードプレビューが消える (#248)
    expect(buildResultData(languageTabState('ts hidden'))?.language).toBe('unknown');
  });

  it('drops a language carrying an HTML payload', () => {
    expect(buildResultData(languageTabState('<img src=x onerror=alert(1)>'))?.language).toBe('unknown');
  });

  it('falls back to unknown for a missing language field', () => {
    expect(buildResultData(languageTabState(undefined))?.language).toBe('unknown');
  });
});

describe('buildResultData — the spec card', () => {
  /** 検証の結果に仕様と言語の履歴を足したタブ (legacy の proof では、どちらも検証の結果に無い) */
  function specTabState(spec: string): VerifyTabState {
    const base = tabState('casual');
    const languageHistory = [{ sequence: 1, language: 'c' }];
    return {
      ...base,
      verificationResult: { ...base.verificationResult, spec, languageHistory },
    } as unknown as VerifyTabState;
  }

  it('names the spec a typing-proof@2 proof was verified with', () => {
    expect(buildResultData(specTabState('typing-proof@2'))?.spec).toEqual({
      id: 'typing-proof@2',
      languageHistory: [{ sequence: 1, language: 'c' }],
    });
  });

  it('is left out for a legacy proof', () => {
    expect(buildResultData(tabState('casual'))?.spec).toBeUndefined();
  });
});

describe('buildResultData — the recorded operations (#1145)', () => {
  it('hands over the summary made by the worker as it is, and nothing when the proof was not checked', () => {
    const state = tabState('casual');
    const summary = { status: 'chain-check-failed' as const };
    expect(buildResultData(state)?.recordedOperations).toBeUndefined();
    state.verificationResult!.recordedOperations = summary;
    expect(buildResultData(state)?.recordedOperations).toBe(summary);
  });
});

describe('buildResultData — the receipts of signed checkpoints (#1147)', () => {
  it('hands over the summary made by the worker as it is, and nothing when the proof was not checked', () => {
    const state = tabState('casual');
    const summary = { status: 'no-record' as const };
    expect(buildResultData(state)?.checkpointReceipts).toBeUndefined();
    state.verificationResult!.checkpointReceipts = summary;
    expect(buildResultData(state)?.checkpointReceipts).toBe(summary);
  });
});

describe('buildResultData — the SEB records (#1053)', () => {
  it('hands over the comparison made by the worker as it is inside the exam binding', () => {
    const state = tabState('exam');
    const seb = { status: 'not-applicable' as const, code: 'seb-not-specified' as const };
    Object.assign(state.proofData!, { exam: { examId: 'exam-1', problemId: 'p1', variant: null } });
    state.verificationResult!.exam = {
      present: true,
      rootValid: true,
      packageProvided: true,
      withoutProctorCode: false,
    };
    state.verificationResult!.sebEvidence = seb;
    expect(buildResultData(state)?.examBinding?.seb).toBe(seb);
  });

  it('hands over the comparison with the input conditions the same way (#1324)', () => {
    const state = tabState('exam');
    const inputConditions = { status: 'not-applicable' as const, code: 'input-binding-not-verified' as const };
    Object.assign(state.proofData!, { exam: { examId: 'exam-1', problemId: 'p1', variant: null } });
    state.verificationResult!.exam = {
      present: true,
      rootValid: true,
      packageProvided: true,
      withoutProctorCode: false,
    };
    state.verificationResult!.inputConditions = inputConditions;
    expect(buildResultData(state)?.examBinding?.inputConditions).toBe(inputConditions);
  });
});
