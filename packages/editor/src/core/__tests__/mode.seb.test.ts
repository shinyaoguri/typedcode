/**
 * Safe Exam Browser (SEB) モード (#1054 / ADR-0064 の Decision 4・5)。
 *
 * - SEB を求める試験を SEB の中で開いたら、撮影・画面共有・フルスクリーンを求めず、記録もしない (能力で落とす)
 * - SEB の外で開いたら、能力は SEB の指定が無いときと同じ (締め出さず、証拠も弱くしない)
 * - 別のページへ移る導線は、SEB 用の入口 (`/seb/…`) と SEB モードでは出さない
 */

import { describe, expect, it } from 'vitest';
import {
  ALL_EDITOR_MODES,
  allowsPageExits,
  capabilitiesFor,
  capabilitiesWithSeb,
  decideSebMode,
  type ModeCapabilities,
} from '../mode.js';

describe('decideSebMode', () => {
  it.each([
    [false, false, 'off'],
    [false, true, 'off'],
    [true, true, 'inside'],
    [true, false, 'outside'],
  ] as const)('decides %s / inside SEB %s as %s', (sebRequired, insideSeb, expected) => {
    expect(decideSebMode(sebRequired, insideSeb)).toBe(expected);
  });
});

describe('capabilitiesWithSeb', () => {
  it.each(ALL_EDITOR_MODES)(
    'drops screenshots, the screen share prompt and fullscreen in SEB mode and keeps the rest (%s)',
    (mode) => {
      const caps = capabilitiesFor(mode);
      const expected: ModeCapabilities = {
        ...caps,
        screenshots: false,
        promptScreenShareAtStart: false,
        fullscreenTracking: false,
        fullscreenBanner: false,
        sketch: false,
      };
      expect(capabilitiesWithSeb(caps, 'inside')).toEqual(expected);
    }
  );

  it.each(['off', 'outside'] as const)('keeps the capabilities as they are when the SEB mode is %s', (sebMode) => {
    const caps = capabilitiesFor('exam');
    expect(capabilitiesWithSeb(caps, sebMode)).toBe(caps);
  });

  it('drops only the p5.js sketches (#1295) when casual is opened inside SEB', () => {
    const caps = capabilitiesFor('casual');
    expect(capabilitiesWithSeb(caps, 'off', true)).toEqual({ ...caps, sketch: false });
  });
});

describe('allowsPageExits', () => {
  it('shows the page exits at an ordinary entry with no SEB mode, and outside SEB', () => {
    expect([allowsPageExits('', 'off'), allowsPageExits('', 'outside')]).toEqual([true, true]);
  });

  it('hides the page exits in SEB mode even without the SEB entry prefix', () => {
    expect(allowsPageExits('', 'inside')).toBe(false);
  });

  it.each(['off', 'inside', 'outside'] as const)(
    'hides the page exits below the SEB entry prefix, which has no way back (SEB mode %s)',
    (sebMode) => {
      expect(allowsPageExits('/seb', sebMode)).toBe(false);
    }
  );
});
