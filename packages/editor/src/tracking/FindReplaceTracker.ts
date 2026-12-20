/**
 * FindReplaceTracker - Monaco の検索・置換を `searchPerformed` / `replacePerformed` にする (typing-proof@2。#1143、
 * ADR-0069 決定 3)
 *
 * - **検索**は、検索語を使ったとき (次・前の一致へ移る、置換を実行する、検索欄を離れる、窓を閉じる) に記録する。
 *   直前の記録と同じ条件なら記録しない。空の検索語も記録しない
 * - **置換**は、コードを変えたときだけ、その編集より前に記録する (`beforeReplaceEdit` を、編集を記録する直前に呼んで
 *   もらう)
 * - **typing-proof@1 と legacy のタブ**には、検索も置換も記録しない。編集に文字列の出どころも残せないので、外から入れた
 *   文字列での置換で、そのタブにまだ外部入力が残っていなければ、編集より前に `externalInput` を 1 回だけ記録する (#1195)。
 *   貼った・落とした時点の記録 (`app/StaticEventListeners.ts`) は、そのとき表示していたタブにしか残らない
 * - 欄の文字列の出どころは `FindFieldSource` が欄ごとに追う。記録する仕様のタブかどうかによらず追い続ける (窓は全タブで
 *   共有していて、文字列を入れてからタブを切り替えられる)
 * - 欄の文字列を「セッションの中で書いた文字列」(`SessionContentRegistry`) に登録しない。登録すると、外から貼った文字列を
 *   検索欄に通すだけで内部の貼り付けに見せられる (#732 と同じ洗浄の経路)
 *
 * 窓を読めないとき (`findController.ts`) は検索を記録せず、置換の出どころを `unknown` にする。
 */

import type * as monaco from 'monaco-editor';
import { isInFindWidgetReplaceInput, isInFindWidgetSearchInput } from '@typedcode/app-ui/find-widget';
import { typingProofV2, type RecordEventInput } from '@typedcode/shared';
import { recordsFindReplace, type TabProofSpec } from '../config/proofSpec.js';
import { externalPasteEvent } from './externalPaste.js';
import { FindFieldSource, type FieldInputOrigin, type TextSource } from './FindFieldSource.js';
import {
  connectFindWidget,
  MATCH_COUNT_LIMIT,
  type FindWidgetListener,
  type FindWidgetPort,
  type FindWidgetState,
} from './findController.js';

export interface FindReplaceTrackerOptions {
  /** 貼った・落とした文字列が、このセッションの中のものか (`SessionContentRegistry`) */
  isInternalContent: (text: string) => boolean;
  /**
   * 記録する先 (表示中のタブの証明)。タブが無いときは null。「直前の記録と同じ条件」と「外部入力を記録済みか」は、
   * この object ごとに見る
   */
  getActiveProof: () => { readonly spec: TabProofSpec } | null;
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
  /** 貼った・落とした時点で、外部入力として記録した証明 */
  recordedIn: object | null;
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
   * 置換の編集を記録する直前に呼ぶ。検索と置換 (記録しない仕様のタブでは、まだ残っていない外部入力) を記録し、その編集の
   * `edit.replacementSource` を返す。
   * @param group - その編集の `edit.group`
   */
  beforeReplaceEdit(kind: 'replace' | 'replaceAll', group: number): TextSource {
    const state = this.widget?.read() ?? null;
    if (!state) return 'unknown';
    const replacementSource = this.replacementSourceOf(state);
    const proof = this.options.getActiveProof();
    if (!proof) return replacementSource;
    if (recordsFindReplace(proof.spec)) {
      this.recordSearch();
      const data: typingProofV2.ReplacePerformedDataV2 = {
        ...this.describeSearch(state),
        replacement: typingProofV2.truncateRecordedTextV2(state.replaceString),
        replacementSource,
        preserveCase: state.preserveCase,
        group,
        matchCount: kind === 'replace' ? 1 : countOf(state),
      };
      this.options.record({ type: 'replacePerformed', data });
    } else if (replacementSource === 'pasted' || replacementSource === 'mixed') {
      this.recordExternalInput(proof, state.replaceString);
    }
    return replacementSource;
  }

  /**
   * 置換欄の外からの文字列を、その証明にまだ記録していなければ、外部入力として記録する。呼ぶのは出どころが `pasted` か
   * `mixed` のときだけ (typing-proof@2 の判定 = shared の `isExternalReplacement` と同じ範囲。`unknown` は数えない)
   */
  private recordExternalInput(proof: object, replacement: string): void {
    const position = this.editor?.getPosition();
    if (!position || this.replacement.isRecordedIn(proof)) return;
    this.replacement.markRecordedIn(proof);
    this.options.record(externalPasteEvent(replacement, position));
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
    const proof = this.options.getActiveProof();
    if (!state || !proof || !recordsFindReplace(proof.spec) || state.searchString === '') return;
    const data = this.describeSearch(state);
    // 切った文字列ではなく全体で比べる (先頭の 1,000 文字だけが同じ検索語を、同じ条件にしない)
    const condition = JSON.stringify([
      state.searchString,
      data.querySource,
      data.regex,
      data.matchCase,
      data.wholeWord,
    ]);
    if (this.lastSearch.get(proof) === condition) return;
    this.lastSearch.set(proof, condition);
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
    const proof = this.options.getActiveProof();
    this.transfer = {
      text,
      origin: this.options.isInternalContent(text) ? 'internal' : 'pasted',
      recordedIn: proof && !recordsFindReplace(proof.spec) ? proof : null,
    };
  }

  private handleInput(event: Event): void {
    const field = this.fieldAt(event.target);
    if (!field || !isTextField(event.target)) return;
    const { value } = event.target;
    const { transfer } = this;
    const { inputType = '', data = null } = event as Partial<InputEvent>;
    // 欄から欄へ引くと、ドロップのイベントの後、元の欄から消した `input` が、落とした欄の `input` より先に届く
    if (inputType !== 'deleteByDrag') this.transfer = null;

    if (TRANSFER_INPUT_TYPES.has(inputType)) {
      // 文字列を読めなかった貼り付けは、外からのものとして扱う
      field.insert(value, transfer?.origin ?? 'pasted', transfer?.text ?? null, transfer?.recordedIn);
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
