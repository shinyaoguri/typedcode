/** プロセス要約の見どころ・入力の出どころの型と、しきい値。公開の入口は `processSummary.ts` */

/** 編集の停止 (考え中) とみなす contentChange 間ギャップの下限。 */
export const PROCESS_PAUSE_THRESHOLD_MS = 10_000;
/** フォーカス復帰後、この窓内の挿入量をバーストとして測る。 */
export const PROCESS_FOCUS_BURST_WINDOW_MS = 10_000;
/** フォーカス復帰バーストを見どころに昇格させる最小挿入文字数。 */
export const PROCESS_FOCUS_BURST_MIN_CHARS = 80;
/** external-input の見どころ最大数 (それ以上は件数のみ)。 */
export const PROCESS_MAX_EXTERNAL_INPUT_MOMENTS = 20;

export type ProcessMomentKind =
  | 'first-run' // 最初のコード実行
  | 'first-failed-run' // 最初の失敗した実行 (ADR-0021 の result データが要る)
  | 'first-success-after-failure' // 失敗を経た後の最初の成功 = デバッグサイクルの結実
  | 'longest-pause' // 最長の編集停止 (考え中)
  | 'largest-deletion' // 最大の削除 (書き直し)
  | 'largest-insertion' // 最大の一括挿入
  | 'focus-return-burst' // 離脱から戻った直後の大量入力
  | 'external-input'; // 外部入力 (paste/drop 等の ADR-0005 の禁止 InputType と、外部から貼った文字列での置換)

/** 制作過程の見どころ 1 件。イベント index で現場 (シークバー) に飛べる。 */
export interface ProcessKeyMoment {
  kind: ProcessMomentKind;
  fromEventIndex: number;
  toEventIndex?: number;
  /** 当該イベントの timestamp (performance.now 相対 ms)。 */
  timestamp: number;
  /** kind 固有の量: pause は ms、挿入/削除/バーストは文字数。first-run は無し。 */
  value?: number;
  /**
   * `external-input` のうち、内部貼り付けの記録はあるが、この証明だけでは出所を確認できない挿入
   * (`unverifiedInternalPasteCount` に数えたもの)。外部の入力とは書かない。ほかの見どころには付かない。
   */
  unverifiedInternalPaste?: true;
}

/**
 * 入力の出どころのまとめ。Pure Typing を崩したものを、記録で分ける。
 * - `pure-typing`: 崩したものが無い
 * - `external`: 外部からの入力の記録か、内部貼り付けの記録の無い一括挿入
 * - `unverified-internal-paste`: 崩したのはどれも、内部貼り付けの記録はあるが、この証明だけでは出所を確認できない挿入。
 *   別のタブの自分のコードのことも、別のタブに外部から貼ってあったもののことも、申告が偽のこともある。外部の入力とも、
 *   確認済みとも書かない
 * - `mixed`: 上の 2 つの両方
 */
export type InputOrigin = 'pure-typing' | 'external' | 'unverified-internal-paste' | 'mixed';
