/**
 * SessionContentRegistry - セッションレベルのコンテンツレジストリ
 *
 * アプリ内で入力されたすべてのコンテンツを追跡し、
 * ペースト時に内部コンテンツか外部コンテンツかを判定する。
 * 複数タブ間での内部ペーストをサポートする。
 */

import type { StoredEvent } from '@typedcode/shared';

/**
 * 全タブのコンテンツを取得するコールバック型
 */
export type GetAllContentsCallback = () => string[];

/**
 * 改行の違いを除いて比べるための形 (#1210)。本文が LF でも、Windows のクリップボードでは CRLF になる (Monaco が書くときと、
 * ブラウザが OS へ渡すとき)
 */
const withoutEolDifference = (text: string): string => text.replace(/\r\n?/g, '\n');

export class SessionContentRegistry {
  private copiedContent: Set<string> = new Set();
  private getAllContents: GetAllContentsCallback | null = null;
  private readonly MAX_COPIED_ENTRIES = 1000;

  /**
   * 全タブのコンテンツを取得するコールバックを設定
   * @param callback - コールバック関数
   */
  setGetAllContentsCallback(callback: GetAllContentsCallback): void {
    this.getAllContents = callback;
  }

  /**
   * コピーされたコンテンツを登録
   * コピー操作時に呼び出され、ペースト判定の補助に使用
   * @param content - コピーされたテキスト
   */
  registerCopiedContent(content: string): void {
    if (!content) return;
    this.copiedContent.add(withoutEolDifference(content));

    // エントリ数制限
    if (this.copiedContent.size > this.MAX_COPIED_ENTRIES) {
      const firstKey = this.copiedContent.values().next().value;
      if (firstKey !== undefined) {
        this.copiedContent.delete(firstKey);
      }
    }
  }

  /**
   * 復元したタブの記録から、コピーの控えを作り直す (#1322)。控えはメモリにしか無いので、作り直さないと、切り取ってから
   * 読み込み直した自分のコード (本文にはもう無い) の貼り戻しが、外からの貼り付けに見える
   */
  restoreCopiedContent(events: readonly Pick<StoredEvent, 'type' | 'data'>[]): void {
    for (const { type, data } of events) {
      if (type === 'copyOperation' && typeof data === 'string') this.registerCopiedContent(data);
    }
  }

  /** このセッションでコピーか切り取りをした文字列か */
  wasCopied(content: string): boolean {
    return this.copiedContent.has(withoutEolDifference(content));
  }

  /**
   * コンテンツが内部で入力されたものかチェック
   * @param content - チェックするコンテンツ
   * @returns 内部コンテンツならtrue
   */
  isInternalContent(content: string): boolean {
    if (!content) return false;
    const searched = withoutEolDifference(content);

    // コピーされたコンテンツと完全一致するかチェック（高速パス）
    if (this.wasCopied(content)) {
      return true;
    }

    // 全タブの現在のコンテンツに対して部分文字列マッチング
    if (this.getAllContents) {
      const allContents = this.getAllContents();
      for (const tabContent of allContents) {
        if (tabContent && withoutEolDifference(tabContent).includes(searched)) {
          return true;
        }
      }
    }

    return false;
  }
}
