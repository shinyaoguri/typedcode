/**
 * 試験定義 (`*.exam.yaml`) の設定のフォーム (#797 / ADR-1445)。エディタ群の表示 `form` (`documentViews.ts`)。
 *
 * - 左に目次、右に「見出し / 説明 / 入力」を並べた設定の画面。節は 基本・出題する問題・実施のしかた (授業だけ)・
 *   Safe Exam Browser (試験だけ)・入力の条件・配布物の区分 (試験だけ)。目次は節の見出しへ移るだけで、種類に合わない節は
 *   目次からも消す
 * - 操作は文書の編集として扱う: `applyExamFormOp` で作った新しいテキストを `AuthorWorkspace.setText` に渡す
 *   (未保存の印・保存・競合は他の文書と同じ。コメントと未知のキーは残る)
 * - 入力欄は作り直さず、打っている欄は書き換えない (フォーカス・カーソル・IME の変換を保つ)
 * - 並べ替えは行の 上へ / 下へ ボタン (キーボード) と、行のドラッグの両方。操作の後は同じ行のボタンへフォーカスを戻す
 * - YAML が読めないときは理由を出し、テキストの表示に切り替えるボタンを出す
 * - Safe Exam Browser (#1605) は、教材フォルダの `.seb` から選ぶ。読んだ結果と警告は `workspace/examSeb.ts` が決め、ここは出すだけ
 * - 署名鍵と監督コードはここに出さない (配布のビューの入力欄だけに置く)。監督コードを使うかどうかだけを選ぶ (試験だけ。ADR-1624)
 * - 状態契約: `[data-exam-form]` に `data-state` (`ok` / `invalid`)。節は `[data-exam-section]` (`basic` / `problems` /
 *   `policy` / `seb` / `input` / `variant`)、目次は `button[data-exam-toc]` (同じ値)。入力欄は `[data-field]` = `exam-id` / `kind` /
 *   `languages` / `proctor-code` (`required` / `none`) / `seb` / `external-text` / `assist` / `class-policy` / `variant` と、補助の項目 `input[data-assist]`
 *   (`completion` / `brackets` / `indent`)。使えない値の欄は `aria-invalid="true"`。案内は `[data-note]`
 *   (`no-proctor-code` / `accommodation` / `accommodation-class` / `seb-separate` / `seb-omits-recording`)。`seb` の値は `.seb` のパス (指定しないなら空文字、
 *   見つからない参照は `missing:<参照>`)、取り込むボタンは `data-action="import-seb"`、読めた `.seb` の
 *   `[data-seb-summary]` に `data-config-key` (先頭 8 桁)・`data-start-host`、警告は `li[data-seb-warning]`
 *   (`SebWarningKind`。`url-filter` は `data-hosts` も)。先頭の `data-action="open-export"` は配布のビューを開く。
 *   採用した行 `[data-exam-problem="<問題定義のパス>"]` (参照が解決できなければ参照の綴り) に `data-index`・`data-state`
 *   (`ok` / `missing` / `invalid`)・欠損なら `data-missing="true"`、行の操作は `data-action` = `move-up` / `move-down` /
 *   `remove`。未採用の行 `[data-available-problem="<パス>"]` の操作は `data-action="adopt"`
 *
 * 教材の文字列 (名前・パス) は textContent で入れる。
 */

import { CAN_SET_INPUT_CONDITIONS, resolvePackageFormat } from '../config/packageSpec.js';
import { t } from '../i18n/index.js';
import {
  inputConditionNotes,
  type InputConditionChoice,
  parseVariant,
  toClassAssist,
  toPackageInput,
  UNSPECIFIED_INPUT,
} from '../inputConditions.js';
import type { SebWarning } from '../seb/sebWarnings.js';
import { isSebPath, SEB_FILE_SUFFIX } from '../workspace/authorWorkspace.js';
import { type ExamDefinition, parseExamDefinition } from '../workspace/definitions.js';
import {
  type AdoptedProblem,
  applyExamFormOp,
  type ExamFormModel,
  type ExamFormOp,
  examFormModel,
  parseLanguageList,
} from '../workspace/examForm.js';
import { type ExamSeb, examSeb } from '../workspace/examSeb.js';
import type { ExamSection } from '../workspace/exportReasons.js';
import { parentPath } from '../workspace/paths.js';
import type { ViewContext, ViewInstance } from './documentViews.js';
import { el, iconButton } from './dom.js';
import { describeSebError, describeSebWarning } from './messages.js';

