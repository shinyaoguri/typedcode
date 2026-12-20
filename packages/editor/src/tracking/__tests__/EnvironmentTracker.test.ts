/**
 * EnvironmentTracker (ADR-0007 Tier0 / ADR-0019) のテスト: 起動時の記録と、確かめ直し (#1143)。
 *
 * #132: 起動時ワンショットの environmentProbe が EventRecorder 未生成のタイミングで
 * 発火して無音ドロップし、全 proof から欠落していた。main.ts 側の順序修正 (Phase 4.9)
 * と併せて、tracker 自体が callback へ確実に 1 発出すことをここで固定する
 * (チェーンに載る end-to-end は e2e happy-path が assert する)。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EnvironmentTracker, type EnvironmentTrackerEvent } from '../EnvironmentTracker.js';
import type { EditorAssistDeclaration } from '@typedcode/shared';

function assist(): EditorAssistDeclaration {
  return {
    schema: 'editor-assist/1',
    quickSuggestions: null,
    suggestOnTriggerCharacters: null,
    wordBasedSuggestions: null,
    snippetSuggestions: null,
    inlineSuggest: null,
    tabCompletion: null,
    acceptSuggestionOnEnter: null,
    parameterHints: null,
    autoClosingBrackets: 'languageDefined',
    autoClosingQuotes: 'languageDefined',
    autoSurround: 'languageDefined',
    formatOnType: null,
    formatOnPaste: null,
  };
}

describe('EnvironmentTracker.recordInitial', () => {
  beforeEach(() => {
    // node 環境に window は無いので capture が読む範囲だけ偽装する
    vi.stubGlobal('window', { __playwright: {}, cdc_asdjflasutopfhvcZLmcfl_: {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('emits exactly one environmentProbe event to the callback', () => {
    const tracker = new EnvironmentTracker();
    const events: EnvironmentTrackerEvent[] = [];
    tracker.setCallback((e) => events.push(e));

    tracker.recordInitial();

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('environmentProbe');
  });

  it('captures automation globals (playwright hint and cdc_* prefix)', () => {
    const tracker = new EnvironmentTracker();
    const events: EnvironmentTrackerEvent[] = [];
    tracker.setCallback((e) => events.push(e));

    tracker.recordInitial();

    const globals = events[0]!.data.automationGlobals;
    expect(globals).toContain('__playwright');
    expect(globals.some((g) => g.startsWith('cdc_'))).toBe(true);
  });

  it('includes the editor-assist declaration from the provider (ADR-0019)', () => {
    const tracker = new EnvironmentTracker();
    const decl = assist();
    tracker.setAssistDeclarationProvider(() => decl);
    const events: EnvironmentTrackerEvent[] = [];
    tracker.setCallback((e) => events.push(e));

    tracker.recordInitial();

    expect(events[0]!.data.editorAssist).toBe(decl);
  });

  it('records editorAssist: null when the provider throws (graceful absence)', () => {
    const tracker = new EnvironmentTracker();
    tracker.setAssistDeclarationProvider(() => {
      throw new Error('resolution failed');
    });
    const events: EnvironmentTrackerEvent[] = [];
    tracker.setCallback((e) => events.push(e));

    tracker.recordInitial();

    expect(events[0]!.data.editorAssist).toBeNull();
  });
});

describe('EnvironmentTracker probes with a trigger and a status (#1143)', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { __playwright: {} });
    vi.stubGlobal('navigator', { webdriver: true });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function tracked() {
    const tracker = new EnvironmentTracker();
    const calls: Array<{ trigger: string; isInitial: boolean }> = [];
    tracker.setCallback((event, isInitial) => calls.push({ trigger: event.data.trigger, isInitial }));
    return { tracker, calls };
  }

  it('marks a fresh start, a resumed start and a return to the tab with their own triggers', () => {
    const { tracker, calls } = tracked();

    tracker.recordInitial();
    tracker.recordInitial('resume');
    tracker.recordVisible();

    expect(calls).toEqual([
      { trigger: 'start', isInitial: true },
      { trigger: 'resume', isInitial: true },
      { trigger: 'visible', isInitial: false },
    ]);
  });

  it('measures again on each probe instead of repeating the first values', () => {
    const { tracker } = tracked();
    const first = tracker.probe('start').data;
    vi.stubGlobal('navigator', { webdriver: false });

    const second = tracker.probe('visible').data;

    expect([first.webdriver, second.webdriver]).toEqual([true, false]);
  });

  it('reports ok when every check finished', () => {
    expect(tracked().tracker.probe('start').data).toEqual({
      webdriver: true,
      automationGlobals: ['__playwright'],
      editorAssist: null,
      trigger: 'start',
      status: 'ok',
    });
  });

  it('reports failed and keeps the values it could read when one check throws', () => {
    const { tracker } = tracked();
    tracker.setAssistDeclarationProvider(() => {
      throw new Error('resolution failed');
    });

    expect(tracker.probe('visible').data).toEqual({
      webdriver: true,
      automationGlobals: ['__playwright'],
      editorAssist: null,
      trigger: 'visible',
      status: 'failed',
    });
  });

  it('reports failed with an unknown webdriver when the flag itself cannot be read', () => {
    vi.stubGlobal('navigator', {
      get webdriver() {
        throw new Error('blocked');
      },
    });

    expect(tracked().tracker.probe('start').data).toMatchObject({
      webdriver: null,
      automationGlobals: ['__playwright'],
      status: 'failed',
    });
  });
});
