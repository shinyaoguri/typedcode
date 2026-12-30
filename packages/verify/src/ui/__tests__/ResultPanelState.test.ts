// @vitest-environment happy-dom
/**
 * 結果パネルの判定の状態契約 (verify/AGENTS.md「状態契約 (data-* 属性)」, ADR-0034)。
 *
 * E2E は翻訳テキストや色クラスではなく、ここで固定する data-* を読んで判定を assert する。
 * 色クラスは、整合性 partial と時刻アンカー unanchored がどちらも `neutral` で区別できないため、
 * 生の enum 値を属性で出すこと自体を仕様として固定する。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  summarizeProcess,
  type AnalysisReport,
  type AssuranceResult,
  type ExamBindingVerificationResult,
  type InputOrigin,
  type IntegrityLevel,
  type ProcessSummary,
  type SebEvidence,
  type TemporalLevel,
} from '@typedcode/shared';
import { ResultPanel, type ResultData } from '../ResultPanel.js';
import { TabController, type TabControllerDependencies } from '../controllers/TabController.js';
import { VerifyTabManager } from '../../state/VerifyTabManager.js';
import { UIStateManager } from '../../state/UIStateManager.js';
import type { TrustLevel } from '../../types.js';
import { t } from '../../i18n/index.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

function assurance(overrides: Partial<AssuranceResult> = {}): AssuranceResult {
  return {
    integrity: 'proven',
    temporal: 'anchored',
    provenance: { pureTyping: true, notableSignals: 0, reviewPriority: 0 },
    ...overrides,
  };
}

function resultData(overrides: Partial<ResultData> = {}, level: TrustLevel = 'verified'): ResultData {
  return {
    filename: 'main.c_proof.json',
    content: 'int main(void) { return 0; }',
    language: 'c',
    evaluated: true,
    result: { chainValid: true, pureTyping: true },
    poswCheck: { status: 'pass', specIterations: 1000 },
    eventCount: 10,
    typingTime: '1s',
    typingSpeed: '1',
    trustResult: { level, issues: [] },
    headline: { finding: 'intact' },
    assurance: assurance(),
    ...overrides,
  };
}

function strip(): HTMLElement {
  return document.getElementById('assurance-strip')!;
}

function chip(axis: string): HTMLElement | null {
  return strip().querySelector<HTMLElement>(`.assurance-chip[data-axis="${axis}"]`);
}

function statusIcon(): HTMLElement {
  return document.getElementById('result-status-icon')!;
}

let panel: ResultPanel;

beforeEach(() => {
  mountVerifyIndexHtml();
  panel = new ResultPanel();
});

afterEach(() => {
  panel.stopProgressTimer();
});

describe('ResultPanel assurance state contract', () => {
  it.each<IntegrityLevel>(['proven', 'partial', 'failed', 'not-evaluated'])(
    'exposes integrity=%s as the raw value on both the strip and the integrity chip',
    (integrity) => {
      panel.render(resultData({ assurance: assurance({ integrity }) }));

      expect(strip().dataset.integrity).toBe(integrity);
      expect(chip('integrity')?.dataset.level).toBe(integrity);
    }
  );

  it.each<TemporalLevel>(['anchored', 'partial', 'unanchored', 'exam-t0'])(
    'exposes temporal=%s as the raw value on both the strip and the temporal chip',
    (temporal) => {
      panel.render(resultData({ assurance: assurance({ temporal }) }));

      expect(strip().dataset.temporal).toBe(temporal);
      expect(chip('temporal')?.dataset.level).toBe(temporal);
    }
  );

  it('tells integrity=partial apart from temporal=unanchored although both chips share the neutral colour', () => {
    panel.render(resultData({ assurance: assurance({ integrity: 'partial', temporal: 'anchored' }) }));
    const integrityPartial = { strip: { ...strip().dataset }, neutralAxes: chipAxes('neutral') };

    panel.render(resultData({ assurance: assurance({ integrity: 'proven', temporal: 'unanchored' }) }));
    const unanchored = { strip: { ...strip().dataset }, neutralAxes: chipAxes('neutral') };

    expect(integrityPartial.strip).toMatchObject({ integrity: 'partial', temporal: 'anchored' });
    expect(unanchored.strip).toMatchObject({ integrity: 'proven', temporal: 'unanchored' });
    expect(integrityPartial.neutralAxes).toEqual(['integrity']);
    expect(unanchored.neutralAxes).toEqual(['temporal']);
  });

  it.each([true, false])('exposes pureTyping=%s without giving the advisory provenance chip a level', (pureTyping) => {
    panel.render(
      resultData({
        assurance: assurance({ provenance: { pureTyping, notableSignals: null, reviewPriority: null } }),
      })
    );

    expect(strip().dataset.pureTyping).toBe(String(pureTyping));
    expect(chip('provenance')?.dataset.pureTyping).toBe(String(pureTyping));
    expect(chip('provenance')?.hasAttribute('data-level')).toBe(false);
  });

  it('round-trips a hostile self-asserted mode through data-mode without injecting attributes', () => {
    const payload = '" data-level="proven';
    panel.render(resultData({ mode: payload as ResultData['mode'] }));

    const modeChip = chip('mode');
    expect(modeChip?.dataset.mode).toBe(payload);
    expect(modeChip?.hasAttribute('data-level')).toBe(false);
  });

  it('carries no assurance attributes when the result has no assurance', () => {
    panel.render(resultData({ assurance: assurance({ integrity: 'failed' }) }));
    panel.render(resultData({ assurance: undefined }));

    expect(strip().hasAttribute('data-integrity')).toBe(false);
    expect(strip().hasAttribute('data-temporal')).toBe(false);
    expect(strip().hasAttribute('data-pure-typing')).toBe(false);
    expect(strip().hasAttribute('data-input-origin')).toBe(false);
  });
});

describe('ResultPanel input origin (external input / internal paste of unverified origin)', () => {
  const card = () => document.getElementById('card-typing')!;
  const text = (id: string) => document.getElementById(id)!.textContent!;
  const chipText = () => chip('provenance')!.querySelector('.assurance-chip-value')!.textContent!;

  function renderOrigin(inputOrigin: InputOrigin, overrides: Partial<ProcessSummary> = {}, internalPasteCount = 0) {
    const pureTyping = inputOrigin === 'pure-typing';
    panel.render(
      resultData({
        result: { chainValid: true, pureTyping, internalPasteCount },
        assurance: assurance({ provenance: { pureTyping, notableSignals: null, reviewPriority: null } }),
        processSummary: { ...summarizeProcess([]), inputOrigin, ...overrides },
      })
    );
  }

  it.each<InputOrigin>(['pure-typing', 'external', 'unverified-internal-paste', 'mixed'])(
    'exposes %s as the raw value on the strip and on the typing card',
    (origin) => {
      renderOrigin(origin);
      expect([strip().dataset.inputOrigin, card().dataset.inputOrigin]).toEqual([origin, origin]);
    }
  );

  it('never says external input when only an internal paste of unverified origin broke Pure Typing', () => {
    renderOrigin('unverified-internal-paste');
    expect(text('typing-badge')).toBe(t('result.typingUnverifiedInternalPaste'));
    expect(text('external-input')).toBe(t('result.externalInputUnverified'));
    expect(chipText()).toBe(t('assurance.unverifiedInternalPaste'));
    expect([text('typing-badge'), text('external-input'), chipText()].join()).not.toContain(t('result.externalInput'));
  });

  it('names both when external input and an internal paste of unverified origin are recorded', () => {
    renderOrigin('mixed');
    expect(text('typing-badge')).toContain(t('result.typingExternal'));
    expect(text('typing-badge')).toContain(t('result.typingUnverifiedInternalPaste'));
    expect(text('external-input')).toBe(t('result.externalInputMixed'));
    expect(chipText()).toContain(t('assurance.pureTypingNo'));
    expect(chipText()).toContain(t('assurance.unverifiedInternalPaste'));
  });

  it('keeps the wording of external input, with or without a process summary', () => {
    renderOrigin('external');
    const withSummary = [text('typing-badge'), text('external-input'), chipText()];
    panel.render(
      resultData({
        result: { chainValid: true, pureTyping: false },
        assurance: assurance({ provenance: { pureTyping: false, notableSignals: null, reviewPriority: null } }),
      })
    );
    expect(withSummary).toEqual([
      t('result.typingExternal'),
      t('result.externalInputYes'),
      t('assurance.pureTypingNo'),
    ]);
    expect([text('typing-badge'), text('external-input'), chipText()]).toEqual(withSummary);
  });

  it('draws external input and an unverified internal paste in the same neutral colour, not as a failed check', () => {
    renderOrigin('external');
    const external = document.getElementById('typing-badge')!.className;
    renderOrigin('unverified-internal-paste');
    expect([external, document.getElementById('typing-badge')!.className]).toEqual([
      'result-card-badge pending',
      'result-card-badge pending',
    ]);
  });

  it('shows how many recorded internal pastes have their source text in the proof', () => {
    renderOrigin('pure-typing', { verifiedInternalPasteCount: 1 }, 2);
    expect(text('internal-paste-count')).toBe(t('result.internalPasteVerified', { count: 2, verified: 1 }));
    expect(document.getElementById('internal-paste-count')!.dataset.verified).toBe('1');
  });

  it('does not let the record of an internal paste read as a confirmed one', () => {
    renderOrigin('pure-typing', { verifiedInternalPasteCount: 0 }, 1);
    expect(text('internal-paste-count')).toBe(t('result.internalPasteVerified', { count: 1, verified: 0 }));
  });

  it('leaves no origin behind while the next file is being verified', () => {
    renderOrigin('external', {}, 1);
    panel.startProgress('other_proof.json');
    expect([strip(), card()].map((el) => el.hasAttribute('data-input-origin'))).toEqual([false, false]);
    expect(document.getElementById('internal-paste-count')!.hasAttribute('data-verified')).toBe(false);
  });

  it('leaves no origin behind when the next proof was not evaluated', () => {
    renderOrigin('unverified-internal-paste', { verifiedInternalPasteCount: 1 }, 1);
    panel.render(
      resultData({
        evaluated: false,
        result: { chainValid: false, pureTyping: false },
        assurance: assurance({
          integrity: 'not-evaluated',
          provenance: { pureTyping: false, notableSignals: null, reviewPriority: null },
        }),
      })
    );
    expect(strip().dataset.inputOrigin).toBe('not-evaluated');
    expect(card().hasAttribute('data-input-origin')).toBe(false);
    expect(document.getElementById('internal-paste-count')!.hasAttribute('data-verified')).toBe(false);
  });
});

describe('ResultPanel for a proof that was not evaluated (#995)', () => {
  const CHECK_CARDS = ['typing', 'chain', 'posw', 'anchoring'] as const;
  const badge = (card: string): HTMLElement => document.getElementById(`${card}-badge`)!;
  const notEvaluated = (): ResultData =>
    resultData(
      {
        evaluated: false,
        result: { chainValid: false, pureTyping: false },
        poswCheck: undefined,
        assurance: assurance({
          integrity: 'not-evaluated',
          temporal: 'unanchored',
          provenance: { pureTyping: false, notableSignals: null, reviewPriority: null },
        }),
      },
      'failed'
    );

  it('draws the integrity chip in neither the failure nor the warning colour', () => {
    panel.render(notEvaluated());
    expect([...chip('integrity')!.classList]).toContain('neutral');
    expect([...chip('integrity')!.classList]).not.toContain('error');
    expect(chipAxes('warning')).not.toContain('integrity');
  });

  it('marks every check card as not evaluated instead of failed', () => {
    panel.render(notEvaluated());
    for (const card of CHECK_CARDS) {
      expect(badge(card).classList.contains('pending')).toBe(true);
      expect(badge(card).textContent).toBe(t('assurance.notEvaluated'));
    }
  });

  describe('the analysis card (#1320)', () => {
    const analysisCard = () => document.getElementById('card-analysis')!;
    const content = () => document.getElementById('analysis-content')!;
    const analyzed = (signals: AnalysisReport['signals'] = []): AnalysisReport => ({
      analyzerVersions: { quiet: '1.0.0' },
      analyzerStatus: { quiet: { version: '1.0.0', status: 'ok' } },
      signals,
      reviewPriority: signals.length > 0 ? 0.5 : 0,
    });
    const notice = {
      analyzerId: 'quiet',
      dimension: 'automation' as const,
      score: 1,
      confidence: 1,
      severity: 'notice' as const,
      evidence: [],
      summary: 'something to look at',
    };

    it('says not evaluated like the other cards instead of claiming there are no signals', () => {
      panel.render({ ...notEvaluated(), analysis: analyzed() });
      expect(badge('analysis').classList.contains('pending')).toBe(true);
      expect(badge('analysis').textContent).toBe(t('assurance.notEvaluated'));
      expect(document.getElementById('analysis-icon')!.classList.contains('pending')).toBe(true);
      expect(analysisCard().dataset.analysisAvailability).toBe('not-evaluated');
      expect(content().textContent).not.toContain(t('analysis.noSignals'));
      expect(content().textContent).toContain(t('analysis.notEvaluatedNote'));
    });

    it('keeps the signals it found in the content without turning them into the badge', () => {
      panel.render({ ...notEvaluated(), analysis: analyzed([notice]) });
      expect(badge('analysis').textContent).toBe(t('assurance.notEvaluated'));
      expect(content().querySelector('.analysis-summary')?.textContent).toBe('something to look at');
    });

    it('goes back to no signals when the next file was evaluated', () => {
      panel.render({ ...notEvaluated(), analysis: analyzed() });
      panel.render(resultData({ analysis: analyzed() }));
      expect(badge('analysis').classList.contains('success')).toBe(true);
      expect(badge('analysis').textContent).toBe(t('analysis.noSignals'));
      expect(analysisCard().dataset.analysisAvailability).toBe('complete');
      expect(content().textContent).not.toContain(t('analysis.notEvaluatedNote'));
    });

    it('does not count zero signals in the authorship chip', () => {
      const data = notEvaluated();
      data.assurance!.provenance.notableSignals = 0;
      panel.render(data);
      expect(chip('provenance')!.textContent).not.toContain(t('assurance.signals'));
    });
  });

  it('does not say in the time chip that the record has no signature', () => {
    panel.render(notEvaluated());
    expect(chip('temporal')!.querySelector('.assurance-chip-value')!.textContent).toBe(t('assurance.notEvaluated'));
  });

  it('notes at the timeline and the writing figures that the record was not checked, until an evaluated file is shown', () => {
    const notes = () =>
      ['timeline', 'result-side-writing'].map((id) => document.querySelector(`#${id} .unchecked-note`));
    panel.render(notEvaluated());
    expect(notes().map((note) => (note as HTMLElement).hidden)).toEqual([false, false]);
    panel.render(resultData());
    expect(notes().map((note) => (note as HTMLElement).hidden)).toEqual([true, true]);
  });

  it('leaves no not-evaluated card behind when the next file was evaluated', () => {
    panel.render(notEvaluated());
    panel.render(resultData());
    expect(CHECK_CARDS.map((card) => badge(card).textContent)).not.toContain(t('assurance.notEvaluated'));
  });
});

describe('ResultPanel overall verdict state contract', () => {
  it.each<TrustLevel>(['verified', 'noted', 'partial', 'failed'])(
    'exposes the TrustCalculator level %s on the status icon',
    (level) => {
      panel.render(resultData({}, level));

      expect(statusIcon().dataset.level).toBe(level);
    }
  );

  it('draws the noted level in neither the success nor the warning colour (#214 / #1441)', () => {
    panel.render(resultData({}, 'noted'));

    expect(statusIcon().className).toBe('result-status-icon noted');
    expect(statusIcon().querySelector('i')?.className).toBe('codicon codicon-info');
  });

  it('draws each issue with the mark of its own severity, and never a warning mark on a note', () => {
    const severities = ['error', 'warning', 'note'] as const;
    panel.render(
      resultData({
        trustResult: {
          level: 'failed',
          issues: severities.map((severity) => ({ component: 'anchoring', severity, message: severity })),
        },
      })
    );

    const items = [...document.querySelectorAll<HTMLElement>('#trust-issues-list .trust-issue-item')];
    expect(items.map((el) => [el.dataset.severity, el.className, el.querySelector('i')?.className])).toEqual([
      ['error', 'trust-issue-item error', 'codicon codicon-error'],
      ['warning', 'trust-issue-item warning', 'codicon codicon-warning'],
      ['note', 'trust-issue-item note', 'codicon codicon-info'],
    ]);
  });
});

describe('ResultPanel headline (#1441)', () => {
  const title = () => document.getElementById('result-status-title')!;
  const time = () => document.getElementById('result-status-time')!;

  it('says the integrity and the time in two separate sentences', () => {
    panel.render(resultData({ assurance: assurance({ temporal: 'unanchored' }) }, 'noted'));

    expect(title().textContent).toBe(t('result.headlineIntact'));
    expect(time().textContent).toBe(t('result.timeUnanchored'));
    expect(time().hidden).toBe(false);
    expect([title().dataset.finding, time().dataset.temporal]).toEqual(['intact', 'unanchored']);
  });

  it('names the event the record stops connecting at, in the text and in data-broken-at', () => {
    panel.render(resultData({ headline: { finding: 'broken-chain', brokenAt: 12 } }, 'failed'));

    expect(title().textContent).toBe(t('result.headlineBrokenChain', { index: 12 }));
    expect(title().dataset.brokenAt).toBe('12');
  });

  it('drops the event number when the next record is intact', () => {
    panel.render(resultData({ headline: { finding: 'broken-chain', brokenAt: 12 } }, 'failed'));
    panel.render(resultData());

    expect(title().hasAttribute('data-broken-at')).toBe(false);
  });

  it('says nothing about the time of a record that was not checked', () => {
    panel.render(
      resultData({ headline: { finding: 'not-evaluated' }, assurance: assurance({ integrity: 'not-evaluated' }) })
    );

    expect(time().hidden).toBe(true);
    expect(time().hasAttribute('data-temporal')).toBe(false);
  });

  it.each([
    ['another file starts verifying', (p: ResultPanel) => p.startProgress('other_proof.json')],
    ['the panel is reset', (p: ResultPanel) => p.reset()],
  ])('leaves no finding and no time behind when %s', (_label, transition) => {
    panel.render(resultData({ headline: { finding: 'broken-chain', brokenAt: 3 } }));

    transition(panel);

    expect(title().hasAttribute('data-finding')).toBe(false);
    expect(title().hasAttribute('data-broken-at')).toBe(false);
    expect(time().hidden).toBe(true);
    expect(time().hasAttribute('data-temporal')).toBe(false);
  });
});

describe('ResultPanel displayed file state contract (#281 v2)', () => {
  function statusCard(): HTMLElement {
    return document.getElementById('result-status-card')!;
  }

  it('exposes the filename of the file whose verdict is on screen', () => {
    panel.render(resultData({ filename: 'b_proof.json' }));

    expect(statusCard().dataset.filename).toBe('b_proof.json');
  });

  it.each([
    ['another file starts verifying', (p: ResultPanel) => p.startProgress('other_proof.json')],
    [
      'a plaintext file is opened',
      (p: ResultPanel) => p.renderPlaintext({ filename: 'main.c', content: '', language: 'c' }),
    ],
    ['the panel is reset', (p: ResultPanel) => p.reset()],
  ])('drops the filename when %s', (_label, transition) => {
    panel.render(resultData({ filename: 'b_proof.json' }));

    transition(panel);

    expect(statusCard().hasAttribute('data-filename')).toBe(false);
  });
});

describe('ResultPanel exam binding card without a problem package (#281 v5)', () => {
  it('shows a bound root in the neutral colour and expands the card so the load-package prompt is visible', () => {
    panel.render(
      resultData({
        examBinding: {
          examId: 'exam-1',
          problemId: 'p1',
          variant: null,
          rootValid: true,
          packageProvided: false,
          withoutProctorCode: false,
        },
      })
    );

    expect(document.getElementById('card-exam-binding')?.classList.contains('expanded')).toBe(true);
    expect(document.getElementById('exam-icon')?.classList.contains('pending')).toBe(true);
    expect(document.getElementById('exam-badge')?.classList.contains('pending')).toBe(true);
    expect(document.getElementById('exam-note-row')?.style.display).toBe('flex');
  });
});

describe('ResultPanel exam binding card — sealed starter row (#718)', () => {
  function binding(
    starter: ExamBindingVerificationResult['starter'],
    valid = starter?.status !== 'mismatch'
  ): ExamBindingVerificationResult {
    return {
      valid,
      packageSignatureValid: true,
      packageHashMatches: true,
      rootMatches: true,
      problemContentHashMatches: true,
      identifiersMatch: true,
      timeBox: null,
      ...(starter ? { starter } : {}),
      ...(valid ? {} : { reason: starter?.reason ?? 'failed' }),
    };
  }

  function renderWith(b: ExamBindingVerificationResult): void {
    panel.render(
      resultData({
        examBinding: {
          examId: 'exam-1',
          problemId: 'p1',
          variant: null,
          rootValid: true,
          packageProvided: true,
          withoutProctorCode: false,
          binding: b,
        },
      })
    );
  }

  function starterRow(): HTMLElement {
    return document.getElementById('exam-starter-row')!;
  }

  it.each(['matched', 'mismatch', 'not-evaluated'] as const)(
    'exposes the raw starter status %s on data-starter',
    (status) => {
      renderWith(binding({ status, reason: 'r' }));
      expect(starterRow().style.display).toBe('flex');
      expect(starterRow().dataset.starter).toBe(status);
    }
  );

  it('hides the starter row when the binding result carries no starter check', () => {
    renderWith(binding({ status: 'matched' }));
    renderWith(binding(undefined, false));
    expect(starterRow().style.display).toBe('none');
    expect(starterRow().hasAttribute('data-starter')).toBe(false);
  });

  it('marks a starter mismatch as FAIL and an unevaluated starter as neither PASS nor FAIL', () => {
    renderWith(binding({ status: 'mismatch', reason: 'r' }));
    const failText = document.getElementById('exam-starter')!.textContent;
    renderWith(binding({ status: 'not-evaluated', reason: 'r' }));
    const notEvaluatedText = document.getElementById('exam-starter')!.textContent;
    expect(failText).toBe('FAIL');
    expect(notEvaluatedText).not.toMatch(/PASS|FAIL/);
  });
});

describe('ResultPanel exam binding card — allowed language row (#727)', () => {
  function binding(
    language: ExamBindingVerificationResult['language'],
    valid = language?.status !== 'not-allowed'
  ): ExamBindingVerificationResult {
    return {
      valid,
      packageSignatureValid: true,
      packageHashMatches: true,
      rootMatches: true,
      problemContentHashMatches: true,
      identifiersMatch: true,
      timeBox: null,
      ...(language ? { language } : {}),
      ...(valid ? {} : { reason: language?.reason ?? 'failed' }),
    };
  }

  function renderWith(b: ExamBindingVerificationResult | undefined): void {
    panel.render(
      resultData({
        examBinding: {
          examId: 'exam-1',
          problemId: 'p1',
          variant: null,
          rootValid: true,
          packageProvided: b !== undefined,
          withoutProctorCode: false,
          ...(b ? { binding: b } : {}),
        },
      })
    );
  }

  function languageRow(): HTMLElement {
    return document.getElementById('exam-language-row')!;
  }

  it.each(['allowed', 'not-allowed', 'not-evaluated'] as const)(
    'exposes the raw language check status %s on data-language-check',
    (status) => {
      renderWith(binding({ status, reason: 'r' }));
      expect(languageRow().style.display).toBe('flex');
      expect(languageRow().dataset.languageCheck).toBe(status);
    }
  );

  it('hides the language row when the binding result carries no language check', () => {
    renderWith(binding({ status: 'allowed' }));
    renderWith(binding(undefined, false));
    expect(languageRow().style.display).toBe('none');
    expect(languageRow().hasAttribute('data-language-check')).toBe(false);
  });

  it('hides the language row when no problem package was provided', () => {
    renderWith(binding({ status: 'allowed' }));
    renderWith(undefined);
    expect(languageRow().style.display).toBe('none');
  });

  it('marks a disallowed language as FAIL and an unevaluated one as neither PASS nor FAIL', () => {
    renderWith(binding({ status: 'not-allowed', reason: 'r' }));
    const failText = document.getElementById('exam-language')!.textContent;
    renderWith(binding({ status: 'not-evaluated', reason: 'r' }));
    const notEvaluatedText = document.getElementById('exam-language')!.textContent;
    expect(failText).toBe('FAIL');
    expect(notEvaluatedText).not.toMatch(/PASS|FAIL/);
  });
});

describe('ResultPanel exam binding card — proctor code row (#1624)', () => {
  const renderExam = (withoutProctorCode: boolean): void =>
    panel.render(
      resultData({
        examBinding: {
          examId: 'exam-1',
          problemId: 'p1',
          variant: null,
          rootValid: true,
          packageProvided: false,
          withoutProctorCode,
        },
      })
    );
  const row = (): HTMLElement => document.getElementById('exam-proctor-code-row')!;

  it('says where to check the start time of an exam without a proctor code, even without the package', () => {
    renderExam(true);
    expect([row().style.display, row().dataset.proctorCode]).toEqual(['flex', 'none']);
    expect(document.getElementById('exam-proctor-code')!.textContent).toBe(t('result.examNoProctorCode'));
  });

  it('hides the row and drops the attribute of the previous proof for an exam that uses a code', () => {
    renderExam(true);
    renderExam(false);
    expect([row().style.display, row().hasAttribute('data-proctor-code')]).toEqual(['none', false]);
  });
});

describe('ResultPanel exam binding card — SEB row (#1053)', () => {
  function evaluated(code: 'seb-match' | 'seb-opened-outside' | 'seb-config-key-mismatch' | 'seb-not-recorded') {
    return {
      status: 'evaluated',
      code,
      matchedEventIndexes: [],
      mismatchedEventIndexes: [],
      absentEventIndexes: [],
      untrustedEnvironmentEventIndexes: [],
    } satisfies SebEvidence;
  }

  function renderWith(seb: SebEvidence | undefined): void {
    panel.render(
      resultData({
        examBinding: {
          examId: 'exam-1',
          problemId: 'p1',
          variant: null,
          rootValid: true,
          packageProvided: true,
          withoutProctorCode: false,
          seb,
        },
      })
    );
  }

  const sebRow = (): HTMLElement => document.getElementById('exam-seb-row')!;
  const sebText = (): string => document.getElementById('exam-seb')!.textContent;

  it.each(['seb-match', 'seb-opened-outside', 'seb-config-key-mismatch', 'seb-not-recorded'] as const)(
    'exposes the raw code %s on data-seb and shows the row',
    (code) => {
      renderWith(evaluated(code));
      expect(sebRow().style.display).toBe('flex');
      expect(sebRow().dataset.seb).toBe(code);
    }
  );

  it('describes each code with its own translated text', () => {
    const texts = (['seb-match', 'seb-opened-outside', 'seb-config-key-mismatch', 'seb-not-recorded'] as const).map(
      (code) => {
        renderWith(evaluated(code));
        return sebText();
      }
    );
    expect(texts).toEqual([
      t('result.examSebMatch'),
      t('result.examSebOpenedOutside'),
      t('result.examSebMismatch'),
      t('result.examSebNotRecorded'),
    ]);
  });

  it.each<[string, SebEvidence | undefined]>([
    ['the exam package does not specify SEB', { status: 'not-applicable', code: 'seb-not-specified' }],
    ['the proof was not evaluated', undefined],
  ])('hides the row and drops the previous code when %s', (_label, seb) => {
    renderWith(evaluated('seb-match'));
    renderWith(seb);
    expect(sebRow().style.display).toBe('none');
    expect(sebRow().hasAttribute('data-seb')).toBe(false);
  });

  it('drops the previous code when the next proof has no exam binding', () => {
    renderWith(evaluated('seb-match'));
    panel.render(resultData());
    expect(sebRow().hasAttribute('data-seb')).toBe(false);
  });
});

describe('ResultPanel exam binding card — input conditions (#1324)', () => {
  it('shows the comparison on the card, and drops it when the next proof has no exam binding', () => {
    const container = document.getElementById('exam-input-conditions')!;
    panel.render(
      resultData({
        examBinding: {
          examId: 'exam-1',
          problemId: 'p1',
          variant: null,
          rootValid: true,
          packageProvided: true,
          withoutProctorCode: false,
          inputConditions: { status: 'not-applicable', code: 'input-binding-not-verified' },
        },
      })
    );
    expect(container.dataset.state).toBe('not-verified');

    panel.render(resultData());
    expect(container.hasAttribute('data-state')).toBe(false);
  });
});

describe('ResultPanel exam binding card — package check rows after switching proofs (#1268)', () => {
  // 既定値と見分けられるよう、照合の結果は FAIL 側の値にしておく
  const checkedBinding: ExamBindingVerificationResult = {
    valid: false,
    packageSignatureValid: true,
    packageHashMatches: true,
    rootMatches: true,
    problemContentHashMatches: true,
    identifiersMatch: true,
    timeBox: null,
    starter: { status: 'mismatch', reason: 'r' },
    language: { status: 'not-allowed', reason: 'r' },
    reason: 'r',
  };

  function examProof(binding?: ExamBindingVerificationResult): Partial<ResultData> {
    return {
      examBinding: {
        examId: 'exam-1',
        problemId: 'p1',
        variant: null,
        rootValid: true,
        packageProvided: binding !== undefined,
        withoutProctorCode: false,
        ...(binding ? { binding } : {}),
      },
    };
  }

  function checkAttributes(): { starter: string | null; language: string | null } {
    return {
      starter: document.getElementById('exam-starter-row')!.getAttribute('data-starter'),
      language: document.getElementById('exam-language-row')!.getAttribute('data-language-check'),
    };
  }

  it.each<[string, Partial<ResultData>]>([
    ['an exam proof not checked against a problem package', examProof()],
    ['a proof without an exam binding', {}],
  ])('drops the starter and language statuses of the previous proof when the next one is %s', (_label, next) => {
    panel.render(resultData(examProof(checkedBinding)));
    panel.render(resultData(next));
    expect(checkAttributes()).toEqual({ starter: null, language: null });
  });

  it('restores the starter and language statuses when the checked proof is shown again', () => {
    panel.render(resultData(examProof(checkedBinding)));
    panel.render(resultData(examProof()));
    panel.render(resultData());
    panel.render(resultData(examProof(checkedBinding)));
    expect(checkAttributes()).toEqual({ starter: 'mismatch', language: 'not-allowed' });
  });
});

describe('ResultPanel verdict while no verdict is shown', () => {
  const transitions: Array<[string, (p: ResultPanel) => void]> = [
    ['another file starts verifying', (p) => p.startProgress('other_proof.json')],
    ['a plaintext file is opened', (p) => p.renderPlaintext({ filename: 'main.c', content: '', language: 'c' })],
    ['the panel is reset', (p) => p.reset()],
    ['a cancelled file is opened (#331)', (p) => p.showCancelled('cancelled_proof.json')],
  ];

  it.each(transitions)('drops the previous verdict attributes when %s', (_label, transition) => {
    panel.render(resultData({ assurance: assurance({ integrity: 'failed' }) }, 'failed'));

    transition(panel);

    expect(strip().hasAttribute('data-integrity')).toBe(false);
    expect(strip().hasAttribute('data-temporal')).toBe(false);
    expect(strip().hasAttribute('data-pure-typing')).toBe(false);
    expect(statusIcon().hasAttribute('data-level')).toBe(false);
  });
});

describe('TabController opening a tab whose verification errored', () => {
  it('replaces the previously shown verdict instead of leaving it on screen', () => {
    const tabManager = new VerifyTabManager();
    const controller = new TabController({
      tabManager,
      uiState: new UIStateManager(),
      resultPanel: panel,
      getTimelineChart: () => null,
      getMouseChart: () => null,
    } as unknown as TabControllerDependencies);

    // 直前に別ファイルの判定を表示していた。
    panel.render(resultData({ filename: 'good_proof.json' }, 'verified'));
    tabManager.addTab({
      id: 'broken',
      filename: 'broken_proof.json',
      language: 'json',
      status: 'error',
      progress: 0,
      proofData: null,
      verificationResult: null,
      error: 'unsupported format',
    });

    controller.showTabContent('broken');

    expect(strip().hasAttribute('data-integrity')).toBe(false);
    expect(statusIcon().hasAttribute('data-level')).toBe(false);
    expect(document.getElementById('vp-filename')?.textContent).toBe('broken_proof.json');
  });
});

describe('ResultPanel cancel / retry buttons (#331)', () => {
  const cancelBtn = () => document.getElementById('vp-cancel-btn') as HTMLButtonElement;
  const retryBtn = () => document.getElementById('vp-retry-btn') as HTMLButtonElement;

  it('offers cancel, not retry, while a file is verifying', () => {
    panel.startProgress('main.c_proof.json');

    expect(cancelBtn().hidden).toBe(false);
    expect(retryBtn().hidden).toBe(true);
  });

  it.each<[string, (p: ResultPanel) => void]>([
    ['verification finishes', (p) => p.finishProgress()],
    ['verification fails', (p) => p.errorProgress('chain', 'boom')],
  ])('hides cancel once %s', (_label, settle) => {
    panel.startProgress('main.c_proof.json');

    settle(panel);

    expect(cancelBtn().hidden).toBe(true);
    expect(retryBtn().hidden).toBe(true);
  });

  it('offers retry, not cancel, for a cancelled file', () => {
    panel.startProgress('main.c_proof.json');

    panel.showCancelled('main.c_proof.json');

    expect(cancelBtn().hidden).toBe(true);
    expect(retryBtn().hidden).toBe(false);
  });

  it('forwards the button clicks to the cancel / retry handlers', () => {
    const calls: string[] = [];
    panel.onCancelRequested = () => calls.push('cancel');
    panel.onRetryRequested = () => calls.push('retry');

    cancelBtn().click();
    retryBtn().click();

    expect(calls).toEqual(['cancel', 'retry']);
  });
});

describe('TabController opening a cancelled tab (#331)', () => {
  it('shows the cancelled view instead of leaving the previous verdict on screen', () => {
    const tabManager = new VerifyTabManager();
    const controller = new TabController({
      tabManager,
      uiState: new UIStateManager(),
      resultPanel: panel,
      getTimelineChart: () => null,
      getMouseChart: () => null,
    } as unknown as TabControllerDependencies);
    panel.render(resultData({ filename: 'good_proof.json' }, 'verified'));
    tabManager.addTab({
      id: 'stopped',
      filename: 'stopped_proof.json',
      language: 'c',
      status: 'cancelled',
      progress: 0,
      proofData: null,
      verificationResult: null,
    });

    controller.showTabContent('stopped');

    expect(strip().hasAttribute('data-integrity')).toBe(false);
    expect(statusIcon().hasAttribute('data-level')).toBe(false);
    expect(document.getElementById('vp-filename')?.textContent).toBe('stopped_proof.json');
    expect((document.getElementById('vp-retry-btn') as HTMLButtonElement).hidden).toBe(false);
  });
});

describe('ResultPanel chart tab state contract (#395)', () => {
  const activeTabs = () =>
    [...document.querySelectorAll<HTMLElement>('.chart-tab[data-active="true"]')].map((el) => el.id);
  const activePanels = () =>
    [...document.querySelectorAll<HTMLElement>('.chart-panel[data-active="true"]')].map((el) => el.id);

  it('marks only the lanes tab and panel active before any tab is clicked', () => {
    expect(activeTabs()).toEqual(['tab-lanes']);
    expect(activePanels()).toEqual(['panel-lanes']);
  });

  it('moves data-active to the clicked tab and its panel, leaving no attribute on the others', () => {
    document.getElementById('tab-timeline')!.click();
    expect(activeTabs()).toEqual(['tab-timeline']);
    expect(activePanels()).toEqual(['panel-timeline']);

    document.getElementById('tab-mouse')!.click();
    expect(activeTabs()).toEqual(['tab-mouse']);
    expect(activePanels()).toEqual(['panel-mouse']);
  });
});

describe('ResultPanel chart drawing state contract (#1073 / #1077)', () => {
  it('notifies the clicked chart tab only after its panel has become the shown one', () => {
    const shown: { tab: string; activePanels: string[] }[] = [];
    panel.onChartTabShown = (tab) =>
      shown.push({
        tab,
        activePanels: [...document.querySelectorAll<HTMLElement>('.chart-panel.active')].map((el) => el.id),
      });

    document.getElementById('tab-timeline')!.click();

    expect(shown).toEqual([{ tab: 'timeline', activePanels: ['panel-timeline'] }]);
  });

  it('reports the chart tab whose panel is shown, and none while the charts are out of sight', () => {
    expect(panel.getActiveChartTab()).toBe('lanes');
    document.getElementById('tab-mouse')!.click();
    expect(panel.getActiveChartTab()).toBe('mouse');
    document.getElementById('panel-tab-evidence')!.click();
    expect(panel.getActiveChartTab()).toBeNull();
  });

  it('exposes the drawn event count on the panel and removes the attribute when it is not drawn', () => {
    const timeline = document.getElementById('panel-timeline')!;

    panel.setChartPanelDrawn('timeline', 42);
    expect(timeline.dataset.drawnEvents).toBe('42');

    panel.setChartPanelDrawn('timeline', null);
    expect(timeline.hasAttribute('data-drawn-events')).toBe(false);
  });

  it('exposes the raw keydown and mouse event counts on #chart-stats', () => {
    panel.updateChartStats({ keydownCount: 12, avgDwellTime: 80.4, avgFlightTime: 120.6, mouseEventCount: 0 });

    const stats = document.getElementById('chart-stats')!;
    expect(stats.dataset.keydownCount).toBe('12');
    expect(stats.dataset.mouseEventCount).toBe('0');
  });
});

/** 色クラス `colour` を持つチップの軸 (data-axis) の一覧。 */
function chipAxes(colour: 'neutral' | 'warning'): string[] {
  return Array.from(strip().querySelectorAll<HTMLElement>(`.assurance-chip.${colour}`)).map(
    (el) => el.dataset.axis ?? '?'
  );
}
