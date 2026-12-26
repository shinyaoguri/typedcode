/**
 * VerificationProgressView - 検証の進み具合の表示 (結果パネルの `.verification-progress`)
 *
 * 段階 (metadata / chain / sampling / complete) の状態は `stepStatuses` だけが持つ。画面はその写しで、
 * どの検査をしたかを DOM から読み戻さない (#1344)。結果との画面の切り替えは ResultPanel が行う。
 */
import type { ProgressDetails, VerificationStepStatus, VerificationStepType } from '../types';
import { t } from '../i18n/index.js';

const STEPS: readonly VerificationStepType[] = ['metadata', 'chain', 'sampling', 'complete'];

/** 段階ごとの、まだ始めていないときのアイコン */
const PENDING_ICONS: Record<VerificationStepType, string> = {
  metadata: 'codicon codicon-checklist',
  chain: 'codicon codicon-link',
  sampling: 'codicon codicon-layers',
  complete: 'codicon codicon-check-all',
};

/** 1 つの段階の行の要素 */
interface StepElements {
  row: HTMLElement;
  icon: HTMLElement;
  status: HTMLElement;
}

/** 進捗バーのある段階 (complete には無い) */
type MeasuredStep = Exclude<VerificationStepType, 'complete'>;
const MEASURED_STEPS: readonly MeasuredStep[] = ['metadata', 'chain', 'sampling'];

/** 段階の進捗バーの要素 */
interface StepBarElements {
  container: HTMLElement;
  fill: HTMLElement;
  detail: HTMLElement;
}

export interface VerificationProgressHandlers {
  /** 「キャンセル」が押された (#331) */
  onCancel: () => void;
  /** 「再検証」が押された (#331) */
  onRetry: () => void;
}

/** `index.html` にあるはずの要素。無ければ、使うときでなく作成時に id を示して落とす */
function requireById<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`VerificationProgressView: #${id} is missing from index.html`);
  return el as T;
}

/** id を持たない子の要素。無ければ、親の id とセレクタを示して落とす */
function requireWithin(parent: HTMLElement, selector: string): HTMLElement {
  const el = parent.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`VerificationProgressView: #${parent.id} ${selector} is missing from index.html`);
  return el;
}

export class VerificationProgressView {
  private root: HTMLElement;
  private titleText: HTMLElement;
  private filename: HTMLElement;
  private overallFill: HTMLElement;
  private overallPercent: HTMLElement;
  private overallTime: HTMLElement;
  private detail: HTMLElement;
  private detailText: HTMLElement;
  private cancelBtn: HTMLButtonElement;
  private retryBtn: HTMLButtonElement;
  private steps: Record<VerificationStepType, StepElements>;
  private bars: Record<MeasuredStep, StepBarElements>;

  /** 段階の状態の正本。載っていない段階は pending */
  private stepStatuses = new Map<VerificationStepType, VerificationStepStatus>();
  private startTime = 0;
  private timerInterval: number | null = null;

  constructor(handlers: VerificationProgressHandlers) {
    this.root = requireWithin(requireById('result-loading'), '.verification-progress');
    this.titleText = requireById('vp-title-text');
    this.filename = requireById('vp-filename');
    this.overallFill = requireById('vp-overall-fill');
    this.overallPercent = requireById('vp-overall-percent');
    this.overallTime = requireById('vp-overall-time');
    this.detail = requireById('vp-detail');
    this.detailText = requireById('vp-detail-text');
    this.cancelBtn = requireById<HTMLButtonElement>('vp-cancel-btn');
    this.retryBtn = requireById<HTMLButtonElement>('vp-retry-btn');
    this.steps = {
      metadata: this.findStep('metadata'),
      chain: this.findStep('chain'),
      sampling: this.findStep('sampling'),
      complete: this.findStep('complete'),
    };
    this.bars = {
      metadata: this.findBar('metadata'),
      chain: this.findBar('chain'),
      sampling: this.findBar('sampling'),
    };

    this.cancelBtn.addEventListener('click', () => handlers.onCancel());
    this.retryBtn.addEventListener('click', () => handlers.onRetry());
  }

  private findStep(step: VerificationStepType): StepElements {
    const row = requireById(`vp-step-${step}`);
    return { row, icon: requireWithin(row, '.vp-step-icon'), status: requireById(`vp-status-${step}`) };
  }

  private findBar(step: MeasuredStep): StepBarElements {
    const container = requireById(`vp-progress-${step}`);
    return {
      container,
      fill: requireWithin(container, '.vp-step-fill'),
      detail: requireWithin(container, '.vp-step-detail'),
    };
  }

  /**
   * 表示を始めからにして、経過時間を数え始める
   */
  start(filename: string): void {
    this.reset(filename);

    this.startTime = Date.now();
    this.timerInterval = window.setInterval(() => this.paintElapsedTime(), 100);

    // 検証中 (待機中を含む) はキャンセルを押せる (#331)
    this.setActions('running');
  }

  /**
   * 検証をキャンセルした表示 (#331)。段階は始めからに戻し、再検証の導線を出す
   */
  cancel(filename: string): void {
    this.reset(filename);
    this.setActions('cancelled');
  }

