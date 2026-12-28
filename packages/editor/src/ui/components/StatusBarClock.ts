/**
 * StatusBarClock - 下のバーの右端に、今の日時を出す (#1554)
 * ハッシュチェーンに記録されるタイムスタンプを、人が読める形で示す。全画面の試験では OS の時計が見えない。
 * Format: YYYY-MM-DD HH:MM:SS。狭い画面では日付を隠し、時刻だけを残す (styles/utilities/_responsive.css)
 */

export class StatusBarClock {
  private dateEl: HTMLElement | null;
  private timeEl: HTMLElement | null;
  private intervalId: number | null = null;

  constructor() {
    this.dateEl = document.getElementById('clock-date');
    this.timeEl = document.getElementById('clock-time');
  }

  /** 時計を開始 */
  start(): void {
    if (this.intervalId !== null) return;
    this.updateClock();
    this.intervalId = window.setInterval(() => this.updateClock(), 1000);
  }

  /** 時計を停止 */
  stop(): void {
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private updateClock(): void {
    const now = new Date();
    const two = (value: number) => String(value).padStart(2, '0');
    if (this.dateEl) {
      this.dateEl.textContent = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
    }
    if (this.timeEl) {
      this.timeEl.textContent = `${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`;
    }
  }

  /** クリーンアップ */
  dispose(): void {
    this.stop();
    this.dateEl = null;
    this.timeEl = null;
  }
}
