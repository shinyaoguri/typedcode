/**
 * 監視証拠の要約と opt-in の要件 (#722 / ADR-0061)。
 *
 * イベント列は検証済みチェーンの代わりの合成値 (要約は `type` / `data` / `timestamp` しか読まない純関数)。
 * 実際の proof と ZIP を通す経路は verify-cli の `cliMonitoringPolicy.test.ts` が実プロセスで見る。
 */

import { describe, expect, it } from 'vitest';
import { normalizeAcceptancePolicy, type AcceptancePolicyResult } from '../acceptancePolicy.js';
import {
  applyMonitoringPolicy,
  evaluateMonitoringPolicy,
  hasMonitoringPolicy,
  normalizeMonitoringPolicy,
  summarizeMonitoringEvidence,
  toMonitoringScreenshotInput,
  type MonitoringScreenshotInput,
} from '../monitoringEvidence.js';
import type { ScreenshotEntryCheck } from '../screenshotVerification.js';
import type { StoredEvent } from '../types.js';

function ev(type: string, timestamp: number, data: unknown = null): StoredEvent {
  return { type, timestamp, data } as unknown as StoredEvent;
}

const start = (t: number): StoredEvent => ev('screenShareStart', t, { displaySurface: 'monitor' });
const stop = (t: number, reason: unknown = 'stream_ended'): StoredEvent => ev('screenShareStop', t, { reason });
const optOut = (t: number): StoredEvent => ev('screenShareOptOut', t, { reason: 'user_choice' });
const capture = (t: number, imageHash: string): StoredEvent => ev('screenshotCapture', t, { imageHash });
const typing = (t: number): StoredEvent => ev('contentChange', t, 'a');

function entry(imageHash: string, status: ScreenshotEntryCheck['status']): ScreenshotEntryCheck {
  return { filename: `${imageHash}.jpg`, imageHash, status };
}

function zip(entries: ScreenshotEntryCheck[], manifestPresent = true): MonitoringScreenshotInput {
  return { entries, manifestPresent };
}

const BOTH = { requireScreenshots: true, requireScreenShare: true };

describe('summarizeMonitoringEvidence: screenshots (#722)', () => {
  it('reports a proof JSON alone as not inspectable instead of as having no screenshots', () => {
    const evidence = summarizeMonitoringEvidence({ events: [start(0), capture(1, 'h1')], screenshots: undefined });

    expect(evidence.screenshots).toMatchObject({ inspectable: false, manifestPresent: null, chainRecorded: 1 });
  });

  it('counts only the images recorded in this proof chain, not images backed by another proof', () => {
    // ZIP の画像は proof 横断。h2 は別の proof のチェーンにしか無い
    const evidence = summarizeMonitoringEvidence({
      events: [start(0), capture(1, 'h1')],
      screenshots: zip([entry('h1', 'verified'), entry('h2', 'verified')]),
    });

    expect(evidence.screenshots).toMatchObject({ chainRecorded: 1, verified: 1, missingFromManifest: 0 });
  });

  it('does not let an image backed by another proof stand in for an image missing from this proof', () => {
    const evidence = summarizeMonitoringEvidence({
      events: [start(0), capture(1, 'h1')],
      screenshots: zip([entry('h2', 'verified')]),
    });

    expect(evidence.screenshots).toMatchObject({ chainRecorded: 1, verified: 0, missingFromManifest: 1 });
  });

  it('counts every recorded capture as missing when the manifest was stripped from the ZIP', () => {
    const evidence = summarizeMonitoringEvidence({
      events: [start(0), capture(1, 'h1'), capture(2, 'h2')],
      screenshots: zip([], false),
    });

    expect(evidence.screenshots).toMatchObject({ manifestPresent: false, chainRecorded: 2, missingFromManifest: 2 });
  });

  it('separates a manifest entry whose image file is missing from a hash missing from the manifest', () => {
    const evidence = summarizeMonitoringEvidence({
      events: [start(0), capture(1, 'h1'), capture(2, 'h2'), capture(3, 'h3')],
      screenshots: zip([entry('h1', 'verified'), entry('h2', 'missing')]),
    });

    expect(evidence.screenshots).toMatchObject({ verified: 1, missingImages: 1, missingFromManifest: 1 });
  });

  it('counts an attributed image whose bytes do not match as tampered', () => {
    const evidence = summarizeMonitoringEvidence({
      events: [start(0), capture(1, 'h1')],
      screenshots: zip([entry('h1', 'tampered')]),
    });

    expect(evidence.screenshots).toMatchObject({ verified: 0, tampered: 1 });
  });

  it('counts a capture as verified when any of its duplicate manifest entries verifies', () => {
    const evidence = summarizeMonitoringEvidence({
      events: [start(0), capture(1, 'h1')],
      screenshots: zip([entry('h1', 'missing'), entry('h1', 'verified')]),
    });

    expect(evidence.screenshots).toMatchObject({ verified: 1, missingImages: 0 });
  });
});

