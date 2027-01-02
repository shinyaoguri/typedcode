/**
 * 作問画面のダイアログ (#796)。`window.prompt` / `confirm` を使わず `showModal` で作る (E2E が操作できるように)。
 *
 * どれも overlay に `data-dialog`、ボタンに `data-action` を付ける (packages/author/AGENTS.md「状態契約」):
 * - `new-problem` / `create-folder` (名前の入力): 入力欄 `[data-field="name"]`、`ok` / `cancel`
 * - `add-part`: `select[data-field="role"]`・`[data-field="name"]`、`ok` / `cancel`
 * - `assign-part`: `select[data-field="role"]`・`select[data-field="path"]`、`ok` / `cancel`
 * - `replace-part` (別のファイルを選ぶ): `select[data-field="path"]`、`ok` / `cancel`
 * - `delete-files` (#1508): 消すファイルは `li[data-path]` (未保存の編集があれば `data-dirty="true"`、選べる行はチェックボックス)、
 *   使っている定義は `[data-used-by]` (定義のパス)、`delete` / `cancel`
 * - `replace-all` (#1577): `replace` / `cancel`
 * - `conflict`: `reload` / `overwrite` / `cancel`
 * - `unsaved` (未保存のまま進むか): `discard` / `cancel`
 * - `copy-result` (問題のコピーの結果。#800): `close`。overlay に `data-copy-status`
 *
 * 利用者の文字列 (パス・名前) はすべて escape してから HTML に入れる。
 */

import { escapeHtml } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import { describeDialog } from '@typedcode/app-ui/dialog-a11y';
import { type ModalButton, showModal } from '@typedcode/app-ui/modal';
import type { AddableRole } from '../workspace/authorWorkspace.js';
import type { FolderConflictReason } from '../workspace/materialFolder.js';
import type { FileUser } from '../workspace/references.js';
import type { CopyResultView } from './copyResult.js';
import { renderIssueList } from './issueList.js';
import { roleLabel } from './messages.js';

interface FormDialogOptions {
  dialogName: string;
  title: string;
  icon: string;
  /** 入力欄などの中身 (escape 済みの HTML) */
  body: string;
  /** OK のとき。エラーの文を返すと閉じずに表示する */
  submit: (form: HTMLElement) => string | null | Promise<string | null>;
  /** 打っている間の検査。エラーの文を返すと表示する (OK は押せるまま) */
  check?: (form: HTMLElement) => string | null;
  /** 開いた直後 (既定値の設定やイベントの配線) */
  setup?: (form: HTMLElement) => void;
  /** 始めの入力欄の文字を選ばずに、後ろから打てるようにする */
  caretAtEnd?: boolean;
  okDisabled?: boolean;
}

/** OK / キャンセルのフォームを出す。OK で閉じたら true */
async function formDialog(options: FormDialogOptions): Promise<boolean> {
  let accepted = false;
  let form: HTMLElement | null = null;
  const showError = (error: string | null): void => {
    const errorEl = form?.querySelector<HTMLElement>('[data-dialog-error]');
    if (!errorEl) return;
    errorEl.textContent = error ?? '';
    errorEl.hidden = error === null;
  };
  const buttons: ModalButton[] = [
    { text: escapeHtml(t('author.dialogs.cancel')), type: 'cancel', action: 'cancel' },
    {
      text: escapeHtml(t('author.dialogs.ok')),
      type: 'primary',
      action: 'ok',
      disabled: options.okDisabled,
      onClick: async () => {
        if (!form) return false;
        const error = await options.submit(form);
        showError(error);
        accepted = error === null;
        // `showModal` は押したボタンへフォーカスを戻すので、その後で入力欄へ移す (そのまま直せるように)
        if (!accepted) setTimeout(() => form?.querySelector<HTMLElement>('input')?.focus());
        return accepted;
      },
    },
  ];
  const closed = showModal({
    title: escapeHtml(options.title),
    icon: options.icon,
    content: `<div class="author-dialog-form">${options.body}<p class="author-dialog-error" data-dialog-error role="alert" hidden></p></div>`,
    buttons,
    dialogName: options.dialogName,
    className: 'author-dialog',
  });
  // showModal は overlay を同期で body に足す
  const overlays = document.querySelectorAll<HTMLElement>(`.modal-overlay[data-dialog="${options.dialogName}"]`);
  const overlay = overlays[overlays.length - 1];
  form = overlay?.querySelector<HTMLElement>('.author-dialog-form') ?? null;
  if (form) {
    options.setup?.(form);
    const okButton = overlay?.querySelector<HTMLButtonElement>('[data-action="ok"]');
    // 入力欄で Enter を押したら OK
    form.addEventListener('keydown', (e) => {
      // 変換を確定する Enter では決めない
      if (e.key === 'Enter' && !e.isComposing && (e.target as HTMLElement).tagName === 'INPUT') {
        e.preventDefault();
        okButton?.click();
      }
    });
    form.addEventListener('input', () => showError((form && options.check?.(form)) ?? null));
    const first = form.querySelector<HTMLElement>('input, select');
    first?.focus();
    if (first instanceof HTMLInputElement)
      first.setSelectionRange(options.caretAtEnd ? first.value.length : 0, first.value.length);
  }
  await closed;
  return accepted;
}

