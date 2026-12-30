/**
 * ExamStartGate - 試験モード (ADR-0006) のブロック型開始ゲート
 *
 * エディタを覆う全画面オーバーレイで、受験者に:
 *   ① 封印問題パッケージ (.tcexam) をファイル取込 (ピッカー / ドラッグ&ドロップ)
 *   ② 監督コードを入力 (監督コードなしの試験 (#1624) では、欄を出さない)
 *   ③「開始」
 * を求める。開始時に署名検証 → 復号 (Argon2id + AES-256-GCM) を行い、成功したら
 * `{ manifest, plaintext, examContext }` を resolve する。**genesis = この解錠の瞬間**。
 *
 * 段は 2 つある (状態契約 `[data-dialog="exam-gate"][data-step]`。#889 / ADR-0063):
 * - `file` (`showFileStep`): `/exam` の入口。①だけを求め、選んだ試験の作業スペースへページごと移る
 * - `unlock` (`prompt`): 試験の作業スペース。渡されたファイルを読み込んだ状態で始まり、②③で解錠する。別の試験の
 *   ファイルを選ぶと、その試験の作業スペースへ移る
 *
 * 解錠まではエディタを操作できず、URL 改竄でもバイパスできない (sticky exam mode)。
 * 誤コードは GCM 認証で弾かれ、ゲート内でリトライできる (試行回数無制限)。
 */

import {
  verifyExamPackageSignature,
  decryptExamPackage,
  canonicalizeStartToken,
  NO_PROCTOR_CODE_START_TOKEN,
  computeExamPackageHash,
  escapeHtml,
  type ExamPackageManifest,
  type ExamPackageFileV2,
} from '@typedcode/shared';
import { t } from '../../i18n/index.js';
import { attachDialogA11y, type DialogA11yHandle } from '@typedcode/app-ui/dialog-a11y';
import { makeDropzoneKeyboardOperable } from './dropzoneKeyboard.js';
import { EXAM_ENVIRONMENT_SECTION_HTML, ExamEnvironmentSection } from './examEnvironmentSection.js';
import { showInputConditions } from './inputConditionList.js';
import {
  readExamPackage,
  readSealedExamPackage,
  type ExamPackageRejection,
  type LoadedExamPackage,
} from './examPackageIntake.js';
import { isLegacyWritingEnabled } from '../../config/proofSpec.js';
import type { ExamWorkspace } from '../../core/workspace.js';
import type { PickedExamPackage } from '../../services/PendingExamPackageStore.js';
import {
  decryptSealedExamPackage,
  mayOpenWithoutProctorCode,
  opensWithoutProctorCode,
  sealedExamPackageHash,
  sealedExamPackageInput,
  sealedExamPackageRequiresSeb,
  verifySealedExamPackage,
} from '../../services/sealedExamPackage.js';
import type { ExamEnvironmentFinding } from '../../app/examEnvironment.js';
import type { ExamMoveResult } from '../../app/examWorkspace.js';

/**
 * ゲート内の人間確認 (Turnstile) の状態 (#236)。`#exam-gate-attestation[data-attestation-state]` に出す。
 * - `off`: 確認しない (Turnstile 未設定など。欄を出さない)
 * - `pending`: 確認中 (widget を表示中、または session/start の応答待ち)
 * - `verified`: 確認できた (#0 が verified になる)
 * - `failed`: 確認できなかった (解錠はできる。#0 は合成の印になる)
 */
export type ExamGateAttestationState = 'off' | 'pending' | 'verified' | 'failed';

/** ゲート内で Turnstile の widget を描く容器 (#236。`performTurnstileVerification` にそのまま渡す) */
export interface ExamGateAttestationSlot {
  widgetContainer: HTMLElement;
  parentContainer: HTMLElement;
}

/**
 * 解錠結果 (ADR-0006/0012)。ゲートは署名検証 + 復号までを担い、セッション構築
 * (問題=タブの分解 / examContext の組み立て) は呼び出し側 (runExamUnlock) に委ねる。
 * 平文は単一 markdown (v1) か N問バンドル (v2) で、呼び出し側が decodeExamPlaintext で分岐する。
 */
export type ExamUnlockResult = LegacyExamUnlockResult | ExamPackageV2UnlockResult;

