// @vitest-environment happy-dom
/**
 * 既定の editor は legacy の `.tcexam` を開かない (#937 / #916 の決定 3)。
 *
 * - 既定 (新しいタブが typing-proof@1) では、legacy の `.tcexam` を読んだ時点で拒み、`data-reason="legacy-format"` と
 *   「作問画面で書き出し直す」の文言を出す。新しく legacy で記録させないため
 * - dev で legacy に上書きした editor (legacy の e2e) だけが、切り替え前と同じに開く
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildExamPackage, type ExamPackageManifest } from '@typedcode/shared';

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { ExamStartGate } = await import('../ExamStartGate.js');

/** `/exam` の入口 */
const ENTRY = { workspace: null, keep: vi.fn(), moveTo: vi.fn() };

let legacyManifest: ExamPackageManifest;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  legacyManifest = await buildExamPackage(
    {
      formatVersion: 1,
      examId: 'exam-1',
      problemId: 'p1',
      variant: null,
      kdf: {
        algorithm: 'argon2id',
        salt: 'ab'.repeat(16),
        params: { memKiB: 256, iterations: 1, parallelism: 1 },
      },
      releaseTime: '2026-12-01T00:00:00.000Z',
      deadline: '2026-12-01T02:00:00.000Z',
      allowed: { languages: ['c'] },
      keyId: 'author-test-1',
      algorithm: 'ECDSA-P256',
    },
    '# P1',
    'ABCD2345',
    { keyId: 'author-test-1', privateKey: pair.privateKey }
  );
});

const byId = (id: string): HTMLElement => document.getElementById(id)!;

/** ファイルを選び、結果が出るまで待つ */
async function chooseFile(json: unknown): Promise<void> {
  const input = byId('exam-gate-file') as HTMLInputElement;
  const picked = new File([JSON.stringify(json)], 'p1.tcexam', { type: 'application/json' });
  Object.defineProperty(input, 'files', { value: [picked], configurable: true });
  input.dispatchEvent(new Event('change'));
  // 取り込んだか拒否したかが画面に出るまで待つ (#1176。固定の時間では、負荷が高いと読み取りが終わらない)
  await vi.waitFor(
    () =>
      expect(byId('exam-gate-dropzone').classList.contains('has-file') || !byId('exam-gate-error').hidden).toBe(true),
    { timeout: 4_000 }
  );
}

describe('ExamStartGate with a legacy .tcexam (#937)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    window.localStorage.removeItem('typedcode.dev.proofSpec');
  });

  it('rejects a legacy .tcexam in the default editor and asks for a re-export from the authoring page', async () => {
    void new ExamStartGate(ENTRY).prompt();
    await chooseFile(legacyManifest);

    await vi.waitFor(() => expect(byId('exam-gate-error').hidden).toBe(false));
    expect(byId('exam-gate-error').dataset.reason).toBe('legacy-format');
    expect(byId('exam-gate-error').textContent).toBe('exam.gate.errorLegacyFormat');
    expect(byId('exam-gate-dropzone').classList.contains('has-file')).toBe(false);
  });

  it('still loads a legacy .tcexam when the dev override makes new tabs legacy', async () => {
    window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy');
    void new ExamStartGate(ENTRY).prompt();
    await chooseFile(legacyManifest);

    await vi.waitFor(() => expect(byId('exam-gate-dropzone').classList.contains('has-file')).toBe(true));
    expect(byId('exam-gate-error').hidden).toBe(true);
    expect(byId('exam-gate-error').dataset.reason).toBeUndefined();
  });
});
