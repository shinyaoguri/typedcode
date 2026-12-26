// @vitest-environment happy-dom
/**
 * 問題ローダが断った理由を状態契約 (`#class-loader-error[data-reason]` と、教材の誤りの
 * `li[data-code][data-problem][data-path]`) に出し、教材入りの配布物を受け取ること (ADR-0715 / #1257)。
 */

import { encodeClassPackage, type ClassPackageInput } from '@typedcode/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClassProblemLoader } from '../ClassProblemLoader.js';

const INPUT: ClassPackageInput = {
  classId: 'week-5',
  allowed: { languages: ['c'] },
  bundle: { schema: 'tcexam-exam/1', problems: [{ problemId: 'p1', statement: '# 1' }] },
};
const WITH_MATERIAL = encodeClassPackage({
  ...INPUT,
  materials: [{ problemId: 'p1', path: 'input.txt', bytes: new TextEncoder().encode('10\n') }],
});

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

function choose(text: string): void {
  const input = byId<HTMLInputElement>('class-loader-file');
  Object.defineProperty(input, 'files', { value: [new File([text], 'week-5.tcclass')], configurable: true });
  input.dispatchEvent(new Event('change'));
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('ClassProblemLoader (ADR-0715)', () => {
  it('says that a newer version was chosen, apart from a broken file', async () => {
    void new ClassProblemLoader().prompt();

    choose(JSON.stringify({ ...JSON.parse(WITH_MATERIAL), schema: 'tcclass/4' }));
    await vi.waitFor(() => expect(byId('class-loader-error').hidden).toBe(false));

    expect(byId('class-loader-error').dataset.reason).toBe('newer-version');
    expect(byId<HTMLButtonElement>('class-loader-load').disabled).toBe(true);
  });

  it('lists each material that breaks the rules with its problem and path', async () => {
    void new ClassProblemLoader().prompt();
    const json = JSON.parse(WITH_MATERIAL);
    json.materials[0].sha256 = '0'.repeat(64);

    choose(JSON.stringify(json));
    await vi.waitFor(() => expect(byId('class-loader-error').hidden).toBe(false));

    const items = [...byId('class-loader-error').querySelectorAll('li')].map((li) => ({ ...li.dataset }));
    expect([byId('class-loader-error').dataset.reason, items]).toEqual([
      'invalid-materials',
      [{ code: 'sha256-mismatch', problem: 'p1', path: 'input.txt' }],
    ]);
  });

  it('hands over a package with materials and clears the previous reason', async () => {
    const loaded = new ClassProblemLoader().prompt();
    choose('{');
    await vi.waitFor(() => expect(byId('class-loader-error').dataset.reason).toBe('invalid-structure'));

    choose(WITH_MATERIAL);
    await vi.waitFor(() => expect(byId<HTMLButtonElement>('class-loader-load').disabled).toBe(false));
    expect([byId('class-loader-error').hidden, byId('class-loader-error').dataset.reason]).toEqual([true, undefined]);
    byId('class-loader-load').click();

    const pkg = await loaded;
    expect(pkg && 'materials' in pkg && pkg.materials?.map(({ path }) => path)).toEqual(['input.txt']);
  });
});