/** 行のドラッグに載せるデータの種類。この画面だけのもの */
const ROW_DRAG_TYPE = 'application/x-typedcode-exam-row';

const SECTIONS: readonly ExamSection[] = ['basic', 'problems', 'policy', 'seb', 'input', 'variant'];

const ASSISTS = ['completion', 'brackets', 'indent'] as const;

/** Config Key のうち画面に出す桁数 (取り違えに気づければよい) */
const CONFIG_KEY_DIGITS = 8;

/** フォームごとの id の接頭辞 (同じ試験を左右の群で開いても、欄と見出しの対応を取り違えない) */
let formCount = 0;

function textInput(field: string): HTMLInputElement {
  const input = el('input', 'text-input');
  input.type = 'text';
  input.dataset.field = field;
  input.autocomplete = 'off';
  input.spellcheck = false;
  return input;
}

function choice(field: string, options: readonly (readonly [value: string, label: string])[]): HTMLSelectElement {
  const select = el('select', 'text-input');
  select.dataset.field = field;
  for (const [value, label] of options) {
    const option = el('option', undefined, label);
    option.value = value;
    select.append(option);
  }
  return select;
}

/** 使えない値の知らせ。欄と `aria-describedby` でつなぎ、`show` で出し入れする (文は `message` で差し替えられる) */
function fieldError(
  input: HTMLInputElement | HTMLSelectElement,
  text = ''
): { element: HTMLElement; show: (invalid: boolean, message?: string) => void } {
  const element = el('p', 'author-exam-field-error', text);
  element.hidden = true;
  return {
    element,
    show: (invalid, message = text) => {
      element.textContent = message;
      element.hidden = !invalid;
      if (invalid) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    },
  };
}

function hint(text: string, note?: string): HTMLElement {
  const node = el('p', 'author-hint', text);
  if (note) node.dataset.note = note;
  return node;
}

/** 試験の設定の節へ移る (節の見出しにフォーカスを置く)。種類に合わず隠れている節なら何もしない */
export function focusExamSection(host: HTMLElement, section: ExamSection): void {
  const target = host.querySelector<HTMLElement>(`[data-exam-section="${section}"]:not([hidden]) > h3`);
  target?.focus();
  target?.scrollIntoView?.({ block: 'start' });
}

/** 見出しと値の 1 組 */
function fact(name: string, value: HTMLElement): HTMLElement[] {
  const description = el('dd');
  description.append(value);
  return [el('dt', undefined, name), description];
}

function sebWarningRow(warning: SebWarning): HTMLLIElement {
  const row = el('li', 'author-seb-warning');
  row.dataset.sebWarning = warning.kind;
  if (warning.kind === 'url-filter') row.dataset.hosts = warning.hosts.join(' ');
  const icon = el('i', 'codicon codicon-warning');
  icon.setAttribute('aria-hidden', 'true');
  row.append(icon, el('span', undefined, describeSebWarning(warning)));
  return row;
}

/** `.seb` を使えない理由。使えるか、指定していなければ null */
function sebErrorText(seb: ExamSeb): string | null {
  switch (seb.state) {
    case 'missing':
      return t('author.exam.sebMissing');
    case 'unreadable':
      return t('author.notices.readFailed', { path: seb.path });
    case 'invalid':
      return describeSebError(seb.error);
    default:
      return null;
  }
}

