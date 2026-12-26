/**
 * editor と /author が共有する、暗いテーマの Monaco の配色 (#971 / #1301 / #1432)
 *
 * 地・部品・入力欄の色は、画面の枠とそろうように VS Code の Dark Modern の値にする (docs/workbench-look.md)。
 * 行番号とコメントは、WCAG 1.4.3 の 4.5:1 に届くように明るくする。行番号は、Dark Modern の値 (#6E7681) も `vs-dark` の値
 * (#858585。4.47:1) も届かない (#1489)。コメントは `vs-dark` の値 (#608b4e) が 4.20:1 しかないので、同じ色相で明るくする。
 * 選んでいる行の番号は `vs-dark` の値 (#C6C6C6) で足りる。
 * ほかは `vs-dark` のまま引き継ぐ。明るいテーマは組み込みの `vs` の地 (#FFFFFE) だけを白にする。
 */

import type * as monaco from 'monaco-editor';

export const DARK_MONACO_THEME = 'typedcode-dark';

/** エディタを作る前に 1 回呼ぶ (登録していない名前を渡すと、Monaco は明るいテーマで描く) */
export function defineMonacoThemes(api: Pick<typeof monaco.editor, 'defineTheme'>): void {
  api.defineTheme(DARK_MONACO_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [{ token: 'comment', foreground: '6a9955' }],
    colors: {
      'editor.background': '#1F1F1F',
      'editor.foreground': '#CCCCCC',
      'editorLineNumber.foreground': '#8B8B8B',
      'editorWidget.background': '#202020',
      'input.background': '#313131',
      'input.border': '#3C3C3C',
      focusBorder: '#0078D4',
    },
  });
  api.defineTheme('vs', { base: 'vs', inherit: true, rules: [], colors: { 'editor.background': '#FFFFFF' } });
}
