/**
 * 言語の記録 `languageSet` と、言語の履歴の導出 (`typing-proof@1`。#731 / #913、system-spec §4.11)。
 *
 * `languageSet` は `EventType` の union (`types/events.ts`) と `InputTypeValidator` にある (#914)。許すのは
 * typing-proof@1 だけで、仕様ごとのイベント型の定数 (`specs/eventTypes.ts` の `TYPING_PROOF_V1_EVENT_TYPES`) が
 * legacy 1.2.0 の構造検査を緩めないようにしている。ここでは原本の値を自前の型で扱う。
 *
 * 形: `{type: "languageSet", inputType: null, data: {language}, rangeOffset: null, rangeLength: null, range: null}`。
 * 欠けた項目は E⁻ の射影 (`pickHashedEventFieldsV1`) と同じく null とみなす。
 */

import { isPlainObjectV1 } from './canonical.js';
import { CONTENT_EVENT_TYPES_V1, LANGUAGE_PATTERN_V1, LANGUAGE_SET_EVENT_TYPE_V1 } from './constants.js';

/** 履歴の 1 件 (言語を決めた・変えた event の sequence と言語) */
export interface LanguageHistoryEntryV1 {
  sequence: number;
  language: string;
}

export type LanguageHistoryViolationCodeV1 =
  /** `languageSet` の形が違う (data が `{language}` でない・言語の文字種・inputType や range が null でない) */
  | 'language-set-malformed'
  /** 内容を持つイベントより前に `languageSet` が無い */
  | 'language-missing-before-content';

export type LanguageHistoryResultV1 =
  | { ok: true; history: LanguageHistoryEntryV1[] }
  | { ok: false; code: LanguageHistoryViolationCodeV1; sequence: number };

/** 履歴の導出が読む event の項目 */
export interface LanguageHistoryEventV1 {
  readonly sequence: number;
  readonly type: string;
  readonly inputType?: unknown;
  readonly data?: unknown;
  readonly rangeOffset?: unknown;
  readonly rangeLength?: unknown;
  readonly range?: unknown;
}

const CONTENT_EVENT_TYPES: ReadonlySet<string> = new Set(CONTENT_EVENT_TYPES_V1);

function isNullish(value: unknown): boolean {
  return value === undefined || value === null;
}

/** `languageSet` の言語を取り出す。形が違えば null */
function languageOf(event: LanguageHistoryEventV1): string | null {
  if (
    !isNullish(event.inputType) ||
    !isNullish(event.rangeOffset) ||
    !isNullish(event.rangeLength) ||
    !isNullish(event.range)
  ) {
    return null;
  }
  const data = event.data;
  if (!isPlainObjectV1(data) || Object.keys(data).length !== 1) return null;
  const language = data.language;
  return typeof language === 'string' && LANGUAGE_PATTERN_V1.test(language) ? language : null;
}

/**
 * events 列から言語の履歴を導く純関数。規則: 内容を持つ最初のイベント (`CONTENT_EVENT_TYPES_V1`) より前に
 * `languageSet` が 1 件以上あること、どの `languageSet` も形が正しいこと。内容を持つイベントが無く
 * `languageSet` も無ければ、空の履歴を返す。最上位の `language` が履歴の最後と一致するかの照合は検証器 (#914)。
 */
export function deriveLanguageHistoryV1(events: readonly LanguageHistoryEventV1[]): LanguageHistoryResultV1 {
  const history: LanguageHistoryEntryV1[] = [];
  for (const event of events) {
    if (event.type === LANGUAGE_SET_EVENT_TYPE_V1) {
      const language = languageOf(event);
      if (language === null) return { ok: false, code: 'language-set-malformed', sequence: event.sequence };
      history.push({ sequence: event.sequence, language });
    } else if (history.length === 0 && CONTENT_EVENT_TYPES.has(event.type)) {
      return { ok: false, code: 'language-missing-before-content', sequence: event.sequence };
    }
  }
  return { ok: true, history };
}
