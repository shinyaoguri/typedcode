/**
 * 描き続けている p5.js のスケッチを止める (#1295 / ADR-0706)。ほかの言語の run は止めない。
 * `ownerTabId` を渡すと、そのタブが始めた run のときだけ止める。止めた run は `aborted` を記録する。
 */

import type { CodeExecutionController } from '@typedcode/code-runtime/execution';
import { SKETCH_LANGUAGE } from '../config/SupportedLanguages.js';

export function stopSketch(
  execution: Pick<CodeExecutionController, 'runningTarget' | 'abort'>,
  ownerTabId?: string
): void {
  const running = execution.runningTarget;
  if (running?.language !== SKETCH_LANGUAGE) return;
  if (ownerTabId !== undefined && running.ownerTabId !== ownerTabId) return;
  execution.abort();
}
