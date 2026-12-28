/**
 * RunArgsDialog - プログラムの引数 (#712) を編集するダイアログ
 *
 * 1 つの入力欄が 1 つの引数 (`argv[1]` から順)。シェルの解釈はせず、空白・引用符・日本語を含む文字列も
 * 欄の値のまま 1 つの引数にする。空の欄は空文字列の引数。欄の追加は上限 (`MAX_RUN_ARGS`) で止め、
 * 欄の長さは `maxlength` で抑える。保存時に `validateRunArgs` を通し、上限を超えていれば保存せずに理由を出す
 * (ダイアログは開いたまま)。検査を通っても保存 (localStorage への書き込み) に失敗したら、同じ場所に理由
 * (`storage`) を出して開いたままにする。引数は実行の入力で、proof には記録しない。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): overlay に `data-dialog="run-args"` と `data-row-count` (欄の数)。
 * 欄は `.run-args-row` の中の `input[data-role="arg"]`、行の削除は `data-action="remove"`、追加は `data-action="add"`、
 * 保存 / 取り消しは `data-action="save"` / `"cancel"`。保存しなかった理由は `[data-role="error"]` の
 * `data-reason` (`tooMany` / `tooLong` / `nul` / `storage`) と `data-index` (0 始まり。`storage` には無い)。
 * 出ていないときは `hidden` で属性なし。
 */

import { escapeHtml } from '@typedcode/shared';
import { t } from '../../i18n/index.js';
import { MAX_RUN_ARG_LENGTH, MAX_RUN_ARGS, type RunArgsValidation, validateRunArgs } from '../../execution/runArgs.js';
import { showModal } from './Modal.js';

export interface RunArgsDialogDeps {
  /** 開いた時点の引数 (アクティブなタブの保存済みの値) */
  initial: readonly string[];
  /** 検査を通った引数を保存する。書き込めなかったら false (理由 `storage` を出し、ダイアログを開いたままにする) */
  save: (args: string[]) => boolean;
}

/** 保存しなかった理由。上限の検査で止めたものと、書き込みに失敗したもの (`storage`) */
type SaveError = Extract<RunArgsValidation, { ok: false }> | { reason: 'storage' };

/** 保存しなかった理由の文言 (index は 1 始まりで見せる) */
function errorMessage(result: SaveError): string {
  switch (result.reason) {
    case 'storage':
      return t('runArgs.errorStorage');
    case 'tooMany':
      return t('runArgs.errorTooMany', { max: MAX_RUN_ARGS });
    case 'tooLong':
      return t('runArgs.errorTooLong', { index: result.index + 1, max: MAX_RUN_ARG_LENGTH });
    case 'nul':
      return t('runArgs.errorNul', { index: result.index + 1 });
  }
}

/** ダイアログを出す。閉じると resolve する */
export async function showRunArgsDialog(deps: RunArgsDialogDeps): Promise<void> {
  let overlay: HTMLElement | undefined;

  const closed = showModal({
    title: t('runArgs.dialogTitle'),
    icon: 'codicon codicon-symbol-parameter',
    variant: 'info',
    className: 'run-args-dialog',
    dialogName: 'run-args',
    closeOnOverlayClick: false,
    closeOnEscape: true,
    content: `
      <p class="run-args-description">${escapeHtml(t('runArgs.description'))}</p>
      <p class="run-args-limits">${escapeHtml(
        t('runArgs.limits', { maxCount: MAX_RUN_ARGS, maxLength: MAX_RUN_ARG_LENGTH })
      )}</p>
      <ol class="run-args-list" data-role="list"></ol>
      <p class="run-args-empty" data-role="empty">${escapeHtml(t('runArgs.empty'))}</p>
      <button type="button" class="btn btn-secondary run-args-add" data-action="add">
        <i class="codicon codicon-add" aria-hidden="true"></i> ${escapeHtml(t('runArgs.add'))}
      </button>
      <p class="run-args-error" data-role="error" role="alert" hidden></p>
    `,
    buttons: [
      { text: t('common.cancel'), type: 'cancel', action: 'cancel' },
      {
        text: t('common.save'),
        type: 'primary',
        action: 'save',
        onClick: () => {
          if (!overlay) return true;
          const args = readArgs(overlay);
          const result = validateRunArgs(args);
          if (!result.ok) {
            showError(overlay, result);
            return false;
          }
          if (deps.save(args)) return true;
          showError(overlay, { reason: 'storage' });
          return false;
        },
      },
    ],
  });

  // showModal は overlay を同期で DOM に足す。最後に足された同名の overlay がこの呼び出しのもの
  const overlays = document.querySelectorAll<HTMLElement>('[data-dialog="run-args"]');
  overlay = overlays[overlays.length - 1];
  if (overlay) {
    const root = overlay;
    for (const arg of deps.initial) addRow(root, arg);
    syncRows(root);
    root.querySelector<HTMLButtonElement>('[data-action="add"]')?.addEventListener('click', () => {
      if (rows(root).length >= MAX_RUN_ARGS) return;
      addRow(root, '').focus();
      syncRows(root);
    });
    root.querySelector<HTMLInputElement>('input[data-role="arg"]')?.focus();
  }

  await closed;
}

