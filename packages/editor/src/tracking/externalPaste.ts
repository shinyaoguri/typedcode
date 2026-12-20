/**
 * 外部からの貼り付けの記録 (`externalInput` / `insertFromPaste`) を作る。貼った時点の記録 (`app/StaticEventListeners.ts`) と、
 * 別のタブで貼った文字列での置換の記録 (`FindReplaceTracker`。#1195) が、同じ形のイベントを残すために共有する。
 */

import type { CursorPosition, RecordEventInput } from '@typedcode/shared';
import { t } from '../i18n/index.js';

export function externalPasteEvent(text: string, position: CursorPosition): RecordEventInput {
  const { lineNumber, column } = position;
  return {
    type: 'externalInput',
    inputType: 'insertFromPaste',
    data: text,
    rangeLength: text.length,
    range: { startLineNumber: lineNumber, startColumn: column, endLineNumber: lineNumber, endColumn: column },
    description: t('notifications.pasteDetected', { length: text.length }),
  };
}
