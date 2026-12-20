/**
 * Monaco が変更イベントに載せる編集の原因 (`detailedReasons` の `metadata`) の観察の一覧 (#1139 / #1143)。
 *
 * 2 つのテストが同じ一覧を使う。**Monaco の版を上げて値が変わったら、値を直した後に `kind` の方が落ちる**:
 * - `packages/e2e/tests/monaco-edit-reasons.spec.ts`: 今の Monaco が、操作ごとにこの値を出すこと
 * - `../editReason.test.ts`: この値から、操作に合った `edit.kind` が決まること
 *
 * `kind` は操作の側から書く (`editReason.ts` から導かない)。値は monaco-editor 0.57.0 と Chromium で観察したもの。
 */

import type { typingProofV2 } from '@typedcode/shared';

export type MonacoEditMetadata = Readonly<Record<string, unknown>>;

export interface MonacoEditReason {
  /** 観察した操作 */
  operation: string;
  metadata: MonacoEditMetadata;
  /** その操作の `edit.kind` */
  kind: typingProofV2.EditKindV2;
  /** E2E が値を固定していない (#1139 の表で「観察だけ」の行) */
  notPinned?: true;
}

const cursor = (kind: string, detailedSource = 'keyboard'): MonacoEditMetadata => ({
  source: 'cursor',
  kind,
  detailedSource,
});
/** 編集コマンド (`editor.executeCommands`) */
const command = (id: string): MonacoEditMetadata => cursor('executeCommands', id);
/** `editor.executeEdits(名前, …)` と、原因を渡さないモデルの編集 */
const named = (name: string): MonacoEditMetadata => ({ source: 'unknown', name });

export const MONACO_EDIT_REASONS = {
  type: {
    operation: '打鍵・改行・括弧の自動閉じと上書き、IME の変換の 1 文字目',
    metadata: cursor('type'),
    kind: 'type',
  },
  compositionType: {
    operation: 'IME の変換中の更新・確定・取り消し',
    metadata: cursor('compositionType'),
    kind: 'composition',
  },
  compositionEnd: {
    operation: 'IME で確定した開き括弧の自動閉じ',
    metadata: cursor('compositionEnd'),
    kind: 'composition',
  },

  paste: { operation: '貼り付け', metadata: cursor('paste'), kind: 'paste' },
  cut: { operation: '切り取り', metadata: cursor('cut'), kind: 'cut' },
  cutFromMenu: {
    operation: '右クリックのメニューからの切り取り',
    metadata: { source: 'cursor', kind: 'cut' },
    kind: 'cut',
    notPinned: true,
  },
  dragAndDrop: {
    operation: 'エディタの中のドラッグでの移動・複製',
    metadata: cursor('executeCommand', 'editor.contrib.dragAndDrop'),
    kind: 'drag',
  },
  externalDrop: {
    operation: 'エディタの外からのドロップ (#1167)',
    metadata: named('typedcode.externalDrop'),
    kind: 'drop',
  },

  replace: { operation: '1 件の置換', metadata: cursor('executeCommand', 'replace'), kind: 'replace' },
  replaceAll: { operation: 'すべて置換', metadata: cursor('executeCommand', 'replaceAll'), kind: 'replaceAll' },

  suggest: { operation: '補完の確定', metadata: { source: 'suggest' }, kind: 'suggest' },
  snippet: { operation: 'スニペットの挿入', metadata: { source: 'snippet' }, kind: 'snippet' },
  snippetInSnippet: {
    operation: 'スニペットの入力位置の中で確定した補完',
    metadata: named('snippet'),
    kind: 'snippet',
  },
  inlineCompletion: {
    operation: 'インライン補完の確定',
    metadata: { source: 'inlineCompletionAccept' },
    kind: 'inlineCompletion',
    notPinned: true,
  },
  inlineCompletionPart: {
    operation: 'インライン補完の部分の確定',
    metadata: { source: 'inlineCompletionPartialAccept', type: 'word' },
    kind: 'inlineCompletion',
    notPinned: true,
  },

  deleteLeft: { operation: 'Backspace', metadata: command('deleteLeft'), kind: 'delete' },
  deleteRight: { operation: 'Delete', metadata: command('deleteRight'), kind: 'delete' },
  deleteWordLeft: { operation: '前の単語の削除', metadata: command('deleteWordLeft'), kind: 'delete' },
  deleteWordRight: { operation: '次の単語の削除', metadata: command('deleteWordRight'), kind: 'delete' },
  deleteWordStartLeft: { operation: '単語の先頭まで', metadata: command('deleteWordStartLeft'), kind: 'delete' },
  deleteWordStartRight: { operation: '次の単語の先頭まで', metadata: command('deleteWordStartRight'), kind: 'delete' },
  deleteWordEndLeft: { operation: '前の単語の末尾まで', metadata: command('deleteWordEndLeft'), kind: 'delete' },
  deleteWordEndRight: { operation: '単語の末尾まで', metadata: command('deleteWordEndRight'), kind: 'delete' },
  deleteWordPartLeft: { operation: '単語の部分を左へ', metadata: command('deleteWordPartLeft'), kind: 'delete' },
  deleteWordPartRight: { operation: '単語の部分を右へ', metadata: command('deleteWordPartRight'), kind: 'delete' },
  deleteInsideWord: { operation: 'カーソルのある単語の削除', metadata: command('deleteInsideWord'), kind: 'delete' },
  deleteAllLeft: { operation: '行の先頭まで (Mac の Cmd+Backspace)', metadata: named('deleteAllLeft'), kind: 'delete' },
  deleteAllRight: { operation: '行の末尾まで (Mac の Ctrl+K)', metadata: named('deleteAllRight'), kind: 'delete' },

  tab: { operation: 'Tab', metadata: command('tab'), kind: 'command' },
  outdent: { operation: 'Shift+Tab', metadata: command('outdent'), kind: 'command' },
  moveLinesDown: { operation: '行の移動', metadata: command('editor.action.moveLinesDownAction'), kind: 'command' },
  copyLinesDown: { operation: '行の複製', metadata: command('editor.action.copyLinesDownAction'), kind: 'command' },
  commentLine: { operation: 'コメントの切り替え', metadata: command('editor.action.commentLine'), kind: 'command' },
  insertLineAfter: { operation: '下に行を足す', metadata: command('editor.action.insertLineAfter'), kind: 'command' },
  deleteLines: { operation: '行の削除', metadata: named('editor.action.deleteLines'), kind: 'command' },
  upperCase: { operation: '大文字に変換', metadata: named('editor.action.transformToUppercase'), kind: 'command' },
  format: { operation: '整形', metadata: named('formatEditsCommand'), kind: 'command' },

  setValue: { operation: 'setValue', metadata: { source: 'setValue' }, kind: 'program' },
  applyEdits: {
    operation: 'applyEdits (undo / redo も同じ値で、イベントの印でだけ分かる)',
    metadata: { source: 'applyEdits' },
    kind: 'program',
  },
  eolChange: { operation: '改行コードの変更', metadata: { source: 'eolChange' }, kind: 'program' },

  pushEditOperation: {
    operation: 'クイックフィックス・名前の変更・原因を渡さないモデルの編集 (互いに見分けられない)',
    metadata: named('pushEditOperation'),
    kind: 'unknown',
  },
  bulkInsert: {
    operation: 'ほかのコードからの executeEdits (dev フックの一括投入)',
    metadata: named('e2e-bulk-insert'),
    kind: 'unknown',
  },
} as const satisfies Record<string, MonacoEditReason>;
