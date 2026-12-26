/**
 * いま開いている試験の入力条件 (#1322 / ADR-1017)。起動ごとに 1 回決め (`main.ts` の `applyInputConditions`)、後から変えない。
 *
 * - `null`: 指定が無い (試験でないときと、条件を持てない形式の試験を含む)。今までと同じに動く
 * - `'unknown'`: 再開した試験の問題パッケージを読めず、条件を確かめられない。指定が無いときと同じに動き、そのことを
 *   画面に出し続ける
 */

import type { typingProofV2 } from '@typedcode/shared';
import { FULL_TYPING_ASSIST, type TypingAssist } from '../editor/typingAssist.js';

export type InputConditions = typingProofV2.ExamPackageInputV2 | null | 'unknown';

/** 外からの貼り付けとドロップの扱い (状態契約 `html[data-external-text]`) */
export type ExternalTextCondition = 'unspecified' | 'allow' | 'deny' | 'unknown';

export function externalTextCondition(conditions: InputConditions): ExternalTextCondition {
  return conditions === 'unknown' ? 'unknown' : (conditions?.externalText ?? 'unspecified');
}

/** 外からの貼り付けとドロップを受け付けないか */
export function refusesExternalText(conditions: InputConditions): boolean {
  return externalTextCondition(conditions) === 'deny';
}

/** 入力の補助の指定。指定が無い・確かめられないなら、どれも切らない (#1323) */
export function typingAssistOf(conditions: InputConditions): TypingAssist {
  return (conditions === 'unknown' ? null : conditions?.assist) ?? FULL_TYPING_ASSIST;
}
