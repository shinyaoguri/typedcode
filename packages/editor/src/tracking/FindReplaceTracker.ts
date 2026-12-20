/**
 * FindReplaceTracker - Monaco の検索・置換を `searchPerformed` / `replacePerformed` にする (typing-proof@2。#1143、
 * ADR-0069 決定 3)
 *
 * - **検索**は、検索語を使ったとき (次・前の一致へ移る、置換を実行する、検索欄を離れる、窓を閉じる) に記録する。
 *   直前の記録と同じ条件なら記録しない。空の検索語も記録しない
 * - **置換**は、コードを変えたときだけ、その編集より前に記録する (`beforeReplaceEdit` を、編集を記録する直前に呼んで
 *   もらう)
 * - 欄の文字列の出どころは `FindFieldSource` が欄ごとに追う。記録する仕様のタブかどうかによらず追い続ける (窓は全タブで
 *   共有していて、文字列を入れてからタブを切り替えられる)
 * - 欄の文字列を「セッションの中で書いた文字列」(`SessionContentRegistry`) に登録しない。登録すると、外から貼った文字列を
 *   検索欄に通すだけで内部の貼り付けに見せられる (#732 と同じ洗浄の経路)
 *
 * 窓を読めないとき (`findController.ts`) は検索を記録せず、置換の出どころを `unknown` にする。
 */

import type * as monaco from 'monaco-editor';
import { typingProofV2, type RecordEventInput } from '@typedcode/shared';
import { FindFieldSource, type FieldInputOrigin, type TextSource } from './FindFieldSource.js';
import {
  connectFindWidget,
  MATCH_COUNT_LIMIT,
  type FindWidgetListener,
  type FindWidgetPort,
  type FindWidgetState,
} from './findController.js';
import { isInFindWidgetReplaceInput, isInFindWidgetSearchInput } from './findWidgetInput.js';

export interface FindReplaceTrackerOptions {
  /** 貼った・落とした文字列が、このセッションの中のものか (`SessionContentRegistry`) */
  isInternalContent: (text: string) => boolean;
  /**
   * 検索と置換を記録する先 (表示中のタブの証明)。記録しない仕様のタブ・タブが無いときは null。
   * 「直前の記録と同じ条件」は、この object ごとに見る
   */
  getRecordingTarget: () => object | null;
  record: (event: RecordEventInput) => void;
}

/** 欄への文字の入力 (IME を含む) */
const TYPED_INPUT_TYPES: ReadonlySet<string> = new Set([
  'insertText',
  'insertCompositionText',
  'insertFromComposition',
  'insertLineBreak',
  'insertParagraph',
]);
/** 別の場所にあった文字列を入れる入力 */
const TRANSFER_INPUT_TYPES: ReadonlySet<string> = new Set([
  'insertFromPaste',
  'insertFromPasteAsQuotation',
  'insertFromDrop',
  'insertFromYank',
]);

/** Monaco が正規表現の検索で、選択した文字列を欄へ入れるときの変換 (strings.js の `escapeRegExpCharacters`) */
const escapeRegExp = (value: string): string => value.replace(/[\\{}*+?|^$.[\]()]/g, '\\$&');

interface Transfer {
  text: string;
  origin: FieldInputOrigin;
}

export class FindReplaceTracker {
  private readonly search = new FindFieldSource();
  private readonly replacement = new FindFieldSource();
  private readonly options: FindReplaceTrackerOptions;
  private editor: monaco.editor.ICodeEditor | null = null;
  private widget: FindWidgetPort | null = null;
  private revealed = false;
  /** 貼り付け・ドロップのイベントで読んだ文字列。すぐ後の `input` が使う (`input` は文字列を持たない) */
  private transfer: Transfer | null = null;
  /** 記録する先ごとの、最後に記録した検索の条件 */
  private readonly lastSearch = new WeakMap<object, string>();
  private readonly listeners = new AbortController();

  constructor(options: FindReplaceTrackerOptions) {
    this.options = options;
  }

  attach(editor: monaco.editor.ICodeEditor): void {
    if (this.editor) return;
    this.editor = editor;
    const listener: FindWidgetListener = {
      onStateChange: () => this.handleStateChange(),
      onSearchUsed: () => this.recordSearch(),
    };
    this.widget = connectFindWidget(editor, listener);
    if (!this.widget) {
      console.warn('[FindReplaceTracker] The find widget is not readable; searches will not be recorded');
      return;
    }
    this.revealed = this.widget.read()?.isRevealed ?? false;

    // capture で聞く: Monaco が `input` を受けて窓の状態を変えるより先に、欄の出どころを更新する
    const container = editor.getContainerDomNode();
    const options = { capture: true, signal: this.listeners.signal };
    container.addEventListener('paste', (e) => this.handleTransfer(e.target, e.clipboardData), options);
    container.addEventListener('drop', (e) => this.handleTransfer(e.target, e.dataTransfer), options);
    container.addEventListener('input', (e) => this.handleInput(e), options);
    container.addEventListener('focusout', (e) => this.handleFocusOut(e.target), options);
  }

  /** 欄の文字列の出どころを追えているか。窓を読めなければ、置換の出どころはどれも `unknown` になる */
  get isTracking(): boolean {
    return (this.widget?.read() ?? null) !== null;
  }

  dispose(): void {
    this.listeners.abort();
    this.widget?.dispose();
    this.widget = null;
    this.editor = null;
  }

