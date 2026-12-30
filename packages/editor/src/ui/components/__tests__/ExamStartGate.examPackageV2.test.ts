// @vitest-environment happy-dom
/**
 * 試験のゲートと exam-package@2 (#1144)。
 *
 * 版の読み分けそのものは `examPackageIntake.test.ts`。
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildExamPackageV2,
  encodeExamBundle,
  EXAM_BUNDLE_SCHEMA,
  examPackageCoreOfV2,
  type ExamPackageFileV2,
  NO_PROCTOR_CODE_START_TOKEN,
  typingProofV2,
} from '@typedcode/shared';
import { examWorkspaceFor } from '../../../core/workspace.js';

const registry = vi.hoisted(() => ({ valid: true }));
/** 監督コードなしの試験かの判定 (#1624)。終わる時を決めたいテストだけが差し替える */
const codeCheck = vi.hoisted(() => ({ run: null as (() => Promise<boolean>) | null }));
vi.mock('@typedcode/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@typedcode/shared')>();
  return {
    ...actual,
    isExamWithoutProctorCode: (sealed: ExamPackageFileV2) =>
      codeCheck.run ? codeCheck.run() : actual.isExamWithoutProctorCode(sealed),
    verifyExamPackageFileV2WithRegistry: async () =>
      registry.valid
        ? { valid: true, registryEntry: null, keyStatus: 'active' }
        : { valid: false, reason: 'untrusted' },
  };
});

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { ExamStartGate } = await import('../ExamStartGate.js');

const CODE = 'ABCD2345';
const BUNDLE = { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'p1', statement: '# P1' }] };
const MIDTERM = examWorkspaceFor('midterm', null)!;
/** 解錠 (Argon2id) と FileReader は、負荷の下で既定の待ちを超える (#977) */
const UNLOCK_TIMEOUT_MS = 30_000;
const WAIT = { timeout: 4_000 };
let file: ExamPackageFileV2;
/** 監督コードなしの試験 (#1624) */
let openFile: ExamPackageFileV2;

beforeAll(async () => {
  const { privateKey } = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const input = {
    examId: 'midterm',
    problemId: 'bundle',
    variant: null,
    kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
    releaseTime: '2026-12-01T00:00:00.000Z',
    deadline: '2026-12-01T02:00:00.000Z',
    allowed: { languages: ['c'] },
    seb: null,
    input: null,
  };
  const signer = { keyId: 'author-test-1', privateKey };
  file = await buildExamPackageV2(input, BUNDLE, CODE, signer);
  openFile = await buildExamPackageV2(input, BUNDLE, NO_PROCTOR_CODE_START_TOKEN, signer);
});

const byId = (id: string): HTMLElement => document.getElementById(id)!;
const newGate = () => new ExamStartGate({ workspace: MIDTERM, keep: vi.fn(), moveTo: vi.fn() });
const isLoaded = (): boolean => byId('exam-gate-dropzone').classList.contains('has-file');

function chooseFile(chosen: ExamPackageFileV2 = file): void {
  const input = byId('exam-gate-file') as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: [new File([JSON.stringify(chosen)], 'midterm.tcexam')],
    configurable: true,
  });
  input.dispatchEvent(new Event('change'));
}

function start(code: string): void {
  const input = byId('exam-gate-code') as HTMLInputElement;
  input.value = code;
  input.dispatchEvent(new Event('input'));
  byId('exam-gate-start').click();
}

beforeEach(() => {
  document.body.innerHTML = '';
  registry.valid = true;
  codeCheck.run = null;
});

describe('opening an exam-package@2', () => {
  it(
    'unlocks a chosen exam-package@2 file and reports its format with the @2 packageHash',
    async () => {
      const unlocked = newGate().prompt();
      chooseFile();
      await vi.waitFor(() => expect(isLoaded()).toBe(true), WAIT);
      start(CODE);

      expect(await unlocked).toEqual({
        format: 'exam-package@2',
        manifest: file,
        plaintext: encodeExamBundle(BUNDLE),
        packageHash: typingProofV2.computeExamPackageHashV2(examPackageCoreOfV2(file)),
        startToken: CODE,
      });
    },
    UNLOCK_TIMEOUT_MS
  );

  it('stays locked when the @2 signature is not from a trusted author', async () => {
    registry.valid = false;
    void newGate().prompt({ filename: 'midterm.tcexam', file });
    start(CODE);

    await vi.waitFor(() => expect(byId('exam-gate-error').textContent).toBe('exam.gate.errorUntrusted'), WAIT);
  });
});

