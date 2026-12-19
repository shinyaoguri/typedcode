/**
 * 仕様ごとに許すイベント型 (#914、ADR-0053)。
 *
 * `EventType` の union は全仕様の和集合で、そこに型を足しても過去の仕様が許す型は増えない。
 * 仕様ごとの一覧はここに固定値で持つ: legacy 1.2.0 は `languageSet` を足す前の union の全メンバー、
 * typing-proof@1 はそれに `languageSet` (#731) を足したもの、typing-proof@2 はさらに `ADDED_EVENT_TYPES_V2` (#1140) を
 * 足したもの。
 *
 * `EventType` に型を足すと下の `ALL_EVENT_TYPES_COVERED` が tsc で落ちるので、どの仕様で許すかを
 * その場で決める (legacy の一覧には足さない。legacy の proof は凍結されている)。
 */

import type { EventType } from '../types.js';
import { LANGUAGE_SET_EVENT_TYPE_V1 } from './typingProofV1/constants.js';
import { ADDED_EVENT_TYPES_V2 } from './typingProofV2/constants.js';

/** legacy 1.2.0 の proof に現れてよいイベント型 (`languageSet` を足す前の `EventType` の全メンバー) */
export const LEGACY_1_2_0_EVENT_TYPES = [
  'humanAttestation',
  'preExportAttestation',
  'termsAccepted',
  'contentChange',
  'contentSnapshot',
  'cursorPositionChange',
  'selectionChange',
  'externalInput',
  'editorInitialized',
  'mousePositionChange',
  'visibilityChange',
  'focusChange',
  'keyDown',
  'keyUp',
  'windowResize',
  'networkStatusChange',
  'codeExecution',
  'terminalInput',
  'screenshotCapture',
  'screenShareStart',
  'screenShareStop',
  'templateInjection',
  'sessionResumed',
  'copyOperation',
  'screenShareOptOut',
  'reflectionNote',
  'environmentProbe',
  'fullscreenChange',
  'examOpened',
] as const satisfies readonly EventType[];

/** typing-proof@1 の proof に現れてよいイベント型 (legacy の全型 + `languageSet`) */
export const TYPING_PROOF_V1_EVENT_TYPES = [
  ...LEGACY_1_2_0_EVENT_TYPES,
  LANGUAGE_SET_EVENT_TYPE_V1,
] as const satisfies readonly EventType[];

/**
 * typing-proof@2 の proof に現れてよいイベント型 (typing-proof@1 の全型 + `ADDED_EVENT_TYPES_V2`)。足した 6 種は、書き手が
 * 記録できるようになる #1143 まで `EventType` の union に無い (入れると `@1` と legacy の書き手も受け付ける) ので、
 * `satisfies` は付けない。
 */
export const TYPING_PROOF_V2_EVENT_TYPES = [...TYPING_PROOF_V1_EVENT_TYPES, ...ADDED_EVENT_TYPES_V2] as const;

/** `EventType` のどのメンバーもどれかの仕様の一覧に載っていること (載っていなければ tsc が落ちる) */
type UncoveredEventType = Exclude<EventType, (typeof TYPING_PROOF_V1_EVENT_TYPES)[number]>;
export const ALL_EVENT_TYPES_COVERED: [UncoveredEventType] extends [never] ? true : never = true;