function rows(overlay: HTMLElement): HTMLElement[] {
  return Array.from(overlay.querySelectorAll<HTMLElement>('.run-args-row'));
}

function readArgs(overlay: HTMLElement): string[] {
  return Array.from(overlay.querySelectorAll<HTMLInputElement>('input[data-role="arg"]')).map((input) => input.value);
}

/** 欄を 1 行足す。値は DOM の API で入れる (利用者の文字列を HTML として組み立てない) */
function addRow(overlay: HTMLElement, value: string): HTMLInputElement {
  const list = overlay.querySelector<HTMLElement>('[data-role="list"]')!;
  const row = document.createElement('li');
  row.className = 'run-args-row';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'text-input text-input-mono run-args-input';
  input.dataset.role = 'arg';
  input.maxLength = MAX_RUN_ARG_LENGTH;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.value = value;
  input.addEventListener('input', () => clearError(overlay));

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'icon-btn run-args-remove';
  remove.dataset.action = 'remove';
  remove.innerHTML = '<i class="codicon codicon-close" aria-hidden="true"></i>';
  remove.addEventListener('click', () => {
    const next = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    syncRows(overlay);
    // 消した行のボタンはフォーカスを失うので、隣の欄 (無ければ追加ボタン) へ移す
    (
      next?.querySelector<HTMLElement>('input[data-role="arg"]') ??
      overlay.querySelector<HTMLElement>('[data-action="add"]')
    )?.focus();
  });

  row.append(input, remove);
  list.appendChild(row);
  return input;
}

/** 欄の数に合わせて、番号の aria-label・空の表示・追加ボタンの可否・`data-row-count` を直す */
function syncRows(overlay: HTMLElement): void {
  const all = rows(overlay);
  all.forEach((row, i) => {
    row.querySelector('input')?.setAttribute('aria-label', t('runArgs.argLabel', { index: i + 1 }));
    const remove = row.querySelector<HTMLButtonElement>('[data-action="remove"]');
    const label = t('runArgs.remove', { index: i + 1 });
    remove?.setAttribute('aria-label', label);
    if (remove) remove.title = label;
  });
  overlay.dataset.rowCount = String(all.length);
  const empty = overlay.querySelector<HTMLElement>('[data-role="empty"]');
  if (empty) empty.hidden = all.length > 0;
  const add = overlay.querySelector<HTMLButtonElement>('[data-action="add"]');
  if (add) add.disabled = all.length >= MAX_RUN_ARGS;
  clearError(overlay);
}

function showError(overlay: HTMLElement, result: SaveError): void {
  const error = overlay.querySelector<HTMLElement>('[data-role="error"]');
  if (!error) return;
  error.textContent = errorMessage(result);
  error.dataset.reason = result.reason;
  if ('index' in result) error.dataset.index = String(result.index);
  else delete error.dataset.index;
  error.hidden = false;
}

function clearError(overlay: HTMLElement): void {
  const error = overlay.querySelector<HTMLElement>('[data-role="error"]');
  if (!error || error.hidden) return;
  error.hidden = true;
  error.textContent = '';
  delete error.dataset.reason;
  delete error.dataset.index;
}
