// @vitest-environment happy-dom
/**
 * 試験のスタートゲートの解錠操作と人間確認の表示のテスト (#931)。
 *
 * ゲートは試験の暗号コアの入口 (ADR-0006)。監督コードが違う・空・解錠が例外で落ちたときはゲートに留まって
 * 再試行できること、コードの表記ゆれ (小文字・区切り) を正規化してから解錠すること、
 * ファイルとコードが揃うまで開始できないことを確かめる。出題者鍵の registry は差し替える
 * (照合そのものは shared の examPackageV1.test.ts が縛る)。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildExamPackageV2, EXAM_BUNDLE_SCHEMA, type ExamPackageFileV2 } from '@typedcode/shared';
import { examWorkspaceFor } from '../../../core/workspace.js';

const registry = vi.hoisted(() => ({ mode: 'valid' as 'valid' | 'throw' }));
vi.mock('@typedcode/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@typedcode/shared')>();
  return {
    ...actual,
    verifyExamPackageFileV2WithRegistry: vi.fn(async () => {
      if (registry.mode === 'throw') throw new Error('registry unavailable');
      return { valid: true, registryEntry: null, keyStatus: 'active' };
    }),
  };
});

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { ExamStartGate } = await import('../ExamStartGate.js');

const CODE = 'ABCD2345';
/** 選ぶファイル (exam-1) の試験の作業スペースで開いたゲート */
const PLACE = { workspace: examWorkspaceFor('exam-1', null), keep: vi.fn(), moveTo: vi.fn() };
let file: ExamPackageFileV2;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  file = await buildExamPackageV2(
    {
      examId: 'exam-1',
      problemId: 'bundle',
      variant: null,
      kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
      releaseTime: '2026-12-01T00:00:00.000Z',
      deadline: '2026-12-01T02:00:00.000Z',
      allowed: { languages: ['c'] },
      seb: null,
      input: null,
    },
    { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'p1', statement: '# P1' }] },
    CODE,
    { keyId: 'author-test-1', privateKey: pair.privateKey }
  );
});

/** 解錠 (Argon2 の KDF) と FileReader は負荷の高い CI で遅れうるので、既定 (1s) より長く、テストの上限 (5s) より短く待つ */
const WAIT = { timeout: 4_000 };

/**
 * 解錠の結果 (prompt の Promise) を最後まで待つテストの上限 (#977)。KDF・本文の復号・packageHash を実際に回す。
 * KDF の引数は上の封印で既に最小 (memKiB 256 / iterations 1) なので軽くはできず、カバレッジ計測と並列実行の
 * 負荷の下で既定の 5 秒を超えうる (ExamStartGate.examPackageV1.test.ts で実際に超えた) ので、明示のタイムアウトにする。
 */
const UNLOCK_TIMEOUT_MS = 30_000;

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const startBtn = (): HTMLButtonElement => byId<HTMLButtonElement>('exam-gate-start');
const errorEl = (): HTMLElement => byId('exam-gate-error');

function pickedFile(): File {
  return new File([JSON.stringify(file)], 'p1.tcexam', { type: 'application/json' });
}

/** FileReader の読み込みが終わるまで待つ */
async function settleRead(): Promise<void> {
  await vi.waitFor(() => expect(byId('exam-gate-filename').textContent).toBe('p1.tcexam'), WAIT);
}

async function chooseFile(): Promise<void> {
  const input = byId<HTMLInputElement>('exam-gate-file');
  Object.defineProperty(input, 'files', { value: [pickedFile()], configurable: true });
  input.dispatchEvent(new Event('change'));
  await settleRead();
}

function enterCode(code: string): void {
  const codeInput = byId<HTMLInputElement>('exam-gate-code');
  codeInput.value = code;
  codeInput.dispatchEvent(new Event('input'));
}

/** 解錠の試みが終わる (ボタンのラベルが戻り、押せる状態に戻る) まで待つ */
async function settleUnlock(): Promise<void> {
  await vi.waitFor(() => {
    expect(startBtn().disabled).toBe(false);
    expect(startBtn().innerHTML).not.toContain('codicon-loading');
  }, WAIT);
}

