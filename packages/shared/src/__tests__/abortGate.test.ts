/**
 * 中断の部品 (`utils/abortGate.ts`。#1060)。仕事量ごとに**イベントループの次の task** へ譲ること (microtask では Web Worker に
 * 届いた中断の message が処理されない) と、開いた port を残さないことを固定する。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredEvent } from '../index.js';
import { pureTypingSteps } from '../typingProof/structuralEdit.js';
import { AbortGate, YIELD_BUDGET, runSteps, runToEnd } from '../utils/abortGate.js';
import { contentReplaySteps } from '../verification.js';
import { makeSyntheticEvents } from './fixtures/signedCheckpointFixtures.js';

/** Web Worker に届く message と同じ種類の task を 1 つ積む */
function postTask(run: () => void): void {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    run();
  };
  port2.postMessage(null);
}

const nodeSetImmediate = globalThis.setImmediate;

afterEach(() => {
  globalThis.setImmediate = nodeSetImmediate;
  vi.restoreAllMocks();
});

describe('AbortGate', () => {
  it('lets a task queued by someone else run while steps are still being taken', async () => {
    const gate = new AbortGate(new AbortController().signal);
    let taskRan = false;
    postTask(() => {
      taskRan = true;
    });
    let steps = 0;
    while (!taskRan && steps < YIELD_BUDGET * 10) {
      await gate.step();
      steps++;
    }
    gate.close();
    expect(steps).toBeLessThanOrEqual(YIELD_BUDGET * 2);
  });

  it('yields once per YIELD_BUDGET of work, not on every step', async () => {
    const immediates = vi.spyOn(globalThis, 'setImmediate');
    const gate = new AbortGate(new AbortController().signal);
    for (let i = 0; i < YIELD_BUDGET * 2; i++) await gate.step();
    expect(immediates).toHaveBeenCalledTimes(2);
  });

  it('throws the signal reason itself on the next step after an abort', async () => {
    const controller = new AbortController();
    const gate = new AbortGate(controller.signal);
    const reason = { why: 'the user cancelled' };
    await gate.step();
    controller.abort(reason);
    await expect(gate.step()).rejects.toBe(reason);
  });

  it('throws when the abort arrives while it is yielding', async () => {
    const controller = new AbortController();
    const gate = new AbortGate(controller.signal);
    for (let i = 1; i < YIELD_BUDGET; i++) await gate.step();
    const yielding = gate.step();
    controller.abort('late');
    await expect(yielding).rejects.toBe('late');
    gate.close();
  });

  it('yields through one message channel, closed at the end, where setImmediate does not exist (browsers)', async () => {
    globalThis.setImmediate = undefined as unknown as typeof setImmediate;
    const channels = vi.spyOn(globalThis, 'MessageChannel');
    const gate = new AbortGate(new AbortController().signal);
    for (let i = 0; i < YIELD_BUDGET * 2; i++) await gate.step();
    const opened = channels.mock.results.map((result) => result.value as MessageChannel);
    const close = vi.spyOn(opened[0]!.port1, 'close');
    gate.close();
    expect({ opened: opened.length, closed: close.mock.calls.length }).toEqual({ opened: 1, closed: 1 });
  });
});

describe('step generators', () => {
  const events: StoredEvent[] = makeSyntheticEvents(5);

  it('stop for an abort check once per event while evaluating pure typing', () => {
    expect([...pureTypingSteps(events)]).toHaveLength(events.length);
  });

  it('stop for an abort check once per event while replaying the content', () => {
    const unchanged = events.map((event) => ({ ...event, type: 'keyDown' as const }));
    expect([...contentReplaySteps(unchanged, '')]).toHaveLength(events.length);
  });

  it('return the same value whether they run to the end or pass through a gate', async () => {
    const gate = new AbortGate(new AbortController().signal);
    const gated = await runSteps(pureTypingSteps(events), gate);
    gate.close();
    expect(gated).toEqual(runToEnd(pureTypingSteps(events)));
  });
});
