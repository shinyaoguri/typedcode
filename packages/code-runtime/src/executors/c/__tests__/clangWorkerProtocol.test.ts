import { describe, expect, it } from 'vitest';
import { parseClangWorkerEvent, parseClangWorkerRequest } from '../clangWorkerProtocol.js';

describe('clangWorkerProtocol (#711)', () => {
  it('drops worker messages of an unknown type, without an integer run id, or with a field of the wrong type', () => {
    expect(parseClangWorkerEvent({ type: 'stdout', runId: 1, text: 'x' })).toEqual({
      type: 'stdout',
      runId: 1,
      text: 'x',
    });
    expect(parseClangWorkerEvent({ type: 'eval', runId: 1, text: 'x' })).toBeNull();
    expect(parseClangWorkerEvent({ type: 'stdout', runId: '1', text: 'x' })).toBeNull();
    expect(parseClangWorkerEvent({ type: 'stdout', runId: 1, text: 3 })).toBeNull();
    expect(parseClangWorkerEvent({ type: 'result', runId: 1, result: {} })).toBeNull();
    expect(parseClangWorkerEvent({ type: 'init-done', clangWebc: 'bytes' })).toBeNull();
    expect(parseClangWorkerEvent(null)).toBeNull();
  });

  it('drops requests to the worker for an unknown language or of an unknown shape', () => {
    expect(parseClangWorkerRequest({ type: 'init', language: 'cpp' })).toEqual({ type: 'init', language: 'cpp' });
    expect(parseClangWorkerRequest({ type: 'init', language: 'python' })).toBeNull();
    expect(parseClangWorkerRequest({ type: 'run', runId: 1, code: 'x' })).toBeNull();
    expect(parseClangWorkerRequest({ type: 'stdin-line', runId: 1.5, line: 'a' })).toBeNull();
    expect(parseClangWorkerRequest({ type: 'abort' })).toBeNull();
  });

  it('accepts a run request whose program arguments are absent or an array of strings, and drops any other shape (#712)', () => {
    const run = (options: Record<string, unknown>) =>
      parseClangWorkerRequest({ type: 'run', runId: 1, code: 'x', options });
    expect(run({})).not.toBeNull();
    expect(run({ args: [] })).not.toBeNull();
    expect(run({ args: ['hello world', '日本語', ''] })).not.toBeNull();
    expect(run({ args: 'a b' })).toBeNull();
    expect(run({ args: ['a', 1] })).toBeNull();
    expect(run({ args: null })).toBeNull();
  });
});
