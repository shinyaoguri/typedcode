// @vitest-environment happy-dom
/**
 * 試験の許可言語をタブに当てはめる判定 (#727)。判定の規則そのもの (完全一致・starter の言語・空 = 制限なし)
 * は shared の `examLanguage.test.ts` が持つ。ここは「どのタブにどのパッケージの許可言語が掛かるか」と
 * 言語セレクタの選択肢の絞り込みを固定する。新しく選べない言語 (html / css。#953) の選択肢と変更の
 * 判定もここで固定する。
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { ExamPackageManifest } from '@typedcode/shared';
import {
  applyLanguageOptions,
  canChangeTabLanguage,
  createTabLanguagePolicy,
  syncLanguageSelector,
  type LanguagePolicyTab,
} from '../examLanguageGuard.js';
import type { StoredExamPackage } from '../../services/ExamPackageStore.js';

function stored(languages: string[], starterLanguage?: string): StoredExamPackage {
  return {
    manifest: { allowed: { languages } } as unknown as ExamPackageManifest,
    plaintext: '',
    ...(starterLanguage ? { starterLanguage } : {}),
  };
}

function examTab(problemId: string): LanguagePolicyTab {
  return { typingProof: { examContext: { problemId } } };
}

const plainTab: LanguagePolicyTab = { typingProof: { examContext: null } };
const CASUAL = { examMode: false, capabilities: { sketch: true } };

describe('createTabLanguagePolicy', () => {
  it('does not restrict languages outside exam mode', () => {
    const policy = createTabLanguagePolicy({ examMode: false, sketch: true, lookup: () => stored(['c']) });
    expect(policy.isAllowed(plainTab, 'html')).toBe(true);
  });

  it('rejects a language the exam package does not allow', () => {
    const policy = createTabLanguagePolicy({ examMode: true, sketch: false, lookup: () => stored(['c']) });
    expect(policy.isAllowed(examTab('p1'), 'html')).toBe(false);
  });

  it('allows every language the exam package lists', () => {
    const policy = createTabLanguagePolicy({ examMode: true, sketch: false, lookup: () => stored(['c', 'python']) });
    expect([policy.isAllowed(examTab('p1'), 'c'), policy.isAllowed(examTab('p1'), 'python')]).toEqual([true, true]);
  });

  it('looks up the package of the tab problem', () => {
    const packages: Record<string, StoredExamPackage> = { p1: stored(['c']), p2: stored(['python']) };
    const policy = createTabLanguagePolicy({ examMode: true, sketch: false, lookup: (id) => packages[id] ?? null });
    expect([policy.allowedFor(examTab('p1')), policy.allowedFor(examTab('p2'))]).toEqual([['c'], ['python']]);
  });

  it('allows the stored starter language of the problem', () => {
    const policy = createTabLanguagePolicy({ examMode: true, sketch: false, lookup: () => stored(['c'], 'python') });
    expect(policy.isAllowed(examTab('p1'), 'python')).toBe(true);
  });

  it('allows nothing for an exam tab whose package cannot be found', () => {
    const policy = createTabLanguagePolicy({ examMode: true, sketch: false, lookup: () => null });
    expect(policy.allowedFor(examTab('p1'))).toEqual([]);
  });

  it('allows nothing for an exam-mode tab without an exam context', () => {
    const policy = createTabLanguagePolicy({ examMode: true, sketch: false, lookup: () => stored(['c']) });
    expect(policy.isAllowed(plainTab, 'c')).toBe(false);
  });

  it('does not restrict a package that lists no languages', () => {
    const policy = createTabLanguagePolicy({ examMode: true, sketch: false, lookup: () => stored([]) });
    expect(policy.allowedFor(examTab('p1'))).toBeNull();
  });
});

describe('canChangeTabLanguage', () => {
  const unrestricted = createTabLanguagePolicy({ examMode: false, sketch: true, lookup: () => null });
  const cTab = { ...plainTab, language: 'c' };

  it('refuses to change another language to one that is no longer selectable (#953)', () => {
    expect([canChangeTabLanguage(unrestricted, cTab, 'html'), canChangeTabLanguage(unrestricted, cTab, 'css')]).toEqual(
      [false, false]
    );
  });

  it('keeps a restored tab on its non-selectable language (#953)', () => {
    expect(canChangeTabLanguage(unrestricted, { ...plainTab, language: 'html' }, 'html')).toBe(true);
  });

  it('changes freely between selectable languages outside an exam', () => {
    expect(canChangeTabLanguage(unrestricted, cTab, 'python')).toBe(true);
  });

  it('still applies the exam allowed languages to selectable languages', () => {
    const policy = createTabLanguagePolicy({ examMode: true, sketch: false, lookup: () => stored(['c']) });
    expect(canChangeTabLanguage(policy, { ...examTab('p1'), language: 'c' }, 'python')).toBe(false);
  });
});

describe('p5.js (#1295)', () => {
  it('is refused where the entry has no sketch capability, even if the exam package lists it', () => {
    const policy = createTabLanguagePolicy({ examMode: true, sketch: false, lookup: () => stored(['c', 'p5js']) });
    expect([policy.isAllowed(examTab('p1'), 'c'), policy.isAllowed(examTab('p1'), 'p5js')]).toEqual([true, false]);
  });

  it('can be chosen for a tab where the entry has the sketch capability', () => {
    const policy = createTabLanguagePolicy({ examMode: false, sketch: true, lookup: () => null });
    expect(canChangeTabLanguage(policy, { ...plainTab, language: 'c' }, 'p5js')).toBe(true);
  });

  it('is offered in the language selector only where the entry has the sketch capability', () => {
    const offered = (sketch: boolean): boolean => {
      document.body.innerHTML =
        '<select id="language-selector"><option value="c">C</option><option value="p5js">p5.js</option></select>';
      syncLanguageSelector({ examMode: false, capabilities: { sketch } }, { ...plainTab, language: 'c' });
      const option = document.querySelector<HTMLOptionElement>('option[value="p5js"]');
      return !option?.hidden && !option?.disabled;
    };
    expect([offered(true), offered(false)]).toEqual([true, false]);
  });
});

describe('language selector options', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  function selector(): HTMLSelectElement {
    document.body.innerHTML =
      '<select id="language-selector"><option value="c">C</option><option value="python">Python</option>' +
      '<option value="html">HTML</option><option value="css">CSS</option></select>';
    return document.getElementById('language-selector') as HTMLSelectElement;
  }

  function blocked(sel: HTMLSelectElement): string[] {
    return Array.from(sel.options)
      .filter((o) => o.disabled && o.hidden)
      .map((o) => o.value);
  }

  it('disables and hides the options outside the allowed set', () => {
    const sel = selector();
    applyLanguageOptions(sel, (language) => ['c', 'html'].includes(language), 'html');
    expect(blocked(sel)).toEqual(['python', 'css']);
  });

  it('re-enables every selectable option when the tab is unrestricted', () => {
    const sel = selector();
    applyLanguageOptions(sel, (language) => language === 'c', 'c');
    applyLanguageOptions(sel, () => true, 'c');
    expect(blocked(sel)).toEqual(['html', 'css']);
  });

  it('hides and disables the non-selectable languages while a C tab is active (#953)', () => {
    const sel = selector();
    syncLanguageSelector(CASUAL, { ...plainTab, language: 'c' });
    expect([sel.value, blocked(sel)]).toEqual(['c', ['html', 'css']]);
  });

  it('shows a restored HTML tab as HTML with its option visible (#953)', () => {
    const sel = selector();
    syncLanguageSelector(CASUAL, { ...plainTab, language: 'html' });
    const html = Array.from(sel.options).find((o) => o.value === 'html');
    expect([sel.value, html?.hidden, html?.disabled, blocked(sel)]).toEqual(['html', false, false, ['css']]);
  });
});
