import { describe, it, expect } from 'vitest';
import { automationAnalyzer } from '../analysis/analyzers/automationAnalyzer.js';
import type { AnalysisInput } from '../analysis/types.js';

/** automationAnalyzer が触る最小フィールドだけを持つ AnalysisInput を組む。 */
function inputWith(opts: {
  probe?: { webdriver: boolean | null; automationGlobals: string[] };
  renderer?: string;
  /** keyDown/keyUp イベントを足す。isTrusted=false が untrusted 合成打鍵 (ADR-0018)。 */
  keystrokes?: Array<{ type: 'keyDown' | 'keyUp'; isTrusted?: boolean }>;
}): AnalysisInput {
  const events: unknown[] = [];
  if (opts.probe) {
    events.push({ sequence: 0, timestamp: 0, type: 'environmentProbe', data: opts.probe });
  }
  for (const k of opts.keystrokes ?? []) {
    const data: Record<string, unknown> = { key: 'a', code: 'KeyA', modifiers: {} };
    if (k.isTrusted === false) data.isTrusted = false;
    events.push({ sequence: events.length, timestamp: events.length, type: k.type, data });
  }
  return {
    proof: {
      proof: { events },
      fingerprint: { components: { webgl: { unmaskedRenderer: opts.renderer } } },
    } as unknown as AnalysisInput['proof'],
    verification: {
      valid: true,
      metadataValid: true,
      chainValid: true,
      isPureTyping: true,
    } as AnalysisInput['verification'],
  };
}

interface Probe {
  webdriver: boolean | null;
  automationGlobals: string[];
}

const CLEAN: Probe = { webdriver: false, automationGlobals: [] };

/** 環境の確認 (typing-proof@2 は複数回) の間に打鍵を挟んだ入力。n 件目の確認の event index は `n * 2`。 */
function inputWithProbes(...probes: Probe[]): AnalysisInput {
  const input = inputWith({});
  const events = input.proof.proof.events as unknown[];
  for (const data of probes) {
    events.push({ sequence: events.length, timestamp: events.length, type: 'environmentProbe', data });
    events.push({ sequence: events.length, timestamp: events.length, type: 'keyDown', data: { key: 'a' } });
  }
  return input;
}

