// @vitest-environment happy-dom
/**
 * 試験のゲートの 2 つの段と、ファイルを選んだときの行き先 (#889 / ADR-0063)。
 *
 * - `/exam` の入口の段は、ファイルだけを選ばせて作業スペースへ渡す (監督コードをここで聞かない)
 * - 作業スペースの段は、渡されたファイルを読み込んだ状態で始まり、別の試験のファイルならその作業スペースへ渡す
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildExamPackage, buildExamPackageV2, EXAM_BUNDLE_SCHEMA, type ExamPackageFileV2 } from '@typedcode/shared';
import type { ExamMoveResult } from '../../../app/examWorkspace.js';
import { examWorkspaceFor, type ExamWorkspace } from '../../../core/workspace.js';
import type { PickedExamPackage } from '../../../services/PendingExamPackageStore.js';

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { ExamStartGate } = await import('../ExamStartGate.js');

const CODE = 'ABCD2345';
const KDF = { memKiB: 256, iterations: 1, parallelism: 1 };
const SCHEDULE = { releaseTime: '2026-12-01T00:00:00.000Z', deadline: '2026-12-01T02:00:00.000Z' };
let privateKey: CryptoKey;

const sealed = (examId: string, variant: string | null = null): Promise<ExamPackageFileV2> =>
  buildExamPackageV2(
    {
      examId,
      problemId: 'bundle',
      variant,
      kdf: { salt: '00112233445566778899aabbccddeeff', params: KDF },
      ...SCHEDULE,
      allowed: { languages: ['c'] },
      seb: null,
      input: null,
    },
    { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'p1', statement: '# P1' }] },
    CODE,
    { keyId: 'author-test-1', privateKey }
  );

const byId = (id: string): HTMLElement | null => document.getElementById(id);
const gateStep = (): string | undefined =>
  document.querySelector<HTMLElement>('[data-dialog="exam-gate"]')?.dataset.step;
const rejection = (): string | undefined => {
  const error = byId('exam-gate-error')!;
  return error.hidden ? undefined : error.dataset.reason;
};
const loadedName = (): string | null =>
  byId('exam-gate-dropzone')!.classList.contains('has-file') ? byId('exam-gate-filename')!.textContent : null;

/** ゲートが選んだファイルを取り込んだ回数と、別の作業スペースへ渡し終えた回数の合計 (渡した後は画面が変わらない) */
let taken = 0;

/**
 * ファイルを選び、その結果 (取り込んだ・別の作業スペースへ渡した・拒否した) が出るまで待つ (#1176)。前の拒否の理由は
 * 選んだ時点でゲートが消すので、理由が出ていれば今選んだファイルのもの。
 */
async function choose(json: unknown, name = 'picked.tcexam'): Promise<void> {
  const before = taken;
  const input = byId('exam-gate-file') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [new File([JSON.stringify(json)], name)], configurable: true });
  input.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(taken > before || rejection() !== undefined).toBe(true), { timeout: 4_000 });
}

function gateAt(workspace: ExamWorkspace | null, result: ExamMoveResult = 'moved') {
  const place = {
    workspace,
    keep: vi.fn((_picked: PickedExamPackage): void => {
      taken += 1;
    }),
    moveTo: vi.fn(async (_picked: PickedExamPackage, _workspace: ExamWorkspace) => {
      if (result === 'moved') taken += 1;
      return result;
    }),
  };
  return { gate: new ExamStartGate(place), place };
}

const MIDTERM = examWorkspaceFor('midterm', null)!;
let midterm: ExamPackageFileV2;
let midtermB: ExamPackageFileV2;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  privateKey = pair.privateKey;
  midterm = await sealed('midterm');
  midtermB = await sealed('midterm', 'B');
});

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  window.localStorage.removeItem('typedcode.dev.proofSpec');
});

