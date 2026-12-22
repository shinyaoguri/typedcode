/**
 * 描いている p5.js の canvas を PNG で保存する (#1297 / ADR-0706)。中身の検査は code-runtime (`savedImage.ts`) が済ませている。
 * 保存したことも画像も、証明に記録しない。
 */

import type { SavedImageFailure, SavedImageResult } from '@typedcode/code-runtime/p5';
import { t } from '../i18n/index.js';

export interface SaveSketchImageDeps {
  requestImage: () => Promise<SavedImageResult>;
  download: (blob: Blob, filename: string) => void;
  notify: (message: string, notice: string) => void;
}

function failureMessage(reason: SavedImageFailure): string {
  if (reason === 'no-canvas') return t('drawing.noCanvas');
  if (reason === 'timeout') return t('drawing.saveTimeout');
  return t('drawing.saveFailed');
}

/** `name` は拡張子なしのタブの名前 */
export async function saveSketchImage(name: string, deps: SaveSketchImageDeps): Promise<void> {
  const image = await deps.requestImage();
  if (image.ok) deps.download(new Blob([image.bytes], { type: 'image/png' }), `${name}.png`);
  // 待っている間に止めた・やり直したときは、利用者が終わらせたので何も言わない
  else if (image.reason !== 'ended') deps.notify(failureMessage(image.reason), 'sketch-image-failed');
}
