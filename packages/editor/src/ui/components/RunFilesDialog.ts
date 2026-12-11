/**
 * RunFilesDialog - 実行で使うファイル (#705) のダイアログ
 *
 * 上に入力ファイル (追加・一覧・削除)、下に最後の実行の生成物 (一覧・ダウンロード) を出す。開いている間に実行が
 * 始まる・終わると一覧も変わる (`RunFiles.subscribe`)。追加を断ったら一覧は変えず、理由を出す。
 *
 * ファイル名は利用者かプログラムが決めた文字列なので、`textContent` と属性の API だけで入れ、HTML として組み立てない。
 * 見えない文字 (制御文字・双方向制御・ゼロ幅など) は `visibleFileName` で符号に直して見せる。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): overlay に `data-dialog="run-files"` と `data-run-files-supported`。
 * 一覧は `[data-role="inputs"]` / `[data-role="outputs"]` の `li[data-path][data-size]`、断った・回収できなかった理由は
 * `[data-role="error"]` / `[data-role="output-issues"]` の `li[data-reason]` (対象があれば `data-path`)。ボタンは
 * `data-action` = `add` / `remove` / `download` / `close`。
 */

import { supportsInputFiles } from '@typedcode/code-runtime/execution';
import {
  type ExecutionFile,
  MAX_EXECUTION_FILE_BYTES,
  MAX_EXECUTION_TOTAL_BYTES,
  MAX_INPUT_FILES,
  MAX_OUTPUT_DEPTH,
  MAX_OUTPUT_ENTRIES,
  MAX_OUTPUT_FILES,
} from '@typedcode/code-runtime/files';
import { escapeHtml } from '@typedcode/shared';
import type { RunFiles } from '../../execution/RunFiles.js';
import { t } from '../../i18n/index.js';
import { showModal } from './Modal.js';

export interface RunFilesDialogDeps {
  files: RunFiles;
  /** 開いた時点のアクティブなタブの言語 (タブが無ければ null) */
  language: string | null;
  download: (blob: Blob, filename: string) => void;
}

/** 大きさの表示 (上限の定数がちょうど `16 MiB` になる 1024 進) */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const [value, unit] = bytes < 1024 * 1024 ? [bytes / 1024, 'KiB'] : [bytes / (1024 * 1024), 'MiB'];
  return `${Number(value.toFixed(1))} ${unit}`;
}

/** 見えない文字を `\u{202e}` の形に直した名前 (表示だけ。並びを逆にする文字などで、別の名前に見せないため) */
export function visibleFileName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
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

const text = (key: string, params: Record<string, string | number> = {}): string =>
  t(`runFiles.${key}`, { ...LIMITS, ...params });
const html = (key: string): string => escapeHtml(text(key));