interface ExamUnlockBase {
  plaintext: string;
  /** SHA-256(signing core)。各タブの束縛で共有する。 */
  packageHash: string;
  /** 監督コード (正準形)。 */
  startToken: string;
}

/** 従来の `.tcexam` (manifest)。`format` は省略でき、省略は legacy */
export interface LegacyExamUnlockResult extends ExamUnlockBase {
  format?: 'legacy';
  manifest: ExamPackageManifest;
}

/**
 * exam-package@2 (#1144)。ファイルの形式がタブの記録の仕様を決める (これを開いたタブは typing-proof@2 で記録する)。
 * 平文は問題バンドルだけ (単一問題の旧形式は無い)。
 */
export interface ExamPackageV2UnlockResult extends ExamUnlockBase {
  format: 'exam-package@2';
  manifest: ExamPackageFileV2;
}

/** ゲートを出す場所と、新仕様のファイルを選んだときの行き先 (#889) */
export interface ExamGatePlace {
  /** いま開いている試験の作業スペース。`/exam` の入口では null */
  workspace: ExamWorkspace | null;
  /** この作業スペースの試験のファイルを選んだ (ゲートでリロードしても選び直さずに済むように残す) */
  keep: (picked: PickedExamPackage) => void;
  /** ほかの作業スペースの試験のファイルを選んだ (署名を確かめてから移る) */
  moveTo: (picked: PickedExamPackage, workspace: ExamWorkspace) => Promise<ExamMoveResult>;
}

/** ゲートの段 (状態契約 `data-step`) */
type ExamGateStep = 'file' | 'unlock';

/**
 * 読み込んだ試験に監督コードが要るか (状態契約 `data-proctor-code`。#1624)。`checking` は、監督コードなしの試験かを固定値で
 * 確かめている間で、要るときと同じに欄を出しておく
 */
type ExamGateProctorCode = 'required' | 'checking' | 'none';

/** ファイルを開かなかった理由 (状態契約 `#exam-gate-error[data-reason]`)。`invalid-link` は、試験を開くリンクから読めなかった (#1603) */
export type ExamFileError = ExamPackageRejection | Exclude<ExamMoveResult, 'moved'> | 'invalid-link';

const FILE_ERROR_MESSAGES = {
  'invalid-file': 'exam.gate.errorInvalidFile',
  'newer-format': 'exam.gate.errorNewerFormat',
  'unsupported-format': 'exam.gate.errorUnsupportedFormat',
  'legacy-format': 'exam.gate.errorLegacyFormat',
  'unusable-id': 'exam.gate.errorUnusableId',
  untrusted: 'exam.gate.errorUntrusted',
  'move-failed': 'exam.gate.errorMoveFailed',
  'invalid-link': 'exam.gate.errorInvalidLink',
} as const satisfies Record<ExamFileError, string>;

export class ExamStartGate {
  private overlay: HTMLElement | null = null;
  private a11y: DialogA11yHandle | null = null;
  private manifest: LoadedExamPackage | null = null;
  /** 選ばれたファイルの署名を確かめて移る間と、解錠の間。新しいファイルを受け付けない (途中のタブを残して移らない) */
  private busy = false;

  constructor(private readonly place: ExamGatePlace) {}

  /**
   * ゲート内の人間確認の容器 (#236)。`prompt()` を呼んだ後 (オーバーレイを描いた後) だけ返す。
   * 呼び出し側 (runExamUnlock) はここに Turnstile を描き、解錠と並行して先行取得する。
   */
  attestationSlot(): ExamGateAttestationSlot | null {
    const widgetContainer = this.overlay?.querySelector<HTMLElement>('#exam-gate-turnstile-widget');
    const parentContainer = this.overlay?.querySelector<HTMLElement>('#exam-gate-turnstile');
    return widgetContainer && parentContainer ? { widgetContainer, parentContainer } : null;
  }

