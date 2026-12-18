/**
 * Python の runner の stdin の書き手の Worker のソース (文字列定数。#1050) を node の vm で評価して確かめる。
 *
 * vm のコンテキストを Worker のグローバル (self) に見立て、runner への port と Pyodide の Worker への port を偽物にする。
 * 領域 (SharedArrayBuffer) の読み手は、本物の `tcStdinRead` (stdinChannelSource.ts) を別の vm で動かして使う。
 */

import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { STDIN_CHANNEL_SOURCE } from '../stdinChannelSource.js';
import { STDIN_WRITER_WORKER_SOURCE } from '../stdinWriterWorkerSource.js';

type Msg = Record<string, unknown>;

interface FakePort {
  onmessage: ((e: { data: unknown }) => void) | null;
  postMessage(m: Msg): void;
}

function startWriter() {
  const listeners = new Map<string, (e: unknown) => void>();
  const context = vm.createContext({
    SharedArrayBuffer,
    Int32Array,
    Uint8Array,
    Atomics,
    TextEncoder,
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  });
  vm.runInContext('globalThis.self = globalThis;', context);
  vm.runInContext(STDIN_WRITER_WORKER_SOURCE, context);

  const toRunner: Msg[] = [];
  const runner: FakePort = { onmessage: null, postMessage: (m) => toRunner.push(m) };
  const reader: FakePort = { onmessage: null, postMessage: () => {} };
  listeners.get('message')?.({ data: { type: 'connect', runner, reader } });

  const fromRunner = (data: Msg) => runner.onmessage?.({ data });
  const buffer = (runId: number) => {
    const sab = new SharedArrayBuffer(8 + 16);
    reader.onmessage?.({ data: { type: 'buffer', runId, buffer: sab } });
    return sab;
  };
  return { toRunner, fromRunner, buffer, runner, reader, hasListener: () => listeners.has('message') };
}

/** 本物の読み手 (tcStdinRead) で、書かれた分を 1 回読む。待たせない (書かれていなければ null) */
function readOnce(sab: SharedArrayBuffer): string | null {
  const state = new Int32Array(sab, 0, 2);
  if (Atomics.load(state, 0) !== 1) return null;
  const context = vm.createContext({ Int32Array, Uint8Array, Atomics });
  vm.runInContext(STDIN_CHANNEL_SOURCE, context);
  const read = vm.runInContext('tcStdinRead', context) as (b: SharedArrayBuffer) => Uint8Array;
  return new TextDecoder().decode(read(sab));
}

describe('Python stdin writer worker', () => {
  it('connects once to the runner and the Pyodide worker and stops listening for connect messages', () => {
    const w = startWriter();
    expect(w.runner.onmessage).toBeTypeOf('function');
    expect(w.reader.onmessage).toBeTypeOf('function');
    expect(w.hasListener()).toBe(false);
  });

  it('writes a line from the runner into the buffer the Pyodide worker handed over', () => {
    const w = startWriter();
    const sab = w.buffer(1);
    w.fromRunner({ type: 'stdin', runId: 1, text: 'あ\n' });
    expect(readOnce(sab)).toBe('あ\n');
  });

  it('keeps lines that arrive before the buffer and writes them once it arrives', () => {
    const w = startWriter();
    w.fromRunner({ type: 'stdin', runId: 1, text: 'early\n' });
    const sab = w.buffer(1);
    expect(readOnce(sab)).toBe('early\n');
  });

  it('asks the runner for input with the number of stdin messages it has received when it has none to give', () => {
    const w = startWriter();
    const sab = w.buffer(1);
    w.fromRunner({ type: 'stdin', runId: 1, text: 'one\n' });
    expect(readOnce(sab)).toBe('one\n');
    w.fromRunner({ type: 'offer', runId: 1 });
    expect(w.toRunner).toEqual([{ type: 'stdin-request', runId: 1, received: 1 }]);
  });

  it('gives buffered input on an offer instead of asking the runner', () => {
    const w = startWriter();
    const sab = w.buffer(1);
    w.fromRunner({ type: 'stdin', runId: 1, text: 'a\n' });
    // 読まれる前の行は貯めに残り、読んだ後の offer で渡る (runner には入力を求めない)
    w.fromRunner({ type: 'stdin', runId: 1, text: 'b\n' });
    expect(readOnce(sab)).toBe('a\n');
    w.fromRunner({ type: 'offer', runId: 1 });
    expect(readOnce(sab)).toBe('b\n');
    expect(w.toRunner).toEqual([]);
    w.fromRunner({ type: 'offer', runId: 1 });
    expect(w.toRunner).toEqual([{ type: 'stdin-request', runId: 1, received: 2 }]);
  });

  it('does not ask the runner before the buffer arrives while it holds input, and asks when it holds none', () => {
    const w = startWriter();
    w.fromRunner({ type: 'stdin', runId: 1, text: 'held\n' });
    w.fromRunner({ type: 'offer', runId: 1 });
    expect(w.toRunner).toEqual([]);

    const v = startWriter();
    v.fromRunner({ type: 'offer', runId: 1 });
    expect(v.toRunner).toEqual([{ type: 'stdin-request', runId: 1, received: 0 }]);
  });

  it('writes EOF as an empty chunk after the remaining input, also when EOF arrives before the buffer', () => {
    const w = startWriter();
    const sab = w.buffer(1);
    w.fromRunner({ type: 'stdin-eof', runId: 1 });
    expect(readOnce(sab)).toBe('');

    const v = startWriter();
    v.fromRunner({ type: 'stdin', runId: 1, text: 'last\n' });
    v.fromRunner({ type: 'stdin-eof', runId: 1 });
    const late = v.buffer(1);
    expect(readOnce(late)).toBe('last\n');
    v.fromRunner({ type: 'offer', runId: 1 });
    expect(readOnce(late)).toBe('');
    expect(v.toRunner).toEqual([]);
  });

  it('starts a newer run from a message of either port and drops what belongs to an older run', () => {
    const w = startWriter();
    const old = w.buffer(1);
    w.fromRunner({ type: 'stdin', runId: 1, text: 'old\n' });
    expect(readOnce(old)).toBe('old\n');

    // run 2 の行が、run 2 の領域より先に届く (2 つの port の到着順は決まらない)
    w.fromRunner({ type: 'stdin', runId: 2, text: 'new\n' });
    w.fromRunner({ type: 'stdin', runId: 1, text: 'stale\n' });
    const fresh = w.buffer(2);
    expect(readOnce(fresh)).toBe('new\n');
    expect(readOnce(old)).toBeNull();

    // 古い run の領域と offer は捨てる
    w.buffer(1);
    w.fromRunner({ type: 'offer', runId: 1 });
    w.fromRunner({ type: 'offer', runId: 2 });
    expect(w.toRunner).toEqual([{ type: 'stdin-request', runId: 2, received: 1 }]);
  });

  it('ignores malformed messages', () => {
    const w = startWriter();
    w.fromRunner({ type: 'stdin', runId: 0, text: 'x\n' });
    w.fromRunner({ type: 'stdin', runId: 1, text: 1 });
    w.fromRunner({ type: 'offer', runId: '1' });
    expect(w.toRunner).toEqual([]);
    w.reader.onmessage?.({ data: { type: 'buffer', runId: 1, buffer: new ArrayBuffer(24) } });
    w.fromRunner({ type: 'offer', runId: 1 });
    // 領域になれない ArrayBuffer は受け取らず、貯めも無いので入力を求める
    expect(w.toRunner).toEqual([{ type: 'stdin-request', runId: 1, received: 0 }]);
  });
});
