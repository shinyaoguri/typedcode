/**
 * FileSystemAccessService.isSupported のテスト。
 *
 * File System Access API は Chrome/Edge かつ secure context でのみ使えるので、
 * `showDirectoryPicker` の有無と `isSecureContext` の両方が揃ったときだけ true になることを固定する。
 * window は node 環境に無いので、ケースごとに vi.stubGlobal で差し込んで後始末する。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileSystemAccessService } from '../FileSystemAccessService.js';

function stubWindow(win: Record<string, unknown>): void {
  vi.stubGlobal('window', win);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FileSystemAccessService.isSupported', () => {
  it('is supported when showDirectoryPicker exists in a secure context', () => {
    stubWindow({ showDirectoryPicker: () => undefined, isSecureContext: true });
    expect(FileSystemAccessService.isSupported()).toBe(true);
  });

  it('is unsupported when showDirectoryPicker is missing', () => {
    stubWindow({ isSecureContext: true });
    expect(FileSystemAccessService.isSupported()).toBe(false);
  });

  it('is unsupported outside a secure context even if showDirectoryPicker exists', () => {
    stubWindow({ showDirectoryPicker: () => undefined, isSecureContext: false });
    expect(FileSystemAccessService.isSupported()).toBe(false);
  });
});
