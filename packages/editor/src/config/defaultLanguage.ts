/**
 * URL のクエリ `language` で決める、新しいファイルの言語 (#1620)。教員が配るリンクで言語をそろえるためのもの。
 * VS Code の `files.defaultLanguage` にあたる。
 *
 * すでにあるタブの言語は変えず、ブラウザにも保存しない。試験と配布物の作業スペースでは読まない (言語は問題のファイルが決める)。
 */

import type { EditorLocation, ModeCapabilities } from '../core/mode.js';
import { type LanguageId, SKETCH_LANGUAGE, SUPPORTED_LANGUAGES } from './SupportedLanguages.js';

/** 画面の表示言語 (locale) ではなく、証明や配布物の `language` と同じプログラミング言語を指す */
export const DEFAULT_LANGUAGE_QUERY = 'language';

const FALLBACK_LANGUAGE: LanguageId = 'c';

export interface DefaultLanguage {
  language: LanguageId;
  /** URL の指定が使えず、既定の言語にした */
  rejected: boolean;
}

/** `c++` をそのまま書いた URL が `c` にならないよう、`+` を空白ではなく文字どおりに読む */
function requestedLanguage(search: string): string | null {
  return new URLSearchParams(search.replaceAll('+', '%2B')).get(DEFAULT_LANGUAGE_QUERY);
}

/** 言語の ID・表示名・拡張子のどれかに当たる言語。大文字と小文字は区別しない。`js` は先に並ぶ JavaScript になる */
function findSelectableLanguage(name: string, sketch: boolean): LanguageId | undefined {
  const key = name.trim().toLowerCase();
  return SUPPORTED_LANGUAGES.find(
    ({ id, displayName, fileExtension, selectable }) =>
      selectable && (sketch || id !== SKETCH_LANGUAGE) && [id, displayName.toLowerCase(), fileExtension].includes(key)
  )?.id;
}

export function resolveDefaultLanguage(
  search: string,
  location: Pick<EditorLocation, 'mode' | 'classWorkspace'>,
  capabilities: Pick<ModeCapabilities, 'sketch'>
): DefaultLanguage {
  const decidedByProblem = location.mode === 'exam' || location.classWorkspace !== null;
  const requested = decidedByProblem ? null : requestedLanguage(search);
  if (requested === null) return { language: FALLBACK_LANGUAGE, rejected: false };
  const language = findSelectableLanguage(requested, capabilities.sketch);
  return { language: language ?? FALLBACK_LANGUAGE, rejected: language === undefined };
}

/** 言語の指定だけを残したクエリ (リセットの後の URL に使う)。指定が無ければ空文字 */
export function defaultLanguageSearch(search: string): string {
  const requested = requestedLanguage(search);
  return requested === null ? '' : `?${DEFAULT_LANGUAGE_QUERY}=${encodeURIComponent(requested)}`;
}
