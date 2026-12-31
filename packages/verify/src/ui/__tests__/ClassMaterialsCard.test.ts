// @vitest-environment happy-dom
/**
 * 授業の教材の照合のカード (`#card-class-materials`。ADR-0715 / #1258) の状態契約・無害化・言葉。
 *
 * コードの決め方は shared の `classAttachments.test.ts`、verify-cli と同じ結果になることは `classMaterialsParity.test.ts` が見る。
 * ここは照合の結果の値を渡して、画面に出るものを見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ClassAttachmentCheck,
  ClassAttachmentOutputsCheck,
  ClassSebEvidence,
  TypingAssistItem,
} from '@typedcode/shared';
import { getI18n, t } from '../../i18n/index.js';
import type { ClassMaterialsView } from '../../services/classMaterials.js';
import { ClassMaterialsCard } from '../ClassMaterialsCard.js';
import { ResultPanel, type ResultData } from '../ResultPanel.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const MATCH: ClassAttachmentCheck = { code: 'match', listing: 'listed', classId: 'week-5', problemId: 'sum' };
const FILES = [{ path: 'result.txt', size: 7 }];

const card = (): HTMLElement => document.getElementById('card-class-materials')!;
const body = (): HTMLElement => document.getElementById('class-materials-body')!;
const loadRow = (): HTMLElement => document.getElementById('class-materials-load-row')!;
const outputs = (): HTMLElement | null => document.getElementById('class-materials-outputs');
const render = (view: ClassMaterialsView): void => new ClassMaterialsCard().render(view);
const renderOutputs = (check: ClassAttachmentOutputsCheck): void =>
  render({ state: 'compared', check: { ...MATCH, outputs: check } });

const SEB_NOT_COMPARED = ['seb-not-specified', 'seb-unsupported-spec', 'seb-other-package'] as const;
const SEB_COMPARED = ['seb-match', 'seb-config-key-mismatch', 'seb-opened-outside', 'seb-not-recorded'] as const;
const sebResult = (code: (typeof SEB_COMPARED)[number]): ClassSebEvidence => ({
  status: 'evaluated',
  code,
  matchedEventIndexes: [1],
  mismatchedEventIndexes: [2, 3],
  absentEventIndexes: [4],
  untrustedEnvironmentEventIndexes: [5],
});
const sebRow = (): HTMLElement | null => document.getElementById('class-materials-seb');
const badge = (): HTMLElement => document.getElementById('class-materials-badge')!;

beforeEach(() => {
  mountVerifyIndexHtml();
  getI18n().setLocale('ja');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ClassMaterialsCard (#1258)', () => {
  it('puts the code and the state of the list on the card as the values of shared', () => {
    render({ state: 'compared', check: { ...MATCH, code: 'unlisted', listing: 'no-list' } });

    expect({ ...card().dataset }).toEqual({ state: 'compared', code: 'unlisted', listing: 'no-list' });
    expect(body().textContent).toContain(t('classMaterials.listings.no-list'));
  });

  it('opens itself with the button to load the original while nothing has been compared', () => {
    render({ state: 'not-compared' });

    expect({ ...card().dataset }).toEqual({ state: 'not-compared' });
    expect(card().classList.contains('expanded')).toBe(true);
    expect(loadRow().style.display).toBe('');
  });

  it('offers no button when the list of the submission was not read', () => {
    render({ state: 'unavailable' });

    expect(card().dataset.state).toBe('unavailable');
    expect(loadRow().style.display).toBe('none');
  });

  it('names every material that differs, by kind', () => {
    const differences = { missing: ['input.txt'], extra: ['a.txt', 'b.txt'], changed: [] };
    render({ state: 'compared', check: { ...MATCH, code: 'mismatch', differences } });

    const shown = [...body().querySelectorAll<HTMLElement>('[data-difference]')].map((el) => ({
      ...el.dataset,
      names: [...el.querySelectorAll('code')].map((name) => name.textContent),
    }));
    expect(shown).toEqual([
      { difference: 'missing', count: '1', names: ['input.txt'] },
      { difference: 'extra', count: '2', names: ['a.txt', 'b.txt'] },
    ]);
  });

  it('says that the outputs come from another version of the source than the submitted one', () => {
    renderOutputs({ status: 'included', files: FILES, source: 'other' });

    expect({ ...outputs()!.dataset }).toEqual({ outputs: 'included', source: 'other' });
    expect(outputs()!.textContent).toContain(t('classMaterials.otherSource'));
  });

  it('does not say so for outputs of the submitted source', () => {
    renderOutputs({ status: 'included', files: FILES, source: 'same' });

    expect({ ...outputs()!.dataset }).toEqual({ outputs: 'included', source: 'same' });
    expect(outputs()!.textContent).not.toContain(t('classMaterials.otherSource'));
  });

  it('says that outputs over the limit were left out, and still names them', () => {
    renderOutputs({ status: 'omitted', files: FILES, source: 'same' });

    expect(outputs()!.dataset.outputs).toBe('omitted');
    expect(outputs()!.textContent).toContain(t('classMaterials.omitted'));
    expect(outputs()!.querySelector('code')?.textContent).toBe('result.txt');
  });

  it('lists only the first names of a long list and tells how many are left', () => {
    renderOutputs({
      status: 'included',
      files: Array.from({ length: 12 }, (_, i) => ({ path: `${i}.txt`, size: 1 })),
      source: 'same',
    });

    expect(outputs()!.querySelectorAll('code')).toHaveLength(10);
    expect(outputs()!.textContent).toContain('他 2 個');
  });

  it('shows the records in which an aid was on although the package turns it off, and warns on the badge (#1315)', () => {
    render({
      state: 'compared',
      check: {
        ...MATCH,
        assist: {
          code: 'assist-differs',
          turnedOff: ['completion', 'indent'],
          differences: [{ eventIndex: 3, items: ['indent'] }],
        },
      },
    });

    const assist = document.getElementById('class-materials-assist')!;
    expect({ ...assist.dataset }).toEqual({
      code: 'assist-differs',
      turnedOff: 'completion indent',
      differences: '1',
    });
    expect(assist.textContent).toContain('#3 (自動インデント)');
    expect([badge().textContent, badge().classList.contains('warning')]).toEqual([
      t('inputConditions.assistCodes.assist-differs'),
      true,
    ]);
  });

  it('keeps the word of the materials on the badge when the typing aids are as specified', () => {
    render({
      state: 'compared',
      check: { ...MATCH, assist: { code: 'assist-as-specified', turnedOff: ['brackets'], differences: [] } },
    });

    expect(badge().textContent).toBe(t('classMaterials.codes.match'));
  });

  it.each(['seb-config-key-mismatch', 'seb-opened-outside', 'seb-not-recorded'] as const)(
    'warns with words of its own when the SEB records are %s (#1639)',
    (code) => {
      render({ state: 'compared', check: { ...MATCH, seb: sebResult(code) } });

      expect({ ...sebRow()!.dataset }).toEqual({ code, matched: '1', mismatched: '2', absent: '1', untrusted: '1' });
      expect(sebRow()!.querySelector('.text-warning')?.textContent).toBe(t(`classMaterials.seb.codes.${code}`));
      expect(sebRow()!.textContent).toContain('#2, #3');
      expect(sebRow()!.textContent).toContain(t('classMaterials.seb.attentionNote'));
      expect([badge().textContent, badge().classList.contains('warning')]).toEqual([
        t(`classMaterials.seb.badges.${code}`),
        true,
      ]);
    }
  );

  it('says that a match of the SEB records is not a proof, and leaves the badge to the materials (#1639)', () => {
    render({ state: 'compared', check: { ...MATCH, seb: sebResult('seb-match') } });

    expect(sebRow()!.dataset.code).toBe('seb-match');
    expect(sebRow()!.querySelector('.text-warning')).toBeNull();
    expect(sebRow()!.textContent).toContain(t('classMaterials.seb.matchNote'));
    expect(badge().textContent).toBe(t('classMaterials.codes.match'));
  });

  it.each(['seb-unsupported-spec', 'seb-other-package'] as const)(
    'does not warn about SEB when there was nothing to compare: %s (#1639)',
    (code) => {
      render({ state: 'compared', check: { ...MATCH, seb: { status: 'not-applicable', code } } });

      expect({ ...sebRow()!.dataset }).toEqual({ code });
      expect(sebRow()!.querySelector('.text-warning')).toBeNull();
      expect(badge().textContent).toBe(t('classMaterials.codes.match'));
    }
  );

  it('does not mention SEB when the class package does not ask for it (#1639)', () => {
    render({
      state: 'compared',
      check: { ...MATCH, seb: { status: 'not-applicable', code: 'seb-not-specified' } },
    });

    expect(sebRow()).toBeNull();
  });

  it('renders the values of the submission as text, never as HTML', () => {
    const html = '<img src=x onerror=alert(1)>"\'&amp;';
    render({
      state: 'compared',
      check: {
        code: 'mismatch',
        listing: 'listed',
        classId: html,
        problemId: html,
        differences: { missing: [], extra: [html], changed: [] },
        outputs: { status: 'included', files: [{ path: html, size: 1 }], source: 'same' },
      },
    });

    expect(body().querySelector('img')).toBeNull();
    expect([...body().querySelectorAll('code')].map((el) => el.textContent)).toEqual([html, html]);
  });

  it.each(['ja', 'en'] as const)('has a word for every value (%s)', (locale) => {
    getI18n().setLocale(locale);
    const codes = ['match', 'mismatch', 'unlisted', 'problem-mismatch', 'not-applicable', 'unidentified'] as const;
    const listings = ['not-listed', 'no-list', 'invalid-list'] as const;
    const views: ClassMaterialsView[] = [
      { state: 'not-compared' },
      { state: 'unavailable' },
      ...codes.flatMap((code) =>
        listings.map((listing) => ({ state: 'compared' as const, check: { ...MATCH, code, listing } }))
      ),
      ...(
        [
          'assist-as-specified',
          'assist-differs',
          'assist-declaration-missing',
          'assist-allowed',
          'assist-not-specified',
        ] as const
      ).map((code) => ({
        state: 'compared' as const,
        check: {
          ...MATCH,
          assist: {
            code,
            turnedOff: ['completion', 'brackets', 'indent'] as TypingAssistItem[],
            differences: [{ eventIndex: 1, items: ['completion' as const] }],
          },
        },
      })),
      ...[
        ...SEB_COMPARED.map(sebResult),
        ...SEB_NOT_COMPARED.map((code): ClassSebEvidence => ({ status: 'not-applicable', code })),
      ].map((seb) => ({ state: 'compared' as const, check: { ...MATCH, seb } })),
      ...(['none', 'included', 'omitted'] as const).map((status) => ({
        state: 'compared' as const,
        check: {
          ...MATCH,
          differences: { missing: ['a'], extra: ['b'], changed: ['c'] },
          outputs: { status, files: Array.from({ length: 11 }, () => FILES[0]!), source: 'other' as const },
        },
      })),
    ];
    const texts = views.map((view) => {
      render(view);
      return card().textContent;
    });

    // 翻訳の抜けはキーのまま (`classMaterials.…`)、置き換えの抜けは `${…}` で出る
    expect(texts.filter((text) => /classMaterials\.|\$\{/.test(text))).toEqual([]);
  });
});

describe('the class materials card in the result panel (#1258)', () => {
  const resultData = (classMaterials?: ClassMaterialsView): ResultData => ({
    filename: 'main.c_proof.json',
    content: 'int x;',
    language: 'c',
    evaluated: true,
    result: { chainValid: true, pureTyping: true },
    eventCount: 10,
    typingTime: '1s',
    typingSpeed: '1',
    trustResult: { level: 'verified', issues: [] },
    headline: { finding: 'intact' },
    ...(classMaterials ? { classMaterials } : {}),
  });

  it.each<[string, (panel: ResultPanel) => void]>([
    ['a proof that is not from a class is shown', (panel) => panel.render(resultData())],
    ['a verification is in progress', (panel) => panel.showLoading()],
  ])('does not keep the previous comparison while %s', (_label, next) => {
    const panel = new ResultPanel();
    panel.render(resultData({ state: 'compared', check: MATCH }));
    expect(card().dataset.code).toBe('match');

    next(panel);
    panel.stopProgressTimer();

    expect({ ...card().dataset }).toEqual({});
    expect(body().childElementCount).toBe(0);
  });

  it('asks for the original when the button of the card is pressed', () => {
    const panel = new ResultPanel();
    panel.onClassPackageRequested = vi.fn();

    document.getElementById('class-materials-load-btn')!.click();

    expect(panel.onClassPackageRequested).toHaveBeenCalledOnce();
  });
});
