/**
 * C / C++ の実行系の読み込みの表示 (`index.html` の静的 overlay `#clang-loading-overlay`。#1069)。
 *
 * - 段階 (`data-clang-phase`): `preparing` (Worker・Wasmer の起動) → `downloading` (コンパイラの取得。取得するときだけ)
 *   → `loading` (取得した・取得済みのコンパイラの読み込み) → `checking` (動作確認。取得したときだけ。#1531)。取得に失敗したら `failed` にして「再試行」「編集に戻る」を出す
 * - 取得が始まったら、段階 (取得と展開・読み込み・動作確認) を並べて `data-step-state` で進み具合を出す (#1531)。展開は
 *   ブラウザが取得しながら行うので分けない。取得しない読み込み (停止の後の作り直し) では並べない
 * - 属性の取得の量は展開後のバイト数 (`data-clang-received`)。総量 (`data-clang-total`) が分かるときだけ割合
 *   (`data-clang-percent`) を出し、バー (`role="progressbar"` の `aria-valuenow` と幅) をそれに合わせる。分からないときは
 *   取得した量だけを出し、バーは往復のアニメーションにする (推測の割合を出さない)
 * - 総量が分かるときの文言は、圧縮後の大きさ (実際の通信量。`transferBytes`) と割合で書く。展開後の量を出すと、その量を
 *   ダウンロードすると読める (#1527)。圧縮後の受信量はブラウザから測れないので、受け取った量の MB は書かない
 * - 読み上げ (`#clang-announce` の live region) は段階が変わったときだけ書き換える。取得の量の更新では読み上げない
 * - 失敗の選択はキーボードで選べる: 開くと「再試行」にフォーカスし、Tab はダイアログの中を巡り、Escape は「編集に戻る」
 *
 * 再試行は呼び出し側 (`app/codeExecution.ts`) が新しい run として始め、その run が `show()` を呼ぶので、前の試行の量や失敗は残らない。
 * 状態の読み手は E2E (`packages/e2e/tests/c-runtime-progress.spec.ts`)。属性は docs/state-contract.md の表にある
 */

import { showStaticDialog, type DialogA11yHandle } from '@typedcode/app-ui/dialog-a11y';
import type { ClangFetchFailure } from '@typedcode/code-runtime/execution';
import type { InitializationProgress } from '@typedcode/code-runtime/executor-types';

export type ClangLoadingPhase = 'preparing' | 'downloading' | 'loading' | 'checking' | 'failed';

/** `clangDialog.<key>` を引く */
export type ClangDialogTranslate = (key: string, params?: Record<string, string | number>) => string;

export interface ClangLoadingOverlayOptions {
  translate: ClangDialogTranslate;
  /** 圧縮後の大きさ (`CLANG_TRANSFER_SIZE`)。総量が分かるときの文言に出す */
  transferBytes: number;
  /** 「再試行」。押すと表示を取得の準備に戻してから呼ぶ (呼び出し側が同じタブのコードで新しい run を始める) */
  onRetry: () => void;
  /** 「編集に戻る」・Escape。表示を閉じてから呼ぶ (通信も実行も始めない) */
  onBack: () => void;
}

/** 割合 (0〜100 の整数。切り捨て)。総量が分からなければ null */
export function downloadPercent(receivedBytes: number, totalBytes: number | null): number | null {
  if (totalBytes === null || totalBytes <= 0) return null;
  return Math.min(100, Math.floor((receivedBytes * 100) / totalBytes));
}

/** MB (10^6 バイト) で小数 1 桁 */
export function formatMegabytes(bytes: number): string {
  return (bytes / 1_000_000).toFixed(1);
}

/** `ready` は段階を変えない (直後に閉じる) */
const PHASE_OF_STAGE: Record<Exclude<InitializationProgress['stage'], 'ready'>, ClangLoadingPhase> = {
  sdk: 'preparing',
  compiler: 'downloading',
  runtime: 'loading',
  check: 'checking',
};

