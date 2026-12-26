/**
 * 解錠の前の入力環境の確認 (#1325 / ADR-1024) の区分。画面への出し方は `examEnvironmentSection.test.ts`、実際のブラウザの値は
 * e2e の `exam-environment-check.spec.ts`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvironmentTracker } from '../../tracking/EnvironmentTracker.js';
import { checkExamEnvironment, EXAM_ENVIRONMENT_TIMEOUT_MS, type ExamEnvironmentSource } from '../examEnvironment.js';

type Probe = ReturnType<EnvironmentTracker['probe']>;
const probe = (data: Partial<Probe['data']> = {}): Probe => ({
  type: 'environmentProbe',
  description: '',
  data: { trigger: 'start', status: 'ok', webdriver: false, automationGlobals: [], editorAssist: null, ...data },
});
const check = (source: Partial<ExamEnvironmentSource>) =>
  checkExamEnvironment({ sebMode: 'off', probe: () => probe(), ...source });

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => void vi.restoreAllMocks());

describe('checkExamEnvironment', () => {
  it.each(['off', 'inside'] as const)('has nothing to tell when SEB is %s and there is no sign', async (sebMode) => {
    expect(await check({ sebMode })).toEqual([]);
  });

  it('does not take a browser without navigator.webdriver for an automated one', async () => {
    expect(await check({ probe: () => probe({ webdriver: null }) })).toEqual([]);
  });

  it.each([{ webdriver: true }, { automationGlobals: ['cdc_x'] }])(
    'tells the signs of automation: %j',
    async (data) => {
      expect(await check({ probe: () => probe(data) })).toEqual(['automation-signs']);
    }
  );

  it('puts the mismatch before the rest', async () => {
    const found = await check({ sebMode: 'outside', probe: () => probe({ webdriver: true, status: 'failed' }) });
    expect(found).toEqual(['seb-outside', 'not-checked', 'automation-signs']);
  });

  it.each<[string, ExamEnvironmentSource['probe']]>([
    [
      'throws',
      () => {
        throw new Error('no');
      },
    ],
    ['rejects', () => Promise.reject(new Error('no'))],
    ['reports a failure', () => probe({ status: 'failed' })],
  ])('says that it could not check when the reading %s', async (_label, read) => {
    expect(await check({ probe: read })).toEqual(['not-checked']);
  });

  it('gives up on a reading that does not finish, keeping what it already knows', async () => {
    vi.useFakeTimers();
    try {
      const done = vi.fn();
      void check({ sebMode: 'outside', probe: () => new Promise<Probe>(() => undefined) }).then(done);
      await vi.advanceTimersByTimeAsync(EXAM_ENVIRONMENT_TIMEOUT_MS - 1);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toHaveBeenCalledWith(['seb-outside', 'not-checked']);
    } finally {
      vi.useRealTimers();
    }
  });
});
