/**
 * 入力の補助 (補完・括弧の自動閉じ・自動インデント) の、証明に残った宣言を読み、出題者の指定と比べる (#1315、ADR-1315)。
 *
 * 検証 Web と verify-cli が同じ値を出すための純関数。判定も評価もしない (`valid`・受理ポリシー・分析のどれにも効かない)。
 *
 * - 宣言 (`environmentProbe` の `editorAssist`。ADR-0019) は 1 つの証明に複数残る (開始・再開・タブへの復帰) ので、すべて見る
 * - 比べるのは切る指定の項目だけ (ADR-1017 の決定 5)。今と同じ補助は、editor の版で中身が変わりうるので比べない
 * - 入力は未信頼の proof でもよい (授業の配布物との照合は、検証に落ちた proof にも出す)。形の違う宣言は「読めない」に数える
 */

import type { TypingAssistSetting } from './types/exam.js';

export type TypingAssistItem = keyof TypingAssistSetting;

/** 項目の並び (画面に出す順) */
export const TYPING_ASSIST_ITEMS = ['completion', 'brackets', 'indent'] as const satisfies readonly TypingAssistItem[];

/** 宣言 1 つから読んだ項目の状態。`unknown` は、使えていた値は無いが、切ってあったとも言えない (値の欠けた宣言) */
export type DeclaredAssistState = 'on' | 'off' | 'unknown';

/** 宣言の欄ごとの、切ってあるときの値。1 つでも違う値があれば、その項目は使えていた */
const OFF_VALUES: Readonly<Record<TypingAssistItem, Readonly<Record<string, boolean | string>>>> = {
  completion: {
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    wordBasedSuggestions: 'off',
    snippetSuggestions: 'none',
    inlineSuggest: false,
    parameterHints: false,
    suggestOnInvoke: false,
  },
  brackets: {
    autoClosingBrackets: 'never',
    autoClosingQuotes: 'never',
    autoClosingComments: 'never',
    autoSurround: 'never',
  },
  indent: { autoIndent: 'none' },
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function declaredState(declaration: Record<string, unknown>, item: TypingAssistItem): DeclaredAssistState {
  let state: DeclaredAssistState = 'off';
  for (const [key, off] of Object.entries(OFF_VALUES[item])) {
    const value = declaration[key];
    if (typeof value !== typeof off) state = 'unknown';
    else if (value !== off) return 'on';
  }
  return state;
}

/** 宣言 1 つ分。`states` は、宣言が無い・形が違うとき null */
interface DeclarationRecord {
  eventIndex: number;
  states: Record<TypingAssistItem, DeclaredAssistState> | null;
}

function declarationsOf(events: readonly unknown[]): DeclarationRecord[] {
  return events.flatMap((event, eventIndex): DeclarationRecord[] => {
    if (!isObj(event) || event.type !== 'environmentProbe') return [];
    const declaration = isObj(event.data) ? event.data.editorAssist : undefined;
    if (!isObj(declaration)) return [{ eventIndex, states: null }];
    return [
      {
        eventIndex,
        states: {
          completion: declaredState(declaration, 'completion'),
          brackets: declaredState(declaration, 'brackets'),
          indent: declaredState(declaration, 'indent'),
        },
      },
    ];
  });
}

/** 証明全体での項目の状態。`mixed` は、使えていた宣言と切ってあった宣言の両方がある */
export type RecordedAssistState = DeclaredAssistState | 'mixed';

/** 記録された補助の要約。`probes` は確かめた記録の件数、`unreadable` はそのうち宣言を読めなかった件数 */
export interface RecordedTypingAssist extends Record<TypingAssistItem, RecordedAssistState> {
  probes: number;
  unreadable: number;
}

/** 宣言をまとめる。確かめた記録が 1 件も無ければ null */
export function summarizeTypingAssist(events: readonly unknown[]): RecordedTypingAssist | null {
  const declarations = declarationsOf(events);
  if (declarations.length === 0) return null;
  const stateOf = (item: TypingAssistItem): RecordedAssistState => {
    const states = new Set(declarations.map(({ states }) => states?.[item] ?? 'unknown'));
    if (states.has('on') && states.has('off')) return 'mixed';
    if (states.has('on')) return 'on';
    return states.has('unknown') ? 'unknown' : 'off';
  };
  return {
    probes: declarations.length,
    unreadable: declarations.filter(({ states }) => states === null).length,
    completion: stateOf('completion'),
    brackets: stateOf('brackets'),
    indent: stateOf('indent'),
  };
}

/** 照合の結果のコード (ADR-1017 の決定 5 の補助の表) */
export type TypingAssistCode =
  | 'assist-as-specified'
  | 'assist-differs'
  | 'assist-declaration-missing'
  | 'assist-allowed'
  | 'assist-not-specified';

export interface TypingAssistCheck {
  code: TypingAssistCode;
  /** 切る指定の項目 (`TYPING_ASSIST_ITEMS` の順)。無ければ空 */
  turnedOff: TypingAssistItem[];
  /** 切る指定なのに使えていた宣言 (記録の順)。`assist-differs` のときだけ空でない */
  differences: { eventIndex: number; items: TypingAssistItem[] }[];
}

/**
 * 指定と、証明のすべての宣言を比べる。切れていない宣言が 1 つでもあれば `assist-differs` で、宣言が無い・読めないことより
 * 優先する
 */
export function checkTypingAssist(
  setting: TypingAssistSetting | null | undefined,
  events: readonly unknown[]
): TypingAssistCheck {
  const turnedOff = setting ? TYPING_ASSIST_ITEMS.filter((item) => !setting[item]) : [];
  if (turnedOff.length === 0) {
    return { code: setting ? 'assist-allowed' : 'assist-not-specified', turnedOff, differences: [] };
  }
  const declarations = declarationsOf(events);
  const differences = declarations.flatMap(({ eventIndex, states }) => {
    const items = turnedOff.filter((item) => states?.[item] === 'on');
    return items.length > 0 ? [{ eventIndex, items }] : [];
  });
  if (differences.length > 0) return { code: 'assist-differs', turnedOff, differences };
  const confirmed =
    declarations.length > 0 && declarations.every(({ states }) => turnedOff.every((item) => states?.[item] === 'off'));
  return { code: confirmed ? 'assist-as-specified' : 'assist-declaration-missing', turnedOff, differences };
}
