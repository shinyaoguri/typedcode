// @vitest-environment happy-dom
/**
 * 配布のビュー (ADR-1445): 押す前から理由が出て直すと消えること、理由があっても押せて最終の判定は保存済みの内容で行うこと、
 * 鍵と監督コードの欄の出し入れと、値が DOM の属性へ出ないこと。封印と署名は distribution.test.ts が見るので、書き出しは
 * 授業の配布物で通す。
 */

import { CLASS_POLICY_PRESETS, EXAM_AUTHORITY_KEYS, type ExamAuthorityKey } from '@typedcode/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateAuthorityKey } from '../../authorityKey.js';
import { DEV_PROOF_SPEC_STORAGE_KEY } from '../../config/packageSpec.js';
import { WorkspaceChecks } from '../../verification/workspaceChecks.js';
import { MOODLE_SETTINGS, sebText } from '../../seb/__tests__/sebText.js';
import { FakeFileSystem } from '../../workspace/__tests__/fakeDirectoryHandle.js';
import { AuthorWorkspace } from '../../workspace/authorWorkspace.js';
import { MaterialFolder } from '../../workspace/materialFolder.js';
import { ExportCenter } from '../ExportCenter.js';

const EXAM = '中間.exam.yaml';
const CLASS = '授業.exam.yaml';
const FILES: Record<string, string> = {
  'max.problem.yaml': 'format: tc-problem/1\nid: max\ntitle: 最大値\nstatement: max.md\n',
  'max.md': '# 最大値\n',
  [EXAM]: 'format: tc-exam/1\nexamId: midterm\nkind: exam\nlanguages: [c]\nproblems: [max.problem.yaml]\n',
  [CLASS]:
    'format: tc-exam/2\nexamId: week-7\nkind: class\nlanguages: [c]\nproblems: [max.problem.yaml]\nclassPolicy: take-home\n',
};

const downloads: { name: string; text: Promise<string> }[] = [];
let blob: Blob | null = null;

async function setup(patch: Record<string, string | null> = {}) {
  const files = Object.fromEntries(
    Object.entries({ ...FILES, ...patch }).filter((entry): entry is [string, string] => entry[1] !== null)
  );
  const workspace = new AuthorWorkspace(new MaterialFolder(new FakeFileSystem('教材', files).root()));
  await workspace.refresh();
  const checks = new WorkspaceChecks(workspace);
  const host = {
    root: document.body,
    examFindings: (path: string) => checks.examFindings(path),
    openTarget: vi.fn(),
    saveAll: () => void workspace.saveAll(),
    newExam: vi.fn(),
    onTargetChange: vi.fn(),
  };
  const center = new ExportCenter(host);
  center.view.element.hidden = false;
  document.body.append(center.view.element);
  center.setWorkspace(workspace);
  checks.onChange(() => center.refresh());
  await checks.sync();
  return { workspace, center, host };
}

const q = <T extends HTMLElement = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const row = (path: string) => q(`[data-export-path="${path}"]`);
const reasons = () =>
  [...document.querySelectorAll<HTMLElement>('[data-export-reason]')].map((node) => node.dataset.exportReason);
const press = () => q('#author-build-btn').click();
const errorReason = () => q('#author-build-error').dataset.reason;

beforeEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  downloads.length = 0;
  vi.stubEnv('VITE_EDITOR_URL', 'https://typedcode.example');
  vi.spyOn(URL, 'createObjectURL').mockImplementation((value) => {
    blob = value as Blob;
    return 'blob:test';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ name: this.download, text: blob!.text() });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('export list', () => {
  it('lists every exam definition with its kind and marks the ones that cannot be exported', async () => {
    await setup({ '壊れた.exam.yaml': 'format: tc-exam/1\n' });
    const rows = [...document.querySelectorAll<HTMLElement>('[data-export-path]')];
    expect(rows.map(({ dataset }) => [dataset.exportPath, dataset.kind, dataset.blocked]).sort()).toEqual([
      [EXAM, 'exam', undefined],
      ['壊れた.exam.yaml', 'invalid', 'true'],
      [CLASS, 'class', undefined],
    ]);
  });

  it('offers only to create an exam when the folder has no exam definition', async () => {
    const { host } = await setup({ [EXAM]: null, [CLASS]: null });
    const buttons = [...document.querySelectorAll('button')].filter((node) => !node.closest('[hidden]'));
    buttons[0]?.click();
    expect([buttons.map((node) => node.dataset.action), host.newExam.mock.calls.length]).toEqual([['new-exam'], 1]);
  });

  it('shows the key and proctor code fields only while an exam is chosen', async () => {
    await setup();
    const hidden: boolean[] = [];
    for (const path of [EXAM, CLASS, EXAM]) {
      row(path).click();
      hidden.push(Boolean(q('#author-export-secrets').hidden));
    }
    expect(hidden).toEqual([false, true, false]);
  });
});

describe('reasons before exporting', () => {
  it('names the problem whose file is missing and opens its definition', async () => {
    const { host } = await setup({ 'max.md': null });
    const button = q('[data-export-reason="missing-file"]');
    button.click();
    expect([button.textContent?.includes('最大値'), button.dataset.problem, host.openTarget.mock.lastCall]).toEqual([
      true,
      'max.problem.yaml',
      [{ path: 'max.problem.yaml' }],
    ]);
  });

  it('shows an unsaved change until everything is saved from the view', async () => {
    const { workspace } = await setup();
    await workspace.open('max.md');
    workspace.setText('max.md', 'edited');
    const before = reasons();
    q('[data-action="save-all"]').click();
    await vi.waitFor(() => expect(reasons()).toEqual([]));
    expect(before).toEqual(['dirty']);
  });

  it('follows the definition while it is being typed', async () => {
    const { workspace } = await setup();
    row(CLASS).click();
    await workspace.open(CLASS);
    workspace.setText(CLASS, FILES[CLASS]!.replace('classPolicy: take-home\n', ''));
    expect(reasons()).toEqual(['dirty', 'no-policy']);
  });

  it('moves the focus to the export button when the focused reason is fixed', async () => {
    const { workspace } = await setup();
    await workspace.open('max.md');
    workspace.setText('max.md', 'edited');
    q('[data-export-reason="dirty"]').focus();
    await workspace.saveAll();
    expect(document.activeElement).toBe(q('#author-build-btn'));
  });

  it('leaves the export button pressable and judges the saved content when it is pressed', async () => {
    const { workspace } = await setup();
    row(CLASS).click();
    await workspace.open('max.md');
    workspace.setText('max.md', 'edited');
    press();
    await vi.waitFor(() => expect(errorReason()).toBe('dirty'));
    expect(downloads).toEqual([]);
  });
});

