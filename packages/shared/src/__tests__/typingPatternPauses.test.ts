/**
 * 打鍵パターンの分析が数える休止と、休止で区切る連続入力の長さ (#1163)。
 *
 * editor の `KeystrokeTracker` は、直前の keyUp から 2,000 ms を超えた keyDown に `flightTime` を付けない。下の
 * `KeyRecording` は同じ規則で記録を作り、分析がイベントの時刻から休止を数えることを確かめる。
 */

import { describe, expect, it } from 'vitest';
import { typingPatternAnalyzer } from '../analysis/analyzers/typingPatternAnalyzer.js';
import type { AnalysisInput } from '../analysis/types.js';
import { TypingPatternAnalyzer } from '../typingPattern/TypingPatternAnalyzer.js';
import type { StoredEvent } from '../types/index.js';

/** `KeystrokeTracker` の `maxFlightTime` の既定値。これを超える間隔の `flightTime` は記録に残らない。 */
const RECORDED_FLIGHT_LIMIT_MS = 2_000;

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };

class KeyRecording {
  readonly events: StoredEvent[] = [];
  private now = 0;
  private lastKeyUpAt: number | null = null;

  wait(ms: number): this {
    this.now += ms;
    return this;
  }

  push(type: StoredEvent['type'], data: unknown = null): this {
    this.events.push({ type, timestamp: this.now, data } as unknown as StoredEvent);
    return this;
  }

  down(key: string): this {
    const flight = this.lastKeyUpAt === null ? Number.POSITIVE_INFINITY : this.now - this.lastKeyUpAt;
    return this.push('keyDown', {
      key,
      code: `code:${key}`,
      modifiers: NO_MODIFIERS,
      ...(flight <= RECORDED_FLIGHT_LIMIT_MS ? { flightTime: flight } : {}),
    });
  }

  up(key: string, dwellTime = 60): this {
    this.lastKeyUpAt = this.now;
    return this.push('keyUp', { key, code: `code:${key}`, modifiers: NO_MODIFIERS, dwellTime });
  }

  /** 続けて n 回打つ。押す長さ・間隔はキーごとに揺らす (乱数は使わない)。間隔はどれも 250 ms 未満。 */
  type(n: number): this {
    for (let i = 0; i < n; i++) {
      const key = 'abcdefgh'.charAt(i % 8);
      const dwell = 70 + ((i * 37) % 60);
      this.wait(i === 0 ? 0 : 90 + ((i * 53) % 150))
        .down(key)
        .wait(dwell)
        .up(key, dwell);
    }
    return this;
  }

  analyze() {
    return new TypingPatternAnalyzer().analyze(this.events);
  }

  pauses(): number[] {
    return this.analyze().rawStats.pauseLengths;
  }

  bursts(): number[] {
    return this.analyze().rawStats.burstLengths;
  }

  /** verify・verify-cli が表示する所見のキー (shared の分析層を通す)。 */
  async findings(): Promise<(string | undefined)[]> {
    const input = { proof: { proof: { events: this.events } } } as unknown as AnalysisInput;
    return (await typingPatternAnalyzer.analyze(input)).map((signal) => signal.summaryKey);
  }
}

/** #1163 の再現: 約 143 秒の記録に、5 秒の休止を 12 回入れる。 */
function typingWithTwelveRests(): KeyRecording {
  const recording = new KeyRecording().type(30);
  for (let i = 0; i < 12; i++) recording.wait(5_000).type(i % 2 === 0 ? 20 : 40);
  return recording;
}

/** 60 秒を超えて、2,000 ms 以上の間隔を 1 度も空けずに打ち続ける。 */
const restlessTyping = () => new KeyRecording().type(320);