function field(label: string, control: string): string {
  return `<label class="author-field"><span>${escapeHtml(label)}</span>${control}</label>`;
}

function roleSelect(roles: readonly AddableRole[]): string {
  const options = roles.map((role) => `<option value="${role}">${escapeHtml(roleLabel(role))}</option>`).join('');
  return `<select class="text-input" data-field="role">${options}</select>`;
}

const nameOf = (form: HTMLElement): string => form.querySelector<HTMLInputElement>('[data-field="name"]')!.value;

/**
 * 名前を 1 つ入れさせて、`submit` で決める。だめな理由が返れば、入力を残して欄の下に出す (#1511)。決まれば true
 */
export function promptName(options: {
  dialogName: string;
  title: string;
  label: string;
  /** 始めから入れておく文字。打つと、その後ろに続く */
  initial?: string;
  /** 打っている間の検査 */
  validate: (value: string) => string | null;
  submit: (value: string) => Promise<string | null>;
}): Promise<boolean> {
  return formDialog({
    dialogName: options.dialogName,
    title: options.title,
    icon: 'codicon codicon-edit',
    caretAtEnd: true,
    body: field(
      options.label,
      `<input type="text" class="text-input" data-field="name" autocomplete="off" spellcheck="false" value="${escapeHtml(options.initial ?? '')}">`
    ),
    check: (form) => (nameOf(form).trim() === '' ? null : options.validate(nameOf(form))),
    submit: (form) => options.validate(nameOf(form)) ?? options.submit(nameOf(form)),
  });
}

/** 要素を新しいファイルで足す: 役割とファイル名。役割を変えると既定の名前を差し替える。決まれば true */
export function addPartDialog(options: {
  roles: readonly AddableRole[];
  defaultName: (role: AddableRole) => string;
  validate: (name: string) => string | null;
  submit: (role: AddableRole, name: string) => Promise<string | null>;
}): Promise<boolean> {
  return formDialog({
    dialogName: 'add-part',
    title: t('author.dialogs.addPartTitle'),
    icon: 'codicon codicon-new-file',
    body: [
      field(t('author.dialogs.roleLabel'), roleSelect(options.roles)),
      field(
        t('author.dialogs.fileNameLabel'),
        '<input type="text" class="text-input" data-field="name" autocomplete="off" spellcheck="false">'
      ),
    ].join(''),
    setup: (form) => {
      const select = form.querySelector<HTMLSelectElement>('[data-field="role"]')!;
      const input = form.querySelector<HTMLInputElement>('[data-field="name"]')!;
      const fill = (): void => {
        input.value = options.defaultName(select.value as AddableRole);
      };
      fill();
      select.addEventListener('change', fill);
    },
    check: (form) => (nameOf(form).trim() === '' ? null : options.validate(nameOf(form))),
    submit: (form) => {
      const role = form.querySelector<HTMLSelectElement>('[data-field="role"]')!.value as AddableRole;
      return options.validate(nameOf(form)) ?? options.submit(role, nameOf(form));
    },
  });
}

