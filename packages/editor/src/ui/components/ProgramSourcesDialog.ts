/**
 * ProgramSourcesDialog - 入口のタブと一緒にコンパイルするファイル (#713) を選ぶダイアログ
 *
 * ほかの C のタブ (入口を除く。タブの並び順) をチェックボックスで並べ、選んだタブの ID を保存する。名前はタブに
 * 見える名前 (`tabFullFilename`。ヘッダは `.h` のまま) で、DOM の API で入れる (利用者の文字列を HTML として
 * 組み立てない)。候補が無いときは、作り方 (新しいタブの言語を C にし、`add.c` / `add.h` のように名付ける) を案内する。
 * 保存は今の候補のうち選んだものだけで、候補に無い ID (削除したファイル・C でなくなったタブ) は保存し直すと外れる。
 * 選べる数を超えた・localStorage に書き込めなかったときは、理由を出して開いたままにする。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): overlay に `data-dialog="program-sources"` と `data-entry-tab-id`
 * (入口のタブ)。候補は `input[type="checkbox"][data-tab-id]` (保存済みのものは checked)、候補が無いときは
 * `[data-role="no-candidates"]`。保存 / 取り消しは `data-action="save"` / `"cancel"`。保存しなかった理由は
 * `[data-role="error"]` の `data-reason` (`tooMany` / `storage`)。出ていないときは `hidden` で属性なし。
 */

import { escapeHtml } from '@typedcode/shared';
import { t } from '../../i18n/index.js';
import { MAX_PROGRAM_SOURCE_TABS } from '../../services/ProgramSourcesStore.js';
import { showModal } from './Modal.js';

/** 候補 1 つ (ほかの C のタブ) */
export interface ProgramSourceCandidate {
  id: string;
  /** タブに見える名前 (拡張子込み) */
  name: string;
}

export interface ProgramSourcesDialogDeps {
  /** 入口のタブ */
  entry: ProgramSourceCandidate;
  /** ほかの C のタブ (入口を除く。タブの並び順) */
  candidates: readonly ProgramSourceCandidate[];
  /** 開いた時点で保存してあるタブの ID */
  selected: readonly string[];
  /** 選んだタブの ID (候補の順) を保存する。書き込めなかったら false (理由 `storage` を出し、ダイアログを開いたままにする) */
  save: (ids: string[]) => boolean;
}

type SaveError = 'tooMany' | 'storage';

/** ダイアログを出す。閉じると resolve する */
export async function showProgramSourcesDialog(deps: ProgramSourcesDialogDeps): Promise<void> {
  let overlay: HTMLElement | undefined;

  const closed = showModal({
    title: t('programSources.dialogTitle'),
    icon: 'codicon codicon-layers',
    variant: 'info',
    className: 'program-sources-dialog',
    dialogName: 'program-sources',
    closeOnOverlayClick: false,
    closeOnEscape: true,
    content: `
      <p class="program-sources-entry" data-role="entry"></p>
      <p class="program-sources-description">${escapeHtml(t('programSources.description'))}</p>
      <h4 class="program-sources-heading">${escapeHtml(t('programSources.candidatesHeading'))}</h4>
      <ul class="program-sources-list" data-role="candidates"></ul>
      <p class="program-sources-empty" data-role="no-candidates" hidden>${escapeHtml(t('programSources.noCandidates'))}</p>
      <p class="program-sources-error" data-role="error" role="alert" hidden></p>
    `,
    buttons: [
      { text: t('common.cancel'), type: 'cancel', action: 'cancel' },
      {
        text: t('common.save'),
        type: 'primary',
        action: 'save',
        onClick: () => {
          if (!overlay) return true;
          const ids = checkedIds(overlay);
          if (ids.length > MAX_PROGRAM_SOURCE_TABS) {
            showError(overlay, 'tooMany');
            return false;
          }
          if (deps.save(ids)) return true;
          showError(overlay, 'storage');
          return false;
        },
      },
    ],
  });

  // showModal は overlay を同期で DOM に足す。最後に足された同名の overlay がこの呼び出しのもの
  const overlays = document.querySelectorAll<HTMLElement>('[data-dialog="program-sources"]');
  overlay = overlays[overlays.length - 1];
  if (overlay) {
    const root = overlay;
    root.dataset.entryTabId = deps.entry.id;
    const entry = root.querySelector<HTMLElement>('[data-role="entry"]');
    if (entry) entry.textContent = t('programSources.entry', { name: deps.entry.name });
    const selected = new Set(deps.selected);
    const list = root.querySelector<HTMLElement>('[data-role="candidates"]')!;
    for (const candidate of deps.candidates) {
      list.appendChild(candidateRow(root, candidate, selected.has(candidate.id)));
    }
    list.hidden = deps.candidates.length === 0;
    const empty = root.querySelector<HTMLElement>('[data-role="no-candidates"]');
    if (empty) empty.hidden = deps.candidates.length > 0;
    root.querySelector<HTMLInputElement>('input[data-tab-id]')?.focus();
  }

  await closed;
}

/** 候補 1 行。名前は DOM の API で入れる */
function candidateRow(overlay: HTMLElement, candidate: ProgramSourceCandidate, checked: boolean): HTMLElement {
  const row = document.createElement('li');
  const label = document.createElement('label');
  label.className = 'program-sources-item';

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.dataset.tabId = candidate.id;
  input.checked = checked;
  input.addEventListener('change', () => clearError(overlay));

  const name = document.createElement('span');
  name.className = 'program-sources-name';
  name.textContent = candidate.name;

  label.append(input, name);
  row.appendChild(label);
  return row;
}

function checkedIds(overlay: HTMLElement): string[] {
  return Array.from(overlay.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-tab-id]'))
    .filter((input) => input.checked)
    .map((input) => input.dataset.tabId!);
}

function showError(overlay: HTMLElement, reason: SaveError): void {
  const error = overlay.querySelector<HTMLElement>('[data-role="error"]');
  if (!error) return;
  error.textContent =
    reason === 'tooMany'
      ? t('programSources.errorTooMany', { max: MAX_PROGRAM_SOURCE_TABS })
      : t('programSources.errorStorage');
  error.dataset.reason = reason;
  error.hidden = false;
}

function clearError(overlay: HTMLElement): void {
  const error = overlay.querySelector<HTMLElement>('[data-role="error"]');
  if (!error || error.hidden) return;
  error.hidden = true;
  error.textContent = '';
  delete error.dataset.reason;
}