describe('file step at the /exam entry', () => {
  it('asks only for the file: no proctor code, no human check and no start button', () => {
    gateAt(null).gate.showFileStep();

    expect(gateStep()).toBe('file');
    expect(document.activeElement).toBe(byId('exam-gate-dropzone'));
    for (const id of ['exam-gate-code', 'exam-gate-attestation', 'exam-gate-start']) expect(byId(id)).toBeNull();
  });

  it('shows why the exam link did not open, and still starts from a chosen file (#1603)', async () => {
    const { gate, place } = gateAt(null);
    gate.showFileStep('invalid-link');
    expect(rejection()).toBe('invalid-link');

    await choose(midterm);
    expect(place.moveTo).toHaveBeenCalledTimes(1);
    expect(rejection()).toBeUndefined();
  });

  it('hands the still sealed file to the workspace of its examId and variant', async () => {
    const { gate, place } = gateAt(null);
    gate.showFileStep();
    await choose(midtermB, 'b.tcexam');

    expect(place.moveTo).toHaveBeenCalledWith(
      { filename: 'b.tcexam', file: midtermB },
      examWorkspaceFor('midterm', 'B')
    );
    expect(rejection()).toBeUndefined();
  });

  it.each(['untrusted', 'move-failed'] as const)('stays and shows why when the move ends as %s', async (result) => {
    gateAt(null, result).gate.showFileStep();
    await choose(midterm);

    expect(rejection()).toBe(result);
    expect(loadedName()).toBeNull();
  });

  it('shows move-failed instead of doing nothing when the move throws', async () => {
    const { gate, place } = gateAt(null);
    place.moveTo.mockRejectedValue(new Error('crypto is not available'));
    gate.showFileStep();
    await choose(midterm);

    expect(rejection()).toBe('move-failed');
  });

  it('does not move for a file whose examId or variant cannot become a URL', async () => {
    const { gate, place } = gateAt(null);
    gate.showFileStep();

    await choose(await sealed('..'));
    expect(rejection()).toBe('unusable-id');
    await choose(await sealed('midterm', '.'));
    expect(rejection()).toBe('unusable-id');
    expect(place.moveTo).not.toHaveBeenCalled();
  });

  it('does not move for a broken file or a class problem file', async () => {
    const { gate, place } = gateAt(null);
    gate.showFileStep();

    await choose({ ...midterm, signature: 'not-hex' });
    expect(rejection()).toBe('invalid-file');
    await choose({ schema: 'tcclass/1', classId: 'week-1' });
    expect(rejection()).toBe('invalid-file');
    expect(place.moveTo).not.toHaveBeenCalled();
  });
});

describe('unlock step in an exam workspace', () => {
  it('starts with the file chosen at the entry, so only the proctor code is missing', () => {
    void gateAt(MIDTERM).gate.prompt({ filename: 'midterm.tcexam', file: midterm });

    expect(gateStep()).toBe('unlock');
    expect(loadedName()).toBe('midterm.tcexam');
    expect((byId('exam-gate-start') as HTMLButtonElement).disabled).toBe(true);
    const code = byId('exam-gate-code') as HTMLInputElement;
    code.value = CODE;
    code.dispatchEvent(new Event('input'));
    expect((byId('exam-gate-start') as HTMLButtonElement).disabled).toBe(false);
  });

  it('loads a file of its own exam in place and keeps it for a reload', async () => {
    const { gate, place } = gateAt(MIDTERM);
    void gate.prompt();
    await choose(midterm, 'again.tcexam');

    expect(loadedName()).toBe('again.tcexam');
    expect(place.keep).toHaveBeenCalledWith({ filename: 'again.tcexam', file: midterm });
    expect(place.moveTo).not.toHaveBeenCalled();
  });

  it('moves to the other workspace for another variant, and unloads the file it started with', async () => {
    const { gate, place } = gateAt(MIDTERM);
    void gate.prompt({ filename: 'midterm.tcexam', file: midterm });
    await choose(midtermB);

    expect(place.moveTo).toHaveBeenCalledWith(expect.anything(), examWorkspaceFor('midterm', 'B'));
    expect(place.keep).not.toHaveBeenCalled();
    expect(loadedName()).toBeNull();
  });

  it('never opens a legacy package in a workspace, even under the dev override', async () => {
    window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy');
    const legacy = await buildExamPackage(
      {
        formatVersion: 1,
        examId: 'midterm',
        problemId: 'p1',
        variant: null,
        kdf: { algorithm: 'argon2id', salt: 'ab'.repeat(16), params: KDF },
        ...SCHEDULE,
        allowed: { languages: ['c'] },
        keyId: 'author-test-1',
        algorithm: 'ECDSA-P256',
      },
      '# P1',
      CODE,
      { keyId: 'author-test-1', privateKey }
    );
    void gateAt(MIDTERM).gate.prompt();
    await choose(legacy);

    expect(rejection()).toBe('legacy-format');
  });
});
