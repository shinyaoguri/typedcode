/**
 * 共有中の離脱と撮影の間隔の数え上げ (#724)。
 *
 * 数えるのは中立の値だけで、受理の違反・reviewPriority・focus-burst には効かない。イベント列は検証済みチェーンの
 * 代わりの合成値 (要約は `type` / `data` / `timestamp` しか読まない純関数)。
 */

import { describe, expect, it } from 'vitest';
import {
  ABSENCE_CAPTURE_GRACE_MS,
  evaluateMonitoringPolicy,
  SHORT_ABSENCE_MS,
  summarizeMonitoringEvidence,
  type MonitoringObservation,
} from '../monitoringEvidence.js';
import type { StoredEvent } from '../types.js';

function ev(type: string, timestamp: number, data: unknown = null): StoredEvent {
  return { type, timestamp, data } as unknown as StoredEvent;
}

const start = (t: number): StoredEvent => ev('screenShareStart', t, { displaySurface: 'monitor' });
const stop = (t: number): StoredEvent => ev('screenShareStop', t, { reason: 'stream_ended' });
const blur = (t: number): StoredEvent => ev('focusChange', t, { focused: false });
const focus = (t: number): StoredEvent => ev('focusChange', t, { focused: true });
const capture = (t: number, captureType = 'focusLost'): StoredEvent =>
  ev('screenshotCapture', t, { imageHash: `h${t}`, captureType });
const typing = (t: number): StoredEvent => ev('contentChange', t, 'a');

function observe(events: StoredEvent[]): MonitoringObservation {
  return summarizeMonitoringEvidence({ events, screenshots: undefined }).observation;
}

describe('summarizeMonitoringEvidence: absences while sharing (#724)', () => {
  it('counts a return just under 5 seconds as a short absence', () => {
    expect(observe([start(0), blur(100), focus(100 + SHORT_ABSENCE_MS - 1)])).toMatchObject({
      absences: 1,
      shortAbsences: 1,
      shortAbsenceTotalMs: SHORT_ABSENCE_MS - 1,
    });
  });

  it('does not count a return at exactly 5 seconds as a short absence', () => {
    expect(observe([start(0), blur(100), focus(100 + SHORT_ABSENCE_MS)])).toMatchObject({
      absences: 1,
      shortAbsences: 0,
      shortAbsenceTotalMs: 0,
    });
  });

  it('sums the length of repeated short absences', () => {
    const events = [start(0), blur(0), focus(1_000), blur(2_000), focus(4_000), blur(5_000), focus(20_000)];

    expect(observe(events)).toMatchObject({ absences: 3, shortAbsences: 2, shortAbsenceTotalMs: 3_000 });
  });

  it('counts an absence that never ends without calling it short', () => {
    expect(observe([start(0), blur(100), typing(200)])).toMatchObject({ absences: 1, shortAbsences: 0 });
  });

  it('does not call an absence short when sharing stopped before the return', () => {
    expect(observe([start(0), blur(100), stop(200), focus(300)])).toMatchObject({ absences: 1, shortAbsences: 0 });
  });

  it('ignores an absence that began before sharing started', () => {
    expect(observe([blur(0), start(100), focus(200), typing(300)])).toMatchObject({ absences: 0, shortAbsences: 0 });
  });

  it('ignores absences while sharing is stopped', () => {
    expect(observe([start(0), stop(100), blur(200), focus(300), typing(400)])).toMatchObject({
      absences: 0,
      absencesWithoutCapture: 0,
    });
  });

  it('counts only from examOpened in an exam proof', () => {
    const events = [start(0), blur(10), focus(20), ev('examOpened', 100), blur(200), focus(300)];

    expect(observe(events)).toMatchObject({ absences: 1, shortAbsences: 1 });
  });

  it('reports zero counts and no capture interval for a proof without sharing', () => {
    expect(observe([typing(0), blur(100), focus(200), typing(9_000)])).toEqual({
      absences: 0,
      shortAbsences: 0,
      shortAbsenceTotalMs: 0,
      absencesWithoutCapture: 0,
      longestCaptureIntervalMs: null,
    });
  });

  it('returns the empty observation for an empty event list', () => {
    expect(observe([])).toMatchObject({ absences: 0, longestCaptureIntervalMs: null });
  });
});