describe('an exam without a proctor code (#1624)', () => {
  const state = () => byId('exam-start-gate').dataset.proctorCode;
  const startButton = () => byId('exam-gate-start') as HTMLButtonElement;
  const settled = (expected: string) => vi.waitFor(() => expect(state()).toBe(expected), WAIT);
  const shown = () => ({
    codeHidden: byId('exam-gate-code-field').hidden,
    description: byId('exam-gate-description').textContent,
    canStart: !startButton().disabled,
  });
  const ASKS = { codeHidden: false, description: 'exam.gate.description', canStart: false };
  const STARTS = { codeHidden: true, description: 'exam.gate.descriptionWithoutCode', canStart: true };

  it.each(['received', 'chosen'] as const)(
    'starts with only the start button when the file was %s, and binds the public token',
    async (how) => {
      const unlocked = newGate().prompt(how === 'received' ? { filename: 'midterm.tcexam', file: openFile } : null);
      if (how === 'chosen') chooseFile(openFile);
      await settled('none');
      expect(shown()).toEqual(STARTS);
      expect(document.activeElement).toBe(startButton());

      startButton().click();
      expect(await unlocked).toMatchObject({
        startToken: NO_PROCTOR_CODE_START_TOKEN,
        plaintext: encodeExamBundle(BUNDLE),
      });
    },
    UNLOCK_TIMEOUT_MS
  );

  it('asks for the code of an exam sealed with the lowest Argon2id params but another code', async () => {
    void newGate().prompt({ filename: 'midterm.tcexam', file });
    expect([state(), shown()]).toEqual(['checking', ASKS]);
    await settled('required');
    expect(shown()).toEqual(ASKS);
  });

  it('asks for the code at once, without trying to open the file, when the params are stronger', () => {
    const params = { ...file.kdf.params, memKiB: 65_536 };
    codeCheck.run = vi.fn(async () => true);
    void newGate().prompt({ filename: 'midterm.tcexam', file: { ...file, kdf: { ...file.kdf, params } } });
    expect([state(), shown()]).toEqual(['required', ASKS]);
    expect(codeCheck.run).not.toHaveBeenCalled();
  });

  it('asks for the code when the check itself fails', async () => {
    codeCheck.run = () => Promise.reject(new Error('no wasm'));
    void newGate().prompt({ filename: 'midterm.tcexam', file: openFile });
    await settled('required');
    expect(shown()).toEqual(ASKS);
  });

  it('ignores the result for a file that was replaced while it was being checked', async () => {
    let finishFirst!: (opens: boolean) => void;
    codeCheck.run = () => new Promise((resolve) => (finishFirst = resolve));
    void newGate().prompt({ filename: 'first.tcexam', file: openFile });
    expect(state()).toBe('checking');

    codeCheck.run = async () => false;
    chooseFile();
    await settled('required');
    finishFirst(true);
    await new Promise((resolve) => setTimeout(resolve));
    expect([state(), shown()]).toEqual(['required', ASKS]);
  });

  it('brings the code back, with the focus on it, when an exam that needs one is chosen next', async () => {
    void newGate().prompt({ filename: 'midterm.tcexam', file: openFile });
    await settled('none');
    chooseFile();
    await settled('required');
    expect([shown(), document.activeElement?.id]).toEqual([ASKS, 'exam-gate-code']);
    expect(startButton().hasAttribute('aria-describedby')).toBe(false);
  });

  it('still checks the signature of the author when the exam is started', async () => {
    registry.valid = false;
    void newGate().prompt({ filename: 'midterm.tcexam', file: openFile });
    await settled('none');
    startButton().click();
    await vi.waitFor(() => expect(byId('exam-gate-error').textContent).toBe('exam.gate.errorUntrusted'), WAIT);
    await vi.waitFor(() => expect(startButton().disabled).toBe(false), WAIT);
    expect(document.activeElement).toBe(startButton());
  });
});

