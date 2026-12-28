/**
 * ClassProblemLoader - 授業・課題の問題 (ADR-0014) の**非ブロッキング**問題ローダ。練習 (`/`) からも開く (#646)
 *
 * エディタを覆うオーバーレイで、受講者に平文問題ファイル (.tcclass) の取込
 * (ピッカー / ドラッグ&ドロップ) を促す。exam の ExamStartGate と異なり:
 *   - **監督コードは無い** (封印しない tier ①、問題は公開前提)
 *   - **署名検証もしない** (自己申告。`readClassPackage` で構造と教材の検査のみ)
 *   - **スキップ可能** (素のエディタで開始できる) → resolve(null)
 *
 * 教材入りの `tcclass/2` (ADR-0715) も読む。断るときは理由を分けて出す (`classPackageIntake.ts`。新しい版・壊れた
 * 配布物・教材の誤り・URL にできない classId)。状態契約は `#class-loader-error` の `data-reason` と、教材の誤りの
 * `li[data-code][data-problem][data-path]`。
 *
 * 視覚は exam-gate-* の CSS クラスを流用する (見た目を統一)。
 */

import { MAX_EXECUTION_FILE_BYTES, MAX_EXECUTION_TOTAL_BYTES } from '@typedcode/code-runtime/files';
import {
  escapeHtml,
  MAX_CLASS_MATERIALS_TOTAL_BYTES,
  MAX_INPUT_FILES,
  type ClassMaterialIssue,
  type AnyClassPackage,
} from '@typedcode/shared';
import { t } from '../../i18n/index.js';
import { attachDialogA11y, type DialogA11yHandle } from '@typedcode/app-ui/dialog-a11y';
import { type ClassPackageRejection, readClassPackageFile } from './classPackageIntake.js';
import { formatBytes, visibleFileName } from '../explorer/fileDisplay.js';
import { makeDropzoneKeyboardOperable } from './dropzoneKeyboard.js';

/** 断った理由の文言 */
const REJECTION_MESSAGES: Record<ClassPackageRejection, string> = {
  'invalid-structure': 'class.loader.errorInvalidFile',
  'unusable-id': 'class.loader.errorInvalidFile',
  'newer-version': 'class.loader.errorNewerVersion',
  'invalid-materials': 'class.loader.errorInvalidMaterials',
};

export class ClassProblemLoader {
  private overlay: HTMLElement | null = null;
  private a11y: DialogA11yHandle | null = null;
  private pkg: AnyClassPackage | null = null;

  /** ローダを表示し、読み込んだ配布物 (教材入りなら `tcclass/2`)、またはスキップ時は null を resolve する。 */
  prompt(): Promise<AnyClassPackage | null> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay modal-blocking exam-gate-overlay';
      overlay.id = 'class-problem-loader';
      // 状態契約 (packages/editor/AGENTS.md「状態契約」): 閉じると `.hidden` が付いてから DOM を外れる。
      overlay.dataset.dialog = 'class-problem-loader';
      overlay.innerHTML = this.render();
      document.body.appendChild(overlay);
      this.overlay = overlay;

      const fileInput = overlay.querySelector<HTMLInputElement>('#class-loader-file')!;
      const dropzone = overlay.querySelector<HTMLElement>('#class-loader-dropzone')!;
      const filenameEl = overlay.querySelector<HTMLElement>('#class-loader-filename')!;
      const loadBtn = overlay.querySelector<HTMLButtonElement>('#class-loader-load')!;
      const skipBtn = overlay.querySelector<HTMLButtonElement>('#class-loader-skip')!;
      const errorEl = overlay.querySelector<HTMLElement>('#class-loader-error')!;

      const showError = (reason: ClassPackageRejection | 'unreadable', issues: readonly ClassMaterialIssue[]): void => {
        errorEl.dataset.reason = reason;
        const message = document.createElement('span');
        message.textContent = t(reason === 'unreadable' ? 'class.loader.errorInvalidFile' : REJECTION_MESSAGES[reason]);
        errorEl.replaceChildren(message, ...(issues.length > 0 ? [materialIssueList(issues)] : []));
        errorEl.hidden = false;
      };
      const clearError = (): void => {
        errorEl.hidden = true;
        delete errorEl.dataset.reason;
        errorEl.replaceChildren();
      };
      const refreshLoadEnabled = (): void => {
        loadBtn.disabled = !this.pkg;
      };

      const handleFile = (file: File): void => {
        clearError();
        const reader = new FileReader();
        reader.onload = () => {
          const intake = readClassPackageFile(String(reader.result));
          if (intake.ok) {
            this.pkg = intake.pkg;
            filenameEl.textContent = file.name;
            dropzone.classList.add('has-file');
          } else {
            this.pkg = null;
            dropzone.classList.remove('has-file');
            filenameEl.textContent = t('class.loader.dropHint');
            showError(intake.reason, intake.issues);
          }
          refreshLoadEnabled();
        };
        reader.onerror = () => showError('unreadable', []);
        reader.readAsText(file);
      };

