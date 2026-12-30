/**
 * エクスプローラーの一覧の下に出す、実行で使うファイル (#705 / ADR-0715) の案内 (#1395)
 *
 * いまのタブの言語では使われないこと、断った・読めなかった・取り出せなかった理由、どこに置かれていつ消えるか。読み方と上限の
 * 説明は使い方のページ (`src/help/`) に置き、案内か理由が出ている間だけ、そこへのリンクを添える。
 * 名前は利用者かプログラムが決めた文字列なので、`textContent` だけで入れる。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): 理由は `[data-role="error"]` / `[data-role="output-issues"]` の
 * `li[data-reason]` (対象があれば `data-path`)。案内は `[data-role="unsupported"]` / `storage` / `help`。
 */

import { helpHref } from '../../help/helpLink.js';
import { t } from '../../i18n/index.js';
import { visibleFileName } from './fileDisplay.js';
import { RUN_FILE_LIMITS } from './runFileLimits.js';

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

const text = (key: string): string => t(`runFiles.${key}`, RUN_FILE_LIMITS);

export class RunFilesNotes {
  readonly element = document.createElement('div');
  private readonly unsupported = paragraph(text('unsupported'));
  private readonly error: HTMLElement;
  private readonly outputIssues = issueRegion('output-issues', text('notCollected'));
  private readonly notCarried = issueRegion('not-carried', text('notCarried'));
  private readonly storage: HTMLElement;
  private readonly help = helpLink();

  constructor(private readonly inputKind: 'editable' | 'materials') {
    const own = inputKind === 'editable' ? '' : 'materials.';
    this.element.className = 'explorer-notes';
    this.unsupported.dataset.role = 'unsupported';
    this.error = issueRegion('error', text(inputKind === 'editable' ? 'notAdded' : 'materials.notRead'));
    this.error.setAttribute('role', 'alert');
    this.storage = paragraph(text(`${own}storage`));
    this.storage.dataset.role = 'storage';

    this.element.append(this.unsupported, this.error, this.outputIssues, this.notCarried, this.storage, this.help);
    this.render({ unsupported: false, hasFiles: false, outputIssues: [], notCarried: [] });
  }

  render({ unsupported, hasFiles, outputIssues, notCarried }: RunFilesNotesState): void {
    this.unsupported.hidden = !unsupported;
    this.storage.hidden = !hasFiles;
    showIssues(this.outputIssues, outputIssues, 'outputIssues');
    showIssues(this.notCarried, notCarried, 'inputIssues');
    this.updateHelp();
  }

  /** 追加を断った理由か、教材を読めなかった理由を出す (空なら消す) */
  showError(issues: readonly FileIssue[]): void {
    showIssues(this.error, issues, this.inputKind === 'editable' ? 'inputIssues' : 'materials.issues');
    this.updateHelp();
  }

  private updateHelp(): void {
    const notes = [this.unsupported, this.error, this.outputIssues, this.notCarried, this.storage];
    this.help.hidden = notes.every(({ hidden }) => hidden);
  }
}

function paragraph(content: string): HTMLParagraphElement {
  const element = document.createElement('p');
  element.textContent = content;
  return element;
}

/** 使い方のページの、実行で使うファイルの節へのリンク。別のページへ移るので、SEB の中では出さない (`data-page-exit`) */
function helpLink(): HTMLElement {
  const link = document.createElement('a');
  link.href = helpHref('files');
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = text('help');
  const element = document.createElement('p');
  element.dataset.role = 'help';
  element.dataset.pageExit = '';
  element.append(link);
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