/** 既存のファイルを要素に割り当てる: 役割とフォルダ内のファイル */
export async function assignPartDialog(options: {
  roles: readonly AddableRole[];
  files: readonly string[];
}): Promise<{ role: AddableRole; path: string } | null> {
  let result: { role: AddableRole; path: string } | null = null;
  const fileOptions = options.files
    .map((file) => `<option value="${escapeHtml(file)}">${escapeHtml(file)}</option>`)
    .join('');
  const ok = await formDialog({
    dialogName: 'assign-part',
    title: t('author.dialogs.assignPartTitle'),
    icon: 'codicon codicon-link',
    body: [
      field(t('author.dialogs.roleLabel'), roleSelect(options.roles)),
      options.files.length > 0
        ? field(
            t('author.dialogs.fileLabel'),
            `<select class="text-input" data-field="path" size="${Math.min(10, Math.max(4, options.files.length))}">${fileOptions}</select>`
          )
        : `<p class="author-hint">${escapeHtml(t('author.dialogs.noFiles'))}</p>`,
    ].join(''),
    okDisabled: options.files.length === 0,
    setup: (form) => {
      const select = form.querySelector<HTMLSelectElement>('[data-field="path"]');
      if (select && select.selectedIndex === -1) select.selectedIndex = 0;
    },
    submit: (form) => {
      const role = form.querySelector<HTMLSelectElement>('[data-field="role"]')!.value as AddableRole;
      const path = form.querySelector<HTMLSelectElement>('[data-field="path"]')?.value ?? '';
      if (path === '') return t('author.dialogs.noFiles');
      result = { role, path };
      return null;
    },
  });
  return ok ? result : null;
}

/** フォルダに在るファイルを 1 つ選ばせる。キャンセルなら null */
export async function pickFileDialog(files: readonly string[]): Promise<string | null> {
  let path: string | null = null;
  const options = files.map((file) => `<option value="${escapeHtml(file)}">${escapeHtml(file)}</option>`).join('');
  const ok = await formDialog({
    dialogName: 'replace-part',
    title: t('author.fileMenu.replace'),
    icon: 'codicon codicon-link',
    body:
      files.length > 0
        ? field(
            t('author.dialogs.fileLabel'),
            `<select class="text-input" data-field="path" size="${Math.min(10, Math.max(4, files.length))}">${options}</select>`
          )
        : `<p class="author-hint">${escapeHtml(t('author.dialogs.noFiles'))}</p>`,
    okDisabled: files.length === 0,
    setup: (form) => {
      const select = form.querySelector<HTMLSelectElement>('[data-field="path"]');
      if (select) select.selectedIndex = 0;
    },
    submit: (form) => {
      path = form.querySelector<HTMLSelectElement>('[data-field="path"]')?.value ?? null;
      return null;
    },
  });
  return ok ? path : null;
}

export interface DeletableFile {
  readonly path: string;
  readonly dirty: boolean;
  /** 消すファイル自身のほかに、このファイルを使っている定義 */
  readonly users: readonly FileUser[];
  /** 残すことも選べるか */
  readonly optional: boolean;
}

