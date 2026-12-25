// @vitest-environment happy-dom
/**
 * About の「証明フォーマット」が、新しいタブの既定の仕様 (`DEFAULT_TAB_PROOF_SPEC`) から決まること (#1336)。
 * 既定の定数を差し替えて表示を見るので、config のモジュールごと入れ替える。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { I18nInstance } from '@typedcode/shared';

const i18n = {
  t: (key: string) => key,
  getLocale: () => 'en',
} as unknown as I18nInstance;

const CONFIG = '../../../config/proofSpec.js';

async function shownProofFormat(): Promise<string | undefined> {
  const { showAboutDialog } = await import('../AboutDialog.js');
  showAboutDialog(i18n);
  const row = [...document.querySelectorAll('.about-info-row')].find(
    (el) => el.querySelector('.about-info-label')?.textContent === 'about.proofVersion'
  );
  return row?.querySelector('.about-info-value')?.textContent?.trim();
}

afterEach(() => {
  vi.doUnmock(CONFIG);
  vi.resetModules();
  document.body.innerHTML = '';
});

describe('showAboutDialog: proof format', () => {
  it('shows typing-proof@1, the spec that new tabs are recorded in', async () => {
    expect(await shownProofFormat()).toBe('typing-proof@1');
  });

  it('follows the default spec constant when it is switched', async () => {
    vi.doMock(CONFIG, async (importOriginal) => ({
      ...(await importOriginal<typeof import('../../../config/proofSpec.js')>()),
      DEFAULT_TAB_PROOF_SPEC: 'typing-proof@2',
    }));
    expect(await shownProofFormat()).toBe('typing-proof@2');
  });
});