  /**
   * 人間確認の状態を表示する (#236)。解錠はこの状態を待たない (確認中・失敗でも「開始」できる)。
   * ゲートを閉じた後に呼ばれても何もしない。
   */
  setAttestationState(state: ExamGateAttestationState): void {
    const section = this.overlay?.querySelector<HTMLElement>('#exam-gate-attestation');
    const status = this.overlay?.querySelector<HTMLElement>('#exam-gate-attestation-status');
    if (!section || !status) return;
    section.dataset.attestationState = state;
    section.hidden = state === 'off';
    const messages: Record<Exclude<ExamGateAttestationState, 'off'>, { icon: string; text: string }> = {
      pending: { icon: 'codicon codicon-loading codicon-modifier-spin', text: t('exam.gate.attestationPending') },
      verified: { icon: 'codicon codicon-pass', text: t('exam.gate.attestationVerified') },
      failed: { icon: 'codicon codicon-warning', text: t('exam.gate.attestationFailed') },
    };
    if (state === 'off') {
      status.textContent = '';
      return;
    }
    const { icon, text } = messages[state];
    status.innerHTML = `<i class="${icon}" aria-hidden="true"></i> ${escapeHtml(text)}`;
  }

  /**
   * `/exam` の入口: ファイルを選ぶ段だけを出す (#889)。監督コードの欄と人間確認は無い。選んだファイルの試験の
   * 作業スペースへページごと移るので、この段が閉じることはない (開けないファイルなら理由を出して選び直させる)。
   * `rejected` は、試験を開くリンク (#1603) で開けなかった理由。
   */
  showFileStep(rejected?: ExamFileError): void {
    const overlay = this.mount('file');
    const { reject } = this.wireFileIntake(overlay, () => undefined);
    if (rejected) reject(rejected);
    this.trapFocus(overlay, overlay.querySelector<HTMLElement>('#exam-gate-dropzone')!);
  }

  /**
   * ゲートを表示し、解錠成功で result を resolve する (キャンセル経路は無い = sticky)。
   * `received` は入口で選んだファイルで、読み込んだ状態から始まる (署名は「開始」でもう一度確かめる)。
   * `checkEnvironment` は、ファイルを読み込むたびに裏で呼ぶ (#1325)。結果を待たずに「開始」できる。
   */
  prompt(
    received: PickedExamPackage | null = null,
    checkEnvironment: () => Promise<readonly ExamEnvironmentFinding[]> = async () => []
  ): Promise<ExamUnlockResult> {
    return new Promise((resolve) => {
      const overlay = this.mount('unlock');
      const codeInput = overlay.querySelector<HTMLInputElement>('#exam-gate-code')!;
      const startBtn = overlay.querySelector<HTMLButtonElement>('#exam-gate-start')!;
      const withoutCode = (): boolean => overlay.dataset.proctorCode === 'none';
      const refreshStartEnabled = (): void => {
        const ready = withoutCode() || codeInput.value.trim().length > 0;
        startBtn.disabled = this.busy || !this.manifest || !ready;
      };
      const environment = new ExamEnvironmentSection(overlay, checkEnvironment);
      const { load, reject, showError, clearError } = this.wireFileIntake(overlay, () => {
        this.showInputConditions(overlay);
        if (this.manifest) environment.start();
        else environment.clear();
        void this.checkProctorCode(overlay, refreshStartEnabled);
      });
      if (received && this.place.workspace) {
        const read = readSealedExamPackage(received.file);
        if ('rejected' in read) reject(read.rejected);
        else load(received.filename, read);
      }

      codeInput.addEventListener('input', () => {
        clearError();
        refreshStartEnabled();
      });
      codeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !startBtn.disabled) startBtn.click();
      });

      startBtn.addEventListener('click', () => {
        const code = withoutCode() ? NO_PROCTOR_CODE_START_TOKEN : codeInput.value;
        void this.attemptUnlock(code, startBtn, showError, clearError, (result) => {
          this.close();
          resolve(result);
        });
      });

