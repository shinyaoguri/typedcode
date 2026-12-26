/**
 * ThemeManager - Handles dark/light theme switching
 * verify アプリケーション用のテーママネージャー
 */

import { BaseThemeManager } from '@typedcode/shared';

export class ThemeManager extends BaseThemeManager {
  constructor() {
    super({
      storageKey: 'typedcode-verify-theme',
      lightThemeColor: '#f8f8f8',
      darkThemeColor: '#181818',
    });
  }
}