/** 並べる段階の順 (`#clang-steps` の `data-step`) */
const STEP_PHASES: readonly ClangLoadingPhase[] = ['downloading', 'loading', 'checking'];

const STEP_ICONS = {
  done: 'codicon codicon-pass',
  active: 'codicon codicon-record',
  pending: 'codicon codicon-circle-large-outline',
} as const;

const FAILURE_KEYS: Record<ClangFetchFailure['kind'], string> = {
  http: 'failedHttp',
  network: 'failedNetwork',
  interrupted: 'failedInterrupted',
};

/** 表示の中で読み書きする属性 (表示を開き直す・閉じるときに消す) */
const STATE_ATTRIBUTES = [
  'data-clang-phase',
  'data-clang-received',
  'data-clang-total',
  'data-clang-percent',
  'data-clang-failure',
  'data-clang-http-status',
];

export class ClangLoadingOverlay {
  private a11y: DialogA11yHandle | null = null;
  private phase: ClangLoadingPhase | null = null;
  private readonly title: HTMLElement | null;
  private readonly track: HTMLElement | null;
  private readonly bar: HTMLElement | null;
  private readonly status: HTMLElement | null;
  private readonly steps: HTMLElement | null;
  private readonly bytes: HTMLElement | null;
  private readonly failure: HTMLElement | null;
  private readonly failureReason: HTMLElement | null;
  private readonly announce: HTMLElement | null;
  private readonly actions: HTMLElement | null;
  private readonly retryButton: HTMLButtonElement | null;

  constructor(
    private readonly root: HTMLElement,
    private readonly options: ClangLoadingOverlayOptions
  ) {
    const find = <T extends HTMLElement>(selector: string): T | null => root.querySelector<T>(selector);
    this.title = find('#clang-title');
    this.track = find('#clang-progress');
    this.bar = find('#clang-progress-bar');
    this.status = find('#clang-status');
    this.steps = find('#clang-steps');
    this.bytes = find('#clang-bytes');
    this.failure = find('#clang-failure');
    this.failureReason = find('#clang-failure-reason');
    this.announce = find('#clang-announce');
    this.actions = find('#clang-actions');
    this.retryButton = find<HTMLButtonElement>('[data-action="retry"]');

    this.retryButton?.addEventListener('click', () => this.retry());
    find('[data-action="back"]')?.addEventListener('click', () => this.back());
  }

  /** 読み込みを始める (開いていれば、前の試行の量と失敗を消して準備の段階に戻す) */
  show(): void {
    this.phase = null;
    this.clearState();
    this.root.classList.remove('hidden');
    // 失敗の選択だけが Escape を受ける (読み込み中に閉じると、run が見えないまま進む)
    this.a11y ??= showStaticDialog(this.root, {
      labelledBy: this.title ?? undefined,
      onRequestClose: () => {
        if (this.phase === 'failed') this.back();
      },
    });
    this.setPhase('preparing');
  }

  /** 初期化の進み具合 (段階と取得の量) を出す */
  update(progress: InitializationProgress): void {
    if (this.phase === null || this.phase === 'failed') return;
    if (progress.stage !== 'ready') this.setPhase(PHASE_OF_STAGE[progress.stage]);
    const download = progress.download;
    if (!download) {
      this.renderBar();
      return;
    }
    const percent = downloadPercent(download.receivedBytes, download.totalBytes);
    this.root.setAttribute('data-clang-received', String(download.receivedBytes));
    if (percent === null) {
      this.root.removeAttribute('data-clang-total');
      this.root.removeAttribute('data-clang-percent');
    } else {
      this.root.setAttribute('data-clang-total', String(download.totalBytes));
      this.root.setAttribute('data-clang-percent', String(percent));
    }
    if (this.bytes) {
      this.bytes.textContent =
        percent === null
          ? this.options.translate('downloadReceived', { received: formatMegabytes(download.receivedBytes) })
          : this.options.translate('downloadProgress', {
              size: Math.round(this.options.transferBytes / 1_000_000),
              percent,
            });
    }
    this.renderBar();
  }

