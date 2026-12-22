/**
 * p5.js の canvas を保存する・できなかったことを知らせる振り分け (#1297)。
 */

import { describe, expect, it, vi } from 'vitest';
import type { SavedImageResult } from '@typedcode/code-runtime/p5';
import { saveSketchImage } from '../saveSketchImage.js';

async function save(image: SavedImageResult) {
  const download = vi.fn<(blob: Blob, filename: string) => void>();
  const notify = vi.fn<(message: string, notice: string) => void>();
  await saveSketchImage('sketch', { requestImage: async () => image, download, notify });
  return { download, notify };
}

describe('saveSketchImage', () => {
  it('downloads the image as a PNG named after the tab and says nothing', async () => {
    const { download, notify } = await save({ ok: true, bytes: new Uint8Array([1, 2]).buffer });
    const [blob, filename] = download.mock.calls[0]!;
    expect([filename, blob.type]).toEqual(['sketch.png', 'image/png']);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('tells a missing canvas, a sketch that does not answer and any other failure apart, and saves nothing', async () => {
    const messages: string[] = [];
    for (const reason of ['no-canvas', 'timeout', 'failed', 'invalid'] as const) {
      const { download, notify } = await save({ ok: false, reason });
      expect(download).not.toHaveBeenCalled();
      expect(notify).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'sketch-image-failed');
      messages.push(notify.mock.calls[0]![0]);
    }
    expect(new Set(messages).size).toBe(3);
  });

  it('stays silent when the sketch was stopped while waiting', async () => {
    const { download, notify } = await save({ ok: false, reason: 'ended' });
    expect([download.mock.calls, notify.mock.calls]).toEqual([[], []]);
  });
});
