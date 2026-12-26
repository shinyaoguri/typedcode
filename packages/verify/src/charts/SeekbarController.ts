/**
 * SeekbarController - シークバーコントローラー
 *
 * タイムラインのシークバー操作を管理するコントローラー。
 * seekbar.ts から抽出。
 */

import { escapeHtml, type StoredEvent, type ProcessKeyMoment } from '@typedcode/shared';
import type { ProofReplay, ReplayState } from '@typedcode/verifier/replay';
import { t } from '../i18n/index.js';
import { ChartUtils } from './ChartUtils.js';
import type { IntegratedChart } from './IntegratedChart.js';

/**
 * 再生モード (Phase 8 W3-C)。
 * - steps: 50ms ごとに 1 イベント (等間隔・従来挙動)
 * - x1/x10/x60: イベントの実 timestamp に比例した再生 (停止・バーストの緩急が見える)
 */
export type PlaybackMode = 'steps' | 'x1' | 'x10' | 'x60';

const PLAYBACK_MODE_ORDER: PlaybackMode[] = ['steps', 'x1', 'x10', 'x60'];
const PLAYBACK_MODE_LABEL: Record<PlaybackMode, string> = {
  steps: '=',
  x1: '×1',
  x10: '×10',
  x60: '×60',
};
const PLAYBACK_SPEED: Record<Exclude<PlaybackMode, 'steps'>, number> = {
  x1: 1,
  x10: 10,
  x60: 60,
};
const PLAY_TICK_MS = 50;

/**
 * 表示中の位置の再現の状態 (状態契約の `#seekbar-replay-state`)。`partial`: 適用できないイベントを飛ばした後。
 * `unsupported`: 対応していない版・構造の proof。`content-mismatch`: 再生の結果と違う、提出された本文を出している
 */
interface ReplayNotice {
  state: 'exact' | 'partial' | 'unsupported' | 'content-mismatch';
  /** 再現できていない最初のイベント */
  fromEventIndex?: number;
}

const REPLAY_NOTICE_KEY = {
  partial: 'seekbar.replayPartial',
  unsupported: 'seekbar.replayUnsupported',
  'content-mismatch': 'seekbar.replayContentMismatch',
} as const;

// ============================================================================
// 型定義
// ============================================================================

/** SeekbarController の設定 */
export interface SeekbarControllerOptions {
  /** フローティングシークバー要素 */
  floatingSeekbar: HTMLElement | null;
  /** スライダー要素 */
  slider: HTMLInputElement | null;
  /** 進捗バー要素 */
  progressBar: HTMLElement | null;
  /** 時間表示要素 */
  timeDisplay: HTMLElement | null;
  /** イベント数表示要素 */
  eventCountDisplay: HTMLElement | null;
  /** 先頭ボタン */
  startButton: HTMLElement | null;
  /** 前へボタン */
  prevButton: HTMLElement | null;
  /** 再生ボタン */
  playButton: HTMLElement | null;
  /** 再生アイコン要素 */
  playIcon: HTMLElement | null;
  /** 次へボタン */
  nextButton: HTMLElement | null;
  /** 終端ボタン */
  endButton: HTMLElement | null;
  /** 再生速度ボタン (W3-C。クリックでモード巡回) */
  speedButton?: HTMLElement | null;
  /** 見どころマーカーのコンテナ (W3-C。トラック上に重ねる) */
  markersContainer?: HTMLElement | null;
  /** コンテンツプレビュー要素 */
  contentPreview: HTMLElement | null;
  /** 記録どおりに再現できていないことの表示 (#812) */
  replayState?: HTMLElement | null;
}

/** シークバーコールバック */
export interface SeekbarCallbacks {
  /** 位置変更時 */
  onSeek?: (eventIndex: number) => void;
  /** 再生状態変更時 */
  onPlayStateChange?: (isPlaying: boolean) => void;
}

// ============================================================================
// SeekbarController クラス
// ============================================================================

/**
 * シークバーコントローラー
 */
export class SeekbarController {
  private options: SeekbarControllerOptions;
  private callbacks: SeekbarCallbacks;

