/**
 * 入力の補助の宣言のまとめと、出題者の指定との照合 (`typingAssist.ts`。#1315、ADR-1315)。
 *
 * コードは ADR-1017 の決定 5 の補助の表。宣言は editor が書いたもの (`environmentProbe` の `editorAssist`) の形で渡す。
 */

import { describe, expect, it } from 'vitest';
import { checkTypingAssist, summarizeTypingAssist } from '../index.js';

/** editor が既定の状態で書く宣言 (`editor-assist/2`) */
const FULL = {
  schema: 'editor-assist/2',
  quickSuggestions: true,
  suggestOnTriggerCharacters: true,
  wordBasedSuggestions: 'matchingDocuments',
  snippetSuggestions: 'inline',
  inlineSuggest: true,
  tabCompletion: 'off',
  acceptSuggestionOnEnter: 'on',
  parameterHints: true,
  autoClosingBrackets: 'languageDefined',
  autoClosingQuotes: 'languageDefined',
  autoSurround: 'languageDefined',
  formatOnType: false,
  formatOnPaste: false,
  suggestOnInvoke: true,
  autoClosingComments: 'languageDefined',
  autoIndent: 'full',
};
const COMPLETION_OFF = {
  quickSuggestions: false,
  suggestOnTriggerCharacters: false,
  wordBasedSuggestions: 'off',
  snippetSuggestions: 'none',
  inlineSuggest: false,
  parameterHints: false,
  suggestOnInvoke: false,
};
const BRACKETS_OFF = {
  autoClosingBrackets: 'never',
  autoClosingQuotes: 'never',
  autoClosingComments: 'never',
  autoSurround: 'never',
};
const NO_COMPLETION = { ...FULL, ...COMPLETION_OFF };
const NO_BRACKETS = { ...FULL, ...BRACKETS_OFF };
const NO_INDENT = { ...FULL, autoIndent: 'none' };

const probe = (editorAssist: unknown) => ({ type: 'environmentProbe', data: { webdriver: false, editorAssist } });
const edit = { type: 'contentChange', data: 'a' };
const ALL_ON = { completion: true, brackets: true, indent: true };

describe('summarizeTypingAssist (#1315)', () => {
  it.each([
    ['everything on', FULL, { completion: 'on', brackets: 'on', indent: 'on' }],
    ['completion off', NO_COMPLETION, { completion: 'off', brackets: 'on', indent: 'on' }],
    ['brackets off', NO_BRACKETS, { completion: 'on', brackets: 'off', indent: 'on' }],
    ['indentation off', NO_INDENT, { completion: 'on', brackets: 'on', indent: 'off' }],
  ])('reads one declaration with %s', (_label, declaration, items) => {
    expect(summarizeTypingAssist([edit, probe(declaration)])).toEqual({ probes: 1, unreadable: 0, ...items });
  });

  it.each([
    'quickSuggestions',
    'suggestOnTriggerCharacters',
    'wordBasedSuggestions',
    'snippetSuggestions',
    'inlineSuggest',
    'parameterHints',
    'suggestOnInvoke',
  ] as const)('counts completion as on when only %s still worked', (key) => {
    expect(summarizeTypingAssist([probe({ ...NO_COMPLETION, [key]: FULL[key] })])?.completion).toBe('on');
  });

  it.each(['autoClosingBrackets', 'autoClosingQuotes', 'autoClosingComments', 'autoSurround'] as const)(
    'counts the brackets as on when only %s still worked',
    (key) => {
      expect(summarizeTypingAssist([probe({ ...NO_BRACKETS, [key]: FULL[key] })])?.brackets).toBe('on');
    }
  );

  it('does not claim that an aid was off when a value of it is missing (editor-assist/1)', () => {
    const {
      suggestOnInvoke: _invoke,
      autoClosingComments: _comments,
      autoIndent: _indent,
      ...declaration
    } = { ...FULL, ...COMPLETION_OFF, ...BRACKETS_OFF };
    expect(summarizeTypingAssist([probe({ ...declaration, schema: 'editor-assist/1' })])).toMatchObject({
      completion: 'unknown',
      brackets: 'unknown',
      indent: 'unknown',
    });
  });

  it('says mixed when the aid was on in one declaration and off in another', () => {
    expect(summarizeTypingAssist([probe(FULL), edit, probe(NO_INDENT)])).toEqual({
      probes: 2,
      unreadable: 0,
      completion: 'on',
      brackets: 'on',
      indent: 'mixed',
    });
  });

  it('counts a declaration that could not be read, and does not call the aid off because of the others', () => {
    expect(summarizeTypingAssist([probe(NO_INDENT), probe(null)])).toMatchObject({
      probes: 2,
      unreadable: 1,
      completion: 'on',
      indent: 'unknown',
    });
  });

  it('returns null when nothing was recorded about the environment', () => {
    expect(summarizeTypingAssist([edit])).toBeNull();
  });
});

describe('checkTypingAssist (#1315)', () => {
  const setting = { ...ALL_ON, completion: false, brackets: false };
  const asSpecified = { ...NO_COMPLETION, ...BRACKETS_OFF };

  it('confirms the items that the setting turns off in every declaration', () => {
    expect(checkTypingAssist(setting, [probe(asSpecified), edit, probe(asSpecified)])).toEqual({
      code: 'assist-as-specified',
      turnedOff: ['completion', 'brackets'],
      differences: [],
    });
  });

  it('points at the declaration and the item that was still on', () => {
    expect(checkTypingAssist(setting, [probe(asSpecified), edit, probe(NO_COMPLETION)])).toEqual({
      code: 'assist-differs',
      turnedOff: ['completion', 'brackets'],
      differences: [{ eventIndex: 2, items: ['brackets'] }],
    });
  });

  it('puts a difference before a declaration that is missing', () => {
    expect(checkTypingAssist(setting, [probe(null), probe(FULL)])).toMatchObject({
      code: 'assist-differs',
      differences: [{ eventIndex: 1, items: ['completion', 'brackets'] }],
    });
  });

  it.each([
    ['there is no declaration', [edit]],
    ['one of the declarations cannot be read', [probe(asSpecified), probe(null)]],
    ['a value of the item is missing', [probe({ ...asSpecified, suggestOnInvoke: null })]],
    ['the events are not objects', [null, 'environmentProbe', 3]],
  ])('cannot confirm the setting when %s', (_label, events) => {
    expect(checkTypingAssist(setting, events)).toMatchObject({ code: 'assist-declaration-missing', differences: [] });
  });

  it('does not compare the items that the setting leaves on', () => {
    expect(checkTypingAssist({ ...ALL_ON, indent: false }, [probe({ ...NO_COMPLETION, autoIndent: 'none' })])).toEqual({
      code: 'assist-as-specified',
      turnedOff: ['indent'],
      differences: [],
    });
  });

  it('distinguishes a setting that allows everything from no setting', () => {
    expect([
      checkTypingAssist(ALL_ON, [probe(NO_INDENT)]).code,
      checkTypingAssist(null, [probe(NO_INDENT)]).code,
    ]).toEqual(['assist-allowed', 'assist-not-specified']);
  });
});
