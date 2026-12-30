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
    expect(parseClangWorkerEvent({ type: 'init-done', clangBundle: 'bytes' })).toBeNull();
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

  it('accepts a run request whose input files are absent or pairs of a path and bytes, and drops any other shape (#992)', () => {
    const run = (inputFiles: unknown) =>
      parseClangWorkerRequest({ type: 'run', runId: 1, code: 'x', options: { inputFiles } });
    const bytes = new Uint8Array([1]);
    expect(run(undefined)).not.toBeNull();
    expect(run([])).not.toBeNull();
    expect(run([{ path: 'a', bytes }])).not.toBeNull();
    expect(run(null)).toBeNull();
    expect(run({ path: 'a', bytes })).toBeNull();
    expect(run([{ path: 'a', bytes }, null])).toBeNull();
    expect(run([{ path: 1, bytes }])).toBeNull();
    expect(run([{ path: 'a', bytes: 'text' }])).toBeNull();
    expect(run([{ path: 'a', bytes: [1] }])).toBeNull();
  });

  it('accepts a run request whose program is absent or an entry name with files of a name and code, and drops any other shape (#713)', () => {
    const run = (program: unknown) =>
      parseClangWorkerRequest({ type: 'run', runId: 1, code: 'x', options: { program } });
    expect(run(undefined)).not.toBeNull();
    expect(run({ entryPath: 'main.c', files: [] })).not.toBeNull();
    expect(run({ entryPath: 'main.c', files: [{ path: 'add.h', code: 'int add(int, int);' }] })).not.toBeNull();
    expect(run(null)).toBeNull();
    expect(run({ files: [] })).toBeNull();
    expect(run({ entryPath: 1, files: [] })).toBeNull();
    expect(run({ entryPath: 'main.c' })).toBeNull();
    expect(run({ entryPath: 'main.c', files: { path: 'a.h', code: '' } })).toBeNull();
    expect(run({ entryPath: 'main.c', files: [null] })).toBeNull();
    expect(run({ entryPath: 'main.c', files: [{ path: 'a.h' }] })).toBeNull();
    expect(run({ entryPath: 'main.c', files: [{ path: 1, code: '' }] })).toBeNull();
  });

  it('drops a result whose program source issues are not known reasons (#713)', () => {
    const result = (programIssues: unknown) =>
      parseClangWorkerEvent({
        type: 'result',
        runId: 1,
        result: { success: false, exitCode: 1, stdout: '', stderr: '', programIssues },
        runtimeCorrupted: false,
      });
    expect(result(undefined)).not.toBeNull();
    expect(result([{ code: 'duplicate-path', path: 'a.c' }, { code: 'too-many-files' }])).not.toBeNull();
    expect(result([{ code: 'output-dir-unavailable' }])).toBeNull();
    expect(result([{ code: 'invalid-name', path: 1 }])).toBeNull();
    expect(result('invalid-name')).toBeNull();
  });

  it('drops a result whose output files or issues are not of the expected shape (#992)', () => {
    const result = (extra: Record<string, unknown>) =>
      parseClangWorkerEvent({
        type: 'result',
        runId: 1,
        result: { success: true, exitCode: 0, stdout: '', stderr: '', ...extra },
        runtimeCorrupted: false,
      });
    const bytes = new Uint8Array([1]);
    expect(result({})).not.toBeNull();
    expect(
      result({
        outputFiles: [{ path: 'output/a', bytes }],
        outputIssues: [{ code: 'unreadable', path: 'output/b' }, { code: 'too-many-files' }],
        removedInputs: ['input.txt'],
      })
    ).not.toBeNull();
    expect(result({ inputIssues: [{ code: 'duplicate-path', path: 'a' }] })).not.toBeNull();
    expect(result({ outputFiles: [{ path: 'output/a', bytes: 'x' }] })).toBeNull();
    expect(result({ outputIssues: 'unreadable' })).toBeNull();
    expect(result({ removedInputs: [1] })).toBeNull();
    expect(result({ outputIssues: [{ code: 'no-such-code' }] })).toBeNull();
    expect(result({ outputIssues: [{ code: 'unreadable', path: 1 }] })).toBeNull();
    expect(result({ inputIssues: [{ code: 'unreadable' }] })).toBeNull();
  });

  it('accepts init progress whose download is absent or a byte count with a total or null, and drops any other shape (#1069)', () => {
    const progress = (download: unknown) =>
      parseClangWorkerEvent({ type: 'init-progress', progress: { stage: 'compiler', message: 'm', download } });
    expect(progress(undefined)).not.toBeNull();
    expect(progress({ receivedBytes: 5, totalBytes: 10 })).not.toBeNull();
    expect(progress({ receivedBytes: 0, totalBytes: null })).not.toBeNull();
    expect(progress({ receivedBytes: -1, totalBytes: 10 })).toBeNull();
    expect(progress({ receivedBytes: 1.5, totalBytes: 10 })).toBeNull();
    expect(progress({ receivedBytes: 5, totalBytes: 0 })).toBeNull();
    expect(progress({ receivedBytes: 5 })).toBeNull();
    expect(progress('5 MB')).toBeNull();
  });

  it('accepts an init error whose fetch failure is absent or of a known kind, with a status only for http (#1069)', () => {
    const initError = (fetchFailure: unknown) =>
      parseClangWorkerEvent({ type: 'init-error', message: 'm', sdkCorrupted: false, fetchFailure });
    expect(initError(undefined)).not.toBeNull();
    expect(initError({ kind: 'http', status: 503 })).toEqual({
      type: 'init-error',
      message: 'm',
      sdkCorrupted: false,
      fetchFailure: { kind: 'http', status: 503 },
    });
    expect(initError({ kind: 'network' })).not.toBeNull();
    expect(initError({ kind: 'interrupted' })).not.toBeNull();
    expect(initError({ kind: 'http' })).toBeNull();
    expect(initError({ kind: 'http', status: 42 })).toBeNull();
    expect(initError({ kind: 'network', status: 503 })).toBeNull();
    expect(initError({ kind: 'timeout' })).toBeNull();
  });

  it('accepts a compile request and a built program of the right shape, and drops any other (#1619)', () => {
    const run = (options: Record<string, unknown>) =>
      parseClangWorkerRequest({ type: 'run', runId: 1, code: '', options });
    const bytes = new Uint8Array([1]);
    expect(run({ build: { args: ['main.c'], files: [{ path: 'main.c', bytes }] } })).not.toBeNull();
    expect(run({ build: { args: 'main.c', files: [] } })).toBeNull();
    expect(run({ build: { args: [], files: [{ path: 'main.c', bytes: 'x' }] } })).toBeNull();
    expect(run({ binary: { name: 'a.out', bytes, sources: [] } })).not.toBeNull();
    expect(run({ binary: { name: 'a.out', bytes: 'x', sources: [] } })).toBeNull();
    expect(run({ binary: { name: 1, bytes, sources: [] } })).toBeNull();
    expect(run({ binary: { name: 'a.out', bytes } })).toBeNull();

    const result = (builtFiles: unknown) =>
      parseClangWorkerEvent({
        type: 'result',
        runId: 1,
        result: { success: true, exitCode: 0, stdout: '', stderr: '', builtFiles },
        runtimeCorrupted: false,
      });
    expect(result([{ path: 'a.out', bytes, executable: true }])).not.toBeNull();
    expect(result([{ path: 'a.out', bytes }])).toBeNull();
    expect(result({})).toBeNull();
  });
});