/** 消すファイルを見せて確かめる。ほかの定義も使っているファイルは、始めは残す側にしておく。やめるなら null */
export async function confirmDelete(files: readonly DeletableFile[]): Promise<string[] | null> {
  let chosen: string[] | null = null;
  const rows = files.map((file, i) => {
    const notes = [
      file.dirty ? `<p class="author-delete-note">${escapeHtml(t('author.deleteDialog.dirty'))}</p>` : '',
      ...file.users.map(
        (user) =>
          `<p class="author-delete-note" data-used-by="${escapeHtml(user.path)}">${escapeHtml(t('author.deleteDialog.usedBy', { name: user.name }))}</p>`
      ),
    ].join('');
    const checked = file.optional && file.users.length > 0 ? '' : ' checked';
    const name = escapeHtml(file.path);
    const label = file.optional
      ? `<label><input type="checkbox" data-index="${i}"${checked}> <span>${name}</span></label>`
      : `<span>${name}</span>`;
    return `<li data-path="${name}"${file.dirty ? ' data-dirty="true"' : ''}>${label}${notes}</li>`;
  });
  const closed = showModal({
    title: escapeHtml(t('author.deleteDialog.title')),
    icon: 'codicon codicon-trash',
    variant: 'danger',
    content: `<div class="author-delete"><ul class="author-delete-files">${rows.join('')}</ul><p class="author-hint">${escapeHtml(t('author.deleteDialog.note'))}</p></div>`,
    dialogName: 'delete-files',
    className: 'author-dialog',
    buttons: [
      { text: escapeHtml(t('author.dialogs.cancel')), type: 'cancel', action: 'cancel' },
      {
        text: escapeHtml(t('author.deleteDialog.confirm')),
        type: 'danger',
        action: 'delete',
        onClick: () => {
          chosen = files
            .filter(
              ({ optional }, i) => !optional || overlay?.querySelector<HTMLInputElement>(`[data-index="${i}"]`)?.checked
            )
            .map(({ path }) => path);
          return true;
        },
      },
    ],
  });
  // showModal は overlay を同期で body に足す
  const overlays = document.querySelectorAll<HTMLElement>('.modal-overlay[data-dialog="delete-files"]');
  const overlay = overlays[overlays.length - 1];
  // 取り消せる操作なので、VS Code と同じく Delete → Enter で消せるようにする
  overlay?.querySelector<HTMLElement>('[data-action="delete"]')?.focus();
  await closed;
  return chosen;
}

/** 取り込むファイルと同じ名前のファイルがあるとき: 置き換える / 今あるものを残す / 取り込みをやめる */
export type ImportChoice = 'replace' | 'keep' | 'cancel';

export async function chooseImportConflict(paths: readonly string[]): Promise<ImportChoice> {
  let choice: ImportChoice = 'cancel';
  const button = (action: ImportChoice, text: string, type: ModalButton['type']): ModalButton => ({
    text: escapeHtml(text),
    type,
    action,
    onClick: () => {
      choice = action;
      return true;
    },
  });
  const items = paths.map((path) => `<li data-path="${escapeHtml(path)}">${escapeHtml(path)}</li>`).join('');
  await showModal({
    title: escapeHtml(t('author.importDialog.title')),
    icon: 'codicon codicon-warning',
    variant: 'danger',
    content: `<div class="author-delete"><ul class="author-delete-files">${items}</ul><p class="author-hint">${escapeHtml(t('author.importDialog.note'))}</p></div>`,
    dialogName: 'import-conflict',
    className: 'author-dialog',
    buttons: [
      button('cancel', t('author.dialogs.cancel'), 'cancel'),
      button('replace', t('author.importDialog.replace'), 'danger'),
      button('keep', t('author.importDialog.keep'), 'primary'),
    ],
  });
  return choice;
}

export type ConflictChoice = 'reload' | 'overwrite' | 'cancel';

/** 保存が競合したときの選択: 読み直す / 上書きする / やめる */
export async function chooseConflict(path: string, reason: FolderConflictReason): Promise<ConflictChoice> {
  let choice: ConflictChoice = 'cancel';
  const key =
    reason === 'deleted'
      ? 'author.dialogs.conflictDeleted'
      : reason === 'exists'
        ? 'author.dialogs.conflictExists'
        : 'author.dialogs.conflictModified';
  await showModal({
    title: escapeHtml(t('author.dialogs.conflictTitle')),
    icon: 'codicon codicon-warning',
    variant: 'danger',
    content: `<p>${escapeHtml(t(key, { path }))}</p><p>${escapeHtml(t('author.dialogs.conflictChoice'))}</p>`,
    dialogName: 'conflict',
    className: 'author-dialog',
    buttons: [
      { text: escapeHtml(t('author.dialogs.cancel')), type: 'cancel', action: 'cancel' },
      {
        text: escapeHtml(t('author.dialogs.overwrite')),
        type: 'danger',
        action: 'overwrite',
        onClick: () => {
          choice = 'overwrite';
          return true;
        },
      },
      {
        text: escapeHtml(t('author.dialogs.reload')),
        type: 'primary',
        action: 'reload',
        onClick: () => {
          choice = 'reload';
          return true;
        },
      },
    ],
  });
  return choice;
}

