/**
 * SandboxRunner (親側) のテスト (#290)。
 *
 * iframe と window の代わりに偽の host を渡し、runner からのメッセージを手で流す。
 * 時間は host の setTimeout を手で進める (実時間を待たない)。
 */

import { describe, it, expect, vi } from 'vitest';
import {
  outputLimitNotice,
  SandboxRunner,
  type SandboxCallbacks,
  type SandboxHost,
  type SandboxMessageEventLike,
} from '../SandboxRunner.js';
import type { ExecutionLimits } from '../limits.js';

class FakeHost implements SandboxHost {
  listeners = new Set<(e: SandboxMessageEventLike) => void>();
  timers = new Map<number, { fn: () => void; at: number }>();
  now = 0;
  private nextTimer = 1;
  frames: {
    url: string;
    removed: boolean;
    posted: unknown[];
    contentWindow: { postMessage: (m: unknown) => void };
  }[] = [];
  failCreate = false;

  createFrame(url: string) {
    if (this.failCreate) throw new Error('no document');
    const frame = {
      url,
      removed: false,
      posted: [] as unknown[],
      contentWindow: { postMessage: (m: unknown) => frame.posted.push(m) },
      remove: () => {
        frame.removed = true;
      },
    };
    this.frames.push(frame);
    return frame;
  }
  addMessageListener(l: (e: SandboxMessageEventLike) => void) {
    this.listeners.add(l);
  }
  removeMessageListener(l: (e: SandboxMessageEventLike) => void) {
    this.listeners.delete(l);
  }
  setTimeout(fn: () => void, ms: number) {
    const id = this.nextTimer++;
    this.timers.set(id, { fn, at: this.now + ms });
    return id;
  }
  clearTimeout(handle: unknown) {
    this.timers.delete(handle as number);
  }
  advance(ms: number) {
    this.now += ms;
    for (const [id, t] of [...this.timers]) {
      if (t.at <= this.now) {
        this.timers.delete(id);
        t.fn();
      }
    }
  }
  /** 最後に作った iframe から runner のメッセージを送る。`ready` は runId を持たない (runner はまだ知らない) */
  fromFrame(data: Record<string, unknown>, index = this.frames.length - 1) {
    const source = this.frames[index]?.contentWindow;
    const message = data.type === 'ready' ? data : { runId: 'run-1', ...data };
    for (const l of [...this.listeners]) l({ source, data: message });
  }
}

const LIMITS: ExecutionLimits = { timeoutMs: 1000, outputBudgetChars: 10, readyTimeoutMs: 100, imageTimeoutMs: 500 };

function setup(limits: ExecutionLimits = LIMITS) {
  const host = new FakeHost();
  const runner = new SandboxRunner({ host, limits: () => limits, createRunId: () => 'run-1' });
  const out: string[] = [];
  const err: string[] = [];
  const callbacks: SandboxCallbacks = { onStdout: (t) => out.push(t), onStderr: (t) => err.push(t) };
  const run = runner.start('console.log(1)', callbacks);
  return { host, run, out, err };
}