/** 値を変えたときに出る案内を、読み上げにも伝える */
function live(...notes: HTMLElement[]): HTMLElement {
  const region = el('div');
  region.setAttribute('aria-live', 'polite');
  region.append(...notes);
  return region;
}

export function mountExamForm(context: ViewContext): ViewInstance {
  const { host, path, workspace } = context;
  const idPrefix = `author-exam-form-${++formCount}`;
  const root = el('div', 'author-exam-form');
  root.dataset.examForm = '';

  // 先頭: 見出しと「配布物を書き出す」
  const bar = el('div', 'author-exam-bar');
  const openExport = el('button', 'btn btn-secondary', t('author.exam.openExport'));
  openExport.type = 'button';
  openExport.dataset.action = 'open-export';
  openExport.addEventListener('click', () => context.openExport());
  bar.append(el('h2', 'author-exam-title', t('author.exam.settings')), openExport);

  // 読めないときの案内
  const invalid = el('div', 'author-exam-invalid');
  invalid.setAttribute('role', 'alert');
  const invalidText = el('p', 'author-error', t('author.exam.invalidDefinition'));
  const invalidIssues = el('ul', 'author-exam-issues');
  const openText = el('button', 'btn btn-secondary', t('author.exam.openText'));
  openText.type = 'button';
  openText.dataset.action = 'view-edit';
  openText.addEventListener('click', () => context.setView('edit'));
  invalid.append(invalidText, invalidIssues, openText);

  // 目次と節
  const fields = el('div', 'author-exam-fields');
  const toc = el('nav', 'author-exam-toc');
  toc.setAttribute('aria-label', t('author.exam.toc'));
  const body = el('div', 'author-exam-sections');
  const sections = {} as Record<ExamSection, HTMLElement>;
  const tocItems = {} as Record<ExamSection, HTMLButtonElement>;
  for (const name of SECTIONS) {
    const label = t(`author.exam.sections.${name}`);
    const heading = el('h3', 'author-exam-section-title', label);
    heading.tabIndex = -1;
    // 名前を付けた region にはしない (エクスプローラーの「問題」などと同じ名前のランドマークになる)。移動は見出しと目次で足りる
    const section = el('div', 'author-exam-section');
    section.dataset.examSection = name;
    section.append(heading);
    const item = el('button', 'author-exam-toc-item', label);
    item.type = 'button';
    item.dataset.examToc = name;
    item.addEventListener('click', () => focusExamSection(root, name));
    sections[name] = section;
    tocItems[name] = item;
  }
  toc.append(...SECTIONS.map((name) => tocItems[name]));
  body.append(...SECTIONS.map((name) => sections[name]));
  fields.append(toc, body);

  /** 設定 1 つ (見出し / 説明 / 入力)。`extra` は入力の下に出すもの */
  const setting = (
    title: string,
    description: string,
    control: HTMLInputElement | HTMLSelectElement,
    ...extra: HTMLElement[]
  ): HTMLElement => {
    const id = `${idPrefix}-${control.dataset.field}`;
    control.id = id;
    const label = el('label', 'author-field-label', title);
    label.htmlFor = id;
    const text = hint(description);
    text.id = `${id}-description`;
    const described = [text, ...extra.filter(({ className }) => className === 'author-exam-field-error')];
    described.forEach((node, i) => {
      node.id ||= `${id}-error-${i}`;
    });
    control.setAttribute('aria-describedby', described.map((node) => node.id).join(' '));
    const item = el('div', 'author-setting');
    item.append(label, text, control, ...extra);
    return item;
  };

  // 基本
  const examId = textInput('exam-id');
  const examIdError = fieldError(examId, t('author.exam.fieldInvalid'));
  const kind = choice('kind', [
    ['exam', t('author.exam.kindExam')],
    ['class', t('author.exam.kindClass')],
  ]);
  const languages = textInput('languages');
  languages.placeholder = 'c, python';
  const proctorCode = choice('proctor-code', [
    ['required', t('author.exam.proctorCodeRequired')],
    ['none', t('author.exam.proctorCodeNone')],
  ]);
  const noProctorCode = hint(t('author.token.omittedNotice'), 'no-proctor-code');
  const proctorCodeSetting = setting(
    t('author.token.label'),
    t('author.exam.proctorCodeHint'),
    proctorCode,
    live(noProctorCode)
  );
  sections.basic.append(
    setting(t('author.exam.examId'), t('author.exam.examIdHint'), examId, examIdError.element),
    setting(t('author.exam.kind'), t('author.exam.kindHint'), kind),
    setting(t('author.exam.languages'), t('author.exam.languagesHint'), languages),
    proctorCodeSetting
  );

  // 出題する問題
  const adoptedHeading = el('h4', 'author-exam-heading', t('author.exam.adopted'));
  const dragHint = hint(t('author.exam.dragHint'));
  const adoptedList = el('ol', 'author-exam-list');
  adoptedList.dataset.list = 'adopted';
  // 行が無くなったときのフォーカスの戻り先
  adoptedList.tabIndex = -1;
  adoptedList.setAttribute('aria-label', t('author.exam.adopted'));
  const adoptedEmpty = el('p', 'author-explorer-empty', t('author.exam.noAdopted'));
  const availableHeading = el('h4', 'author-exam-heading', t('author.exam.available'));
  const availableList = el('ul', 'author-exam-list');
  availableList.dataset.list = 'available';
  const availableEmpty = el('p', 'author-explorer-empty', t('author.exam.noAvailable'));
  sections.problems.append(
    adoptedHeading,
    dragHint,
    adoptedEmpty,
    adoptedList,
    availableHeading,
    availableEmpty,
    availableList
  );

  // 実施のしかた (授業だけ。#645)。既定は当てず、選んでいないことを欄に出す
  const classPolicy = choice('class-policy', [
    ['', t('author.exam.policyUnset')],
    ['classroom', t('author.exam.policyClassroom')],
    ['take-home', t('author.exam.policyTakeHome')],
  ]);
  const policyEffect = hint('');
  sections.policy.append(setting(t('author.exam.policy'), t('author.exam.policyHint'), classPolicy, policyEffect));

  // Safe Exam Browser (#1605。授業は #1051)
  const seb = choice('seb', []);
  const sebError = fieldError(seb);
  const sebOmitsRecording = hint(t('author.exam.noteSebOmitsRecording'), 'seb-omits-recording');
  const importSeb = el('button', 'btn btn-secondary', t('author.exam.sebImport'));
  importSeb.type = 'button';
  importSeb.dataset.action = 'import-seb';
  const sebFile = el('input');
  sebFile.type = 'file';
  sebFile.accept = SEB_FILE_SUFFIX;
  sebFile.hidden = true;
  const sebSummary = el('dl', 'author-meta');
  sebSummary.dataset.sebSummary = '';
  const sebStartHost = el('span');
  const sebConfigKey = el('code');
  sebSummary.append(
    ...fact(t('author.exam.sebStartHost'), sebStartHost),
    ...fact(t('author.exam.sebConfigKey'), sebConfigKey)
  );
  const sebWarnings = el('div');
  const sebWarningList = el('ul', 'author-seb-warnings');
  sebWarnings.append(el('h4', 'author-exam-heading', t('author.exam.sebWarnings')), sebWarningList);
  sections.seb.append(
    setting(
      t('author.exam.seb'),
      t('author.exam.sebHint'),
      seb,
      sebError.element,
      importSeb,
      sebFile,
      live(sebSummary, sebOmitsRecording, sebWarnings)
    )
  );

  // 入力の条件 (貼り付けは試験だけ、補助は両方。#1321 / #1315)
  const externalText = choice('external-text', [
    ['unspecified', t('author.exam.externalTextUnspecified')],
    ['allow', t('author.exam.externalTextAllow')],
    ['deny', t('author.exam.externalTextDeny')],
  ]);
  const sebSeparate = hint(t('author.exam.noteSebSeparate'), 'seb-separate');
  const externalTextSetting = setting(
    t('author.exam.externalText'),
    t('author.exam.externalTextHint'),
    externalText,
    live(sebSeparate)
  );
  const assist = choice('assist', [
    ['unspecified', t('author.exam.assistUnspecified')],
    ['specified', t('author.exam.assistSpecified')],
  ]);
  const assistItems = el('div', 'author-assist-items');
  assistItems.setAttribute('role', 'group');
  assistItems.setAttribute('aria-label', t('author.exam.assist'));
  const assistBoxes = ASSISTS.map((name) => {
    const box = el('input');
    box.type = 'checkbox';
    box.dataset.assist = name;
    const label = el('label', 'author-check');
    label.append(box, el('span', undefined, t(`author.exam.assists.${name}`)));
    assistItems.append(label);
    return { name, box };
  });
  const accommodation = hint(t('author.exam.noteAccommodation'), 'accommodation');
  const accommodationClass = hint(t('author.exam.noteAccommodationClass'), 'accommodation-class');
  sections.input.append(
    externalTextSetting,
    setting(t('author.exam.assist'), t('author.exam.assistHint'), assist, assistItems),
    live(accommodation, accommodationClass)
  );

  // 配布物の区分 (試験だけ。#1321)
  const variant = textInput('variant');
  const variantError = fieldError(variant, t('author.exam.variantInvalid'));
  sections.variant.append(
    setting(t('author.exam.variant'), t('author.exam.variantHint'), variant, variantError.element)
  );

  root.append(bar, invalid, fields);
  host.replaceChildren(root);

  let signature = '';
  let sebSignature = '';
  let dragFrom: number | null = null;

  /** 操作を当てる。当てられなければ false */
  const apply = (op: ExamFormOp): boolean => {
    const doc = workspace.document(path);
    if (!doc) return false;
    const result = applyExamFormOp(path, doc.text, op);
    if (!result.ok) return false;
    workspace.setText(path, result.text);
    return true;
  };

  /** 操作の後、同じ行 (無ければ同じ位置の行) のボタンへフォーカスを戻す */
  const refocus = (list: HTMLElement, rowSelector: string, index: number, action: string): void => {
    const rows = [...list.querySelectorAll<HTMLElement>(':scope > li')];
    const row = list.querySelector<HTMLElement>(rowSelector) ?? rows[Math.min(index, rows.length - 1)];
    const buttons = [...(row?.querySelectorAll<HTMLButtonElement>('button') ?? [])].filter((b) => !b.disabled);
    const target = buttons.find((b) => b.dataset.action === action) ?? buttons[0];
    if (target) target.focus();
    else list.parentElement?.querySelector<HTMLElement>('[data-list="adopted"]')?.focus();
  };

  examId.addEventListener('input', () => {
    examIdError.show(!apply({ kind: 'set-exam-id', examId: examId.value.trim() }));
  });
  kind.addEventListener('change', () => {
    apply({ kind: 'set-kind', examKind: kind.value === 'class' ? 'class' : 'exam' });
  });
  languages.addEventListener('input', () => {
    apply({ kind: 'set-languages', languages: parseLanguageList(languages.value) });
  });
  proctorCode.addEventListener('change', () => {
    apply({ kind: 'set-proctor-code', required: proctorCode.value !== 'none' });
  });

  classPolicy.addEventListener('change', () => {
    const { value } = classPolicy;
    apply({ kind: 'set-class-policy', classPolicy: value === 'classroom' || value === 'take-home' ? value : null });
  });
  seb.addEventListener('change', () => {
    apply({ kind: 'set-seb', path: seb.value || null });
  });
  importSeb.addEventListener('click', () => sebFile.click());
  sebFile.addEventListener('change', () => {
    const file = sebFile.files?.[0];
    if (!file) return;
    void context.importFile(file, parentPath(path)).then((imported) => {
      // 同じファイルをもう 1 度選んでも change が来るようにする
      sebFile.value = '';
      if (imported !== null) apply({ kind: 'set-seb', path: imported });
    });
  });
  externalText.addEventListener('change', () => {
    const { value } = externalText;
    apply({
      kind: 'set-input',
      input: { externalText: value === 'allow' || value === 'deny' ? value : 'unspecified' },
    });
  });
  const applyAssist = (): void => {
    const on = (name: (typeof ASSISTS)[number]) => assistBoxes.find((item) => item.name === name)!.box.checked;
    apply({
      kind: 'set-input',
      input: {
        assist:
          assist.value === 'specified'
            ? { completion: on('completion'), brackets: on('brackets'), indent: on('indent') }
            : 'unspecified',
      },
    });
  };
  assist.addEventListener('change', applyAssist);
  assistItems.addEventListener('change', applyAssist);
  variant.addEventListener('input', () => {
    variantError.show(!apply({ kind: 'set-variant', variant: variant.value }));
  });

  adoptedList.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
    const row = button?.closest<HTMLElement>('li[data-index]');
    if (!button || !row) return;
    const index = Number(row.dataset.index);
    const action = button.dataset.action!;
    const selector = `li[data-exam-problem="${CSS.escape(row.dataset.examProblem ?? '')}"]`;
    if (action === 'move-up') apply({ kind: 'move', from: index, to: index - 1 });
    else if (action === 'move-down') apply({ kind: 'move', from: index, to: index + 1 });
    else if (action === 'remove') apply({ kind: 'remove', index });
    else return;
    refocus(adoptedList, action === 'remove' ? ':scope > li:not(*)' : selector, index, action);
  });
  availableList.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action="adopt"]');
    const row = button?.closest<HTMLElement>('li[data-available-problem]');
    if (!button || !row) return;
    const index = [...availableList.children].indexOf(row);
    if (apply({ kind: 'adopt', problemPath: row.dataset.availableProblem! })) {
      refocus(availableList, ':scope > li:not(*)', index, 'adopt');
    }
  });

  // ドラッグで並べ替え (キーボードは上へ / 下へ のボタン)
  adoptedList.addEventListener('dragstart', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('li[data-index]');
    if (!row) return;
    dragFrom = Number(row.dataset.index);
    // 並べ替えは dragFrom で動き、この値は読まない。データの無いドラッグを始めないブラウザがあるので入れる。
    // text/plain にすると、隣のエディタや入力欄へ落としたときに文書に入る
    e.dataTransfer?.setData(ROW_DRAG_TYPE, row.dataset.index!);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    row.classList.add('dragging');
  });
  adoptedList.addEventListener('dragover', (e) => {
    if (dragFrom === null) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>('li[data-index]');
    if (!row) return;
    e.preventDefault();
    for (const item of adoptedList.querySelectorAll('.drop-target')) item.classList.remove('drop-target');
    row.classList.add('drop-target');
  });
  adoptedList.addEventListener('drop', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('li[data-index]');
    const from = dragFrom;
    dragFrom = null;
    if (!row || from === null) return;
    e.preventDefault();
    const to = Number(row.dataset.index);
    if (to !== from) apply({ kind: 'move', from, to });
  });
  adoptedList.addEventListener('dragend', () => {
    dragFrom = null;
    for (const item of adoptedList.querySelectorAll('.dragging, .drop-target')) {
      item.classList.remove('dragging', 'drop-target');
    }
  });

  const adoptedRow = (problem: AdoptedProblem, count: number): HTMLLIElement => {
    const row = el('li', 'author-exam-row');
    const key = problem.path ?? problem.reference;
    row.dataset.examProblem = key;
    row.dataset.index = String(problem.index);
    row.dataset.state = problem.state;
    if (problem.state !== 'ok') row.dataset.missing = 'true';
    row.draggable = true;
    const name = problem.label ?? key;
    const order = el('span', 'author-exam-order', `${problem.index + 1}.`);
    const label = el('span', 'author-exam-label', name);
    label.title = key;
    row.append(order, label);
    const marks: string[] = [];
    if (problem.state === 'missing') marks.push(t('author.exam.missing'));
    if (problem.state === 'invalid') marks.push(t('author.exam.invalid'));
    if (problem.duplicate) marks.push(t('author.exam.duplicate'));
    if (marks.length > 0) {
      row.classList.add('missing');
      const mark = el('span', 'author-exam-mark');
      const icon = el('i', 'codicon codicon-warning');
      icon.setAttribute('aria-hidden', 'true');
      mark.append(icon, ` ${marks.join(' / ')}`);
      row.appendChild(mark);
    }
    const up = iconButton('move-up', `${t('author.exam.moveUp')}: ${name}`, 'codicon codicon-arrow-up');
    up.disabled = problem.index === 0;
    const down = iconButton('move-down', `${t('author.exam.moveDown')}: ${name}`, 'codicon codicon-arrow-down');
    down.disabled = problem.index === count - 1;
    const actions = el('span', 'author-exam-actions');
    actions.append(up, down, iconButton('remove', `${t('author.exam.remove')}: ${name}`, 'codicon codicon-close'));
    row.appendChild(actions);
    return row;
  };

  const render = (model: ExamFormModel): void => {
    adoptedList.replaceChildren(...model.adopted.map((p) => adoptedRow(p, model.adopted.length)));
    adoptedEmpty.hidden = model.adopted.length > 0;
    dragHint.hidden = model.adopted.length < 2;
    availableList.replaceChildren(
      ...model.available.map((problem) => {
        const row = el('li', 'author-exam-row');
        row.dataset.availableProblem = problem.path;
        const label = el('span', 'author-exam-label', problem.label);
        label.title = problem.path;
        const actions = el('span', 'author-exam-actions');
        const adopt = el('button', 'btn btn-secondary', t('author.exam.adopt'));
        adopt.type = 'button';
        adopt.dataset.action = 'adopt';
        adopt.setAttribute('aria-label', `${t('author.exam.adopt')}: ${problem.label}`);
        actions.appendChild(adopt);
        row.append(label, actions);
        return row;
      })
    );
    availableEmpty.hidden = model.available.length > 0;
  };

  /** 今の `.seb` と一覧に合わせる。変わらなければ触らない (開いている選択肢を閉じず、読み上げを繰り返さない) */
  const renderSeb = (state: ExamSeb): void => {
    const files = workspace.index.files.filter((file) => isSebPath(file) || ('path' in state && file === state.path));
    const next = JSON.stringify([files, state]);
    if (next === sebSignature) return;
    sebSignature = next;
    const options: [value: string, label: string][] = [
      ['', t('author.exam.sebNone')],
      ...files.map((file): [string, string] => [file, file]),
    ];
    let value = 'path' in state ? state.path : '';
    if (state.state === 'missing') {
      // 別のものを選ぶと状態が変わって消えるので、選び直されることは無い
      value = `missing:${state.reference}`;
      options.push([value, t('author.exam.sebMissingOption', { path: state.reference })]);
    }
    seb.replaceChildren(
      ...options.map(([optionValue, label]) => {
        const option = el('option', undefined, label);
        option.value = optionValue;
        return option;
      })
    );
    seb.value = value;
    const error = sebErrorText(state);
    sebError.show(error !== null, error ?? '');

    const file = state.state === 'ok' ? state : null;
    const key = file?.configKey.slice(0, CONFIG_KEY_DIGITS) ?? '';
    const host = file?.startHost ?? '';
    sebSummary.hidden = file === null;
    sebSummary.dataset.configKey = key;
    sebSummary.dataset.startHost = host;
    sebConfigKey.textContent = key;
    sebStartHost.textContent = host || t('author.exam.sebStartHostNone');
    const warnings = file?.warnings ?? [];
    sebWarnings.hidden = warnings.length === 0;
    sebWarningList.replaceChildren(...warnings.map(sebWarningRow));
  };

  /** 種類と形式に合わせて、節・欄・案内を出し分け、値を合わせる */
  const renderSettings = (exam: ExamDefinition): void => {
    const isExam = exam.kind === 'exam';
    const conditions = !isExam || CAN_SET_INPUT_CONDITIONS[resolvePackageFormat()];
    const shown: Record<ExamSection, boolean> = {
      basic: true,
      problems: true,
      policy: !isExam,
      seb: conditions,
      input: conditions,
      variant: isExam && conditions,
    };
    for (const name of SECTIONS) sections[name].hidden = tocItems[name].hidden = !shown[name];

    // 打っている欄は書き換えない (カーソルと途中の綴りを保つ)
    if (document.activeElement !== examId) {
      examId.value = exam.examId;
      examIdError.show(false);
    }
    if (document.activeElement !== languages) languages.value = exam.languages.join(', ');
    if (document.activeElement !== variant) {
      variant.value = exam.variant ?? '';
      variantError.show(!parseVariant(variant.value).ok);
    }
    kind.value = exam.kind;
    proctorCodeSetting.hidden = !isExam || !conditions;
    proctorCode.value = exam.proctorCode === false ? 'none' : 'required';
    noProctorCode.hidden = exam.proctorCode !== false;
    classPolicy.value = exam.classPolicy ?? '';
    policyEffect.hidden = exam.classPolicy === undefined;
    policyEffect.textContent =
      exam.classPolicy === 'classroom' ? t('author.exam.policyClassroomHint') : t('author.exam.policyTakeHomeHint');

    renderSeb(examSeb(path, exam, workspace.index, import.meta.env.VITE_EDITOR_URL));

    const input: InputConditionChoice = exam.input ?? UNSPECIFIED_INPUT;
    externalTextSetting.hidden = !isExam;
    externalText.value = input.externalText;
    assist.value = input.assist === 'unspecified' ? 'unspecified' : 'specified';
    assistItems.hidden = input.assist === 'unspecified';
    for (const { name, box } of assistBoxes) box.checked = input.assist === 'unspecified' || input.assist[name];
    const notes = inputConditionNotes(toPackageInput(input), isExam && exam.seb !== undefined);
    sebSeparate.hidden = !notes.sebSeparate;
    // 実施のしかたの説明 (画面共有と全画面の記録) は、SEB の中では当てはまらない
    sebOmitsRecording.hidden = isExam || exam.seb === undefined || exam.classPolicy !== 'classroom';
    accommodation.hidden = !(isExam && notes.accommodation);
    accommodationClass.hidden = isExam || !toClassAssist(input);
  };

  const update = (): void => {
    const doc = workspace.document(path);
    if (!doc) return;
    const parsed = parseExamDefinition(doc.text);
    if (!parsed.ok) {
      root.dataset.state = 'invalid';
      invalid.hidden = false;
      fields.hidden = true;
      invalidIssues.replaceChildren(
        ...parsed.issues.map((issue) =>
          el('li', undefined, 'key' in issue && issue.key ? `${issue.kind}: ${issue.key}` : issue.kind)
        )
      );
      signature = '';
      return;
    }
    root.dataset.state = 'ok';
    invalid.hidden = true;
    fields.hidden = false;
    const exam = parsed.value;
    renderSettings(exam);
    const model = examFormModel(path, exam, workspace.index);
    // 一覧が変わらなければ描き直さない (フォーカスを保つ)
    const next = JSON.stringify([model.adopted, model.available]);
    if (next === signature) return;
    signature = next;
    render(model);
  };

  update();
  return {
    update,
    dispose: () => host.replaceChildren(),
  };
}
