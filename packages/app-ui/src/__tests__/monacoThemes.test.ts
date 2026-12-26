/** editor と /author が共有する Monaco の暗い配色 (#971 / #1301 / #1432) のテスト。実際の画面での色は e2e の a11y-axe.spec.ts が見る。 */

import type * as monaco from 'monaco-editor';
import { describe, expect, it } from 'vitest';
import { DARK_MONACO_THEME, defineMonacoThemes } from '../monacoThemes.js';

describe('defineMonacoThemes', () => {
  it('registers the dark theme under the name the apps use, with the ground of the workbench and a readable comment color', () => {
    const defined = new Map<string, monaco.editor.IStandaloneThemeData>();
    defineMonacoThemes({ defineTheme: (name, data) => void defined.set(name, data) });

    const theme = defined.get(DARK_MONACO_THEME)!;
    expect(theme).toMatchObject({ base: 'vs-dark', inherit: true });
    expect(theme.colors['editor.background']).toBe('#1F1F1F');
    expect(theme.rules.map((rule) => rule.token)).toEqual(['comment']);
  });
});