describe('Safe Exam Browser settings', () => {
  const notice = () => q('[data-export-seb-warnings]');
  const choosing = (settings: Parameters<typeof sebText>[0]) => ({
    [EXAM]: `${FILES[EXAM]}seb: quiz.seb\n`,
    'quiz.seb': sebText(settings),
  });

  it('counts the warnings of the chosen exam and opens its settings, without blocking the export', async () => {
    const { host } = await setup(choosing({ ...MOODLE_SETTINGS, allowUploads: false, allowScreenCapture: true }));
    row(EXAM).click();
    notice().click();
    expect([notice().hidden, notice().dataset.exportSebWarnings, reasons(), host.openTarget.mock.lastCall]).toEqual([
      false,
      '2',
      [],
      [{ path: EXAM, section: 'seb' }],
    ]);
  });

  it('shows no notice for a file without warnings', async () => {
    await setup(choosing(MOODLE_SETTINGS));
    row(EXAM).click();
    expect(notice().hidden).toBe(true);
  });

  it('counts the warnings of a class too, whatever the format of the exams is (#1051)', async () => {
    localStorage.setItem(DEV_PROOF_SPEC_STORAGE_KEY, 'legacy');
    await setup({
      [CLASS]: `${FILES[CLASS]}seb: quiz.seb\n`,
      'quiz.seb': sebText({ ...MOODLE_SETTINGS, allowUploads: false }),
    });
    row(CLASS).click();
    expect([notice().hidden, notice().dataset.exportSebWarnings]).toEqual([false, '1']);
    press();
    await vi.waitFor(() => expect(downloads.map(({ name }) => name)).toEqual(['week-7.tcclass']));
    expect(JSON.parse(await downloads[0]!.text)).toMatchObject({ schema: 'tcclass/4' });
  });

  it('gives an encrypted file as a reason not to export and opens the settings, not the file', async () => {
    const { host } = await setup({ ...choosing(MOODLE_SETTINGS), 'quiz.seb': 'pswd…' });
    row(EXAM).click();
    q('[data-export-reason="invalid-seb"]').click();
    expect([reasons(), host.openTarget.mock.lastCall]).toEqual([['invalid-seb'], [{ path: EXAM, section: 'seb' }]]);
  });

  it('writes the Config Key of the chosen file into the exam package', async () => {
    const { workspace } = await setup(choosing(MOODLE_SETTINGS));
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    row(EXAM).click();
    q<HTMLInputElement>('#author-keyid').value = 'exam-test';
    q<HTMLTextAreaElement>('#author-jwk').value = JSON.stringify(jwk);
    press();
    await vi.waitFor(() => expect(downloads.map(({ name }) => name)).toEqual(['midterm.tcexam']), 30_000);
    const [file] = workspace.index.sebFiles;
    expect(JSON.parse(await downloads[0]!.text).seb).toEqual({
      configKeys: [file?.status === 'ok' ? file.configKey : 'unreadable'],
    });
  }, 40_000);
});

