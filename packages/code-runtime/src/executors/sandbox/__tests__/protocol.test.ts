/**
 * sandbox runner から親へのメッセージの形の検査 (#290)。
 * 今の run に宛てた正しい形のものだけを通し、それ以外は捨てる。
 */

import { describe, it, expect } from 'vitest';
import { parseSandboxMessage } from '../protocol.js';

const RUN = 'run-1';

describe('parseSandboxMessage', () => {
  it('accepts each message type addressed to the current run', () => {
    expect(parseSandboxMessage({ type: 'ready', runId: RUN }, RUN)).toEqual({ type: 'ready' });
    expect(parseSandboxMessage({ type: 'stdout', runId: RUN, text: 'a' }, RUN)).toEqual({ type: 'stdout', text: 'a' });
    expect(parseSandboxMessage({ type: 'stderr', runId: RUN, text: 'b' }, RUN)).toEqual({ type: 'stderr', text: 'b' });
    expect(parseSandboxMessage({ type: 'done', runId: RUN, outcome: 'failure', exitCode: 1 }, RUN)).toEqual({
      type: 'done',
      outcome: 'failure',
      exitCode: 1,
    });
    expect(parseSandboxMessage({ type: 'fatal', runId: RUN, message: 'x' }, RUN)).toEqual({
      type: 'fatal',
      message: 'x',
    });
  });

  it('accepts ready without a run id (the static runner page learns it from the run request) but not for another run', () => {
    expect(parseSandboxMessage({ type: 'ready' }, RUN)).toEqual({ type: 'ready' });
    expect(parseSandboxMessage({ type: 'ready', runId: 'run-0' }, RUN)).toBeNull();
  });

  it('drops messages addressed to another run or without a run id', () => {
    expect(parseSandboxMessage({ type: 'stdout', runId: 'run-0', text: 'late' }, RUN)).toBeNull();
    expect(parseSandboxMessage({ type: 'stdout', text: 'late' }, RUN)).toBeNull();
  });

  it('accepts the image messages and the known notice of the p5.js runner, and drops them in any other form (#1297)', () => {
    const image = { type: 'image', saveId: 1, width: 2, height: 3, bytes: new ArrayBuffer(4) };
    const failed = { type: 'image-failed', saveId: 1, reason: 'no-canvas' };
    const notice = { type: 'notice', notice: 'save-unsupported' };
    for (const message of [image, failed, notice]) {
      expect(parseSandboxMessage({ ...message, runId: RUN }, RUN)).toEqual(message);
      expect(parseSandboxMessage({ ...message, runId: 'run-0' }, RUN)).toBeNull();
    }
    for (const wrong of [
      { ...image, saveId: '1' },
      { ...image, width: '2' },
      { ...image, height: undefined },
      { ...image, bytes: 'data:image/png' },
      { ...failed, saveId: undefined },
      { ...failed, reason: 'other' },
      { ...notice, notice: 'free text' },
    ]) {
      expect(parseSandboxMessage({ ...wrong, runId: RUN }, RUN), JSON.stringify(wrong)).toBeNull();
    }
  });

  it('drops messages whose fields have the wrong type', () => {
    expect(parseSandboxMessage({ type: 'stdout', runId: RUN, text: 42 }, RUN)).toBeNull();
    expect(parseSandboxMessage({ type: 'done', runId: RUN, outcome: 'aborted', exitCode: 0 }, RUN)).toBeNull();
    expect(parseSandboxMessage({ type: 'done', runId: RUN, outcome: 'success', exitCode: '0' }, RUN)).toBeNull();
    expect(parseSandboxMessage({ type: 'fatal', runId: RUN, message: null }, RUN)).toBeNull();
    expect(parseSandboxMessage({ type: 'run', runId: RUN, code: '' }, RUN)).toBeNull();
    expect(parseSandboxMessage('stdout', RUN)).toBeNull();
    expect(parseSandboxMessage(null, RUN)).toBeNull();
  });
});
