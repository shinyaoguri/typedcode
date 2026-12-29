/**
 * 起動の段階の順序 (`initializeApp`)。段階を偽物にして、呼ばれた順と、止まる段階の後が呼ばれないことを見る。
 *
 * EventRecorder ができる前に起動時の 1 回だけのイベントを記録すると、例外も警告も出ずに全 proof から欠ける
 * (#132・#978)。main.ts は `ctx.eventRecorder?.…` で記録するので、偽の段階も同じ形で落ちるようにしてある。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SingleInstanceGuard } from '../../services/SingleInstanceGuard.js';
import type { SessionStorageService } from '../../services/SessionStorageService.js';
import type { ClassProblems } from '../../services/classMaterials.js';
import { initializeApp, type StartupStages } from '../initializeApp.js';

const guard = { name: 'guard' } as unknown as SingleInstanceGuard;
const service = { name: 'service' } as unknown as SessionStorageService;

function setup(overrides: Partial<StartupStages> = {}) {
  const calls: string[] = [];
  const recorded: string[] = [];
  let recorder: { record(type: string): void } | null = null;

  const defaults: StartupStages = {
    claimInstance: async () => guard,
    checkBrowser: () => true,
    confirmTerms: async () => {},
    passExamEntry: async () => true,
    checkStorageCapacity: async () => {},
    readPreviousSession: async () => ({ service, state: { isReload: false, hasExistingSession: false } }),
    prepareScreenshots: async () => true,
    startBackgroundPreparation: () => {},
    resolveSession: async () => ({ kind: 'fresh', sessionId: 's' }),
    openTabManager: async () => true,
    openInitialTabs: async () => ({ pendingClassPackage: null, resumedAnotherExamPackage: false }),
    showInitialView: () => {},
    createEventRecorder: () => {
      recorder = { record: (type) => void recorded.push(type) };
    },
    startTrackers: () => {
      for (const type of ['windowResize', 'networkStatusChange', 'environmentProbe']) recorder?.record(type);
    },
    recordScreenShareChoice: () => recorder?.record('screenShareOptOut'),
    initializeLogAndFullscreen: () => {},
    initializeTerminal: () => {},
    initializeCodeExecution: () => {},
    recordSessionResumed: () => recorder?.record('sessionResumed'),
    recordSebEvidence: () => recorder?.record('sebAbsent'),
    startStatusBarClock: () => {},
    initializeIdleTimeout: () => {},
    openPendingClassPackage: async () => {},
    announceReady: () => {},
    watchInstanceConflict: () => {},
  };
  const merged = { ...defaults, ...overrides };
  const stages = new Proxy(merged, {
    get(target, name: keyof StartupStages) {
      const stage = target[name] as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        calls.push(name);
        return stage(...args);
      };
    },
  });
  return { stages, calls, recorded };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('initializeApp', () => {
  it('creates the event recorder before the one-shot startup events, so that none of them is lost', async () => {
    const { stages, calls, recorded } = setup();
    await initializeApp(stages);

    expect(recorded).toEqual([
      'windowResize',
      'networkStatusChange',
      'environmentProbe',
      'screenShareOptOut',
      'sessionResumed',
      'sebAbsent',
    ]);
    expect(calls.filter((name) => name === 'createEventRecorder')).toHaveLength(1);
  });

  it('runs every stage once in the documented order when nothing stops the startup', async () => {
    const pending = { classId: 'c' } as unknown as ClassProblems;
    const { stages, calls } = setup({
      openInitialTabs: async () => ({ pendingClassPackage: pending, resumedAnotherExamPackage: false }),
    });
    await initializeApp(stages);

    expect(calls).toEqual([
      'claimInstance',
      'checkBrowser',
      'confirmTerms',
      'passExamEntry',
      'checkStorageCapacity',
      'readPreviousSession',
      'prepareScreenshots',
      'startBackgroundPreparation',
      'resolveSession',
      'openTabManager',
      'openInitialTabs',
      'showInitialView',
      'createEventRecorder',
      'startTrackers',
      'recordScreenShareChoice',
      'initializeLogAndFullscreen',
      'initializeTerminal',
      'initializeCodeExecution',
      'recordSessionResumed',
      'recordSebEvidence',
      'startStatusBarClock',
      'initializeIdleTimeout',
      'openPendingClassPackage',
      'announceReady',
      'watchInstanceConflict',
    ]);
  });

  it.each<[keyof StartupStages, Partial<StartupStages>]>([
    ['claimInstance', { claimInstance: async () => null }],
    ['checkBrowser', { checkBrowser: () => false }],
    ['passExamEntry', { passExamEntry: async () => false }],
    ['prepareScreenshots', { prepareScreenshots: async () => false }],
    ['openTabManager', { openTabManager: async () => false }],
    ['openInitialTabs', { openInitialTabs: async () => null }],
  ])('runs nothing after %s when that stage stops the startup', async (last, overrides) => {
    const { stages, calls } = setup(overrides);
    await initializeApp(stages);

    expect(calls.at(-1)).toBe(last);
  });

  it('waits for the class package to be opened before announcing that the app is ready', async () => {
    let open = () => {};
    const { stages, calls } = setup({
      openInitialTabs: async () => ({
        pendingClassPackage: {} as ClassProblems,
        resumedAnotherExamPackage: false,
      }),
      openPendingClassPackage: () => new Promise<void>((resolve) => (open = resolve)),
    });
    const started = initializeApp(stages);
    await vi.waitFor(() => expect(calls).toContain('openPendingClassPackage'));
    expect(calls).not.toContain('announceReady');

    open();
    await started;
    expect(calls).toContain('announceReady');
  });

  it('rejects when a stage fails, so that the boot failure screen can be shown', async () => {
    const { stages, calls } = setup({
      readPreviousSession: async () => {
        throw new Error('blocked');
      },
    });

    await expect(initializeApp(stages)).rejects.toThrow('blocked');
    expect(calls.at(-1)).toBe('readPreviousSession');
  });
});