  // 状態
  private events: StoredEvent[] = [];
  private currentIndex: number = 0;
  private isPlaying: boolean = false;
  private playInterval: ReturnType<typeof setInterval> | null = null;
  private finalContent: string = '';
  /** 途中の本文を組み立てる再生 (`@typedcode/verifier/replay`)。検証はしていない */
  private replay: ProofReplay | null = null;
  /** すべて再現できたのに、結果が提出された本文と違うか */
  private contentMismatch = false;
  /** 再生モード (W3-C)。既定は従来挙動の等間隔。 */
  private playbackMode: PlaybackMode = 'steps';
  /** 実時間比例再生の仮想時刻 (イベント timestamp 系の ms)。 */
  private virtualTimeMs = 0;
  /**
   * コードプレビューに描いた本文と、そのとき作った先頭・末尾の子ノード (#1081)。本文が同じで子ノードも
   * 描いたままなら innerHTML を置き換えない。結果パネル (ResultPanel) も同じ code 要素に書くので、子ノードが
   * 入れ替わっていたら外から書き換えられたとみなして描き直す。前に描いた添字だけを覚えて省くと、外からの
   * 書き換えや同じ件数の別答案への切り替えのあとに古い表示が残る。
   */
  private renderedPreview: { content: string; first: ChildNode | null; last: ChildNode | null } | null = null;

  // Chart.js連携
  private integratedChart: IntegratedChart | null = null;

  // イベントリスナーの参照（クリーンアップ用）
  private boundHandlers: {
    onSliderInput?: (e: Event) => void;
    onStartClick?: () => void;
    onPrevClick?: () => void;
    onPlayClick?: () => void;
    onNextClick?: () => void;
    onEndClick?: () => void;
    onSpeedClick?: () => void;
  } = {};

  constructor(options: SeekbarControllerOptions, callbacks: SeekbarCallbacks = {}) {
    this.options = options;
    this.callbacks = callbacks;
  }

  /**
   * シークバーを初期化。`events` は時刻と件数、`replay` は同じ答案の本文の組み立てに使う (`allowPartial` で開いたもの。
   * 読めるイベントのある答案なら、対応していない版でも再生を見せる)
   */
  initialize(events: StoredEvent[], replay: ProofReplay, submittedContent: string): void {
    if (!events || events.length === 0) return;

    this.events = events;
    this.renderedPreview = null;
    this.replay = replay;
    const conclusion = replay.conclusion();
    this.contentMismatch = conclusion.status === 'content-mismatch';
    // 本文の無い答案では、最後の位置に再生の結果を出す。これがないと最後の位置が空になる
    this.finalContent = submittedContent || ('content' in conclusion ? conclusion.content : '');
    this.currentIndex = events.length;
    // 統合グラフは前の答案のマーカーを引き継いで描かれる (draw は注釈を組み直すだけ) ので、
    // 読み込み直後と同じ「マーカーなし」に戻す。残すと別の答案に前の答案の位置が出る (#1081)
    this.integratedChart?.clearMarker();

    // シークバーを表示
    if (this.options.floatingSeekbar) {
      this.options.floatingSeekbar.style.display = 'flex';
    }

    // スライダーを設定
    if (this.options.slider) {
      this.options.slider.max = String(events.length);
      this.options.slider.value = String(events.length);
    }

    this.updateUI();
  }

  /**
   * 表示中の答案に読めるイベントが無いとき (#1098)。前の答案の再生を止めてシークバーを隠し、events・見どころ・
   * 範囲と位置を捨てる。止めないと、前の答案の再生が表示中の答案のコードプレビューを書き換え続ける。
   * コードプレビューには書かない (本文は結果パネルが表示中の答案で書いている)。次の答案は initialize で出す。
   */
  clear(): void {
    this.hide();
    this.events = [];
    this.currentIndex = 0;
    this.finalContent = '';
    this.replay = null;
    this.contentMismatch = false;
    if (this.options.replayState) this.renderReplayNotice(this.options.replayState, { state: 'exact' });
    this.renderedPreview = null;
    if (this.options.slider) {
      this.options.slider.max = '0';
      this.options.slider.value = '0';
    }
    this.options.markersContainer?.replaceChildren();
  }

  /**
   * イベントリスナーを設定
   */
  setupEventListeners(): void {
    // スライダー
    if (this.options.slider) {
      this.boundHandlers.onSliderInput = (e: Event) => {
        const value = parseInt((e.target as HTMLInputElement).value, 10);
        this.seekTo(value);
      };
      this.options.slider.addEventListener('input', this.boundHandlers.onSliderInput);
    }

    // ボタン
    if (this.options.startButton) {
      this.boundHandlers.onStartClick = () => this.seekTo(0);
      this.options.startButton.addEventListener('click', this.boundHandlers.onStartClick);
    }

    if (this.options.prevButton) {
      this.boundHandlers.onPrevClick = () => this.seekTo(Math.max(0, this.currentIndex - 1));
      this.options.prevButton.addEventListener('click', this.boundHandlers.onPrevClick);
    }

    if (this.options.playButton) {
      this.boundHandlers.onPlayClick = () => this.togglePlay();
      this.options.playButton.addEventListener('click', this.boundHandlers.onPlayClick);
    }

    if (this.options.nextButton) {
      this.boundHandlers.onNextClick = () => this.seekTo(Math.min(this.events.length, this.currentIndex + 1));
      this.options.nextButton.addEventListener('click', this.boundHandlers.onNextClick);
    }

    if (this.options.endButton) {
      this.boundHandlers.onEndClick = () => this.seekTo(this.events.length);
      this.options.endButton.addEventListener('click', this.boundHandlers.onEndClick);
    }

    if (this.options.speedButton) {
      this.boundHandlers.onSpeedClick = () => this.cyclePlaybackMode();
      this.options.speedButton.addEventListener('click', this.boundHandlers.onSpeedClick);
      this.updateSpeedButton();
    }
  }

