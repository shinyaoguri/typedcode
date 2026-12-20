/**
 * editReason - Monaco の変更イベントから、編集の原因 `edit.kind` (typing-proof@2) を決める純関数 (#1143、ADR-0069 決定 2)
 *
 * Monaco は変更イベントに `detailedReasons` を載せている。**公開の型 (`monaco.d.ts`) に無いので、版を上げると黙って
 * 変わりうる。** 読むのはこのファイルだけにし、形が違っても例外にせず `unknown` を返す。
 *
 * 対応は #1139 で実ブラウザから観察した値だけに書く (操作ごとの観察の一覧は `__tests__/fixtures/monacoEditReasons.ts`。
 * `packages/e2e/tests/monaco-edit-reasons.spec.ts` が、今の Monaco がその値を出すことを確かめる)。無い値・知らない値・
 * 原因どうしの食い違いは `unknown` にし、入った文字列の形からは推定しない。クイックフィックスと名前の変更は同じ値で
 * 届いて見分けられないので `unknown` で、`codeAction` は返さない。
 */

import type { typingProofV2 } from '@typedcode/shared';
import { EXTERNAL_DROP_EDIT_SOURCE } from '@typedcode/app-ui/external-text-drop';
import type { CompositionAttribution } from './compositionCorrelation.js';

export type EditKind = typingProofV2.EditKindV2;

/** 変更イベントのうち、原因を決めるのに読むもの */
export interface EditReasonEvent {
  readonly isUndoing: boolean;
  readonly isRedoing: boolean;
  /** 公開の型に無い。実物は `{ metadata }` の配列 */
  readonly detailedReasons?: unknown;
}

/** `source: 'cursor'` の `kind`。コマンド (`executeCommand` / `executeCommands`) は名前で分ける */
const CURSOR_KINDS: ReadonlyMap<unknown, EditKind> = new Map([
  ['type', 'type'],
  ['compositionType', 'composition'],
  ['compositionEnd', 'composition'],
  ['paste', 'paste'],
  ['cut', 'cut'],
]);

/** Backspace・Delete と、単語・行の端までの削除。行の削除 (`editor.action.deleteLines`) は `command` */
const DELETE_COMMANDS = [
  'deleteLeft',
  'deleteRight',
  'deleteWordLeft',
  'deleteWordRight',
  'deleteWordStartLeft',
  'deleteWordStartRight',
  'deleteWordEndLeft',
  'deleteWordEndRight',
  'deleteWordPartLeft',
  'deleteWordPartRight',
  'deleteInsideWord',
  'deleteAllLeft',
  'deleteAllRight',
] as const;

/** コマンドの名前のうち、`command` ではないもの */
const COMMAND_KINDS: ReadonlyMap<string, EditKind> = new Map<string, EditKind>([
  ['replace', 'replace'],
  ['replaceAll', 'replaceAll'],
  ['editor.contrib.dragAndDrop', 'drag'],
  ...DELETE_COMMANDS.map((id) => [id, 'delete'] as const),
]);

/** `executeEdits(名前, …)` の編集 (`source: 'unknown'`) のうち、原因が分かる名前 */
const NAMED_EDIT_KINDS: ReadonlyMap<string, EditKind> = new Map<string, EditKind>([
  ...DELETE_COMMANDS.map((id) => [id, 'delete'] as const),
  [EXTERNAL_DROP_EDIT_SOURCE, 'drop'],
  // スニペットの入力位置の中での挿入 (補完の確定を含む)
  ['snippet', 'snippet'],
  ['formatEditsCommand', 'command'],
]);
/** 編集コマンドが自分の id を名前にするときの接頭辞 (行の削除・大文字への変換など) */
const EDITOR_ACTION_PREFIX = 'editor.action.';

/** `cursor` と `unknown` 以外の `source` */
const SOURCE_KINDS: ReadonlyMap<unknown, EditKind> = new Map([
  ['suggest', 'suggest'],
  ['snippet', 'snippet'],
  ['inlineCompletionAccept', 'inlineCompletion'],
  ['inlineCompletionPartialAccept', 'inlineCompletion'],
  ['setValue', 'program'],
  ['applyEdits', 'program'],
  ['eolChange', 'program'],
]);

/** 変更イベント 1 回の原因。undo / redo の原因の値は `applyEdits` で届くので、イベントの印を先に見る */
export function editKindOf(event: EditReasonEvent): EditKind {
  if (event.isUndoing) return 'undo';
  if (event.isRedoing) return 'redo';
  if (!Array.isArray(event.detailedReasons)) return 'unknown';
  const kinds = new Set(event.detailedReasons.map(kindOfReason));
  const [kind] = kinds;
  return kinds.size === 1 && kind ? kind : 'unknown';
}

/**
 * 変換に対応付いた編集を `composition` にする。IME の変換の 1 文字目は、打鍵と同じ `type` で届く (#1139) ので、
 * `CompositionTracker` の帰属で見分ける
 */
export function withComposition(kind: EditKind, attribution: CompositionAttribution): EditKind {
  return kind === 'type' && attribution !== 'none' ? 'composition' : kind;
}

function kindOfReason(reason: unknown): EditKind {
  const metadata = asRecord(asRecord(reason)?.metadata);
  switch (metadata?.source) {
    case 'cursor':
      return CURSOR_KINDS.get(metadata.kind) ?? kindOfCommand(metadata.kind, metadata.detailedSource);
    case 'unknown':
      return kindOfNamedEdit(metadata.name);
    default:
      return SOURCE_KINDS.get(metadata?.source) ?? 'unknown';
  }
}

function kindOfCommand(kind: unknown, id: unknown): EditKind {
  if (kind !== 'executeCommand' && kind !== 'executeCommands') return 'unknown';
  if (typeof id !== 'string' || id === '') return 'unknown';
  return COMMAND_KINDS.get(id) ?? 'command';
}

function kindOfNamedEdit(name: unknown): EditKind {
  if (typeof name !== 'string') return 'unknown';
  return NAMED_EDIT_KINDS.get(name) ?? (name.startsWith(EDITOR_ACTION_PREFIX) ? 'command' : 'unknown');
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}