describe('summarizeMonitoringEvidence: screen share (#722)', () => {
  it('reports the whole window as a before-start gap when sharing never started', () => {
    const evidence = summarizeMonitoringEvidence({ events: [typing(0), typing(5000)], screenshots: undefined });

    expect(evidence.screenShare).toMatchObject({ starts: 0, sharedMs: 0, windowDurationMs: 5000 });
    expect(evidence.screenShare.gaps).toEqual([
      { reason: 'before-start', fromEventIndex: 0, toEventIndex: null, durationMs: 5000 },
    ]);
  });

  it('reports a share stopped mid-session and resumed later as a stopped gap with its reason', () => {
    const events = [start(0), typing(1000), stop(2000, 'user_stopped'), typing(3000), start(6000), typing(9000)];
    const evidence = summarizeMonitoringEvidence({ events, screenshots: undefined });

    expect(evidence.screenShare.gaps).toEqual([
      { reason: 'stopped', stopReason: 'user_stopped', fromEventIndex: 2, toEventIndex: 4, durationMs: 4000 },
    ]);
    expect(evidence.screenShare).toMatchObject({ starts: 2, stops: 1, sharedMs: 5000, windowDurationMs: 9000 });
  });

  it('reports a share stopped and never resumed as an open gap to the end', () => {
    const events = [start(0), stop(1000), typing(4000)];
    const evidence = summarizeMonitoringEvidence({ events, screenshots: undefined });

    expect(evidence.screenShare.gaps).toEqual([
      { reason: 'stopped', stopReason: 'stream_ended', fromEventIndex: 1, toEventIndex: null, durationMs: 3000 },
    ]);
  });

  it('drops a stop reason outside the allowlist to unknown', () => {
    const events = [start(0), stop(1000, '\u001b[31mforged'), typing(2000)];
    const evidence = summarizeMonitoringEvidence({ events, screenshots: undefined });

    expect(evidence.screenShare.gaps[0]?.stopReason).toBe('unknown');
  });

  it('labels the gap as opted out when the student chose to continue without sharing', () => {
    const events = [typing(0), optOut(100), typing(3000)];
    const evidence = summarizeMonitoringEvidence({ events, screenshots: undefined });

    expect(evidence.screenShare).toMatchObject({ starts: 0, optOuts: 1 });
    expect(evidence.screenShare.gaps).toEqual([
      { reason: 'opted-out', fromEventIndex: 0, toEventIndex: null, durationMs: 3000 },
    ]);
  });

  it('starts the window at examOpened so the exam gate before it is not counted as a gap', () => {
    const events = [typing(0), start(500), ev('examOpened', 1000), typing(4000)];
    const evidence = summarizeMonitoringEvidence({ events, screenshots: undefined });

    expect(evidence.screenShare).toMatchObject({ windowFromEventIndex: 2, windowDurationMs: 3000, sharedMs: 3000 });
    expect(evidence.screenShare.gaps).toEqual([]);
  });

  it('omits zero-length gaps when sharing starts on the first event', () => {
    const evidence = summarizeMonitoringEvidence({ events: [start(0), typing(1000)], screenshots: undefined });

    expect(evidence.screenShare.gaps).toEqual([]);
  });

  it('returns an empty window for a proof without events', () => {
    const evidence = summarizeMonitoringEvidence({ events: [], screenshots: undefined });

    expect(evidence.screenShare).toMatchObject({ windowToEventIndex: null, windowDurationMs: 0, gaps: [] });
  });
});