/** ダイアログを出す。閉じると resolve する */
export async function showRunFilesDialog({ files, language, download }: RunFilesDialogDeps): Promise<void> {
  const closed = showModal({
    title: html('dialogTitle'),
    icon: 'fa-folder-open',
    variant: 'info',
    className: 'run-files-dialog',
    dialogName: 'run-files',
    closeOnOverlayClick: false,
    closeOnEscape: true,
    content: `
      <p class="run-files-notice" data-role="unsupported" hidden>${html('unsupported')}</p>
      <h4 aria-level="3">${html('inputsHeading')}</h4>
      <p>${html('inputsDescription')}</p>
      <ul class="run-files-list" data-role="inputs"></ul>
      <p data-role="inputs-empty">${html('inputsEmpty')}</p>
      <input type="file" multiple hidden data-role="picker">
      <button type="button" class="modal-btn modal-btn-cancel" data-action="add">
        <i class="fas fa-plus" aria-hidden="true"></i> ${html('add')}
      </button>
      <div class="run-files-issues" data-role="error" role="alert" hidden>
        <p>${html('notAdded')}</p>
        <ul></ul>
      </div>
      <h4 aria-level="3">${html('outputsHeading')}</h4>
      <p>${html('outputsDescription')}</p>
      <p data-role="outputs-owner" hidden></p>
      <ul class="run-files-list" data-role="outputs"></ul>
      <p data-role="outputs-empty">${html('outputsEmpty')}</p>
      <div class="run-files-issues" data-role="output-issues" hidden>
        <p>${html('notCollected')}</p>
        <ul></ul>
      </div>
      <p class="run-files-notice">${html('storage')}</p>
    `,
    buttons: [{ text: escapeHtml(t('common.close')), type: 'primary', action: 'close' }],
  });

  // showModal は overlay を同期で DOM に足す。最後に足された同名の overlay がこの呼び出しのもの
  const overlay = [...document.querySelectorAll<HTMLElement>('[data-dialog="run-files"]')].at(-1)!;
  const find = <T extends HTMLElement = HTMLElement>(selector: string): T => overlay.querySelector<T>(selector)!;
  const addButton = find<HTMLButtonElement>('[data-action="add"]');
  const picker = find<HTMLInputElement>('[data-role="picker"]');

  const supported = language !== null && supportsInputFiles(language);
  overlay.dataset.runFilesSupported = String(supported);
  find('[data-role="unsupported"]').hidden = supported;

  const render = (): void => {
    const refocus = rememberFocusedAction(overlay);
    const { inputs, output } = files;
    find('[data-role="inputs"]').replaceChildren(
      ...inputs.map((file) =>
        fileRow(file, 'remove', 'fa-times', () => {
          showIssues(find('[data-role="error"]'), [], 'inputIssues');
          files.removeInput(file.path);
        })
      )
    );
    find('[data-role="inputs-empty"]').hidden = inputs.length > 0;

    const outputs = output?.files ?? [];
    const outputList = find('[data-role="outputs"]');
    outputList.replaceChildren(
      ...outputs.map((file) =>
        // 中身は渡された範囲だけを写す (大きなバッファの一部でもよいように)
        fileRow(file, 'download', 'fa-download', () =>
          download(new Blob([file.bytes.slice()]), file.path.split('/').at(-1)!)
        )
      )
    );
    if (output?.ownerTabId) outputList.dataset.ownerTabId = output.ownerTabId;
    else delete outputList.dataset.ownerTabId;
    const owner = find('[data-role="outputs-owner"]');
    owner.hidden = !output?.ownerTabName;
    owner.textContent = output?.ownerTabName
      ? text('outputsOwner', { name: visibleFileName(output.ownerTabName) })
      : '';
    find('[data-role="outputs-empty"]').hidden = outputs.length > 0;
    showIssues(find('[data-role="output-issues"]'), output?.issues ?? [], 'outputIssues');
    refocus();
  };

  const unsubscribe = files.subscribe(render);
  render();

  addButton.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    const selected = [...(picker.files ?? [])];
    picker.value = ''; // 同じファイルを選び直しても change が来るように
    showIssues(find('[data-role="error"]'), [], 'inputIssues');
    void files.addInputs(selected).then((issues) => {
      showIssues(find('[data-role="error"]'), issues, 'inputIssues');
    });
  });
  // 受け付けないドロップで、ブラウザがそのファイルを開いてページを離れないように (入力の一覧も消える)
  for (const type of ['dragover', 'drop'] as const) {
    overlay.addEventListener(type, (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    });
  }
  addButton.focus();

  await closed;
  unsubscribe();
}

function fileRow(
  { path, bytes }: ExecutionFile,
  action: 'remove' | 'download',
  icon: string,
  onClick: () => void
): HTMLElement {
  const row = document.createElement('li');
  row.dataset.path = path;
  row.dataset.size = String(bytes.length);

  const name = document.createElement('span');
  name.className = 'run-files-name';
  name.textContent = visibleFileName(path);

  const size = document.createElement('span');
  size.className = 'run-files-size';
  size.textContent = formatBytes(bytes.length);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'terminal-control-btn';
  button.dataset.action = action;
  button.innerHTML = `<i class="fas ${icon}" aria-hidden="true"></i>`;
  button.title = text(action, { name: visibleFileName(path) });
  button.setAttribute('aria-label', button.title);
  button.addEventListener('click', onClick);

  row.append(name, size, button);
  return row;
}

/** 理由の一覧を出す (空なら隠す) */
function showIssues(
  region: HTMLElement,
  issues: readonly { code: string; path?: string }[],
  messages: 'inputIssues' | 'outputIssues'
): void {
  region.querySelector('ul')!.replaceChildren(
    ...issues.map(({ code, path }) => {
      const item = document.createElement('li');
      item.dataset.reason = code;
      const message = text(`${messages}.${code}`);
      if (path === undefined) item.textContent = message;
      else {
        item.dataset.path = path;
        item.textContent = `${visibleFileName(path)}: ${message}`;
      }
      return item;
    })
  );
  region.hidden = issues.length === 0;
}

/**
 * 一覧を作り直すと消えるボタンにフォーカスがあったら、作り直した後に同じ位置のボタン (無ければ追加ボタン) へ戻す
 * 関数を返す
 */
function rememberFocusedAction(overlay: HTMLElement): () => void {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || !overlay.contains(focused)) return () => {};
  const same = (): HTMLElement[] => [
    ...overlay.querySelectorAll<HTMLElement>(`[data-action="${focused.dataset.action}"]`),
  ];
  const index = same().indexOf(focused);
  return () => {
    if (focused.isConnected) return;
    const left = same();
    (left[Math.min(index, left.length - 1)] ?? overlay.querySelector<HTMLElement>('[data-action="add"]'))?.focus();
  };
}