describe('the input conditions of the exam, before the supervisor code (#1322)', () => {
  const list = () => byId('exam-gate-conditions');
  const items = () => [...list().querySelectorAll('li')].map((li) => [li.dataset.condition, li.dataset.value]);

  it.each(['deny', 'allow'] as const)(
    'shows that pasting is set to %s, and describes the code input with it',
    (externalText) => {
      void newGate().prompt({ filename: 'midterm.tcexam', file: { ...file, input: { externalText, assist: null } } });

      expect(list().hidden).toBe(false);
      expect(items()).toEqual([['external-text', externalText]]);
      expect(list().textContent).toBe(
        `exam.inputConditions.${externalText === 'deny' ? 'externalTextDenied' : 'externalTextAllowed'}`
      );
      expect(byId('exam-gate-code').getAttribute('aria-describedby')).toBe('exam-gate-conditions');
    }
  );

  it('lists the typing aids that are turned off, and nothing for the ones left on (#1323)', () => {
    const assist = { completion: false, brackets: true, indent: false };
    void newGate().prompt({ filename: 'midterm.tcexam', file: { ...file, input: { externalText: null, assist } } });
    expect(items()).toEqual([['assist-off', 'completion indent']]);
    document.body.innerHTML = '';

    const allOn = { completion: true, brackets: true, indent: true };
    void newGate().prompt({
      filename: 'midterm.tcexam',
      file: { ...file, input: { externalText: null, assist: allOn } },
    });
    expect([list().hidden, items()]).toEqual([true, []]);
  });

  it('shows nothing when the author specified nothing, or no file is loaded', () => {
    void newGate().prompt();
    expect([list().hidden, items()]).toEqual([true, []]);
    document.body.innerHTML = '';
    void newGate().prompt({ filename: 'midterm.tcexam', file });
    expect([list().hidden, items()]).toEqual([true, []]);
  });

  it('drops the conditions of the previous file when another one is chosen', async () => {
    const denied = { ...file, input: { externalText: 'deny', assist: null } } as const;
    void newGate().prompt({ filename: 'midterm.tcexam', file: denied });
    chooseFile();

    await vi.waitFor(() => expect([list().hidden, items()]).toEqual([true, []]), WAIT);
  });
});

describe('the environment check before the supervisor code (#1325)', () => {
  const received = {
    filename: 'midterm.tcexam',
    get file() {
      return file;
    },
  };
  const environment = () => byId('exam-gate-environment');

  it('checks once the file is loaded, not on every character of the code', async () => {
    const check = vi.fn(async () => ['automation-signs' as const]);
    void newGate().prompt(null, check);
    expect(check).not.toHaveBeenCalled();
    document.body.innerHTML = '';

    void newGate().prompt(received, check);
    const code = byId('exam-gate-code') as HTMLInputElement;
    code.value = 'AB';
    code.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(environment().dataset.state).toBe('found'), WAIT);
    expect(check).toHaveBeenCalledTimes(1);
    expect(code.value).toBe('AB');
    expect((byId('exam-gate-start') as HTMLButtonElement).disabled).toBe(false);
  });

  it.each<[string, () => Promise<never>]>([
    ['never finishes', () => new Promise<never>(() => undefined)],
    [
      'throws',
      () => {
        throw new Error('no');
      },
    ],
  ])(
    'unlocks while the check %s',
    async (_label, check) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const unlocked = newGate().prompt(received, check);
      start(CODE);
      expect((await unlocked).startToken).toBe(CODE);
    },
    UNLOCK_TIMEOUT_MS
  );

  it('names Safe Exam Browser as a condition when the exam asks for it', () => {
    const seb = { configKeys: ['a'.repeat(64)] };
    void newGate().prompt({ filename: 'midterm.tcexam', file: { ...file, seb } });
    expect([...byId('exam-gate-conditions').querySelectorAll('li')].map((li) => li.dataset.condition)).toEqual(['seb']);
  });
});