describe('evaluateMonitoringPolicy (#722)', () => {
  it('names screenshots-not-inspectable for a proof JSON alone', () => {
    const evidence = summarizeMonitoringEvidence({ events: [start(0), capture(1, 'h1')], screenshots: undefined });

    expect(evaluateMonitoringPolicy(evidence, BOTH).map((v) => v.code)).toEqual(['screenshots-not-inspectable']);
  });

  it('names screenshots-not-recorded and screen-share-opted-out for a refused share with no captures', () => {
    // 再現 A: 共有を拒否して画像 0 枚
    const evidence = summarizeMonitoringEvidence({ events: [optOut(0), typing(1000)], screenshots: zip([], false) });

    expect(evaluateMonitoringPolicy(evidence, BOTH).map((v) => v.code)).toEqual([
      'screenshots-not-recorded',
      'screen-share-opted-out',
    ]);
  });

  it('names screen-share-not-recorded when the chain has neither a start nor an opt-out', () => {
    const evidence = summarizeMonitoringEvidence({ events: [typing(0)], screenshots: zip([]) });

    expect(evaluateMonitoringPolicy(evidence, { requireScreenShare: true }).map((v) => v.code)).toEqual([
      'screen-share-not-recorded',
    ]);
  });

  it('names screenshots-missing with the count and the missing manifest for stripped screenshots', () => {
    // 再現 B: イベントは残したまま screenshots/ を除去
    const evidence = summarizeMonitoringEvidence({
      events: [start(0), capture(1, 'h1'), capture(2, 'h2')],
      screenshots: zip([], false),
    });

    expect(evaluateMonitoringPolicy(evidence, BOTH)).toEqual([
      expect.objectContaining({ code: 'screenshots-missing', missingImages: 2, manifestPresent: false }),
    ]);
  });

  it('names screenshots-tampered with the count of attributed images that do not match', () => {
    const evidence = summarizeMonitoringEvidence({
      events: [start(0), capture(1, 'h1'), capture(2, 'h2')],
      screenshots: zip([entry('h1', 'tampered'), entry('h2', 'verified')]),
    });

    expect(evaluateMonitoringPolicy(evidence, BOTH)).toEqual([
      expect.objectContaining({ code: 'screenshots-tampered', tamperedImages: 1 }),
    ]);
  });

  it('does not fail a share that stopped and resumed: the gap is reported only', () => {
    const events = [start(0), capture(1, 'h1'), stop(1000), start(60_000), typing(70_000)];
    const evidence = summarizeMonitoringEvidence({ events, screenshots: zip([entry('h1', 'verified')]) });

    expect(evidence.screenShare.gaps).toHaveLength(1);
    expect(evaluateMonitoringPolicy(evidence, BOTH)).toEqual([]);
  });

  it('reports nothing when no monitoring requirement is set', () => {
    const evidence = summarizeMonitoringEvidence({ events: [typing(0)], screenshots: undefined });

    expect(evaluateMonitoringPolicy(evidence, {})).toEqual([]);
  });
});

describe('applyMonitoringPolicy (#722)', () => {
  const clean: AcceptancePolicyResult = {
    applied: normalizeAcceptancePolicy({}),
    evaluated: true,
    violations: [],
  };

  it('returns the policy result unchanged when no monitoring requirement is set', () => {
    expect(applyMonitoringPolicy(clean, undefined, {})).toBe(clean);
  });

  it('appends monitoring violations after the existing ones and records what was applied', () => {
    const existing: AcceptancePolicyResult = {
      ...clean,
      violations: [{ code: 'signed-checkpoints-missing', message: 'x' }],
    };
    const evidence = summarizeMonitoringEvidence({ events: [typing(0)], screenshots: zip([]) });

    const merged = applyMonitoringPolicy(existing, evidence, { requireScreenShare: true });

    expect(merged.violations.map((v) => v.code)).toEqual(['signed-checkpoints-missing', 'screen-share-not-recorded']);
    expect(merged.monitoringApplied).toEqual({ requireScreenshots: false, requireScreenShare: true });
  });

  it('does not evaluate monitoring for a proof whose integrity failed', () => {
    const notEvaluated: AcceptancePolicyResult = { ...clean, evaluated: false };

    const merged = applyMonitoringPolicy(notEvaluated, undefined, BOTH);

    expect(merged).toMatchObject({ evaluated: false, violations: [] });
    expect(merged.monitoringApplied).toEqual(BOTH);
  });

  it('throws instead of passing silently when an evaluated policy gets no evidence', () => {
    expect(() => applyMonitoringPolicy(clean, undefined, BOTH)).toThrow();
  });
});

describe('toMonitoringScreenshotInput (#722)', () => {
  it('treats a manifest without entries the same as a missing manifest, as the Web cannot tell them apart', () => {
    expect(toMonitoringScreenshotInput([])).toEqual({ entries: [], manifestPresent: false });
  });

  it('marks the manifest present when it lists at least one entry', () => {
    expect(toMonitoringScreenshotInput([entry('h1', 'missing')]).manifestPresent).toBe(true);
  });
});

describe('normalizeMonitoringPolicy / hasMonitoringPolicy (#722)', () => {
  it('turns unset requirements into false', () => {
    expect(normalizeMonitoringPolicy({})).toEqual({ requireScreenshots: false, requireScreenShare: false });
  });

  it.each(['requireScreenshots', 'requireScreenShare'] as const)('treats %s alone as a policy', (flag) => {
    expect(hasMonitoringPolicy({ [flag]: true })).toBe(true);
  });
});