  /**
   * イベントリスナーを削除
   */
  removeEventListeners(): void {
    if (this.options.slider && this.boundHandlers.onSliderInput) {
      this.options.slider.removeEventListener('input', this.boundHandlers.onSliderInput);
    }
    if (this.options.startButton && this.boundHandlers.onStartClick) {
      this.options.startButton.removeEventListener('click', this.boundHandlers.onStartClick);
    }
    if (this.options.prevButton && this.boundHandlers.onPrevClick) {
      this.options.prevButton.removeEventListener('click', this.boundHandlers.onPrevClick);
    }
    if (this.options.playButton && this.boundHandlers.onPlayClick) {
      this.options.playButton.removeEventListener('click', this.boundHandlers.onPlayClick);
    }
    if (this.options.nextButton && this.boundHandlers.onNextClick) {
      this.options.nextButton.removeEventListener('click', this.boundHandlers.onNextClick);
    }
    if (this.options.endButton && this.boundHandlers.onEndClick) {
      this.options.endButton.removeEventListener('click', this.boundHandlers.onEndClick);
    }
    if (this.options.speedButton && this.boundHandlers.onSpeedClick) {
      this.options.speedButton.removeEventListener('click', this.boundHandlers.onSpeedClick);
    }
    this.boundHandlers = {};
  }

  /**
   * Chart.jsチャートを設定
   */
  setIntegratedChart(chart: IntegratedChart | null): void {
    this.integratedChart = chart;
  }

  /**
   * 指定位置にシーク
   */
  seekTo(index: number): void {
    this.currentIndex = ChartUtils.clamp(index, 0, this.events.length);
    this.updateUI();
    this.callbacks.onSeek?.(this.currentIndex);

    // Chart.jsマーカーを更新
    this.updateChartMarker();
  }

  /**
   * 時間指定でシーク（Chart.jsからの呼び出し用）
   */
  seekToTime(timestamp: number): void {
    const index = this.findEventIndexAtTime(timestamp);
    this.seekTo(index);
  }

  /**
   * Chart.jsマーカーを更新
   */
  private updateChartMarker(): void {
    if (!this.integratedChart) return;

    if (this.currentIndex > 0 && this.currentIndex <= this.events.length) {
      const event = this.events[Math.min(this.currentIndex - 1, this.events.length - 1)];
      if (event) {
        this.integratedChart.updateMarker(event.timestamp);
      }
    } else if (this.currentIndex === 0) {
      this.integratedChart.clearMarker();
    }
  }

  /**
   * 時間に対応するイベントインデックスを検索
   */
  private findEventIndexAtTime(timestamp: number): number {
    for (let i = 0; i < this.events.length; i++) {
      const event = this.events[i];
      if (event && event.timestamp >= timestamp) {
        return i;
      }
    }
    return this.events.length;
  }