describe('SandboxRunner', () => {
  it('loads the static runner page into the frame (the default URL outside a Vite build)', () => {
    const { host } = setup();
    expect(host.frames.map((f) => f.url)).toEqual(['/runner/js/']);
    const other = new FakeHost();
    new SandboxRunner({ host: other, limits: () => LIMITS, pageUrl: '/runner/js/?v=abc' }).start('1', {
      onStdout: () => {},
      onStderr: () => {},
    });
    expect(other.frames.map((f) => f.url)).toEqual(['/runner/js/?v=abc']);
  });

  it('does not send the code on a ready that names another run', () => {
    const { host, run } = setup();
    host.fromFrame({ type: 'ready', runId: 'run-0' });
    expect(host.frames[0]?.posted).toEqual([]);
    run.abort();
  });

  it('sends the code to the runner once it is ready and reports the outcome it completes with', async () => {
    const { host, run, out } = setup();
    expect(host.frames[0]?.posted).toEqual([]);
    host.fromFrame({ type: 'ready' });
    expect(host.frames[0]?.posted).toEqual([
      { type: 'run', runId: 'run-1', code: 'console.log(1)', outputBudgetChars: 10 },
    ]);
    host.fromFrame({ type: 'stdout', text: '1\n' });
    host.fromFrame({ type: 'done', outcome: 'success', exitCode: 0 });
    await expect(run.result).resolves.toMatchObject({ outcome: 'success', exitCode: 0, stdout: '1\n' });
    expect(out).toEqual(['1\n']);
    expect(host.frames[0]?.removed).toBe(true);
    expect(host.listeners.size).toBe(0);
  });

  it('sends the input files together with the code, and no such field for a run without them (#1296)', () => {
    const host = new FakeHost();
    const runner = new SandboxRunner({ host, limits: () => LIMITS, createRunId: () => 'run-1' });
    const files = [{ path: 'a.png', bytes: new Uint8Array([1]) }];
    for (const passed of [files, undefined]) {
      const run = runner.start('CODE', { onStdout: () => {}, onStderr: () => {} }, passed);
      host.fromFrame({ type: 'ready' });
      run.abort();
    }
    expect(host.frames.map(({ posted }) => (posted[0] as { files?: unknown }).files)).toEqual([files, undefined]);
    expect(Object.keys(host.frames[1]?.posted[0] as object)).not.toContain('files');
  });

  it('ignores messages from a window other than its own runner frame', async () => {
    const { host, run, out } = setup();
    host.fromFrame({ type: 'ready' });
    for (const l of host.listeners) l({ source: {}, data: { runId: 'run-1', type: 'stdout', text: 'spoof' } });
    for (const l of host.listeners)
      l({ source: {}, data: { runId: 'run-1', type: 'done', outcome: 'success', exitCode: 0 } });
    expect(out).toEqual([]);
    run.abort();
    await expect(run.result).resolves.toMatchObject({ outcome: 'aborted' });
  });

  it('ignores output that arrives before the runner reported ready', async () => {
    const { host, run, out } = setup();
    host.fromFrame({ type: 'stdout', text: 'early' });
    host.fromFrame({ type: 'done', outcome: 'success', exitCode: 0 });
    expect(out).toEqual([]);
    run.abort();
    await expect(run.result).resolves.toMatchObject({ outcome: 'aborted', stdout: '' });
  });

  it('removes the frame on abort and drops anything the runner sends afterwards', async () => {
    const { host, run, out } = setup();
    host.fromFrame({ type: 'ready' });
    run.abort();
    host.fromFrame({ type: 'stdout', text: 'LATE' });
    await expect(run.result).resolves.toMatchObject({ outcome: 'aborted', exitCode: null });
    expect(out).toEqual([]);
    expect(host.frames[0]?.removed).toBe(true);
    expect(host.timers.size).toBe(0);
  });

  it('ends with timeout when the run exceeds the time limit', async () => {
    const { host, run } = setup();
    host.fromFrame({ type: 'ready' });
    host.advance(999);
    host.advance(1);
    await expect(run.result).resolves.toMatchObject({ outcome: 'timeout', exitCode: null });
    expect(host.frames[0]?.removed).toBe(true);
  });

  it('cuts output at the budget, notifies once on stderr and ends with error', async () => {
    const { host, run, out, err } = setup();
    host.fromFrame({ type: 'ready' });
    host.fromFrame({ type: 'stdout', text: '1234567' });
    host.fromFrame({ type: 'stderr', text: 'abcdef' });
    host.fromFrame({ type: 'stdout', text: 'more' });
    const result = await run.result;
    expect(result).toMatchObject({ outcome: 'error', exitCode: null, error: 'Output limit exceeded' });
    expect(out).toEqual(['1234567']);
    expect(err).toEqual(['abc', outputLimitNotice(10)]);
    expect(host.frames[0]?.removed).toBe(true);
  });

  it('ends with error when the runner never reports ready', async () => {
    const { host, run, err } = setup();
    host.advance(100);
    await expect(run.result).resolves.toMatchObject({ outcome: 'error', exitCode: null });
    expect(err.join('')).toContain('did not start');
    expect(host.frames[0]?.removed).toBe(true);
  });

  it('ends with error when the frame cannot be created', async () => {
    const host = new FakeHost();
    host.failCreate = true;
    const runner = new SandboxRunner({ host, limits: () => LIMITS, createRunId: () => 'run-1' });
    const onStderr = vi.fn();
    const result = await runner.start('1', { onStdout: () => {}, onStderr }).result;
    expect(result.outcome).toBe('error');
    expect(onStderr).toHaveBeenCalledWith(expect.stringContaining('no document'));
    expect(host.listeners.size).toBe(0);
    expect(host.timers.size).toBe(0);
  });

  it('ends with error when the runner reports that the worker crashed', async () => {
    const { host, run } = setup();
    host.fromFrame({ type: 'ready' });
    host.fromFrame({ type: 'fatal', message: 'The code runner crashed: boom' });
    await expect(run.result).resolves.toMatchObject({ outcome: 'error', error: 'The code runner crashed: boom' });
  });

  it('keeps cleaning up when the output callback throws', async () => {
    const host = new FakeHost();
    const runner = new SandboxRunner({ host, limits: () => LIMITS, createRunId: () => 'run-1' });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = runner.start('1', {
      onStdout: () => {
        throw new Error('terminal gone');
      },
      onStderr: () => {},
    });
    host.fromFrame({ type: 'ready' });
    host.fromFrame({ type: 'stdout', text: 'x' });
    host.fromFrame({ type: 'done', outcome: 'failure', exitCode: 1 });
    await expect(run.result).resolves.toMatchObject({ outcome: 'failure', exitCode: 1 });
    spy.mockRestore();
  });
});