      // ファイル取込 (ピッカー。キーボードでは Enter / Space。#743)
      dropzone.addEventListener('click', () => fileInput.click());
      makeDropzoneKeyboardOperable(dropzone, () => fileInput.click());
      fileInput.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (file) handleFile(file);
      });

      // ファイル取込 (ドラッグ&ドロップ)
      for (const evt of ['dragenter', 'dragover']) {
        dropzone.addEventListener(evt, (e) => {
          e.preventDefault();
          dropzone.classList.add('dragover');
        });
      }
      for (const evt of ['dragleave', 'drop']) {
        dropzone.addEventListener(evt, (e) => {
          e.preventDefault();
          dropzone.classList.remove('dragover');
        });
      }
      dropzone.addEventListener('drop', (e) => {
        const file = (e as DragEvent).dataTransfer?.files?.[0];
        if (file) handleFile(file);
      });

      loadBtn.addEventListener('click', () => {
        if (!this.pkg) return;
        const pkg = this.pkg;
        this.close();
        resolve(pkg);
      });
      skipBtn.addEventListener('click', () => {
        this.close();
        resolve(null);
      });

      // a11y (#743): 名前付きの modal dialog にし、Tab を閉じ込める。閉じる経路は「読み込む」「スキップ」だけで、
      // Escape では閉じない (閉鎖規則は #305 以前のまま)。閉じるとフォーカスは開いた起点 (「問題を読み込む」) へ戻る
      this.a11y = attachDialogA11y(overlay.querySelector<HTMLElement>('.exam-gate-content')!, {
        labelledBy: overlay.querySelector<HTMLElement>('h2')!,
        closeOnEscape: false,
        onRequestClose: () => undefined,
      });
    });
  }

  private close(): void {
    this.a11y?.close();
    this.a11y = null;
    this.overlay?.classList.add('hidden');
    const overlay = this.overlay;
    setTimeout(() => overlay?.remove(), 200);
    this.overlay = null;
  }

  private render(): string {
    return `
      <div class="modal-dialog exam-gate-content">
        <div class="modal-header">
          <i class="codicon codicon-book" aria-hidden="true"></i>
          <h2 id="class-loader-title">${escapeHtml(t('class.loader.title'))}</h2>
        </div>
        <div class="modal-body">
        <p class="exam-gate-desc">${escapeHtml(t('class.loader.description'))}</p>

        <div class="exam-gate-field">
          <label id="class-loader-package-label">${escapeHtml(t('class.loader.packageLabel'))}</label>
          <div class="exam-gate-dropzone" id="class-loader-dropzone" role="button" tabindex="0"
               aria-labelledby="class-loader-package-label class-loader-filename">
            <i class="codicon codicon-inbox"></i>
            <span id="class-loader-filename">${escapeHtml(t('class.loader.dropHint'))}</span>
            <input type="file" id="class-loader-file" accept=".tcclass,application/json" hidden>
          </div>
        </div>

        <div class="exam-gate-error" id="class-loader-error" hidden></div>

        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" id="class-loader-skip">
            ${escapeHtml(t('class.loader.skipButton'))}
          </button>
          <button class="btn btn-primary" id="class-loader-load" disabled>
            <i class="codicon codicon-play" aria-hidden="true"></i> ${escapeHtml(t('class.loader.loadButton'))}
          </button>
        </div>
      </div>
    `;
  }
}

/** 教材の誤りの文言に入れる上限の値 */
const MATERIAL_LIMITS = {
  maxFiles: MAX_INPUT_FILES,
  maxFile: formatBytes(MAX_EXECUTION_FILE_BYTES),
  maxTotal: formatBytes(MAX_EXECUTION_TOTAL_BYTES),
  maxMaterials: formatBytes(MAX_CLASS_MATERIALS_TOTAL_BYTES),
};

/** 教材の誤りの一覧。名前は配布物の文字列なので textContent で入れ、見えない文字は符号に直す */
function materialIssueList(issues: readonly ClassMaterialIssue[]): HTMLElement {
  const list = document.createElement('ul');
  list.className = 'class-loader-issues';
  for (const { code, problemId, path } of issues) {
    const item = document.createElement('li');
    item.dataset.code = code;
    item.dataset.problem = problemId;
    if (path !== undefined) item.dataset.path = path;
    const target = path === undefined ? problemId : `${problemId} / ${visibleFileName(path)}`;
    item.textContent = `${target}: ${t(`class.loader.materialIssues.${code}`, MATERIAL_LIMITS)}`;
    list.append(item);
  }
  return list;
}
