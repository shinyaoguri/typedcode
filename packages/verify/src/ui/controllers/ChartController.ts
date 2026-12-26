/**
 * ChartController - チャート管理を担当するコントローラー
 */
import { TimelineChart } from '../../charts/TimelineChart';
import { MouseChart } from '../../charts/MouseChart';
import { IntegratedChart } from '../../charts/IntegratedChart';
import { ProcessLanesView } from '../../charts/ProcessLanesView';
import { ScreenshotOverlay } from '../../charts/ScreenshotOverlay';
import { SeekbarController } from '../../charts/SeekbarController';
import { ScreenshotLightbox } from '../ScreenshotLightbox';
import { ChartEventSelector } from '../ChartEventSelector';
import { ChartPreferencesService } from '../../services/ChartPreferencesService';

export class ChartController {
  private timelineChart: TimelineChart | null = null;
  private mouseChart: MouseChart | null = null;
  private integratedChart: IntegratedChart | null = null;
  private processLanes: ProcessLanesView | null = null;
  private screenshotOverlay: ScreenshotOverlay | null = null;
  private screenshotLightbox: ScreenshotLightbox | null = null;
  private seekbarController: SeekbarController | null = null;

  /**
   * チャートを初期化
   */
  initialize(): void {
    const timelineCanvas = document.getElementById('integrated-timeline-chart') as HTMLCanvasElement;
    const mouseCanvas = document.getElementById('mouse-trajectory-chart') as HTMLCanvasElement;
    const integratedCanvas = document.getElementById('integrated-chart') as HTMLCanvasElement;

    // 既存のTimelineChart/MouseChart（後方互換性）
    if (timelineCanvas) {
      this.timelineChart = new TimelineChart({ canvas: timelineCanvas });
    }

    if (mouseCanvas) {
      this.mouseChart = new MouseChart({
        canvas: mouseCanvas,
        section: mouseCanvas.parentElement,
        noRecord: document.getElementById('mouse-none'),
      });
    }

    // IntegratedChart (Chart.js) を初期化
    if (integratedCanvas) {
      // ScreenshotOverlay (ホバープレビュー)
      this.screenshotOverlay = new ScreenshotOverlay();

      // ScreenshotLightbox
      this.screenshotLightbox = new ScreenshotLightbox({
        onNavigate: (screenshot) => {
          // ライトボックスでナビゲート時、チャートマーカーを更新
          if (this.integratedChart) {
            this.integratedChart.updateMarker(screenshot.timestamp);
          }
        },
      });

      // IntegratedChart
      this.integratedChart = new IntegratedChart({
        canvas: integratedCanvas,
        onScreenshotHover: (screenshot, x, y) => {
          if (screenshot && this.screenshotOverlay) {
            this.screenshotOverlay.show(screenshot, x, y);
          } else if (this.screenshotOverlay) {
            this.screenshotOverlay.hide();
          }
        },
        onScreenshotClick: (screenshot) => {
          // 拡大表示の後ろに、同じ画像の重ね表示を残さない (#1401)
          this.screenshotOverlay?.hideImmediate();
          if (this.screenshotLightbox) {
            this.screenshotLightbox.open(screenshot);
          }
        },
        onTimeSelect: (timestamp, _eventIndex) => {
          // シークバーと連携
          if (this.seekbarController) {
            this.seekbarController.seekToTime(timestamp);
          }
        },
      });

      // SeekbarControllerにIntegratedChartを連携
      if (this.seekbarController) {
        this.seekbarController.setIntegratedChart(this.integratedChart);
      }
    }

    const lanesContainer = document.getElementById('process-lanes');
    if (lanesContainer) {
      this.processLanes = new ProcessLanesView(lanesContainer, (time) => this.seekbarController?.seekToTime(time));
    }

    // SeekbarController を初期化
    const codePreview = document.querySelector('#code-preview code') as HTMLElement | null;
    this.seekbarController = new SeekbarController(
      {
        floatingSeekbar: document.getElementById('chart-seekbar'),
        slider: document.getElementById('seekbar-slider') as HTMLInputElement | null,
        progressBar: document.getElementById('seekbar-progress'),
        timeDisplay: document.getElementById('seekbar-time'),
        eventCountDisplay: document.getElementById('seekbar-event-count'),
        startButton: document.getElementById('seekbar-start'),
        prevButton: document.getElementById('seekbar-prev'),
        playButton: document.getElementById('seekbar-play'),
        playIcon: document.getElementById('play-icon'),
        nextButton: document.getElementById('seekbar-next'),
        endButton: document.getElementById('seekbar-end'),
        speedButton: document.getElementById('seekbar-speed'),
        markersContainer: document.getElementById('seekbar-markers'),
        contentPreview: codePreview,
        replayState: document.getElementById('seekbar-replay-state'),
      },
      { onSeek: (index) => this.processLanes?.setPosition(index) }
    );
    this.seekbarController.setupEventListeners();

    // IntegratedChartが既に存在する場合は連携
    if (this.integratedChart) {
      this.seekbarController.setIntegratedChart(this.integratedChart);
    }

    // 分析カード (ADR-0009) の evidence リンクからのジャンプを受ける。
    // 分析 signal は event index を指す — クリックで当該イベント適用後の状態へシークし、
    // 採点者が「シグナルを見る → 現場を検分する」を 1 クリックにする。
    document.addEventListener('verify:seek-to-event', (e) => {
      const detail = (e as CustomEvent<{ eventIndex: number }>).detail;
      if (detail && typeof detail.eventIndex === 'number' && this.seekbarController) {
        // seekTo の index は「適用済みイベント数」(0..N)。event i の結果を見るには i+1。
        this.seekbarController.seekTo(detail.eventIndex + 1);
      }
    });

    // ChartEventSelector を初期化
    const selectorButton = document.getElementById('chart-event-selector-btn');
    const selectorDropdown = document.getElementById('chart-event-selector-dropdown');
    if (selectorButton && selectorDropdown) {
      // 保存された設定を読み込んでIntegratedChartに適用
      const prefs = ChartPreferencesService.load();
      if (this.integratedChart) {
        this.integratedChart.setEventVisibility(prefs.eventVisibility);
      }

      new ChartEventSelector({
        button: selectorButton,
        dropdown: selectorDropdown,
        onVisibilityChange: (visibility) => {
          if (this.integratedChart) {
            this.integratedChart.setEventVisibility(visibility);
          }
        },
      });
    }
  }

  // Getters
  getTimelineChart(): TimelineChart | null {
    return this.timelineChart;
  }

  getMouseChart(): MouseChart | null {
    return this.mouseChart;
  }

  getIntegratedChart(): IntegratedChart | null {
    return this.integratedChart;
  }

  getProcessLanes(): ProcessLanesView | null {
    return this.processLanes;
  }

  getScreenshotOverlay(): ScreenshotOverlay | null {
    return this.screenshotOverlay;
  }

  getScreenshotLightbox(): ScreenshotLightbox | null {
    return this.screenshotLightbox;
  }

  getSeekbarController(): SeekbarController | null {
    return this.seekbarController;
  }
}