describe('ExamStartGate unlock', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    registry.mode = 'valid';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps start disabled until both a package file and a proctor code are present', async () => {
    void new ExamStartGate(PLACE).prompt();
    expect(startBtn().disabled).toBe(true);

    enterCode(CODE);
    expect(startBtn().disabled).toBe(true);

    enterCode('');
    await chooseFile();
    expect(startBtn().disabled).toBe(true);

    enterCode('   ');
    expect(startBtn().disabled).toBe(true);

    enterCode(CODE);
    expect(startBtn().disabled).toBe(false);
  });

  it('stays in the gate with errorWrongCode and lets the student retry after a wrong proctor code', async () => {
    const onUnlock = vi.fn();
    void new ExamStartGate(PLACE).prompt().then(onUnlock);
    await chooseFile();
    enterCode('ZZZZ9999');

    startBtn().click();
    await vi.waitFor(() => expect(errorEl().hidden).toBe(false), WAIT);
    await settleUnlock();

    expect(errorEl().textContent).toBe('exam.gate.errorWrongCode');
    expect(errorEl().dataset.reason).toBeUndefined();
    expect(byId('exam-start-gate')).not.toBeNull();
    expect(onUnlock).not.toHaveBeenCalled();
  });

  it('rejects a code that has no valid characters after normalisation with errorNoCode', async () => {
    void new ExamStartGate(PLACE).prompt();
    await chooseFile();
    enterCode('----');

    startBtn().click();

    await vi.waitFor(() => expect(errorEl().textContent).toBe('exam.gate.errorNoCode'), WAIT);
  });

  it(
    'unlocks with a lower-case, hyphenated code by normalising it to the canonical start token',
    async () => {
      const unlocked = new ExamStartGate(PLACE).prompt();
      await chooseFile();
      enterCode('abcd-2345');

      startBtn().click();
      const result = await unlocked;

      expect(result.startToken).toBe(CODE);
      expect(byId('exam-start-gate')?.classList.contains('hidden')).toBe(true);
    },
    UNLOCK_TIMEOUT_MS
  );

  it(
    'starts the unlock with Enter in the code field',
    async () => {
      const unlocked = new ExamStartGate(PLACE).prompt();
      await chooseFile();
      enterCode(CODE);

      byId('exam-gate-code').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));

      await expect(unlocked).resolves.toMatchObject({ format: 'exam-package@2', startToken: CODE });
    },
    UNLOCK_TIMEOUT_MS
  );

  it('ignores Enter in the code field while start is disabled', async () => {
    const onUnlock = vi.fn();
    void new ExamStartGate(PLACE).prompt().then(onUnlock);
    enterCode(CODE);

    byId('exam-gate-code').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(errorEl().hidden).toBe(true);
    expect(onUnlock).not.toHaveBeenCalled();
  });

  it('stays in the gate with errorUnlockFailed when verification throws, and re-enables start', async () => {
    registry.mode = 'throw';
    void new ExamStartGate(PLACE).prompt();
    await chooseFile();
    enterCode(CODE);

    startBtn().click();
    await vi.waitFor(() => expect(errorEl().textContent).toBe('exam.gate.errorUnlockFailed'), WAIT);
    await settleUnlock();

    expect(byId('exam-start-gate')).not.toBeNull();
  });

  it('clears the previous error as soon as the code is edited', async () => {
    void new ExamStartGate(PLACE).prompt();
    await chooseFile();
    enterCode('----');
    startBtn().click();
    await vi.waitFor(() => expect(errorEl().hidden).toBe(false), WAIT);

    enterCode(CODE);

    expect(errorEl().hidden).toBe(true);
  });

  it('accepts a package dropped onto the dropzone and highlights the zone only while dragging over it', async () => {
    void new ExamStartGate(PLACE).prompt();
    const dropzone = byId('exam-gate-dropzone');

    dropzone.dispatchEvent(new Event('dragover', { cancelable: true }));
    expect(dropzone.classList.contains('dragover')).toBe(true);
    dropzone.dispatchEvent(new Event('dragleave', { cancelable: true }));
    expect(dropzone.classList.contains('dragover')).toBe(false);

    const drop = new Event('drop', { cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [pickedFile()] } });
    dropzone.dispatchEvent(drop);
    await settleRead();

    expect(dropzone.classList.contains('has-file')).toBe(true);
  });
});

describe('ExamStartGate attestation display (#236)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('has no attestation slot and ignores state changes before the gate is shown', () => {
    const gate = new ExamStartGate(PLACE);

    expect(gate.attestationSlot()).toBeNull();
    expect(() => gate.setAttestationState('pending')).not.toThrow();
  });

  it('exposes the Turnstile containers inside the gate once it is shown', () => {
    const gate = new ExamStartGate(PLACE);
    void gate.prompt();

    expect(gate.attestationSlot()).toEqual({
      widgetContainer: byId('exam-gate-turnstile-widget'),
      parentContainer: byId('exam-gate-turnstile'),
    });
  });

  it.each([
    ['pending', 'exam.gate.attestationPending'],
    ['verified', 'exam.gate.attestationVerified'],
    ['failed', 'exam.gate.attestationFailed'],
  ] as const)('shows the %s state with its message', (state, text) => {
    const gate = new ExamStartGate(PLACE);
    void gate.prompt();

    gate.setAttestationState(state);

    const section = byId('exam-gate-attestation');
    expect(section.dataset.attestationState).toBe(state);
    expect(section.hidden).toBe(false);
    expect(byId('exam-gate-attestation-status').textContent?.trim()).toBe(text);
  });

  it('hides the section and clears the message for the off state', () => {
    const gate = new ExamStartGate(PLACE);
    void gate.prompt();
    gate.setAttestationState('pending');

    gate.setAttestationState('off');

    expect(byId('exam-gate-attestation').hidden).toBe(true);
    expect(byId('exam-gate-attestation').dataset.attestationState).toBe('off');
    expect(byId('exam-gate-attestation-status').textContent).toBe('');
  });
});