describe('SandboxRunner without a time limit (p5.js, #1295)', () => {
  it('keeps a run going past the limit until it is stopped, and still stops it at the output budget', async () => {
    const host = new FakeHost();
    const runner = new SandboxRunner({ host, limits: () => LIMITS, createRunId: () => 'run-1', timeLimit: false });
    const run = runner.start('draw', { onStdout: () => {}, onStderr: () => {} });
    host.fromFrame({ type: 'ready' });
    host.advance(LIMITS.timeoutMs * 100);
    expect(host.frames[0]?.removed).toBe(false);
    host.fromFrame({ type: 'stdout', text: 'x'.repeat(LIMITS.outputBudgetChars + 1) });
    expect((await run.result).outcome).toBe('error');
    expect(host.frames[0]?.removed).toBe(true);
  });
});

/** 1×1 の PNG の先頭 (署名と IHDR)。中身の検査そのものは `savedImage.test.ts` */
function tinyPng(): ArrayBuffer {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  bytes.set([1], 19);
  bytes.set([1], 23);
  return bytes.buffer;
}

describe('SandboxRun.saveImage (p5.js, #1297)', () => {
  const image = (fields: Record<string, unknown> = {}) => ({
    type: 'image',
    saveId: 1,
    width: 1,
    height: 1,
    bytes: tinyPng(),
    ...fields,
  });

  /** 描いている run。`settled` は、保存の結果が決まったかを見る */
  function drawing() {
    const host = new FakeHost();
    let runs = 0;
    const runner = new SandboxRunner({
      host,
      limits: () => LIMITS,
      createRunId: () => `run-${++runs}`,
      timeLimit: false,
    });
    const start = () => {
      const run = runner.start('draw', { onStdout: () => {}, onStderr: () => {} });
      host.fromFrame({ type: 'ready' });
      return run;
    };
    const run = start();
    const save = () => {
      const saved = run.saveImage();
      const settled = vi.fn();
      void saved.then(settled);
      return { saved, settled };
    };
    return { host, run, start, save };
  }

  it('asks the frame for an image without telling it the run id, and returns the bytes that come back', async () => {
    const { host, save } = drawing();
    const { saved } = save();
    // コードは後から届くメッセージを横取りできるので、run の ID を載せない
    expect(host.frames[0]?.posted.slice(1)).toEqual([{ type: 'save-image', saveId: 1 }]);
    const bytes = tinyPng();
    host.fromFrame(image({ bytes }));
    expect(await saved).toEqual({ ok: true, bytes });
    expect(host.timers.size).toBe(0);
  });

  it('does not take an image from another window, from the frame of an earlier run, or with another run or save number', async () => {
    const { host, run, start } = drawing();
    run.abort();
    const current = start();
    const settled = vi.fn();
    const saved = current.saveImage();
    void saved.then(settled);
    const send = (source: unknown, data: Record<string, unknown>) => {
      for (const listener of [...host.listeners]) listener({ source, data });
    };
    const frame = host.frames[1]?.contentWindow;
    send({}, image({ runId: 'run-2' }));
    send(host.frames[0]?.contentWindow, image({ runId: 'run-2' }));
    send(frame, image({ runId: 'run-1' }));
    send(frame, image());
    send(frame, image({ runId: 'run-2', saveId: 2 }));
    send(frame, { type: 'image-failed', runId: 'run-2', saveId: 2, reason: 'failed' });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    send(frame, image({ runId: 'run-2' }));
    expect((await saved).ok).toBe(true);
  });

  it('refuses an image that does not pass the check of its content', async () => {
    const { host, save } = drawing();
    const { saved } = save();
    host.fromFrame(image({ width: 2 }));
    expect(await saved).toEqual({ ok: false, reason: 'invalid' });
  });

  it('gives up at the deadline without stopping the sketch, and drops the image that comes too late', async () => {
    const { host, save } = drawing();
    const first = save();
    host.advance(LIMITS.imageTimeoutMs);
    expect(await first.saved).toEqual({ ok: false, reason: 'timeout' });
    expect(host.frames[0]?.removed).toBe(false);
    const second = save();
    host.fromFrame(image({ saveId: 1 }));
    await Promise.resolve();
    expect(second.settled).not.toHaveBeenCalled();
    host.fromFrame(image({ saveId: 2 }));
    expect((await second.saved).ok).toBe(true);
  });

  it('asks once while an answer is awaited, however often it is called', async () => {
    const { host, save } = drawing();
    const [first, second] = [save(), save()];
    expect(host.frames[0]?.posted).toHaveLength(2);
    host.fromFrame({ type: 'image-failed', saveId: 1, reason: 'no-canvas' });
    expect(await Promise.all([first.saved, second.saved])).toEqual(
      Array.from({ length: 2 }, () => ({ ok: false, reason: 'no-canvas' }))
    );
  });

  it('ends the wait and its timer when the run ends, and refuses to start one afterwards', async () => {
    const { host, run, save } = drawing();
    const { saved } = save();
    run.abort();
    expect(await saved).toEqual({ ok: false, reason: 'ended' });
    expect(host.timers.size).toBe(0);
    expect(await run.saveImage()).toEqual({ ok: false, reason: 'ended' });
  });

  it('has no image to give before the runner is ready', async () => {
    const { host, run } = setup();
    expect(await run.saveImage()).toEqual({ ok: false, reason: 'no-canvas' });
    expect(host.frames[0]?.posted).toEqual([]);
    run.abort();
  });
});