describe('summarizeMonitoringEvidence: absences without a capture (#724)', () => {
  it('counts an absence with no recorded capture', () => {
    expect(observe([start(0), blur(100), focus(200), typing(300)]).absencesWithoutCapture).toBe(1);
  });

  it('attaches a capture recorded during the absence', () => {
    expect(observe([start(0), blur(100), capture(150), focus(200)]).absencesWithoutCapture).toBe(0);
  });

  it('attaches a capture recorded at the end of the grace period after the return', () => {
    const events = [start(0), blur(100), focus(200), capture(200 + ABSENCE_CAPTURE_GRACE_MS, 'focusRegained')];

    expect(observe(events).absencesWithoutCapture).toBe(0);
  });

  it('does not attach a capture recorded after the grace period', () => {
    const events = [start(0), blur(100), focus(200), capture(201 + ABSENCE_CAPTURE_GRACE_MS, 'periodic')];

    expect(observe(events).absencesWithoutCapture).toBe(1);
  });

  it('attaches a capture to the latest absence only', () => {
    const events = [start(0), blur(100), focus(200), blur(300), capture(400), focus(500)];

    expect(observe(events)).toMatchObject({ absences: 2, absencesWithoutCapture: 1 });
  });

  it('counts an open absence that ended the proof without a capture', () => {
    expect(observe([start(0), blur(100)]).absencesWithoutCapture).toBe(1);
  });

  it('does not attach a capture taken after sharing stopped and started again', () => {
    const events = [start(0), blur(100), stop(200), start(300), capture(310, 'periodic'), focus(400)];

    expect(observe(events).absencesWithoutCapture).toBe(1);
  });

  it('attaches a capture whatever its trigger, including an unknown one', () => {
    expect(observe([start(0), blur(100), capture(150, 'from-the-future'), focus(200)]).absencesWithoutCapture).toBe(0);
  });
});

describe('summarizeMonitoringEvidence: longest interval between captures while sharing (#724)', () => {
  it('includes the time from the share start and to the end of the record', () => {
    expect(observe([start(0), capture(1_000), typing(8_000)]).longestCaptureIntervalMs).toBe(7_000);
    expect(observe([start(0), capture(6_000), typing(8_000)]).longestCaptureIntervalMs).toBe(6_000);
  });

  it('reports the whole share when nothing was captured', () => {
    expect(observe([start(0), typing(9_000)]).longestCaptureIntervalMs).toBe(9_000);
  });

  it('does not count the time without sharing as an interval without captures', () => {
    const events = [start(0), capture(1_000), stop(2_000), start(100_000), capture(101_000), typing(103_000)];

    expect(observe(events).longestCaptureIntervalMs).toBe(2_000);
  });

  it('starts at examOpened when sharing began before the exam window', () => {
    const events = [start(0), capture(10), ev('examOpened', 50_000), capture(51_000), typing(53_000)];

    expect(observe(events).longestCaptureIntervalMs).toBe(2_000);
  });
});

describe('evaluateMonitoringPolicy with the observation (#724)', () => {
  it('adds no violation for short absences and long intervals without captures', () => {
    const events = [start(0), capture(1), blur(1_000), focus(2_000), blur(3_000), focus(4_000), typing(600_000)];
    const evidence = summarizeMonitoringEvidence({
      events,
      screenshots: { manifestPresent: true, entries: [{ filename: 'a.jpg', imageHash: 'h1', status: 'verified' }] },
    });

    expect(evidence.observation).toMatchObject({ shortAbsences: 2, longestCaptureIntervalMs: 599_999 });
    expect(evaluateMonitoringPolicy(evidence, { requireScreenshots: true, requireScreenShare: true })).toEqual([]);
  });
});
