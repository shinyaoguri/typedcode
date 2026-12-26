/**
 * 入力の補助 (補完・括弧の自動閉じ・自動インデント) を、出題者の指定で切る (#1323 / ADR-1017 の決定 1)。
 *
 * - 弱めるだけで、今より強い補助は入れない。指定が無ければ `FULL_TYPING_ASSIST` で、Monaco の既定と同じに動く。Monaco の
 *   更新で補助が変わらないよう、既定の値もここに書く (`typingAssist.test.ts` が Monaco の既定と突き合わせる)
 * - 起動ごとに 1 回だけ当てる (`main.ts` の `applyInputConditions`)。戻す入口は作らない
 */

import type { typingProofV2 } from '@typedcode/shared';
import type * as monaco from 'monaco-editor';

/** 3 項目の on / off。`false` の項目を切る */
export type TypingAssist = Readonly<typingProofV2.ExamPackageAssistV2>;

/** 項目の並び (画面に出す順) */
export const TYPING_ASSIST_ITEMS = ['completion', 'brackets', 'indent'] as const satisfies (keyof TypingAssist)[];

export const FULL_TYPING_ASSIST: TypingAssist = { completion: true, brackets: true, indent: true };

/** 切ってある項目。何も切っていなければ空 */
export function assistItemsTurnedOff(assist: TypingAssist | null): (keyof TypingAssist)[] {
  return assist ? TYPING_ASSIST_ITEMS.filter((item) => !assist[item]) : [];
}

/** `assist` のとおりに動かすための Monaco のオプション */
export function typingAssistOptions(assist: TypingAssist) {
  return {
    // 補完と引数のヒント。Ctrl+Space などで呼び出したときの候補は、オプションでは切れない (`blockCompletionProviders`)
    quickSuggestions: { other: assist.completion ? 'on' : 'off', comments: 'off', strings: 'off' },
    suggestOnTriggerCharacters: assist.completion,
    wordBasedSuggestions: assist.completion ? 'matchingDocuments' : 'off',
    snippetSuggestions: assist.completion ? 'inline' : 'none',
    inlineSuggest: { enabled: assist.completion },
    parameterHints: { enabled: assist.completion },
    tabCompletion: 'off',
    // Monaco の既定 (`on`) は、打ち終えた単語と同じ候補が出ているだけでも Enter を受け取り、改行が消える。`smart` は、本文が
    // 変わる候補だけを Enter で確定する (#1468)
    acceptSuggestionOnEnter: 'smart',
    // 括弧・引用符・コメントの自動閉じと、選択範囲の囲み
    autoClosingBrackets: assist.brackets ? 'languageDefined' : 'never',
    autoClosingQuotes: assist.brackets ? 'languageDefined' : 'never',
    autoClosingComments: assist.brackets ? 'languageDefined' : 'never',
    autoSurround: assist.brackets ? 'languageDefined' : 'never',
    // 改行したときの字下げ (`none` は、`}` を打ったときの字下げの直しも切る)
    autoIndent: assist.indent ? 'full' : 'none',
    formatOnType: false,
    formatOnPaste: false,
  } as const satisfies monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions;
}

/**
 * 候補と引数のヒントを、呼び出し方によらず出さない (Ctrl+Space・コマンドパレットを含む)。
 *
 * Monaco のオプションは自動の表示しか切れず、TypeScript などの言語の候補と引数のヒントは、呼び出せば出る。何も返さない
 * 提供元を `exclusive` で登録すると、Monaco はほかの提供元 (言語・単語・インライン補完) に問い合わせない。
 */
export function blockCompletionProviders(languages: typeof monaco.languages): void {
  const everyLanguage: monaco.languages.LanguageFilter = { language: '*', exclusive: true };
  languages.registerCompletionItemProvider(everyLanguage, {
    provideCompletionItems: () => ({ suggestions: [] }),
  });
  languages.registerSignatureHelpProvider(everyLanguage, {
    provideSignatureHelp: () => null,
  });
  languages.registerInlineCompletionsProvider(everyLanguage, {
    provideInlineCompletions: () => ({ items: [] }),
    disposeInlineCompletions: () => {},
  });
}
