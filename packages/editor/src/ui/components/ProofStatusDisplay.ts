/**
 * ProofStatusDisplay - 証明ステータスのステータスバー表示
 * イベント数、ハッシュ、処理進捗をリアルタイム表示
 */

import type { RecordingStatus } from '@typedcode/shared';
import { t } from '../../i18n/index.js';

/** 表示する 3 値 (件数・現在のハッシュ・PoSW 待ちの件数) */
export type ProofStats = RecordingStatus;

/**
 * 表示が読む proof (`TypingProof`)。読むのは events を走査しない `getRecordingStatus` だけにする (#1080)。
 * 表示の更新は打鍵のたびに走るので、種別の集計で全履歴をたどる `getStats` は使わない
 */
export interface ProofStatusSource {
  getRecordingStatus(): ProofStats;
}

/** 表示する proof (アクティブなタブのもの) を返す。タブが無ければ null */
export type ProofSourceCallback = () => ProofStatusSource | null;
export type SnapshotCallback = (content: string) => Promise<{ index: number; recorded: boolean }>;

const PROGRESS_RING_CIRCUMFERENCE = 2 * Math.PI * 8; // 円周 = 2πr (r=8)

export class ProofStatusDisplay {
  private eventCountEl: HTMLElement | null;
  private currentHashEl: HTMLElement | null;
  private proofStatusItemEl: HTMLElement | null;
  private proofProgressRing: HTMLElement | null;
  private progressBar: SVGCircleElement | null;
  private peakPendingCount = 0;
  private getProofSource: ProofSourceCallback | null = null;
  private snapshotCallback: SnapshotCallback | null = null;
  private getEditorContent: (() => string) | null = null;
  private lastSnapshotEventCount = 0;

  constructor() {
    this.eventCountEl = document.getElementById('event-count');
    this.currentHashEl = document.getElementById('current-hash');
    this.proofStatusItemEl = document.getElementById('proof-status-item');
    this.proofProgressRing = document.getElementById('proof-progress-ring');
    this.progressBar = document.getElementById('progress-bar') as SVGCircleElement | null;
  }

  /**
   * 表示する proof を返すコールバックを設定 (#1080)。表示は proof の `getRecordingStatus` だけを読む
   */
  setProofSource(callback: ProofSourceCallback): void {
    this.getProofSource = callback;
  }

  /**
   * スナップショットコールバックを設定
   */
  setSnapshotCallback(callback: SnapshotCallback, getEditorContent: () => string): void {
    this.snapshotCallback = callback;
    this.getEditorContent = getEditorContent;
  }

  /**
   * ステータス表示を更新
   */
  update(): void {
    const stats = this.getProofSource?.()?.getRecordingStatus();
    if (!stats) return;

    // イベント数を更新 (data-count は状態契約。packages/editor/AGENTS.md「状態契約」)
    if (this.eventCountEl) {
      this.eventCountEl.textContent = String(stats.totalEvents);
      this.eventCountEl.dataset.count = String(stats.totalEvents);
    }

    // 現在のハッシュを更新 (表示は省略形、data-hash は省略しない完全な値)
    if (this.currentHashEl && stats.currentHash) {
      this.currentHashEl.textContent = stats.currentHash.substring(0, 16) + '...';
      this.currentHashEl.title = stats.currentHash;
      this.currentHashEl.dataset.hash = stats.currentHash;
    }

    // プログレスリングを更新
    this.updateProgressRing(stats);

    // 100イベントごとにスナップショット記録
    this.checkSnapshot(stats);
  }

  /**
   * プログレスリングを更新
   */
  private updateProgressRing(stats: ProofStats): void {
    if (!this.proofProgressRing || !this.progressBar) return;

    if (stats.pendingCount > 0) {
      // 処理中: プログレスリングを表示
      this.proofProgressRing.classList.add('processing');

      // ピーク値を更新（キューが増えた場合）
      if (stats.pendingCount > this.peakPendingCount) {
        this.peakPendingCount = stats.pendingCount;
      }

      // 進捗を計算（処理済み / ピーク値）
      const processed = this.peakPendingCount - stats.pendingCount;
      const progress = this.peakPendingCount > 0 ? processed / this.peakPendingCount : 0;

      // stroke-dashoffsetを設定（0 = 100%, circumference = 0%）
      const offset = PROGRESS_RING_CIRCUMFERENCE * (1 - progress);
      this.progressBar.style.strokeDashoffset = String(offset);

      // ツールチップを更新 (表示言語で。index.html の data-i18n-title と同じく翻訳する = #739)
      this.proofStatusItemEl?.setAttribute(
        'title',
        t('processingDialog.statusWithProgress', {
          count: stats.pendingCount,
          processed,
          total: this.peakPendingCount,
        })
      );
    } else {
      // 待機中: プログレスリングを非表示、ピークをリセット
      this.proofProgressRing.classList.remove('processing');
      this.peakPendingCount = 0;
      this.progressBar.style.strokeDashoffset = String(PROGRESS_RING_CIRCUMFERENCE);
      this.proofStatusItemEl?.setAttribute('title', t('statusBar.proofStatusTitle'));
    }
  }

  /**
   * 100イベントごとにスナップショットをチェック
   */
  private checkSnapshot(stats: ProofStats): void {
    if (!this.snapshotCallback || !this.getEditorContent) return;

    // 100イベントごとにスナップショット記録
    const snapshotThreshold = Math.floor(stats.totalEvents / 100) * 100;
    if (stats.totalEvents > 0 && stats.totalEvents % 100 === 0 && snapshotThreshold > this.lastSnapshotEventCount) {
      this.lastSnapshotEventCount = snapshotThreshold;
      const editorContent = this.getEditorContent();

      this.snapshotCallback(editorContent)
        .then((result) => {
          if (result.recorded) {
            console.log('[TypedCode] Content snapshot recorded at event', result.index);
            // スナップショットは EventRecorder を通さずに記録されるので、これが最後のイベントだと
            // カウンタ (状態契約の data-count / data-hash) が 1 件ぶん遅れたまま残る。記録後に表示を追従させる。
            // 再入しても totalEvents が 100 の倍数を外れる (または閾値が進んでいる) ので二重には記録しない。
            this.update();
          } else {
            console.warn('[TypedCode] Content snapshot was not recorded (dropped)');
          }
        })
        .catch((error) => {
          console.error('[TypedCode] Snapshot recording failed:', error);
        });
    }
  }

  /**
   * 表示をリセット
   */
  reset(): void {
    this.peakPendingCount = 0;
    this.lastSnapshotEventCount = 0;

    if (this.eventCountEl) {
      this.eventCountEl.textContent = '0';
      this.eventCountEl.dataset.count = '0';
    }
    if (this.currentHashEl) {
      this.currentHashEl.textContent = '-';
      this.currentHashEl.title = '';
      this.currentHashEl.dataset.hash = '';
    }
    if (this.progressBar) {
      this.progressBar.style.strokeDashoffset = String(PROGRESS_RING_CIRCUMFERENCE);
    }
    this.proofProgressRing?.classList.remove('processing');
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    this.eventCountEl = null;
    this.currentHashEl = null;
    this.proofStatusItemEl = null;
    this.proofProgressRing = null;
    this.progressBar = null;
    this.getProofSource = null;
    this.snapshotCallback = null;
    this.getEditorContent = null;
  }
}
