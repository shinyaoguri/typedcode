/** 言語のアイコン: SVG を持つ言語はその画像、無ければ共通のファイルのアイコン。タブの列とエクスプローラーが使う */

import { getLanguageDefinition } from '../../config/SupportedLanguages.js';

export type LanguageIcon = { src: string } | { className: string };

export function languageIcon(language: string, basePath: string): LanguageIcon {
  return getLanguageDefinition(language)?.hasSvgIcon
    ? { src: `${basePath}icons/${language}.svg` }
    : { className: 'codicon codicon-file-code' };
}
