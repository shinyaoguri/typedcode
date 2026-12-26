/**
 * UIStateManager - 検証進捗状態管理
 *
 * 検証の進捗（完了数/総数）を一元管理
 */

export interface UIState {
  completedCount: number;
  totalCount: number;
}

export class UIStateManager {
  private completedCount = 0;
  private totalCount = 0;

  /**
   * Get current state
   */
  getState(): UIState {
    return {
      completedCount: this.completedCount,
      totalCount: this.totalCount,
    };
  }

  /**
   * Increment completed count
   */
  incrementCompleted(): void {
    this.completedCount++;
  }

  /**
   * Increment total count
   */
  incrementTotal(): void {
    this.totalCount++;
  }
}
