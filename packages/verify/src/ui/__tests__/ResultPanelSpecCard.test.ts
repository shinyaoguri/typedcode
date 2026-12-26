// @vitest-environment happy-dom
/**
 * 仕様と言語の切り替えの履歴のカード (`#card-spec`。#934 / #916 D2) の状態契約。
 *
 * E2E は翻訳テキストではなく `#card-spec[data-spec]` と `.language-history-item[data-sequence][data-language]` を読む。
 * legacy の proof ではカードを出さず、前のファイルの履歴を残さない。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ResultPanel, type ResultData } from '../ResultPanel.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

function resultData(overrides: Partial<ResultData> = {}): ResultData {
  return {
    filename: 'main.js_proof.json',
    content: 'let x = 1;',
    language: 'javascript',
    evaluated: true,
    result: { chainValid: true, pureTyping: true },
    eventCount: 10,
    typingTime: '1s',
    typingSpeed: '1',
    trustResult: { level: 'verified', issues: [] },
    headline: { finding: 'intact' },
    ...overrides,
  };
}

const card = (): HTMLElement => document.getElementById('card-spec')!;
const items = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('#spec-language-history .language-history-item'),
];

let panel: ResultPanel;

beforeEach(() => {
  mountVerifyIndexHtml();
  panel = new ResultPanel();
});

afterEach(() => {
  panel.stopProgressTimer();
});

describe('ResultPanel spec card', () => {
  it('shows the spec id and every language switch in the order recorded in the chain', () => {
    panel.render(
      resultData({
        spec: {
          id: 'typing-proof@2',
          languageHistory: [
            { sequence: 1, language: 'javascript' },
            { sequence: 25, language: 'typescript' },
            { sequence: 27, language: 'javascript' },
          ],
        },
      })
    );

    expect(card().dataset.spec).toBe('typing-proof@2');
    expect(card().style.display).not.toBe('none');
    expect(items().map((el) => [el.dataset.sequence, el.dataset.language])).toEqual([
      ['1', 'javascript'],
      ['25', 'typescript'],
      ['27', 'javascript'],
    ]);
    // 表の文言のプレースホルダが展開され、イベント番号と言語が読める
    expect(items()[1]!.textContent).toContain('25');
    expect(items()[1]!.textContent).toContain('typescript');
    expect(items()[1]!.textContent).not.toContain('${');
  });

  it('hides the card and leaves no data-spec for a legacy proof, even right after a new-spec proof was shown', () => {
    panel.render(
      resultData({ spec: { id: 'typing-proof@2', languageHistory: [{ sequence: 1, language: 'python' }] } })
    );
    panel.render(resultData());

    expect(card().style.display).toBe('none');
    expect(card().dataset.spec).toBeUndefined();
    expect(items()).toHaveLength(0);
  });

  it('marks the history unavailable (no items) when the chain records break the rules', () => {
    panel.render(resultData({ spec: { id: 'typing-proof@2', languageHistory: null } }));

    expect(card().dataset.spec).toBe('typing-proof@2');
    expect(document.getElementById('spec-language-history')!.dataset.state).toBe('unavailable');
    expect(items()).toHaveLength(0);
  });

  it('renders a language as text, never as HTML', () => {
    panel.render(
      resultData({
        spec: { id: 'typing-proof@2', languageHistory: [{ sequence: 1, language: '<img src=x onerror=1>' }] },
      })
    );

    expect(document.querySelector('#spec-language-history img')).toBeNull();
    expect(items()[0]!.textContent).toContain('<img src=x onerror=1>');
  });

  it('shows p5js as p5.js and keeps the id in data-language (#1295)', () => {
    panel.render(resultData({ spec: { id: 'typing-proof@2', languageHistory: [{ sequence: 1, language: 'p5js' }] } }));
    expect(items()[0]?.dataset.language).toBe('p5js');
    expect(items()[0]?.textContent).toMatch(/: p5\.js$/);
  });
});
