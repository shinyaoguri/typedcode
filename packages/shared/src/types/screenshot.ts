/**
 * スクリーンショット関連の型定義
 */

// ============================================================================
// スクリーンショットキャプチャ
// ============================================================================

/**
 * スクリーンショットキャプチャのトリガータイプ。撮影を要求した契機で、画像に何が写っているかの保証ではない。
 * チェーンにはこの値のまま載る。検証器は値を検査しないので、足しても仕様の版は変わらない (古い proof には無い値、
 * 新しい proof の知らない値がありうる前提で読む)
 */
export type ScreenshotCaptureType =
  | 'periodic' // 定期撮影（30秒ごと）
  | 'focusLost' // 離脱の直後と、離脱が続く間の5秒ごと。直後の画像には元の画面が写っていることがある
  | 'focusRegained' // 復帰時 (#724)。編集画面に戻ったときの画面で、離脱中に見ていた画面ではない
  | 'manual'; // 将来の拡張用

/** ディスプレイ情報 */
export interface DisplayInfo {
  width: number;
  height: number;
  devicePixelRatio: number;
  displaySurface?: string; // 'monitor', 'window', 'browser'
}

/** スクリーンショットイベントデータ（ハッシュチェーン記録用） */
export interface ScreenshotCaptureData {
  imageHash: string; // 画像のSHA-256ハッシュ
  captureType: ScreenshotCaptureType;
  timestamp: number; // キャプチャ時刻（performance.now()）
  displayInfo: DisplayInfo;
  storageKey: string; // IndexedDB内のキー
  fileSizeBytes: number; // 圧縮後のファイルサイズ
}

/** IndexedDBに保存するスクリーンショットレコード */
export interface StoredScreenshot {
  id: string; // UUID
  imageHash: string; // SHA-256ハッシュ
  imageBlob: Blob; // JPEG画像データ
  captureType: ScreenshotCaptureType;
  timestamp: number; // キャプチャ時刻
  createdAt: number; // Date.now()
  displayInfo: DisplayInfo;
  eventSequence: number; // 使わない。いつも 0 (イベントとの対応は imageHash で引く)
}

/** SessionStorageService用スクリーンショットレコード（sessionId付き） */
export interface StoredScreenshotData extends StoredScreenshot {
  sessionId: string; // セッションID
}

/** Screen Capture許可状態 */
export type ScreenCapturePermissionState =
  | 'granted' // 許可済み
  | 'denied' // 拒否
  | 'prompt' // 未決定（プロンプト表示待ち）
  | 'unavailable'; // APIが利用不可

/** 画面共有開始イベントデータ */
export interface ScreenShareStartData {
  displaySurface: string; // 'monitor', 'window', 'browser'
  displayInfo: DisplayInfo;
  timestamp: number; // performance.now()
}

/** 画面共有停止イベントデータ */
export interface ScreenShareStopData {
  reason: 'user_stopped' | 'stream_ended' | 'error';
  timestamp: number; // performance.now()
  duration: number; // 共有開始からの経過時間（ミリ秒）
}

/** 画面共有オプトアウトイベントデータ */
export interface ScreenShareOptOutData {
  timestamp: number; // performance.now()
  reason: 'user_choice'; // 将来の拡張用
  acknowledged: boolean; // ユーザーが確認ダイアログに同意したか
}
