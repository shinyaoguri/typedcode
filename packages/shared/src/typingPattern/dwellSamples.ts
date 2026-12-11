/**
 * キー押下時間 (dwell) の試料の取り出し方と、打鍵動態の分析に要る件数の単一定義 (#721)。
 *
 * 打鍵動態の分析 (`TypingPatternAnalyzer` / `typingPatternAnalyzer`) と、材料の量の要約
 * (`analysis/coverage.ts`) の両方がここを使う。定義が 2 つに分かれると「試料は足りている」と表示した
 * proof で分析器が黙る、という食い違いが起きる。
 */

import type { KeystrokeDynamicsData, StoredEvent } from '../types/index.js';

/** dwell / flight として採る時間の上限 (ms)。これを超える値は測定の誤りか離席とみなして捨てる。 */
export const MAX_VALID_KEY_TIME_MS = 10_000;

/**
 * 打鍵動態の所見を出すのに要る dwell の試料数。これ未満の proof では分析の基盤が無いので、
 * 分析器は黙る (`typingPatternAnalyzer`)。**実データで校正した値ではない** (docs/analysis-eval-protocol.md)。
 */
export const MIN_DWELL_SAMPLES = 30;

/** イベントが dwell の試料ならその値 (ms)、そうでなければ undefined。keyUp の `dwellTime` だけを採る。 */
export function dwellTimeSample(event: Pick<StoredEvent, 'type' | 'data'>): number | undefined {
  if (event.type !== 'keyUp') return undefined;
  const data = event.data as KeystrokeDynamicsData | null;
  if (!data || typeof data !== 'object' || data.dwellTime === undefined) return undefined;
  return data.dwellTime >= 0 && data.dwellTime <= MAX_VALID_KEY_TIME_MS ? data.dwellTime : undefined;
}