  /**
   * 置換の編集を記録する直前に呼ぶ。検索と置換を記録し、その編集の `edit.replacementSource` を返す。
   * @param group - その編集の `edit.group`
   */
  beforeReplaceEdit(kind: 'replace' | 'replaceAll', group: number): TextSource {
    const state = this.widget?.read() ?? null;
    if (!state) return 'unknown';
    const replacementSource = this.replacementSourceOf(state);
    this.recordSearch();
    if (this.options.getRecordingTarget()) {
      const data: typingProofV2.ReplacePerformedDataV2 = {
        ...this.describeSearch(state),
        replacement: typingProofV2.truncateRecordedTextV2(state.replaceString),
        replacementSource,
        preserveCase: state.preserveCase,
        group,
        matchCount: kind === 'replace' ? 1 : countOf(state),
      };
      this.options.record({ type: 'replacePerformed', data });
    }
    return replacementSource;
  }

  // ==========================================================================
  // 検索の記録
  // ==========================================================================

  private describeSearch(state: FindWidgetState): typingProofV2.SearchPerformedDataV2 {
    return {
      query: typingProofV2.truncateRecordedTextV2(state.searchString),
      querySource: this.searchSourceOf(state),
      regex: state.isRegex,
      matchCase: state.matchCase,
      wholeWord: state.wholeWord,
    };
  }

  private recordSearch(): void {
    const state = this.widget?.read();
    const target = this.options.getRecordingTarget();
    if (!state || !target || state.searchString === '') return;
    const data = this.describeSearch(state);
    // 切った文字列ではなく全体で比べる (先頭の 1,000 文字だけが同じ検索語を、同じ条件にしない)
    const condition = JSON.stringify([
      state.searchString,
      data.querySource,
      data.regex,
      data.matchCase,
      data.wholeWord,
    ]);
    if (this.lastSearch.get(target) === condition) return;
    this.lastSearch.set(target, condition);
    this.options.record({ type: 'searchPerformed', data });
  }

  // ==========================================================================
  // 欄の出どころ
  // ==========================================================================

  /** 窓の値が、追っている値と違えば (変わったことを知らせずに変わっていれば) `unknown` */
  private searchSourceOf(state: FindWidgetState): TextSource {
    return state.searchString === this.search.current ? this.search.source : 'unknown';
  }

  private replacementSourceOf(state: FindWidgetState): TextSource {
    return state.replaceString === this.replacement.current ? this.replacement.source : 'unknown';
  }

  private fieldAt(target: EventTarget | null): FindFieldSource | null {
    if (isInFindWidgetSearchInput(target)) return this.search;
    if (isInFindWidgetReplaceInput(target)) return this.replacement;
    return null;
  }

  private handleTransfer(target: EventTarget | null, data: DataTransfer | null): void {
    if (!this.fieldAt(target)) return;
    const text = data?.getData('text') ?? '';
    this.transfer = { text, origin: this.options.isInternalContent(text) ? 'internal' : 'pasted' };
  }

  private handleInput(event: Event): void {
    const field = this.fieldAt(event.target);
    if (!field || !isTextField(event.target)) return;
    const { value } = event.target;
    const { transfer } = this;
    this.transfer = null;

    const { inputType = '', data = null } = event as Partial<InputEvent>;
    if (TRANSFER_INPUT_TYPES.has(inputType)) {
      // 文字列を読めなかった貼り付けは、外からのものとして扱う
      field.insert(value, transfer?.origin ?? 'pasted', transfer?.text ?? null);
    } else if (TYPED_INPUT_TYPES.has(inputType)) {
      field.insert(value, 'typed', data);
    } else if (inputType.startsWith('delete')) {
      field.remove(value);
    } else {
      field.restore(value);
    }
  }

  private handleFocusOut(target: EventTarget | null): void {
    if (isInFindWidgetSearchInput(target)) this.recordSearch();
  }

  /** 窓の状態の変化。利用者の `input` は先に `handleInput` が追っているので、値が違うのは Monaco が欄を書き換えたとき */
  private handleStateChange(): void {
    const state = this.widget?.read();
    if (!state) return;
    if (state.searchString !== this.search.current) {
      if (this.isSelectedText(state.searchString)) this.search.seed(state.searchString);
      else this.search.restore(state.searchString);
    }
    if (state.replaceString !== this.replacement.current) this.replacement.restore(state.replaceString);

    const closed = this.revealed && !state.isRevealed;
    this.revealed = state.isRevealed;
    if (closed) this.recordSearch();
  }

  /** いま選んでいる文字列 (選んでいなければカーソルの下の語) か。検索の窓を開いたときに Monaco が欄へ入れる */
  private isSelectedText(value: string): boolean {
    const model = this.editor?.getModel();
    const selection = this.editor?.getSelection();
    if (!model || !selection) return false;
    const text = selection.isEmpty()
      ? model.getWordAtPosition(selection.getStartPosition())?.word
      : model.getValueInRange(selection);
    return text !== undefined && text !== '' && (value === text || value === escapeRegExp(text));
  }
}

/** 数えられた一致の数。Monaco が数える上限に当たったら、本当の数は分からない */
function countOf(state: FindWidgetState): number | null {
  const { matchesCount } = state;
  return Number.isInteger(matchesCount) && matchesCount >= 1 && matchesCount < MATCH_COUNT_LIMIT ? matchesCount : null;
}

function isTextField(target: EventTarget | null): target is HTMLTextAreaElement | HTMLInputElement {
  return target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;
}
