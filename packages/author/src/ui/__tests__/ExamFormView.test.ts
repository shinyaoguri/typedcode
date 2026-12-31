// @vitest-environment happy-dom
/**
 * 試験の設定のフォーム (ADR-1445): 操作が文書のテキストに書かれること、種類と形式に合わない節と欄を出さないこと、
 * 打っている欄を書き換えないこと、`.seb` の選び方と警告 (#1605)。教材フォルダは fake のフォルダを包んだ本物の `AuthorWorkspace`。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEV_PROOF_SPEC_STORAGE_KEY } from '../../config/packageSpec.js';
import { MOODLE_SETTINGS, sebText } from '../../seb/__tests__/sebText.js';
import { FakeFileSystem } from '../../workspace/__tests__/fakeDirectoryHandle.js';
import { AuthorWorkspace } from '../../workspace/authorWorkspace.js';
import { parseExamDefinition } from '../../workspace/definitions.js';
import { MaterialFolder } from '../../workspace/materialFolder.js';
import { focusExamSection, mountExamForm } from '../ExamFormView.js';

const PATH = '中間.exam.yaml';
const text = (kind: 'exam' | 'class', rest = '') =>
  `format: tc-exam/1\nexamId: midterm\nkind: ${kind}\nlanguages: [c]\nproblems: []\n${rest}`;

async function mount(content = text('exam'), files: Record<string, string> = {}) {
  const workspace = new AuthorWorkspace(
    new MaterialFolder(new FakeFileSystem('教材', { [PATH]: content, ...files }).root())
  );
  await workspace.refresh();
  await workspace.open(PATH);
  const host = document.createElement('div');
  document.body.append(host);
  const openExport = vi.fn();
  const importFile = vi.fn(async (_file: File, _folder: string): Promise<string | null> => null);
  const view = mountExamForm({ path: PATH, host, workspace, setView: () => undefined, openExport, importFile });
  workspace.onChange(() => view.update());
  const definition = () => {
    const parsed = parseExamDefinition(workspace.document(PATH)!.text);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    return parsed.value;
  };
  return { workspace, host, openExport, importFile, definition };
}

const q = <T extends HTMLElement = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const field = (name: string) => q<HTMLInputElement>(`[data-field="${name}"]`);

function choose(name: string, value: string): void {
  field(name).value = value;
  field(name).dispatchEvent(new Event('change', { bubbles: true }));
}

function type(name: string, value: string): void {
  field(name).focus();
  field(name).value = value;
  field(name).dispatchEvent(new Event('input', { bubbles: true }));
}

const shown = (attribute: 'examSection' | 'examToc') =>
  [...document.querySelectorAll<HTMLElement>(attribute === 'examToc' ? '[data-exam-toc]' : '[data-exam-section]')]
    .filter((node) => !node.hidden)
    .map((node) => node.dataset[attribute]);
const notes = () =>
  [...document.querySelectorAll<HTMLElement>('[data-note]')]
    .filter((node) => !node.closest('[hidden]'))
    .map((node) => node.dataset.note);

beforeEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.stubEnv('VITE_EDITOR_URL', 'https://typedcode.example');
});
afterEach(() => vi.unstubAllEnvs());

describe('exam settings sections', () => {
  it('shows an exam Safe Exam Browser, the input conditions and the variant but not how a class is run', async () => {
    await mount();
    const sections = ['basic', 'problems', 'seb', 'input', 'variant'];
    expect([shown('examSection'), shown('examToc')]).toEqual([sections, sections]);
  });

  it('shows a class how it is run, Safe Exam Browser and the typing aids but not the pasting condition or the variant', async () => {
    await mount(text('class'));
    const sections = ['basic', 'problems', 'policy', 'seb', 'input'];
    expect([shown('examSection'), shown('examToc'), field('external-text').closest('[hidden]') !== null]).toEqual([
      sections,
      sections,
      true,
    ]);
  });

  it('shows no conditions for an exam in the legacy format, which cannot carry them', async () => {
    localStorage.setItem(DEV_PROOF_SPEC_STORAGE_KEY, 'legacy');
    await mount();
    expect(shown('examSection')).toEqual(['basic', 'problems']);
  });

  it('moves the focus to the heading of the section chosen in the contents', async () => {
    await mount();
    q('[data-exam-toc="variant"]').click();
    expect(document.activeElement).toBe(q('[data-exam-section="variant"] > h3'));
  });

  it('does not move the focus to a section that the kind does not have', async () => {
    const { host } = await mount();
    field('exam-id').focus();
    focusExamSection(host, 'policy');
    expect(document.activeElement).toBe(field('exam-id'));
  });
});

describe('exam settings fields', () => {
  it('writes the chosen conditions into the definition', async () => {
    const { definition } = await mount();
    choose('external-text', 'deny');
    choose('assist', 'specified');
    q('input[data-assist="completion"]').click();
    type('variant', 'B');
    const { input, variant } = definition();
    expect([input, variant]).toEqual([
      { externalText: 'deny', assist: { completion: false, brackets: true, indent: true } },
      'B',
    ]);
  });

  it('writes the chosen policy of a class and clears it when none is chosen', async () => {
    const { definition } = await mount(text('class'));
    choose('class-policy', 'take-home');
    const chosen = definition().classPolicy;
    choose('class-policy', '');
    expect([chosen, definition().classPolicy]).toEqual(['take-home', undefined]);
  });

  it('marks a variant that cannot be used and leaves the definition as it was', async () => {
    const { definition } = await mount(text('exam', 'variant: B\n'));
    type('variant', 'A/B');
    expect([field('variant').getAttribute('aria-invalid'), field('variant').value, definition().variant]).toEqual([
      'true',
      'A/B',
      'B',
    ]);
  });

  it('marks a hand-written variant that cannot be used as soon as the settings open', async () => {
    await mount(text('exam', 'variant: A/B\n'));
    expect([field('variant').value, field('variant').getAttribute('aria-invalid')]).toEqual(['A/B', 'true']);
  });

  it('keeps the same input element and what is typed in it while the definition changes', async () => {
    const { definition } = await mount();
    const before = field('languages');
    type('languages', 'c, python,');
    expect([field('languages') === before, before.value, definition().languages]).toEqual([
      true,
      'c, python,',
      ['c', 'python'],
    ]);
  });

  it('shows the values that were changed in the text', async () => {
    const { workspace } = await mount();
    workspace.setText(PATH, text('exam', 'input: { externalText: allow, assist: { indent: false } }\nvariant: C\n'));
    expect([
      field('external-text').value,
      field('assist').value,
      q<HTMLInputElement>('input[data-assist="indent"]').checked,
      field('variant').value,
    ]).toEqual(['allow', 'specified', false, 'C']);
  });
});

describe('exam settings proctor code (#1624)', () => {
  const offered = () => field('proctor-code').closest('[hidden]') === null;

  it('uses a code by default, and leaving it out writes the definition and says where to put the exam', async () => {
    const { definition } = await mount();
    const before = [field('proctor-code').value, notes()];
    choose('proctor-code', 'none');
    expect([before, definition().proctorCode, notes()]).toEqual([['required', []], false, ['no-proctor-code']]);
    choose('proctor-code', 'required');
    expect([definition().proctorCode, notes()]).toEqual([undefined, []]);
  });

  it('is not offered for a class or for the legacy format, which cannot leave the code out', async () => {
    await mount(text('class', 'proctorCode: false\n'));
    const offeredForClass = offered();
    document.body.replaceChildren();
    localStorage.setItem(DEV_PROOF_SPEC_STORAGE_KEY, 'legacy');
    await mount(text('exam', 'proctorCode: false\n'));
    expect([offeredForClass, offered(), notes()]).toEqual([false, false, []]);
  });
});

describe('exam settings notes', () => {
  it.each([
    ['', []],
    ['seb: quiz.seb\n', ['seb-separate']],
    ['seb: quiz.seb\ninput: { externalText: allow }\n', []],
    ['input: { externalText: deny }\n', ['accommodation']],
    ['input: { assist: { indent: false } }\n', ['accommodation']],
  ])('shows an exam with %j the notes %j', async (conditions, expected) => {
    await mount(text('exam', conditions));
    expect(notes()).toEqual(expected);
  });

  it('shows a class with an aid turned off only the note for a class', async () => {
    await mount(text('class', 'input: { externalText: deny, assist: { indent: false } }\n'));
    expect(notes()).toEqual(['accommodation-class']);
  });

  it.each([
    ['classroom', ['seb-omits-recording']],
    ['take-home', []],
  ])('tells a %s class what Safe Exam Browser leaves out with %j (#1051)', async (policy, expected) => {
    await mount(text('class', `classPolicy: ${policy}\nseb: quiz.seb\n`));
    expect(notes()).toEqual(expected);
  });
});

describe('exam settings Safe Exam Browser', () => {
  const FILES = {
    'quiz.seb': sebText(MOODLE_SETTINGS),
    '設定/手動.seb': sebText({ ...MOODLE_SETTINGS, allowUploads: false }),
    '暗号.seb': 'pswd…',
  };
  const seb = () => q<HTMLSelectElement>('[data-field="seb"]');
  const summary = () => q('[data-seb-summary]');
  const warnings = () =>
    [...document.querySelectorAll<HTMLElement>('[data-seb-warning]')].map((node) => node.dataset.sebWarning);
  const invalid = () => seb().getAttribute('aria-invalid');

  it('offers every .seb file in the folder and not choosing one', async () => {
    await mount(text('exam'), FILES);
    expect([[...seb().options].map(({ value }) => value), seb().value]).toEqual([
      ['', 'quiz.seb', '暗号.seb', '設定/手動.seb'],
      '',
    ]);
  });

  it('writes the chosen file and removes it when none is chosen', async () => {
    const { definition } = await mount(text('exam'), FILES);
    choose('seb', '設定/手動.seb');
    const chosen = definition().seb;
    choose('seb', '');
    expect([chosen, definition().seb]).toEqual(['設定/手動.seb', undefined]);
  });

  it('shows the start URL host and the first digits of the Config Key, and no warning for a Moodle file', async () => {
    const { workspace } = await mount(text('exam', 'seb: quiz.seb\n'), FILES);
    const file = workspace.index.sebFiles.find(({ path }) => path === 'quiz.seb');
    const key = file?.status === 'ok' ? file.configKey.slice(0, 8) : 'unreadable';
    expect([
      summary().dataset.configKey,
      summary().dataset.startHost,
      summary().textContent?.includes(key),
      warnings(),
      invalid(),
    ]).toEqual([key, 'moodle.example.ac.jp', true, [], null]);
  });

  it('follows the choice with the warnings of the file', async () => {
    await mount(text('exam', 'seb: quiz.seb\n'), FILES);
    choose('seb', '設定/手動.seb');
    expect(warnings()).toEqual(['uploads']);
  });

  it('marks an encrypted file and shows neither a key nor warnings', async () => {
    await mount(text('exam', 'seb: 暗号.seb\n'), FILES);
    expect([invalid(), summary().hidden, warnings()]).toEqual(['true', true, []]);
  });

  it('keeps a reference to a missing file chosen and marks it', async () => {
    const { definition } = await mount(text('exam', 'seb: 無い.seb\n'), FILES);
    expect([seb().value, invalid(), definition().seb]).toEqual(['missing:無い.seb', 'true', '無い.seb']);
  });

  const pick = (file: File): void => {
    const input = q<HTMLInputElement>('[data-exam-section="seb"] input[type="file"]');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  it('imports a file next to the exam and chooses it', async () => {
    const { importFile, definition } = await mount(text('exam'), FILES);
    importFile.mockResolvedValue('quiz.seb');
    const file = new File(['x'], 'quiz.seb');
    pick(file);
    await vi.waitFor(() => expect(definition().seb).toBe('quiz.seb'));
    expect(importFile.mock.calls).toEqual([[file, '']]);
  });

  it('keeps the choice when the import is cancelled', async () => {
    const { importFile, definition } = await mount(text('exam', 'seb: quiz.seb\n'), FILES);
    pick(new File(['x'], '暗号.seb'));
    await importFile.mock.results[0]!.value;
    expect(definition().seb).toBe('quiz.seb');
  });
});

it('the export button at the top asks for the export view', async () => {
  const { openExport } = await mount();
  q('[data-action="open-export"]').click();
  expect(openExport).toHaveBeenCalledOnce();
});