describe('pauses counted from event timestamps (#1163)', () => {
  it('counts every rest whose flightTime the recorder omitted', () => {
    const recording = typingWithTwelveRests();
    expect(recording.analyze().rawStats.totalTypingTime).toBeGreaterThan(120_000);
    expect(recording.pauses()).toEqual(Array(12).fill(5_000));
  });

  it('does not report missing pauses to someone who rested during a long session', async () => {
    expect(await typingWithTwelveRests().findings()).not.toContain('pattern.pause.noPauses');
  });

  it('still reports missing pauses when a session longer than 60 seconds never rests', async () => {
    const recording = restlessTyping();
    expect(recording.analyze().rawStats.totalTypingTime).toBeGreaterThan(60_000);
    expect(await recording.findings()).toContain('pattern.pause.noPauses');
  });

  it('counts a gap of exactly the threshold once, although its flightTime is recorded too', () => {
    const recording = new KeyRecording().type(5).wait(2_000).type(5);
    expect(recording.events.filter((e) => (e.data as { flightTime?: number }).flightTime === 2_000)).toHaveLength(1);
    expect(recording.pauses()).toEqual([2_000]);
  });

  it('does not count a gap just below the threshold', () => {
    expect(new KeyRecording().type(5).wait(1_999).type(5).pauses()).toEqual([]);
  });

  it('leaves the flight time statistics to the recorded flightTime values', () => {
    const recording = typingWithTwelveRests();
    const recorded = recording.events.flatMap((e) => (e.data as { flightTime?: number }).flightTime ?? []);
    expect(recording.analyze().rawStats.flightTimes).toEqual(recorded);
  });

  it('counts a rest once when the next key is pressed before the first one is released', () => {
    const recording = new KeyRecording().type(5).wait(5_000).down('Shift').wait(80).down('A');
    expect(recording.wait(60).up('A').wait(20).up('Shift').pauses()).toEqual([5_000]);
  });

  it('does not count holding a key down as a rest', () => {
    expect(new KeyRecording().type(5).wait(100).down('Backspace').wait(4_000).up('Backspace').type(5).pauses()).toEqual(
      []
    );
  });

  it('measures from the key press when its release was never recorded', () => {
    // Cmd+Tab で離れると、Meta の keyUp は届かない
    const recording = new KeyRecording()
      .type(5)
      .wait(100)
      .down('Meta')
      .wait(50)
      .push('focusChange', { focused: false });
    expect(recording.wait(8_000).push('focusChange', { focused: true }).wait(500).type(5).pauses()).toEqual([8_550]);
  });

  it('counts an absence of any length as one rest', () => {
    const recording = new KeyRecording().type(5).wait(1_000).push('visibilityChange', { visible: false });
    expect(recording.wait(600_000).push('visibilityChange', { visible: true }).wait(1_000).type(5).pauses()).toEqual([
      602_000,
    ]);
  });

  it('does not split a rest at events other than key strokes', () => {
    const recording = new KeyRecording().type(5).wait(1_500).push('externalInput', 'int x;\n');
    expect(recording.wait(1_500).push('codeExecution').wait(1_500).type(5).pauses()).toEqual([4_500]);
  });

  it('does not count the time before the first key stroke', () => {
    expect(new KeyRecording().push('editorInitialized').wait(30_000).type(5).pauses()).toEqual([]);
  });

  it('does not make up a rest out of timestamps that run backwards', () => {
    const recording = new KeyRecording().wait(20_000).type(5).wait(-10_000).type(5);
    expect(recording.wait(10_000).type(5).pauses()).toEqual([]);
  });
});

describe('burst lengths split by the same pauses (#1163)', () => {
  it('splits the bursts at every rest whose flightTime the recorder omitted', () => {
    expect(typingWithTwelveRests().bursts()).toEqual([30, 20, 40, 20, 40, 20, 40, 20, 40, 20, 40, 20, 40]);
  });

  it('splits a burst at a gap of exactly the threshold', () => {
    expect(new KeyRecording().type(10).wait(2_000).type(10).bursts()).toEqual([10, 10]);
  });

  it('keeps one burst when no gap reaches the threshold', () => {
    expect(new KeyRecording().type(10).wait(1_999).type(10).bursts()).toEqual([20]);
  });
});