  /**
   * 再生/一時停止を切り替え
   */
  togglePlay(): void {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.play();
    }
  }

  /**
   * 再生開始
   */
  play(): void {
    if (this.isPlaying) return;

    // 終端にいる場合は最初から
    if (this.currentIndex >= this.events.length) {
      this.currentIndex = 0;
    }

    this.isPlaying = true;
    this.updatePlayIcon();
    this.callbacks.onPlayStateChange?.(true);
    this.resetVirtualClock();

    this.playInterval = setInterval(() => {
      if (this.currentIndex >= this.events.length) {
        this.pause();
        return;
      }

      if (this.playbackMode === 'steps') {
        // 従来挙動: tick ごとに 1 イベント (等間隔)
        this.currentIndex++;
      } else {
        // 実時間比例: 仮想時刻を speed 倍で進め、追い越したイベントを適用する。
        // 長い停止は ×1 では実際に待たされる (それが見どころ)。×10/×60 で早送り。
        this.virtualTimeMs += PLAY_TICK_MS * PLAYBACK_SPEED[this.playbackMode];
        while (
          this.currentIndex < this.events.length &&
          this.events[this.currentIndex]!.timestamp <= this.virtualTimeMs
        ) {
          this.currentIndex++;
        }
      }

      // 次のイベントを待つ間 (位置が変わらない tick) も呼ぶ。変わっていない表示は updateUI とマーカーの側で
      // 描いてあるものと比べて省く (#1081)。ここで「位置が変わった tick だけ」に絞ると、外から書き換えられた
      // プレビューや画像から動かしたマーカーが、次のイベントまで古いまま残る
      this.updateUI();
      this.updateChartMarker();
      this.callbacks.onSeek?.(this.currentIndex);
    }, PLAY_TICK_MS);
  }

  /** 現在位置から実時間比例再生の仮想時刻を引き直す。 */
  private resetVirtualClock(): void {
    if (this.events.length === 0) return;
    this.virtualTimeMs =
      this.currentIndex > 0
        ? this.events[Math.min(this.currentIndex, this.events.length) - 1]!.timestamp
        : this.events[0]!.timestamp - PLAY_TICK_MS;
  }

  /** 再生モードを巡回 (W3-C)。再生中は仮想時刻を引き直して滑らかに切替。 */
  cyclePlaybackMode(): void {
    const i = PLAYBACK_MODE_ORDER.indexOf(this.playbackMode);
    this.playbackMode = PLAYBACK_MODE_ORDER[(i + 1) % PLAYBACK_MODE_ORDER.length]!;
    this.resetVirtualClock();
    this.updateSpeedButton();
  }

  getPlaybackMode(): PlaybackMode {
    return this.playbackMode;
  }

  private updateSpeedButton(): void {
    if (this.options.speedButton) {
      this.options.speedButton.textContent = PLAYBACK_MODE_LABEL[this.playbackMode];
    }
  }

  /**
   * 見どころマーカー (W3-C) をトラック上に描画する。
   * ProcessSummary.moments を受け、クリックで当該イベント適用後の状態へシークする。
   */
  setKeyMoments(moments: readonly ProcessKeyMoment[]): void {
    const container = this.options.markersContainer;
    if (!container) return;
    container.innerHTML = '';
    if (this.events.length === 0) return;

    for (const moment of moments) {
      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = `seek-marker seek-marker-${moment.kind}`;
      const position = ((moment.fromEventIndex + 1) / this.events.length) * 100;
      marker.style.left = `${Math.min(100, position)}%`;
      const name = moment.unverifiedInternalPaste ? 'unverified-internal-paste' : moment.kind;
      marker.title = `${name} @ #${moment.fromEventIndex}`;
      marker.addEventListener('click', () => this.seekTo(moment.fromEventIndex + 1));
      container.appendChild(marker);
    }
  }

  /**
   * 一時停止
   */
  pause(): void {
    if (!this.isPlaying) return;

    this.isPlaying = false;
    if (this.playInterval) {
      clearInterval(this.playInterval);
      this.playInterval = null;
    }
    this.updatePlayIcon();
    this.callbacks.onPlayStateChange?.(false);
  }

  /**
   * UIを更新
   *
   * 表示中の値と同じものは書かない (#1081)。比べる相手は DOM に出ているもの (プレビューは描いた本文と子ノード)
   * なので、外から書き換えられていれば描き直す。
   */
  private updateUI(): void {
    // スライダー
    if (this.options.slider) {
      const value = String(this.currentIndex);
      if (this.options.slider.value !== value) this.options.slider.value = value;
    }

    // 進捗バー
    if (this.options.progressBar) {
      const progress = this.events.length > 0 ? (this.currentIndex / this.events.length) * 100 : 0;
      const width = `${progress}%`;
      if (this.options.progressBar.style.width !== width) this.options.progressBar.style.width = width;
    }

    // 時間表示
    if (this.options.timeDisplay && this.events.length > 0) {
      const currentEvent = this.events[Math.min(this.currentIndex, this.events.length - 1)];
      const currentTime = currentEvent?.timestamp ?? 0;
      const totalTime = this.events[this.events.length - 1]?.timestamp ?? 0;
      setText(this.options.timeDisplay, `${ChartUtils.formatTime(currentTime)} / ${ChartUtils.formatTime(totalTime)}`);
    }

    // イベント数表示
    if (this.options.eventCountDisplay) {
      setText(this.options.eventCountDisplay, `${this.currentIndex} / ${this.events.length}`);
    }

    // コンテンツプレビュー（行番号付き）
    if (this.options.contentPreview) {
      this.renderContentPreview(this.options.contentPreview, this.getContentAtIndex(this.currentIndex));
    }

    if (this.options.replayState) {
      this.renderReplayNotice(this.options.replayState, this.replayNoticeAt(this.currentIndex));
    }
  }

  /**
   * コードプレビューに本文を行番号付きで描く。描いてある本文と同じで、子ノードも描いたまま
   * (結果パネルなどが書き換えていない) なら置き換えない (#1081)。
   */
  private renderContentPreview(preview: HTMLElement, content: string): void {
    const drawn = this.renderedPreview;
    if (drawn && drawn.content === content && preview.firstChild === drawn.first && preview.lastChild === drawn.last) {
      return;
    }
    preview.innerHTML = this.addLineNumbers(content);
    preview.classList.add('with-line-numbers');
    this.renderedPreview = { content, first: preview.firstChild, last: preview.lastChild };
  }

  /**
   * 再生アイコンを更新 (押すと起きることの形にする)
   */
  private updatePlayIcon(): void {
    if (this.options.playIcon) {
      this.options.playIcon.className = this.isPlaying ? 'codicon codicon-debug-pause' : 'codicon codicon-play';
    }
  }

  /**
   * 指定インデックスまでのイベントを処理した後のコンテンツを再構築（公開メソッド）
   *
   * インデックスの意味:
   * - index=0: 何もイベントが処理されていない状態（空文字列）
   * - index=1: イベント[0]が処理された後の状態
   * - index=N: イベント[0]〜[N-1]が処理された後の状態
   * - index=events.length: 提出された本文 (再生の結果と違えば `#seekbar-replay-state` に出す。本文が無ければ再生の結果)
   *
   * 途中の本文は再生 API (`@typedcode/verifier/replay`) がそのまま返す。ここに適用の規則も途中の本文の控えも持たない
   * (検証・外部の利用者と、同じ index の本文が食い違わないため。#960 / #812)
   */
  getContentAtIndex(index: number): string {
    if (index <= 0 || !this.replay) return '';
    if (index >= this.events.length) return this.finalContent;
    return contentOf(this.replay.at(index));
  }

  /** 表示中の位置を、記録どおりに再現できているか (`#seekbar-replay-state`)。検証の結果ではない */
  private replayNoticeAt(index: number): ReplayNotice {
    if (!this.replay) return { state: 'exact' };
    const state = this.replay.at(index);
    if (state.status !== 'exact') {
      const { code, fromEventIndex } = state.gap;
      const unsupported = code === 'spec-not-supported' || code === 'structure-invalid';
      return { state: unsupported ? 'unsupported' : 'partial', fromEventIndex };
    }
    // 最後の位置に出すのは提出された本文。再生の結果と違うのに、再生の続きに見せない
    return { state: this.contentMismatch && index >= this.events.length ? 'content-mismatch' : 'exact' };
  }

  private renderReplayNotice(element: HTMLElement, { state, fromEventIndex }: ReplayNotice): void {
    element.dataset.state = state;
    if (fromEventIndex === undefined) delete element.dataset.fromEvent;
    else element.dataset.fromEvent = String(fromEventIndex);
    element.hidden = state === 'exact';
    setText(element, state === 'exact' ? '' : t(REPLAY_NOTICE_KEY[state], { index: fromEventIndex ?? 0 }));
  }

  /**
   * コンテンツに行番号を追加
   */
  private addLineNumbers(content: string): string {
    const lines = content.split('\n');
    return lines
      .map((line, i) => {
        const escapedLine = escapeHtml(line);
        return `<div class="code-line"><span class="line-number">${i + 1}</span><span class="line-content">${escapedLine}</span></div>`;
      })
      .join('');
  }

  /**
   * 現在のインデックスを取得
   */
  getCurrentIndex(): number {
    return this.currentIndex;
  }

  /**
   * イベント配列を取得
   */
  getEvents(): StoredEvent[] {
    return this.events;
  }

  /**
   * 再生中かどうか
   */
  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  /**
   * シークバーを非表示
   */
  hide(): void {
    this.pause();
    if (this.options.floatingSeekbar) {
      this.options.floatingSeekbar.style.display = 'none';
    }
  }

  /**
   * クリーンアップ
   */
  destroy(): void {
    this.pause();
    this.removeEventListeners();
    this.events = [];
    this.replay = null;
    this.renderedPreview = null;
  }
}

/** 位置の本文。`allowPartial` で開いた再生は、どの位置でも本文を返す */
function contentOf(state: ReplayState): string {
  return state.status === 'stopped' ? '' : state.content;
}

/** 表示中の文字列と同じなら書かない (同じ文字列の代入でもテキストノードは置き換わる) */
function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}
