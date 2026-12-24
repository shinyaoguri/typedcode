/**
 * UIStateManager - 検証進捗状態管理
 *
 * 検証の進捗（完了数/総数）を一元管理
 * ファイル名生成は FileNameGenerator に委譲
 */

import { FileNameGenerator } from './FileNameGenerator.js';

export interface UIState {
  completedCount: number;
  totalCount: number;
}

export class UIStateManager {
  private completedCount = 0;
  private totalCount = 0;
  private fileNameGenerator: FileNameGenerator;

  constructor() {
    this.fileNameGenerator = new FileNameGenerator();
  }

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

  /**
   * Generate display name with duplicate handling
   */
  generateDisplayName(filename: string, folderId?: string): string {
    return this.fileNameGenerator.generateDisplayName(filename, folderId);
  }

  /**
   * Generate folder name with duplicate handling
   */
  generateFolderName(baseName: string): string {
    return this.fileNameGenerator.generateFolderName(baseName);
  }
}