      this.trapFocus(overlay, codeInput);
    });
  }

  /**
   * 読み込んだファイルに監督コードが要るかを決めて、欄を出し分ける (#1624 / ADR-1624)。固定値で開けるかを確かめる間に別の
   * ファイルへ替わったか、解錠してゲートを閉じたら、結果を捨てる。確かめられなければ、監督コードを求める
   */
  private async checkProctorCode(overlay: HTMLElement, refreshStartEnabled: () => void): Promise<void> {
    const loaded = this.manifest;
    const sealed = loaded && loaded.format !== 'legacy' ? loaded.manifest : null;
    const show = (state: ExamGateProctorCode | null): void => {
      this.showProctorCode(overlay, state);
      refreshStartEnabled();
    };
    if (!sealed || !mayOpenWithoutProctorCode(sealed)) return show(loaded ? 'required' : null);
    show('checking');
    const opens = await opensWithoutProctorCode(sealed).catch(() => false);
    if (this.manifest !== loaded || this.overlay !== overlay) return;
    show(opens ? 'none' : 'required');
    if (opens) overlay.querySelector<HTMLElement>('#exam-gate-start')!.focus();
  }

  /** 監督コードの欄と説明文を、要るかどうかに合わせる。`null` はファイルを読み込んでいない */
  private showProctorCode(overlay: HTMLElement, state: ExamGateProctorCode | null): void {
    const none = state === 'none';
    const start = overlay.querySelector<HTMLElement>('#exam-gate-start')!;
    const leavesStart = overlay.dataset.proctorCode === 'none' && !none && document.activeElement === start;
    if (state) overlay.dataset.proctorCode = state;
    else delete overlay.dataset.proctorCode;
    overlay.querySelector<HTMLElement>('#exam-gate-code-field')!.hidden = none;
    overlay.querySelector<HTMLElement>('#exam-gate-description')!.textContent = t(
      none ? 'exam.gate.descriptionWithoutCode' : 'exam.gate.description'
    );
    // 欄が無いときは、欄の説明だった条件の一覧を「開始」の説明にする
    if (none) start.setAttribute('aria-describedby', 'exam-gate-description exam-gate-conditions');
    else start.removeAttribute('aria-describedby');
    // 「開始」は押せなくなるので、入れる欄へフォーカスを移す
    if (leavesStart) overlay.querySelector<HTMLElement>('#exam-gate-code')!.focus();
  }

  /**
   * 読み込んだファイルの条件 (SEB・貼り付け・補助) を、監督コードを入れる前に出す (#1322・#1323 / ADR-1017 の決定 3、#1325)。
   * 出題者が指定していなければ何も出さない。署名を確かめるのは「開始」のときで、書き換えられたファイルはそこで断る
   */
  private showInputConditions(overlay: HTMLElement): void {
    const list = overlay.querySelector<HTMLElement>('#exam-gate-conditions')!;
    const loaded = this.manifest;
    const sealed = loaded && loaded.format !== 'legacy' ? loaded.manifest : null;
    showInputConditions(list, sealed && sealedExamPackageInput(sealed), {
      sebRequired: sealed !== null && sealedExamPackageRequiresSeb(sealed),
    });
  }

  private mount(step: ExamGateStep): HTMLElement {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay modal-blocking exam-gate-overlay';
    overlay.dataset.dialog = 'exam-gate';
    overlay.dataset.step = step;
    overlay.id = 'exam-start-gate';
    overlay.innerHTML = this.render(step);
    document.body.appendChild(overlay);
    this.overlay = overlay;
    return overlay;
  }

  /** a11y (#743): 名前付きの modal dialog にし、Tab を閉じ込める。キャンセル経路は無い (sticky) ので Escape は無視する */
  private trapFocus(overlay: HTMLElement, initialFocus: HTMLElement): void {
    this.a11y = attachDialogA11y(overlay.querySelector<HTMLElement>('.exam-gate-content')!, {
      labelledBy: overlay.querySelector<HTMLElement>('h2')!,
      initialFocus,
      closeOnEscape: false,
      onRequestClose: () => undefined,
    });
  }

  /**
   * ファイルの取込とエラーの表示を配線する。この場所の試験のファイルなら `this.manifest` に読み込み、別の試験の
   * ファイルならその作業スペースへ移る。`onLoadedChange` は、読み込んだファイルが変わる (無くなる) たびに呼ぶ。
   */
  private wireFileIntake(overlay: HTMLElement, onLoadedChange: () => void) {
    const fileInput = overlay.querySelector<HTMLInputElement>('#exam-gate-file')!;
    const dropzone = overlay.querySelector<HTMLElement>('#exam-gate-dropzone')!;
    const filenameEl = overlay.querySelector<HTMLElement>('#exam-gate-filename')!;
    const errorEl = overlay.querySelector<HTMLElement>('#exam-gate-error')!;

    // reason は E2E が翻訳テキストではなくこれを読むための状態契約 (editor/AGENTS.md)。
    // 選んだファイルを開かなかった理由 (`ExamFileError`) だけに付け、「開始」の後の誤りでは付けない。
    const showError = (msg: string, reason?: ExamFileError): void => {
      errorEl.textContent = msg;
      if (reason) errorEl.dataset.reason = reason;
      else delete errorEl.dataset.reason;
      errorEl.hidden = false;
    };
    const clearError = (): void => {
      errorEl.hidden = true;
      delete errorEl.dataset.reason;
    };
    const load = (filename: string, loaded: LoadedExamPackage | null): void => {
      this.manifest = loaded;
      dropzone.classList.toggle('has-file', loaded !== null);
      filenameEl.textContent = loaded ? filename : t('exam.gate.dropHint');
      onLoadedChange();
    };
    const reject = (reason: ExamFileError): void => {
      load('', null);
      showError(t(FILE_ERROR_MESSAGES[reason]), reason);
    };

    const open = async (filename: string, text: string): Promise<void> => {
      if (this.busy) return;
      const { workspace } = this.place;
      // 既定の editor は legacy の `.tcexam` を開かない (#937 / #916 の決定 3)。新しく legacy で記録させず、作問画面で
      // 新しい形式で書き出し直させる (dev で legacy に上書きした editor だけが、`/exam` でその場で開く)
      const read = readExamPackage(text, {
        acceptsLegacy: workspace === null && isLegacyWritingEnabled(),
      });
      if ('rejected' in read) return reject(read.rejected);
      if (read.format === 'legacy') return load(filename, read);

      const picked: PickedExamPackage = { filename, file: read.manifest };
      if (read.workspace.namespace === workspace?.namespace) {
        this.place.keep(picked);
        return load(filename, read);
      }
      // 移る間は「開始」を押せないように、前に読み込んだファイルを外す
      load('', null);
      this.busy = true;
      try {
        const result = await this.place.moveTo(picked, read.workspace);
        if (result !== 'moved') reject(result);
      } catch {
        reject('move-failed');
      } finally {
        this.busy = false;
      }
    };

    const handleFile = (file: File): void => {
      clearError();
      const reader = new FileReader();
      reader.onload = () => void open(file.name, String(reader.result));
      reader.onerror = () => showError(t('exam.gate.errorInvalidFile'));
      reader.readAsText(file);
    };

    // ファイル取込 (ピッカー。キーボードでは Enter / Space。#743)
    dropzone.addEventListener('click', () => fileInput.click());
    makeDropzoneKeyboardOperable(dropzone, () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) handleFile(file);
      // 移れなかったときに、同じファイルをもう一度選んでも change が届くようにする
      fileInput.value = '';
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

    return { load, reject, showError, clearError };
  }

  /** 署名検証 → 復号 → examContext 構築。失敗時はゲートに留まりエラー表示する。 */
  private async attemptUnlock(
    rawCode: string,
    startBtn: HTMLButtonElement,
    showError: (msg: string) => void,
    clearError: () => void,
    onSuccess: (result: ExamUnlockResult) => void
  ): Promise<void> {
    if (!this.manifest) {
      showError(t('exam.gate.errorNoFile'));
      return;
    }
    const loaded = this.manifest;
    const token = canonicalizeStartToken(rawCode);
    if (token.length === 0) {
      showError(t('exam.gate.errorNoCode'));
      return;
    }

    clearError();
    const originalLabel = startBtn.innerHTML;
    this.busy = true;
    startBtn.disabled = true;
    startBtn.innerHTML = `<i class="codicon codicon-loading codicon-modifier-spin"></i> ${escapeHtml(t('exam.gate.unlocking'))}`;

    try {
      if (loaded.format !== 'legacy') {
        // 新仕様 (#935): 出題者鍵 registry で署名検証 → 監督コードで復号 → packageHash。手順は版が決める
        const file = loaded.manifest;
        const sig = await verifySealedExamPackage(file);
        if (!sig.valid) {
          showError(t('exam.gate.errorUntrusted'));
          return;
        }
        const dec = await decryptSealedExamPackage(file, token);
        if (!dec.ok) {
          // 誤コードと、平文がバンドルでない (= 仕様に合わない問題) を分ける。後者は作り直しが要る形式不正
          showError(dec.code === 'decrypt-failed' ? t('exam.gate.errorWrongCode') : t('exam.gate.errorInvalidFile'));
          return;
        }
        const { workspace: _workspace, ...opened } = loaded;
        onSuccess({
          ...opened,
          plaintext: dec.plaintext,
          packageHash: sealedExamPackageHash(file),
          startToken: token,
        });
        return;
      }
      const manifest = loaded.manifest;
      // 1. 出題者鍵レジストリで署名検証 (本物の問題か)
      const sig = await verifyExamPackageSignature(manifest);
      if (!sig.valid) {
        showError(t('exam.gate.errorUntrusted'));
        return;
      }
      // 2. 監督コードで復号 (誤コードは GCM 認証で失敗)
      const dec = await decryptExamPackage(manifest, token);
      if (!dec.ok) {
        showError(t('exam.gate.errorWrongCode'));
        return;
      }
      // 3. packageHash を確定し、セッション構築は呼び出し側へ渡す
      //    (問題=タブの分解と examContext 組み立ては runExamUnlock が decodeExamPlaintext で行う)。
      const packageHash = await computeExamPackageHash(manifest);
      onSuccess({ manifest, plaintext: dec.plaintext, packageHash, startToken: token });
    } catch {
      showError(t('exam.gate.errorUnlockFailed'));
    } finally {
      this.busy = false;
      startBtn.innerHTML = originalLabel;
      startBtn.disabled = false;
      // 監督コードの欄が無いときは、押せない間に外れたフォーカスを「開始」へ戻す
      if (this.overlay?.dataset.proctorCode === 'none') startBtn.focus();
    }
  }

  private close(): void {
    this.a11y?.close();
    this.a11y = null;
    this.overlay?.classList.add('hidden');
    const overlay = this.overlay;
    setTimeout(() => overlay?.remove(), 200);
    this.overlay = null;
  }

  private render(step: ExamGateStep): string {
    const isFileStep = step === 'file';
    return `
      <div class="modal-dialog exam-gate-content">
        <div class="modal-header">
          <i class="codicon codicon-lock" aria-hidden="true"></i>
          <h2 id="exam-gate-title">${escapeHtml(t(isFileStep ? 'exam.gate.fileStepTitle' : 'exam.gate.title'))}</h2>
        </div>
        <div class="modal-body">
        <p class="exam-gate-desc" id="exam-gate-description">${escapeHtml(t(isFileStep ? 'exam.gate.fileStepDescription' : 'exam.gate.description'))}</p>

        <div class="exam-gate-field">
          <label id="exam-gate-package-label">${escapeHtml(t('exam.gate.packageLabel'))}</label>
          <div class="exam-gate-dropzone" id="exam-gate-dropzone" role="button" tabindex="0"
               aria-labelledby="exam-gate-package-label exam-gate-filename">
            <i class="codicon codicon-inbox"></i>
            <span id="exam-gate-filename">${escapeHtml(t('exam.gate.dropHint'))}</span>
            <input type="file" id="exam-gate-file" accept=".tcexam,application/json" hidden>
          </div>
        </div>

        ${isFileStep ? '' : this.renderUnlockFields()}
        <p class="exam-gate-error" id="exam-gate-error" hidden></p>
        </div>
        ${isFileStep ? '' : this.renderStart()}
      </div>
    `;
  }

  /** 解錠の段だけの欄: 監督コード・人間確認 */
  private renderUnlockFields(): string {
    return `
        <ul class="input-conditions" id="exam-gate-conditions" hidden></ul>
        ${EXAM_ENVIRONMENT_SECTION_HTML}

        <div class="exam-gate-field" id="exam-gate-code-field">
          <label for="exam-gate-code">${escapeHtml(t('exam.gate.codeLabel'))}</label>
          <input type="text" id="exam-gate-code" class="text-input text-input-mono exam-gate-code-input"
                 autocomplete="off" autocapitalize="characters" spellcheck="false"
                 placeholder="ABCD-EFGH" aria-describedby="exam-gate-conditions">
        </div>

        <div class="exam-gate-attestation" id="exam-gate-attestation" data-attestation-state="off" hidden>
          <p class="exam-gate-attestation-status" id="exam-gate-attestation-status" role="status" aria-live="polite"></p>
          <div class="exam-gate-turnstile hidden" id="exam-gate-turnstile">
            <div id="exam-gate-turnstile-widget"></div>
          </div>
        </div>
    `;
  }

  private renderStart(): string {
    return `
        <div class="modal-footer">
          <button class="btn btn-primary" id="exam-gate-start" disabled>
            <i class="codicon codicon-play" aria-hidden="true"></i> ${escapeHtml(t('exam.gate.startButton'))}
          </button>
        </div>
    `;
  }
}
