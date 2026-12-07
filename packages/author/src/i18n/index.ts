/**
 * /author の i18n。shared の i18n 基盤に、author が使う翻訳だけを載せる (#807)。
 *
 * 表示言語は editor / verify と同じ localStorage のキーで決まる (検出順序は shared の `createI18nInstance`)。
 * editor と同じ origin に載る間は、editor で選んだ言語がここにも効く。
 */
import { createI18nInstance, createDOMUpdater } from '@typedcode/shared';
import type { TranslationKeys } from './types.js';
import { ja } from './translations/ja.js';
import { en } from './translations/en.js';

const i18n = createI18nInstance<TranslationKeys>({ ja, en });

const domUpdater = createDOMUpdater(() => i18n);

/** I18nService のインスタンス */
export function getI18n() {
  return i18n;
}

/** 翻訳 */
export function t(key: string, params?: Record<string, string | number>): string {
  return i18n.t(key, params);
}

// DOM の `data-i18n` を更新するユーティリティ
export const { updateDOMTranslations, initDOMi18n } = domUpdater;

export type { SupportedLocale } from '@typedcode/shared';
export type { TranslationKeys } from './types.js';
