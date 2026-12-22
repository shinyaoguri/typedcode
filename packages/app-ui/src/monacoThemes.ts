/**
 * editor と /author が共有する、暗いテーマの Monaco の配色 (#971 / #1301)
 *
 * 組み込みの `vs-dark` のコメントの色 (#608b4e) は地 (#1e1e1e) の上で 4.20:1 しかなく、WCAG 1.4.3 の 4.5:1 に届かない。
 * コメントの文字色だけを同じ色相で明るくし、ほかは `vs-dark` のまま引き継ぐ。明るいテーマは組み込みの `vs` を使う。
 */

import type * as monaco from 'monaco-editor';

export const DARK_MONACO_THEME = 'typedcode-dark';

/** エディタを作る前に 1 回呼ぶ (登録していない名前を渡すと、Monaco は明るいテーマで描く) */
export function defineMonacoThemes(api: Pick<typeof monaco.editor, 'defineTheme'>): void {
  api.defineTheme(DARK_MONACO_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [{ token: 'comment', foreground: '6a9955' }],
    colors: {},
  });
}