  /**
   * 検証からの進み具合の通知を、段階の状態と表示へ写す
   */
  report(details: ProgressDetails, overallPercent: number): void {
    const { phase, current, total } = details;
    const percent = (current / total) * 100;

    this.setOverallPercent(overallPercent);

    if (phase === 'metadata' || phase === 'init') {
      // メタデータ検証中
      this.setStep('metadata', 'running');
      this.setStepPercent('metadata', percent);
    } else if (phase === 'chain' || phase === 'full' || phase === 'fallback') {
      // 全件検証（チェックポイントなしでフォールバック）
      this.completeStep('metadata');
      // chain の行はフォールバック時のみ表示
      this.steps.chain.row.style.display = '';
      this.setStep('chain', 'running', t('progress.statusFallback'));
      // サンプリングはスキップ（チェックポイントなしのため）
      this.setStep('sampling', 'skipped', t('progress.statusNoCheckpoints'));
      this.setStepPercent(
        'chain',
        percent,
        t('progress.chainDetail', { current: current.toLocaleString(), total: total.toLocaleString() })
      );
    } else if (phase === 'segment' || phase === 'checkpoint') {
      // サンプリング検証（チェックポイントあり。chain の行は非表示のまま）
      this.completeStep('metadata');
      this.setStep('sampling', 'running');
      this.setStepPercent('sampling', percent, this.samplingDetail(details));
    } else if (phase === 'complete') {
      this.completeStep('metadata');
      // フォールバックしたときだけ chain を、しなかったときだけ sampling を完了にする
      if (this.stepStatuses.get('chain') === 'running') this.completeStep('chain');
      if (this.stepStatuses.get('sampling') !== 'skipped') this.completeStep('sampling');
      this.finish();
    }
  }

  /**
   * 検証が終わった表示にする
   */
  finish(): void {
    this.stopTimer();
    this.setActions('settled');
    this.setOverallPercent(100);
    this.setStep('complete', 'success');
  }

  /**
   * 検証が `step` で失敗した表示にする
   */
  fail(step: VerificationStepType, message?: string): void {
    this.stopTimer();
    this.setActions('settled');
    this.setStep(step, 'error');
    if (message) {
      this.detail.style.display = 'block';
      this.detailText.textContent = message;
    }
  }

  /**
   * 経過時間を数えるのを止める
   */
  stopTimer(): void {
    if (this.timerInterval !== null) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  }

  private reset(filename: string): void {
    this.stopTimer();
    this.filename.textContent = filename;
    this.setOverallPercent(0);
    this.overallTime.textContent = '0:00';
    this.detail.style.display = 'none';

    this.stepStatuses.clear();
    for (const step of STEPS) this.paintStep(step, 'pending', '');
    for (const step of MEASURED_STEPS) {
      this.bars[step].container.style.display = 'none';
      this.bars[step].fill.style.width = '0%';
    }
    this.steps.chain.row.style.display = 'none';
  }

  /**
   * ヘッダの見出しと操作ボタンを切り替える。running = 検証中 (キャンセル可)、
   * cancelled = キャンセル済み (再検証可)、settled = 完了・エラー (どちらも出さない)。
   */
  private setActions(state: 'running' | 'cancelled' | 'settled'): void {
    const cancelled = state === 'cancelled';
    this.root.classList.toggle('vp-cancelled', cancelled);
    this.titleText.textContent = cancelled ? t('progress.cancelled') : t('progress.verifying');
    this.cancelBtn.hidden = state !== 'running';
    this.retryBtn.hidden = !cancelled;
  }

  private paintElapsedTime(): void {
    const seconds = Math.floor((Date.now() - this.startTime) / 1000);
    const minutes = Math.floor(seconds / 60);
    this.overallTime.textContent = `${minutes}:${(seconds % 60).toString().padStart(2, '0')}`;
  }

  private setOverallPercent(percent: number): void {
    const clamped = Math.max(0, Math.min(100, percent));
    this.overallFill.style.width = `${clamped}%`;
    this.overallPercent.textContent = `${Math.round(clamped)}%`;
  }

  private completeStep(step: MeasuredStep): void {
    this.setStep(step, 'success');
    this.setStepPercent(step, 100);
  }

  /** 段階の状態を変える (状態が変わらず文言の指定も無ければ描き直さない。チカチカ防止) */
  private setStep(step: VerificationStepType, status: VerificationStepStatus, statusText?: string): void {
    if (this.stepStatuses.get(step) === status && !statusText) return;
    this.stepStatuses.set(step, status);

    const defaultStatusText: Record<VerificationStepStatus, string> = {
      pending: '',
      running: t('progress.statusRunning'),
      success: t('progress.statusDone'),
      error: t('progress.statusError'),
      skipped: t('progress.statusSkipped'),
    };
    this.paintStep(step, status, statusText || defaultStatusText[status]);
  }

  private paintStep(step: VerificationStepType, status: VerificationStepStatus, statusText: string): void {
    const icons: Record<VerificationStepStatus, string> = {
      pending: PENDING_ICONS[step],
      running: 'codicon codicon-loading codicon-modifier-spin',
      success: 'codicon codicon-check',
      error: 'codicon codicon-close',
      skipped: 'codicon codicon-dash',
    };
    const el = this.steps[step];
    // data-status は CSS 用
    el.row.dataset.status = status;
    // 完了した段階の接続線
    el.row.classList.toggle('completed', status === 'success');
    el.icon.className = `vp-step-icon ${status}`;
    el.icon.innerHTML = `<i class="${icons[status]}" aria-hidden="true"></i>`;
    el.status.textContent = statusText;
  }

  private setStepPercent(step: MeasuredStep, percent: number, detail?: string): void {
    const bar = this.bars[step];
    bar.container.style.display = 'flex';
    bar.fill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    if (detail) bar.detail.textContent = detail;
  }

  /** 検証済み / 対象イベント数 (全イベント数) の形式 */
  private samplingDetail({ current, total, totalEvents }: ProgressDetails): string {
    return totalEvents
      ? t('progress.samplingDetailWithTotal', {
          current: current.toLocaleString(),
          total: total.toLocaleString(),
          totalEvents: totalEvents.toLocaleString(),
        })
      : t('progress.samplingDetail', { current: current.toLocaleString(), total: total.toLocaleString() });
  }
}