describe('exporting', () => {
  it('exports the chosen class with the policy written in its definition', async () => {
    await setup();
    row(CLASS).click();
    press();
    await vi.waitFor(() => expect(downloads.map(({ name }) => name)).toEqual(['week-7.tcclass']));
    expect(JSON.parse(await downloads[0]!.text).policy).toEqual(CLASS_POLICY_PRESETS['take-home']);
  });

  it('refuses a class whose definition does not say how it is run', async () => {
    await setup({ [CLASS]: FILES[CLASS]!.replace('classPolicy: take-home\n', '') });
    row(CLASS).click();
    press();
    await vi.waitFor(() => expect(errorReason()).toBe('no-policy'));
  });

  it('refuses an exam whose hand-written variant cannot be used', async () => {
    await setup({ [EXAM]: `${FILES[EXAM]}variant: A/B\n` });
    row(EXAM).click();
    press();
    await vi.waitFor(() => expect(errorReason()).toBe('invalid-variant'));
  });

  it('moves the focus to the empty key field, and an empty key is not listed as a reason beforehand', async () => {
    await setup();
    row(EXAM).click();
    const before = reasons();
    q('#author-key-tab-generate').click();
    q<HTMLInputElement>('#author-keyid').value = 'exam-test';
    press();
    await vi.waitFor(() => expect(errorReason()).toBe('no-key'));
    expect([before, document.activeElement?.id, q('#author-key-pane-existing').hidden]).toEqual([
      [],
      'author-jwk',
      false,
    ]);
  });

  it('asks for no proctor code and says where to put the exam while an exam without one is chosen (#1624)', async () => {
    await setup({ [EXAM]: `${FILES[EXAM]}proctorCode: false\n`, 'b.exam.yaml': FILES[EXAM]! });
    const shown = ['b.exam.yaml', EXAM].map((path) => {
      row(path).click();
      return [!q('#author-token').closest('[hidden]'), !q('[data-note="no-proctor-code"]').closest('[hidden]')];
    });
    expect(shown).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it('refuses the public value of exams without a proctor code, however it is typed (#1624)', async () => {
    await setup();
    row(EXAM).click();
    q<HTMLInputElement>('#author-keyid').value = 'exam-test';
    q<HTMLTextAreaElement>('#author-jwk').value = '{}';
    q<HTMLInputElement>('#author-token').value = ' n0c-0de ';
    press();
    await vi.waitFor(() => expect(errorReason()).toBe('reserved-code'));
    expect([document.activeElement?.id, downloads]).toEqual(['author-token', []]);
  });

  it('forgets the error of the last press when another exam is chosen', async () => {
    await setup();
    row(EXAM).click();
    press();
    await vi.waitFor(() => expect(errorReason()).toBe('no-key'));
    row(CLASS).click();
    expect([q('#author-build-error').hidden, errorReason()]).toEqual([true, undefined]);
  });

  it('keeps the key and the proctor code out of the markup', async () => {
    const { center } = await setup();
    row(EXAM).click();
    q<HTMLTextAreaElement>('#author-jwk').value = 'JWK-SECRET';
    const code = q<HTMLInputElement>('#author-token').value;
    center.refresh();
    const { outerHTML } = document.documentElement;
    expect([code.length > 0, outerHTML.includes('JWK-SECRET'), outerHTML.includes(code)]).toEqual([true, false, false]);
  });
});

describe('keys that students cannot open the exam with (#1664)', () => {
  const registry = EXAM_AUTHORITY_KEYS as ExamAuthorityKey[];
  const registered = registry.length;
  afterEach(() => void registry.splice(registered));

  const noticeShown = () => !q('[data-note="key-unregistered"]').closest('[hidden]');
  function typeKeyId(value: string): void {
    const field = q<HTMLInputElement>('#author-keyid');
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('warns before the export while the keyId is not in the registry', async () => {
    registry.push((await generateAuthorityKey({ keyId: 'exam-registered' })).registryEntry);
    await setup();
    row(EXAM).click();
    const shown = ['', 'exam-registerd', ' exam-registered ', 'exam-other', ''].map((keyId) => {
      typeKeyId(keyId);
      return noticeShown();
    });
    expect(shown).toEqual([false, true, false, true, false]);
    typeKeyId('exam-other');
    row(CLASS).click();
    expect(noticeShown()).toBe(false);
  });

  it('warns about a key generated here, which is not registered yet', async () => {
    await setup();
    row(EXAM).click();
    q('#author-generate-key-btn').click();
    await vi.waitFor(() => expect(q<HTMLInputElement>('#author-keyid').value).not.toBe(''));
    expect(noticeShown()).toBe(true);
  });

  it('still exports the exam, and says in the result whether students can open it', async () => {
    const [key, other] = await Promise.all(
      ['exam-registered', 'exam-other'].map((keyId) => generateAuthorityKey({ keyId }))
    );
    registry.push(key!.registryEntry);
    await setup({ [EXAM]: `${FILES[EXAM]}proctorCode: false\n` });
    row(EXAM).click();
    const results: (string | undefined)[] = [];
    for (const [keyId, jwk] of [
      [key!.keyId, key!.privateJwk],
      [other!.keyId, other!.privateJwk],
      [key!.keyId, other!.privateJwk],
    ] as const) {
      typeKeyId(keyId);
      q<HTMLTextAreaElement>('#author-jwk').value = JSON.stringify(jwk);
      press();
      await vi.waitFor(() => expect(document.querySelector('#author-result-overlay')).not.toBeNull(), 30_000);
      results.push(document.querySelector<HTMLElement>('[data-key-trust]')?.dataset.keyTrust);
      q('#author-result-close').click();
      await vi.waitFor(() => expect(q('#author-build-btn').getAttribute('aria-disabled')).toBe('false'));
    }
    expect(results).toEqual([undefined, 'unregistered', 'rejected']);
    expect(downloads).toHaveLength(3);
  }, 60_000);
});
