/**
 * エクスプローラーの一覧の下に出す、実行で使うファイル (#705 / ADR-0715) の案内 (#1395)
 *
 * いまのタブの言語では使われないこと、断った・読めなかった・取り出せなかった理由、どこに置かれていつ消えるか、使い方と上限。
 * 名前は利用者かプログラムが決めた文字列なので、`textContent` だけで入れる。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): 理由は `[data-role="error"]` / `[data-role="output-issues"]` の
 * `li[data-reason]` (対象があれば `data-path`)。案内は `[data-role="unsupported"]` / `storage` / `help`。
 */

import {
  MAX_EXECUTION_FILE_BYTES,
  MAX_EXECUTION_TOTAL_BYTES,
  MAX_INPUT_FILES,
  MAX_OUTPUT_DEPTH,
  MAX_OUTPUT_ENTRIES,
  MAX_OUTPUT_FILES,
} from '@typedcode/code-runtime/files';
import { t } from '../../i18n/index.js';
import { formatBytes, visibleFileName } from './fileDisplay.js';

export interface FileIssue {
  code: string;
  path?: string;
}

export interface RunFilesNotesState {
  /** いまのタブの言語では、並んでいる入力が使われない */
  unsupported: boolean;
  /** 入力・教材・生成物のどれかがある */
  hasFiles: boolean;
  outputIssues: readonly FileIssue[];
  /** 実行が書いたが、次の実行に渡せないもの (#1306。自由利用だけ) */
  notCarried: readonly FileIssue[];
}

/** 文言に入れる上限の値 */
const LIMITS = {
  maxInputs: MAX_INPUT_FILES,
  maxOutputs: MAX_OUTPUT_FILES,
  maxFile: formatBytes(MAX_EXECUTION_FILE_BYTES),
  maxTotal: formatBytes(MAX_EXECUTION_TOTAL_BYTES),
  maxDepth: MAX_OUTPUT_DEPTH,
  maxEntries: MAX_OUTPUT_ENTRIES,
};

const text = (key: string): string => t(`runFiles.${key}`, LIMITS);

export class RunFilesNotes {
  readonly element = document.createElement('div');
  private readonly unsupported = paragraph(text('unsupported'));
  private readonly error: HTMLElement;
  private readonly outputIssues = issueRegion('output-issues', text('notCollected'));
  private readonly notCarried = issueRegion('not-carried', text('notCarried'));
  private readonly storage: HTMLElement;

  constructor(private readonly inputKind: 'editable' | 'materials') {
    const own = inputKind === 'editable' ? '' : 'materials.';
    this.element.className = 'explorer-notes';
    this.unsupported.dataset.role = 'unsupported';
    this.error = issueRegion('error', text(inputKind === 'editable' ? 'notAdded' : 'materials.notRead'));
    this.error.setAttribute('role', 'alert');
    this.storage = paragraph(text(`${own}storage`));
    this.storage.dataset.role = 'storage';

    const help = document.createElement('details');
    help.dataset.role = 'help';
    const summary = document.createElement('summary');
    summary.textContent = text('help');
    help.append(
      summary,
      heading(text(`${own}inputsHeading`)),
      paragraph(text(`${own}inputsDescription`)),
      heading(text('outputsHeading')),
      paragraph(text(`${own}outputsDescription`))
    );
    this.element.append(this.unsupported, this.error, this.outputIssues, this.notCarried, this.storage, help);
    this.render({ unsupported: false, hasFiles: false, outputIssues: [], notCarried: [] });
  }

  render({ unsupported, hasFiles, outputIssues, notCarried }: RunFilesNotesState): void {
    this.unsupported.hidden = !unsupported;
    this.storage.hidden = !hasFiles;
    showIssues(this.outputIssues, outputIssues, 'outputIssues');
    showIssues(this.notCarried, notCarried, 'inputIssues');
  }

  /** 追加を断った理由か、教材を読めなかった理由を出す (空なら消す) */
  showError(issues: readonly FileIssue[]): void {
    showIssues(this.error, issues, this.inputKind === 'editable' ? 'inputIssues' : 'materials.issues');
  }
}

function paragraph(content: string): HTMLParagraphElement {
  const element = document.createElement('p');
  element.textContent = content;
  return element;
}

function heading(content: string): HTMLHeadingElement {
  const element = document.createElement('h3');
  element.textContent = content;
  return element;
}

function issueRegion(role: string, title: string): HTMLElement {
  const region = document.createElement('div');
  region.className = 'explorer-issues';
  region.dataset.role = role;
  region.hidden = true;
  region.append(paragraph(title), document.createElement('ul'));
  return region;
}

function showIssues(region: HTMLElement, issues: readonly FileIssue[], messages: string): void {
  region.querySelector('ul')!.replaceChildren(
    ...issues.map(({ code, path }) => {
      const item = document.createElement('li');
      item.dataset.reason = code;
      const message = text(`${messages}.${code}`);
      if (path !== undefined) item.dataset.path = path;
      item.textContent = path === undefined ? message : `${visibleFileName(path)}: ${message}`;
      return item;
    })
  );
  region.hidden = issues.length === 0;
}
