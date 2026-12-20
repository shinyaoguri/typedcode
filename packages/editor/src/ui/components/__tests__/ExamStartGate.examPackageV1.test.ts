// @vitest-environment happy-dom
/**
 * 試験のスタートゲートが exam-package@1 を開ける (#935)。
 *
 * - `kind: 'exam-package'` のファイルを exam-package@1 として読み、解錠結果に形式 (`format`) を載せる
 *   (その形式がタブの記録の仕様を決める)
 * - 従来の `.tcexam` は形式の印なし (legacy) のまま
 * - 形式不正は従来と同じ `data-reason="invalid-file"`
 * 出題者鍵の registry の照合は shared の別テスト (examPackageV1.test.ts) が縛るので、ここでは差し替える。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildExamPackageV1, EXAM_BUNDLE_SCHEMA, type ExamPackageFileV1 } from '@typedcode/shared';
import { examWorkspaceFor } from '../../../core/workspace.js';

const registry = vi.hoisted(() => ({ valid: true }));
vi.mock('@typedcode/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@typedcode/shared')>();
  return {
    ...actual,
    verifyExamPackageFileV1WithRegistry: vi.fn(async () =>
      registry.valid ? { valid: true, registryEntry: null, keyStatus: 'active' } : { valid: false, reason: 'untrusted' }
    ),
  };
});

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { ExamStartGate } = await import('../ExamStartGate.js');

const CODE = 'ABCD2345';
/** 選ぶファイル (exam-1) の試験の作業スペースで開いたゲート */
const PLACE = { workspace: examWorkspaceFor('exam-1', null), keep: vi.fn(), moveTo: vi.fn() };
let file: ExamPackageFileV1;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  file = await buildExamPackageV1(
    {
      examId: 'exam-1',
      problemId: 'bundle',
      variant: null,
      kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
      releaseTime: '2026-12-01T00:00:00.000Z',
      deadline: '2026-12-01T02:00:00.000Z',
      allowed: { languages: ['c'] },
    },
    { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'p1', statement: '# P1' }] },
    CODE,
    { keyId: 'author-test-1', privateKey: pair.privateKey }
  );
});

const byId = (id: string): HTMLElement => document.getElementById(id)!;

/**
 * 解錠 (Argon2id の KDF・本文の復号・packageHash) を実際に回すテストの上限 (#977)。KDF の引数は上の封印で
 * 既に最小 (memKiB 256 / iterations 1) なので軽くはできない。単独では 0.1 秒未満でも、カバレッジ計測と
 * 並列実行の負荷の下で既定の 5 秒を超えたので、明示のタイムアウトにする。
 */
const UNLOCK_TIMEOUT_MS = 30_000;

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

function enterCode(code: string): void {
  const codeInput = byId('exam-gate-code') as HTMLInputElement;
  codeInput.value = code;
  codeInput.dispatchEvent(new Event('input'));
}

describe('ExamStartGate with exam-package@1 (#935)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    registry.valid = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it(
    'unlocks an exam-package@1 file and reports its format together with the packageHash',
    async () => {
      const unlocked = new ExamStartGate(PLACE).prompt();
      await chooseFile(file);
      enterCode(CODE);

      byId('exam-gate-start').click();
      const result = await unlocked;

      expect(result.format).toBe('exam-package@1');
      expect(result.manifest).toMatchObject({ kind: 'exam-package', examId: 'exam-1' });
      expect(result.packageHash).toMatch(/^[0-9a-f]{64}$/);
      expect(result.startToken).toBe(CODE);
    },
    UNLOCK_TIMEOUT_MS
  );

  it('stays in the gate when the author key is not trusted', async () => {
    registry.valid = false;
    void new ExamStartGate(PLACE).prompt();
    await chooseFile(file);
    enterCode(CODE);

    byId('exam-gate-start').click();

    await vi.waitFor(() => expect(byId('exam-gate-error').hidden).toBe(false));
    expect(byId('exam-gate-error').textContent).toBe('exam.gate.errorUntrusted');
  });

  it('rejects a malformed exam-package@1 file as invalid-file', async () => {
    void new ExamStartGate(PLACE).prompt();
    await chooseFile({ ...file, signature: 'not-hex' });

    expect(byId('exam-gate-error').dataset.reason).toBe('invalid-file');
  });
});
