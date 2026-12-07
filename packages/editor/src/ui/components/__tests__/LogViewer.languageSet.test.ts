/**
 * LogViewer が languageSet (typing-proof@1 の言語の決定。#935) を、生の種別名ではなく言語つきの説明で出す。
 */

import { describe, expect, it, vi } from 'vitest';
import type { StoredEvent, TypingProof } from '@typedcode/shared';

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string, params?: Record<string, string>) => (params ? `${key}:${JSON.stringify(params)}` : key),
}));

const { LogViewer } = await import('../LogViewer.js');

describe('LogViewer languageSet description (#935)', () => {
  it('describes a languageSet event with its language, not the raw event type', () => {
    const viewer = new LogViewer({} as HTMLElement, {} as TypingProof);
    const event = { type: 'languageSet', data: { language: 'python' } } as unknown as StoredEvent;

    const description = (viewer as unknown as { getEventDescription: (e: StoredEvent) => string }).getEventDescription(
      event
    );

    expect(description).toBe('logViewer.languageSet:{"language":"python"}');
  });
});
