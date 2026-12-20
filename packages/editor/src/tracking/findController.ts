/**
 * findController - Monaco の検索・置換の窓を読む口 (typing-proof@2 の検索と置換の記録。#1143)
 *
 * **公開の API ではない** (`editor.contrib.findController` の contribution。monaco-editor 0.57 で確認)。Monaco の版を
 * 上げると黙って変わりうるので、触るのはこのファイルだけにし、形が違えば null を返す (呼び出し側は検索を記録せず、
 * 置換の出どころを `unknown` にする)。今の Monaco で読めることは `packages/e2e/tests/find-replace-recording.spec.ts` が見る。
 */

import type * as monaco from 'monaco-editor';

const FIND_CONTROLLER_ID = 'editor.contrib.findController';

/**
 * Monaco が一致を数える上限 (findModel.js の `MATCHES_LIMIT`)。これ以上あっても、この数までしか数えない
 */
export const MATCH_COUNT_LIMIT = 19999;

/** 検索語を使うメソッド。キー・ボタン・コマンドのどの経路も、検索の窓が開いていればここを通り、true を返す */
const USE_METHODS = ['moveToNextMatch', 'moveToPrevMatch', 'goToMatch', 'replace', 'replaceAll', 'selectAllMatches'];

export interface FindWidgetState {
  searchString: string;
  replaceString: string;
  isRegex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
  preserveCase: boolean;
  isRevealed: boolean;
  /** 一致の数。`MATCH_COUNT_LIMIT` で頭打ちになる */
  matchesCount: number;
}

export interface FindWidgetListener {
  /** 窓の状態 (検索語・置換の文字列・開閉・選択肢) が変わった */
  onStateChange(): void;
  /** 検索語を使った (次・前の一致へ移る、置換を実行する、一致をすべて選ぶ) 直後 */
  onSearchUsed(): void;
}

export interface FindWidgetPort {
  /** 今の状態。読めなければ null */
  read(): FindWidgetState | null;
  dispose(): void;
}

type AnyFunction = (...args: unknown[]) => unknown;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isFunction = (value: unknown): value is AnyFunction => typeof value === 'function';

const BOOLEAN_FIELDS = ['isRegex', 'matchCase', 'wholeWord', 'preserveCase', 'isRevealed'] as const;

/** 窓の状態の形を確かめて写す。1 つでも違えば null (一部だけ読めた値で記録しない) */
function parseState(raw: unknown): FindWidgetState | null {
  if (!isObject(raw)) return null;
  const { searchString, replaceString, matchesCount } = raw;
  if (typeof searchString !== 'string' || typeof replaceString !== 'string') return null;
  if (typeof matchesCount !== 'number') return null;
  if (!BOOLEAN_FIELDS.every((field) => typeof raw[field] === 'boolean')) return null;
  const flag = (field: (typeof BOOLEAN_FIELDS)[number]) => raw[field] === true;
  return {
    searchString,
    replaceString,
    matchesCount,
    isRegex: flag('isRegex'),
    matchCase: flag('matchCase'),
    wholeWord: flag('wholeWord'),
    preserveCase: flag('preserveCase'),
    isRevealed: flag('isRevealed'),
  };
}

/** 記録の失敗で、Monaco の検索を止めない */
function guarded(listener: () => void): void {
  try {
    listener();
  } catch (error) {
    console.error('[findController] Listener failed:', error);
  }
}

/** 検索・置換の窓につなぐ。つなげなければ null */
export function connectFindWidget(
  editor: Pick<monaco.editor.ICodeEditor, 'getContribution'>,
  listener: FindWidgetListener
): FindWidgetPort | null {
  const controller: unknown = editor.getContribution(FIND_CONTROLLER_ID);
  if (!isObject(controller) || !isFunction(controller.getState)) return null;
  const state: unknown = controller.getState();
  if (parseState(state) === null || !isObject(state) || !isFunction(state.onFindReplaceStateChange)) return null;

  const subscription: unknown = state.onFindReplaceStateChange(() => guarded(listener.onStateChange));

  // 一致が 1 件だけのときの「次へ」は状態を変えないので、状態の変化だけでは使ったことが分からない
  const wrapped: string[] = [];
  for (const name of USE_METHODS) {
    const original = controller[name];
    if (!isFunction(original)) continue;
    controller[name] = (...args: unknown[]): unknown => {
      const done = original.apply(controller, args);
      if (done === true) guarded(listener.onSearchUsed);
      return done;
    };
    wrapped.push(name);
  }

  return {
    read: () => parseState(state),
    dispose: () => {
      if (isObject(subscription) && isFunction(subscription.dispose)) subscription.dispose();
      // 元のメソッドは prototype にあるので、上書きを消せば戻る
      for (const name of wrapped) delete controller[name];
    },
  };
}