/**
 * 問題のコピーの結果を出す (#800)。overlay に `data-copy-status`、パスの一覧は `ul[data-copy-paths="<種類>"] > li[data-path]`、
 * コピー元の理由は `ul[data-issues]` (`issueList.ts`)。文字列はすべて textContent で入れる。
 */
export async function showCopyResult(view: CopyResultView): Promise<void> {
  const closed = showModal({
    title: escapeHtml(t('author.copyProblem.title')),
    icon: view.status === 'copied' ? 'codicon codicon-pass' : 'codicon codicon-warning',
    variant: view.status === 'copied' ? 'default' : 'danger',
    content: '<div class="author-copy-result"></div>',
    dialogName: 'copy-result',
    className: 'author-dialog',
    buttons: [{ text: escapeHtml(t('author.copyProblem.close')), type: 'primary', action: 'close' }],
  });
  // showModal は overlay を同期で body に足す
  const overlays = document.querySelectorAll<HTMLElement>('.modal-overlay[data-dialog="copy-result"]');
  const overlay = overlays[overlays.length - 1];
  const body = overlay?.querySelector<HTMLElement>('.author-copy-result');
  if (overlay && body) {
    overlay.dataset.copyStatus = view.status;
    const message = document.createElement('p');
    message.textContent = view.message;
    body.appendChild(message);
    for (const list of view.lists) {
      const label = document.createElement('p');
      label.className = 'author-copy-result-label';
      label.id = `copy-result-${list.kind}`;
      label.textContent = list.label;
      const ul = document.createElement('ul');
      ul.className = 'author-copy-result-paths';
      ul.dataset.copyPaths = list.kind;
      ul.setAttribute('aria-labelledby', label.id);
      for (const path of list.paths) {
        const li = document.createElement('li');
        li.dataset.path = path;
        li.textContent = path;
        ul.appendChild(li);
      }
      body.append(label, ul);
    }
    if (view.issues.length > 0) body.appendChild(renderIssueList(view.issues));
    if (view.note !== null) {
      const note = document.createElement('p');
      note.className = 'author-hint';
      note.textContent = view.note;
      body.appendChild(note);
    }
    // 本文は開いた後に入れたので、説明を付け直す
    describeDialog(overlay.querySelector<HTMLElement>('[role="dialog"]')!);
  }
  await closed;
}

/** 「すべて置き換える」の前の確認 (#1577)。進むなら true */
export async function confirmReplaceAll(paragraphs: readonly string[]): Promise<boolean> {
  let confirmed = false;
  const closed = showModal({
    title: escapeHtml(t('author.replaceDialog.title')),
    icon: 'codicon codicon-replace-all',
    content: paragraphs.map((text) => `<p>${escapeHtml(text)}</p>`).join(''),
    dialogName: 'replace-all',
    className: 'author-dialog',
    buttons: [
      { text: escapeHtml(t('author.dialogs.cancel')), type: 'cancel', action: 'cancel' },
      {
        text: escapeHtml(t('author.replaceDialog.confirm')),
        type: 'primary',
        action: 'replace',
        onClick: () => {
          confirmed = true;
          return true;
        },
      },
    ],
  });
  await closed;
  return confirmed;
}

/** 未保存の変更を捨てて進むか。進むなら true */
export async function confirmDiscard(body: string, confirmText = t('author.dialogs.discard')): Promise<boolean> {
  let confirmed = false;
  await showModal({
    title: escapeHtml(t('author.dialogs.unsavedTitle')),
    icon: 'codicon codicon-warning',
    variant: 'danger',
    content: `<p>${escapeHtml(body)}</p>`,
    dialogName: 'unsaved',
    className: 'author-dialog',
    buttons: [
      { text: escapeHtml(t('author.dialogs.cancel')), type: 'cancel', action: 'cancel' },
      {
        text: escapeHtml(confirmText),
        type: 'danger',
        action: 'discard',
        onClick: () => {
          confirmed = true;
          return true;
        },
      },
    ],
  });
  return confirmed;
}