describe('automationAnalyzer', () => {
  it('raises a review signal when navigator.webdriver is true', async () => {
    const signals = await automationAnalyzer.analyze(inputWith({ probe: { webdriver: true, automationGlobals: [] } }));
    expect(signals).toHaveLength(1);
    expect(signals[0]?.severity).toBe('review');
    expect(signals[0]?.dimension).toBe('automation');
    expect(signals[0]?.evidence[0]?.fromEventIndex).toBe(0);
  });

  it('raises a review signal when automation globals are present', async () => {
    const signals = await automationAnalyzer.analyze(
      inputWith({ probe: { webdriver: false, automationGlobals: ['__playwright'] } })
    );
    expect(signals).toHaveLength(1);
    expect(signals[0]?.severity).toBe('review');
    expect(signals[0]?.summary).toContain('__playwright');
  });

  it('raises a notice for a headless-style GPU renderer', async () => {
    const signals = await automationAnalyzer.analyze(
      inputWith({ probe: { webdriver: false, automationGlobals: [] }, renderer: 'Google SwiftShader' })
    );
    expect(signals).toHaveLength(1);
    expect(signals[0]?.severity).toBe('notice');
  });

  it('stays silent on a clean environment', async () => {
    const signals = await automationAnalyzer.analyze(
      inputWith({
        probe: { webdriver: false, automationGlobals: [] },
        renderer: 'Apple M1 Pro',
      })
    );
    expect(signals).toHaveLength(0);
  });

  it('stays silent when no environment probe was captured', async () => {
    const signals = await automationAnalyzer.analyze(inputWith({ renderer: 'Apple M1 Pro' }));
    expect(signals).toHaveLength(0);
  });

  // #1193: 再開・タブへの復帰で確かめ直した環境 (typing-proof@2) も見る
  it('raises the webdriver signal from a later probe and points at that probe', async () => {
    const signals = await automationAnalyzer.analyze(
      inputWithProbes(CLEAN, { webdriver: true, automationGlobals: [] }, { webdriver: true, automationGlobals: [] })
    );
    expect(signals.map((s) => [s.summary, s.evidence])).toEqual([
      [
        'Automation flag present: navigator.webdriver = true',
        [{ fromEventIndex: 2, note: 'navigator.webdriver = true' }],
      ],
    ]);
  });

  it('raises the automation-globals signal from a later probe and points at that probe', async () => {
    const signals = await automationAnalyzer.analyze(
      inputWithProbes(CLEAN, { webdriver: false, automationGlobals: ['cdc_x'] }, CLEAN)
    );
    expect(signals.map((s) => [s.summary, s.evidence])).toEqual([
      ['Automation globals detected: cdc_x', [{ fromEventIndex: 2, note: 'cdc_x' }]],
    ]);
  });

  it('raises one signal per kind no matter how many probes report the same environment', async () => {
    const automated: Probe = { webdriver: true, automationGlobals: ['__playwright'] };
    const signals = await automationAnalyzer.analyze(inputWithProbes(automated, automated, automated));
    expect(signals.map((s) => [s.summary, s.evidence[0]?.fromEventIndex])).toEqual([
      ['Automation flag present: navigator.webdriver = true', 0],
      ['Automation globals detected: __playwright', 0],
    ]);
  });

  it('lists the automation globals of all probes once each, in the order they first appeared', async () => {
    const signals = await automationAnalyzer.analyze(
      inputWithProbes(
        { webdriver: false, automationGlobals: ['phantom', 'cdc_x'] },
        { webdriver: false, automationGlobals: ['__playwright', 'cdc_x'] }
      )
    );
    expect(signals.map((s) => [s.summary, s.evidence])).toEqual([
      [
        'Automation globals detected: phantom, cdc_x, __playwright',
        [{ fromEventIndex: 0, note: 'phantom, cdc_x, __playwright' }],
      ],
    ]);
  });

  it('keeps the exact signals of a proof with a single probe', async () => {
    const signals = await automationAnalyzer.analyze(
      inputWithProbes({ webdriver: true, automationGlobals: ['__playwright', 'cdc_x'] })
    );
    expect(signals).toEqual([
      {
        analyzerId: 'automation',
        dimension: 'automation',
        score: 0.9,
        confidence: 0.9,
        severity: 'review',
        evidence: [{ fromEventIndex: 0, note: 'navigator.webdriver = true' }],
        summary: 'Automation flag present: navigator.webdriver = true',
      },
      {
        analyzerId: 'automation',
        dimension: 'automation',
        score: 0.85,
        confidence: 0.8,
        severity: 'review',
        evidence: [{ fromEventIndex: 0, note: '__playwright, cdc_x' }],
        summary: 'Automation globals detected: __playwright, cdc_x',
      },
    ]);
  });

  // ADR-0018: untrusted (合成) 打鍵の検出
  it('raises a review signal when untrusted (isTrusted=false) keystrokes are present', async () => {
    const signals = await automationAnalyzer.analyze(
      inputWith({
        keystrokes: [
          { type: 'keyDown', isTrusted: false },
          { type: 'keyUp', isTrusted: false },
          { type: 'keyDown' }, // trusted (省略) は数えない
        ],
      })
    );
    expect(signals).toHaveLength(1);
    expect(signals[0]?.severity).toBe('review');
    expect(signals[0]?.summary).toContain('2 event');
    expect(signals[0]?.evidence[0]?.fromEventIndex).toBe(0);
  });

  it('stays silent when all keystrokes are trusted (no isTrusted field)', async () => {
    const signals = await automationAnalyzer.analyze(
      inputWith({ keystrokes: [{ type: 'keyDown' }, { type: 'keyUp' }, { type: 'keyDown' }] })
    );
    expect(signals).toHaveLength(0);
  });
});
