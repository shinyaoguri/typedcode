/**
 * fileUtils - ファイル処理ユーティリティ
 *
 * ファイル判定・言語推測などの共通ユーティリティ
 *
 * 拡張子 → 言語の表は shared の `LANGUAGE_MAP` が正本 (#278)。ここに表を書き起こさない
 * (`__tests__/fileUtilsPolicy.test.ts` が機械的に禁止する)。
 */

import { isBinaryFile as sharedIsBinaryFile } from '@typedcode/shared';

// 言語推測・ファイルタイプ判定は shared の実装をそのまま使う
export { getLanguageFromExtension, getFileType, isProofFilename } from '@typedcode/shared';

/**
 * 画像ファイルかどうかを判定
 *
 * shared には画像判定が無いので verify 固有。
 */
export function isImageFile(filename: string): boolean {
  const imageExtensions = ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'];
  const ext = filename.toLowerCase().match(/\.[^.]+$/)?.[0] || '';
  return imageExtensions.includes(ext);
}

/**
 * フォルダの中のファイルを ZIP (フォルダとは別の提出物。#1399) として開くか。開くときも監視もこの 1 つで決める (#834。
 * 食い違うと、片方だけが取り込むファイルが出る)
 */
export function isZipInFolder(name: string): boolean {
  return name.endsWith('.zip');
}

/**
 * バイナリファイルかどうかを判定（画像を除く）
 *
 * shared 版との差分は意図的: 画像は別経路 (画像タブ) で扱うので
 * ここでは「バイナリではない」と答える。`.ico` は shared ではバイナリで、`isImageFile` にも
 * 入っていないため、バイナリのまま (現状どおり)。
 */
export function isBinaryFile(filename: string): boolean {
  return !isImageFile(filename) && sharedIsBinaryFile(filename);
}