  /** 取得に失敗した: 失敗の種類と、再試行・編集に戻るを出す (フォーカスは再試行) */
  showFetchFailure(failure: ClangFetchFailure): void {
    if (this.phase === null) return;
    this.root.setAttribute('data-clang-failure', failure.kind);
    if (failure.status !== undefined) this.root.setAttribute('data-clang-http-status', String(failure.status));
    if (this.failureReason) {
      this.failureReason.textContent = this.options.translate(FAILURE_KEYS[failure.kind], {
        status: failure.status ?? '',
      });
    }
    this.setPhase('failed');
    this.retryButton?.focus();
  }

  /** 閉じる (読み込みが終わった・編集に戻った) */
  hide(): void {
    this.phase = null;
    this.clearState();
    if (this.announce) this.announce.textContent = '';
    this.root.classList.add('hidden');
    const a11y = this.a11y;
    this.a11y = null;
    a11y?.close();
  }

  private retry(): void {
    if (this.phase !== 'failed') return;
    // 連打しても 1 回: 押した時点で失敗の選択を外す (続く run の show() が同じ状態から始める)
    this.show();
    this.options.onRetry();
  }

  private back(): void {
    if (this.phase !== 'failed') return;
    this.hide();
    this.options.onBack();
  }

  private setPhase(phase: ClangLoadingPhase): void {
    const changed = phase !== this.phase;
    this.phase = phase;
    this.root.setAttribute('data-clang-phase', phase);
    const failed = phase === 'failed';
    if (this.title) {
      this.title.textContent = this.options.translate(failed ? 'failedTitle' : 'title');
    }
    if (this.failure) this.failure.hidden = !failed;
    if (this.actions) this.actions.hidden = !failed;
    if (this.status && !failed) this.status.textContent = this.options.translate(phase);
    if (changed && this.announce) {
      // 読み上げは段階が変わったときだけ (取得の量の更新では書き換えない)。再試行で開き直したときに同じ段階の
      // 文言を書き直して二重に読ませない
      const text = failed
        ? `${this.title?.textContent ?? ''} ${this.failureReason?.textContent ?? ''}`.trim()
        : this.options.translate(phase);
      if (this.announce.textContent !== text) this.announce.textContent = text;
    }
    this.renderSteps();
    this.renderBar();
  }

  /** 段階の並びを今の段階に合わせる。取得が始まるまでと、取得しない読み込み・失敗では出さない */
  private renderSteps(): void {
    if (!this.steps) return;
    const current = this.phase ? STEP_PHASES.indexOf(this.phase) : -1;
    if (this.phase === 'downloading') this.steps.hidden = false;
    if (current === -1) this.steps.hidden = true;
    [...this.steps.children].forEach((step, index) => {
      const state = index < current ? 'done' : index === current ? 'active' : 'pending';
      step.setAttribute('data-step-state', state);
      if (state === 'active') step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
      const icon = step.querySelector('i');
      if (icon) icon.className = STEP_ICONS[state];
    });
  }

  /** バーを割合に合わせる。割合が分からない段階では往復のアニメーションにする */
  private renderBar(): void {
    const percentAttr = this.root.getAttribute('data-clang-percent');
    const determinate = this.phase === 'downloading' && percentAttr !== null;
    if (this.bar) {
      this.bar.toggleAttribute('data-indeterminate', !determinate);
      this.bar.style.width = determinate ? `${percentAttr}%` : '';
    }
    if (this.track) {
      if (determinate) {
        this.track.setAttribute('aria-valuenow', percentAttr);
        this.track.setAttribute('aria-valuetext', this.bytes?.textContent ?? '');
      } else {
        this.track.removeAttribute('aria-valuenow');
        this.track.removeAttribute('aria-valuetext');
      }
    }
  }

  private clearState(): void {
    for (const name of STATE_ATTRIBUTES) this.root.removeAttribute(name);
    if (this.bytes) this.bytes.textContent = '';
    if (this.steps) this.steps.hidden = true;
    if (this.failureReason) this.failureReason.textContent = '';
  }
}
