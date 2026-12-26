// @vitest-environment happy-dom
/**
 * 試験の開始画面の、入力環境を確かめた結果の欄 (#1325 / ADR-1024) の状態契約。区分の決め方は `examEnvironment.test.ts`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExamEnvironmentFinding } from '../../../app/examEnvironment.js';

vi.mock('../../../i18n/index.js', () => ({ t: (key: string) => key }));

const { EXAM_ENVIRONMENT_SECTION_HTML, ExamEnvironmentSection } = await import('../examEnvironmentSection.js');

const TEXT = 'exam.gate.environment';
const root = () => document.getElementById('exam-gate-environment')!;
const recheck = () => document.getElementById('exam-gate-recheck') as HTMLButtonElement;
const state = () => root().dataset.state;
const findings = () => [...root().querySelectorAll<HTMLElement>('[data-finding]')].map((el) => el.dataset.finding);
const settle = () => vi.advanceTimersByTimeAsync(1000);

/** 呼ばれるたびに、次の結果を返す確認 */
function sectionWith(...results: (ExamEnvironmentFinding[] | Error)[]) {
  const check = vi.fn(async () => {
    const result = results.shift() ?? [];
    if (result instanceof Error) throw result;
    return result;
  });
  return { check, section: new ExamEnvironmentSection(document.body, check) };
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = EXAM_ENVIRONMENT_SECTION_HTML;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ExamEnvironmentSection', () => {
  it('shows nothing when there is nothing to tell', async () => {
    sectionWith([]).section.start();
    await settle();
    expect([state(), root().textContent?.trim(), recheck().hidden]).toEqual(['none', `${TEXT}.recheck`, true]);
  });

  it('shows every finding, says that the exam can start anyway, and offers to check again', async () => {
    sectionWith(['seb-outside', 'automation-signs']).section.start();
    await settle();
    expect([state(), findings(), recheck().hidden]).toEqual(['found', ['seb-outside', 'automation-signs'], false]);
    expect(root().querySelector('[role="status"]')!.textContent).toContain(`${TEXT}.canStart`);
  });

  it('replaces the result when checked again, without taking the focus off the button', async () => {
    const { check, section } = sectionWith(['automation-signs'], []);
    section.start();
    await settle();
    recheck().focus();
    recheck().click();
    recheck().click();
    expect([state(), findings()]).toEqual(['checking', []]);
    await settle();
    expect([state(), findings(), check.mock.calls.length]).toEqual(['cleared', [], 2]);
    expect(root().textContent).toContain(`${TEXT}.cleared`);
    expect(document.activeElement).toBe(recheck());
    expect(recheck().hidden).toBe(false);
  });

  it('sends the student to the proctor only after the check failed twice in a row', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    sectionWith(new Error('no'), ['not-checked'], [], ['not-checked']).section.start();
    const shown: string[] = [];
    for (let i = 0; i < 4; i++) {
      await settle();
      shown.push(root().querySelector('[data-finding]')?.textContent?.trim() ?? '');
      recheck().click();
    }
    expect(shown).toEqual([`${TEXT}.notChecked`, `${TEXT}.notCheckedAgain`, '', `${TEXT}.notChecked`]);
  });

  it('drops the result of a file that is no longer loaded', async () => {
    const { section } = sectionWith(['automation-signs']);
    section.start();
    section.clear();
    await settle();
    expect([state(), findings(), recheck().hidden]).toEqual(['idle', [], true]);
  });
});
