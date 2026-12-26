/**
 * 入力の補助の切り替え (#1323)。
 *
 * 指定が無いときの値は、Enter での候補の確定 (#1468) を除いて Monaco の既定と同じにしてある。Monaco の更新で既定や値の並びが変わったら、このテストが落ちる。
 * 値を合わせる前に、試験と授業の補助がどう変わるかを決めること。
 */
import { describe, expect, it } from 'vitest';
import { EditorOptions } from 'monaco-editor/editor/common/config/editorOptions';
import 'monaco-editor/editor/common/config/editorConfigurationSchema';
import { Extensions } from 'monaco-editor/platform/configuration/common/configurationRegistry';
import { Registry } from 'monaco-editor/platform/registry/common/platform';
import { buildEditorAssistDeclaration } from '../../tracking/editorAssist.js';
import { assistItemsTurnedOff, FULL_TYPING_ASSIST, typingAssistOptions, type TypingAssist } from '../typingAssist.js';

type OptionName = keyof ReturnType<typeof typingAssistOptions>;

/** Monaco が `assist` のオプションを検証した後の値 (`editor.getOptions().get(...)` が返すもの) */
function resolved(assist: TypingAssist): Partial<Record<OptionName, unknown>> {
  const options = typingAssistOptions(assist);
  const names = Object.keys(options) as OptionName[];
  return Object.fromEntries(
    names.filter((name) => name in EditorOptions).map((name) => [name, EditorOptions[name]!.validate(options[name])])
  );
}

function declared(assist: TypingAssist) {
  const { schema, ...values } = buildEditorAssistDeclaration({
    ...resolved(assist),
    wordBasedSuggestions: typingAssistOptions(assist).wordBasedSuggestions,
    suggestOnInvoke: assist.completion,
  });
  return values;
}

const off = (...items: (keyof TypingAssist)[]): TypingAssist => ({
  ...FULL_TYPING_ASSIST,
  ...Object.fromEntries(items.map((item) => [item, false])),
});

describe('typing aids when nothing is turned off', () => {
  it('keeps the values that Monaco uses by default, except that Enter takes only suggestions that change the text', () => {
    const defaults = Object.fromEntries(
      Object.keys(resolved(FULL_TYPING_ASSIST)).map((name) => [name, EditorOptions[name]!.defaultValue])
    );
    // Monaco の既定は「インライン補完を出している間だけ切る」。editor はインライン補完の提供元を持たないので、`on` と同じ
    expect(defaults.quickSuggestions).toEqual({ other: 'offWhenInlineCompletions', comments: 'off', strings: 'off' });
    expect(defaults.acceptSuggestionOnEnter).toBe('on');
    expect(resolved(FULL_TYPING_ASSIST)).toEqual({
      ...defaults,
      quickSuggestions: { other: 'on', comments: 'off', strings: 'off' },
      acceptSuggestionOnEnter: 'smart',
    });
    const schema = Registry.as(Extensions.Configuration).getConfigurationProperties();
    // こちらも、インライン補完が無ければ `matchingDocuments` と同じ
    expect(schema['editor.wordBasedSuggestions']?.default).toBe('offWithInlineSuggestions');
  });

  it('is declared as it is', () => {
    expect(assistItemsTurnedOff(FULL_TYPING_ASSIST)).toEqual([]);
    expect(declared(FULL_TYPING_ASSIST)).toEqual({
      quickSuggestions: true,
      suggestOnTriggerCharacters: true,
      wordBasedSuggestions: 'matchingDocuments',
      snippetSuggestions: 'inline',
      inlineSuggest: true,
      tabCompletion: 'off',
      acceptSuggestionOnEnter: 'smart',
      parameterHints: true,
      autoClosingBrackets: 'languageDefined',
      autoClosingQuotes: 'languageDefined',
      autoSurround: 'languageDefined',
      formatOnType: false,
      formatOnPaste: false,
      suggestOnInvoke: true,
      autoClosingComments: 'languageDefined',
      autoIndent: 'full',
    });
  });
});

describe('typing aids that the author turned off', () => {
  it.each([
    [
      'completion',
      {
        quickSuggestions: false,
        suggestOnTriggerCharacters: false,
        wordBasedSuggestions: 'off',
        snippetSuggestions: 'none',
        inlineSuggest: false,
        parameterHints: false,
        suggestOnInvoke: false,
      },
    ],
    [
      'brackets',
      {
        autoClosingBrackets: 'never',
        autoClosingQuotes: 'never',
        autoClosingComments: 'never',
        autoSurround: 'never',
      },
    ],
    ['indent', { autoIndent: 'none' }],
  ] as const)('changes only what %s covers, and declares it', (item, changed) => {
    expect(declared(off(item))).toEqual({ ...declared(FULL_TYPING_ASSIST), ...changed });
  });

  it('lists the items in a fixed order', () => {
    expect(assistItemsTurnedOff(off('indent', 'completion'))).toEqual(['completion', 'indent']);
    expect(assistItemsTurnedOff(null)).toEqual([]);
  });
});
