/**
 * EditorController - エディタコンテンツ変更の追跡
 * Monacoエディタのコンテンツ変更イベントを検知して記録
 */

import type * as monaco from 'monaco-editor';
import type { InputType, typingProofV2 } from '@typedcode/shared';
import type { OperationDetector } from '../tracking/OperationDetector.js';
import type { CompositionTracker } from '../tracking/CompositionTracker.js';
import { editKindOf, withComposition } from '../tracking/editReason.js';
import type { TextSource } from '../tracking/FindFieldSource.js';

export interface ContentChangeEvent {
  type: 'contentChange';
  inputType: InputType;
  data: string;
  rangeOffset: number;
  rangeLength: number;
  range: {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  };
  isMultiLine: boolean;
  description: string;
  deletedLength?: number;
  insertedText?: string;
  insertLength?: number;
  deleteDirection?: 'forward' | 'backward';
  /** 編集の原因 (#1175)。番号の供給元 (`setEditGroupSource`) が無い・記録先のタブが無いときは付かない */
  edit?: typingProofV2.EditV2;
}

/** 記録先のタブの、次の `edit.group` を取る (#1175)。記録先が無ければ undefined */
export type EditGroupSource = () => number | undefined;

/**
 * 検索・置換の窓からの編集を記録する直前に呼ぶ (#1143)。置換の文字列の出どころ (`edit.replacementSource`) を返す。
 * この中で記録したものは、その編集より前に並ぶ
 */
export type BeforeReplaceCallback = (kind: 'replace' | 'replaceAll', group: number) => TextSource;

export type ContentChangeCallback = (event: ContentChangeEvent) => void;

export interface EditorControllerOptions {
  operationDetector: OperationDetector;
  /**
   * 編集を IME の composition に対応付ける (#720)。無ければどの編集も composition に帰属させない
   * (composition 系の inputType を出さない)。
   */
  compositionTracker?: CompositionTracker;
  onContentChange?: ContentChangeCallback;
  onAfterChange?: () => void;
  debug?: boolean;
}

/** 内容変更を記録する直前に呼ぶコールバック (#908) */
export type BeforeChangeCallback = () => void;

/** まだ記録していない切り取りを記録する (#1210) */
export type RecordPendingCutCallback = () => void;

export class EditorController {
  private operationDetector: OperationDetector;
  private compositionTracker: CompositionTracker | null;
  private onContentChange: ContentChangeCallback | null;
  private onAfterChange: (() => void) | null;
  private onBeforeChange: BeforeChangeCallback | null = null;
  private recordPendingCut: RecordPendingCutCallback | null = null;
  private nextEditGroup: EditGroupSource | null = null;
  private beforeReplace: BeforeReplaceCallback | null = null;
  private debug: boolean;
  private disposables: monaco.IDisposable[] = [];
  private attached = false;

  constructor(options: EditorControllerOptions) {
    this.operationDetector = options.operationDetector;
    this.compositionTracker = options.compositionTracker ?? null;
    this.onContentChange = options.onContentChange ?? null;
    this.onAfterChange = options.onAfterChange ?? null;
    this.debug = options.debug ?? false;
  }

  /**
   * コンテンツ変更コールバックを設定
   */
  setContentChangeCallback(callback: ContentChangeCallback): void {
    this.onContentChange = callback;
  }

  /**
   * 変更後コールバックを設定
   */
  setAfterChangeCallback(callback: () => void): void {
    this.onAfterChange = callback;
  }

  /**
   * 変更前コールバックを設定 (null で外す)。内容変更 1 回 (`onDidChangeModelContent` 1 回) につき、
   * どの change を `onContentChange` に渡すよりも先に、同期で 1 回呼ぶ (#908)。
   * Monaco のリスナーは登録順に呼ばれるので、後から別に購読すると記録の後になる。記録より前に
   * 何かを載せたいとき (練習の規約通知で、最初の入力を同意として `termsAccepted` を先に積む) はこれを使う。
   */
  setBeforeChangeCallback(callback: BeforeChangeCallback | null): void {
    this.onBeforeChange = callback;
  }

  /**
   * 切り取りを記録するコールバックを設定 (#1210)。内容変更 1 回につき、`setBeforeChangeCallback` のものの後、どの change を
   * `onContentChange` に渡すよりも先に、同期で 1 回呼ぶ。切り取った文字列の記録は、それを本文から消す編集より前に並べる
   */
  setRecordPendingCutCallback(callback: RecordPendingCutCallback): void {
    this.recordPendingCut = callback;
  }

  /**
   * `edit.group` の供給元を設定 (#1175)。内容変更 1 回 (`onDidChangeModelContent` 1 回) につき 1 回だけ呼び、
   * その回のすべての change に同じ番号を付ける (複数カーソル・すべて置換を 1 つの操作として読めるように)。
   */
  setEditGroupSource(source: EditGroupSource): void {
    this.nextEditGroup = source;
  }

  /**
   * 置換の編集を記録する直前に呼ぶコールバックを設定 (#1143)。設定しなければ、置換の文字列の出どころは `unknown` になる
   */
  setBeforeReplaceCallback(callback: BeforeReplaceCallback): void {
    this.beforeReplace = callback;
  }

  /**
   * エディタにイベントリスナーをアタッチ
   */
  attach(editor: monaco.editor.IStandaloneCodeEditor): void {
    if (this.attached) return;

    // 内容変更の購読より先に付ける (同じ editor の composition を start から追う)
    this.compositionTracker?.attach(editor);
    const disposable = editor.onDidChangeModelContent((e) => {
      this.handleContentChange(e);
    });
    this.disposables.push(disposable);

    this.attached = true;
  }

  /**
   * イベントリスナーをデタッチ
   */
  detach(): void {
    if (!this.attached) return;

    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables = [];
    // 外している間の composition を引き継がない (付け直したら idle から)
    this.compositionTracker?.detach();
    this.attached = false;
  }

  /**
   * コンテンツ変更ハンドラ
   */
  private handleContentChange(e: monaco.editor.IModelContentChangedEvent): void {
    this.onBeforeChange?.();
    this.recordPendingCut?.();
    const group = this.nextEditGroup?.();
    const kind = editKindOf(e);
    const replacementSource =
      group !== undefined && (kind === 'replace' || kind === 'replaceAll')
        ? (this.beforeReplace?.(kind, group) ?? 'unknown')
        : null;
    for (const change of e.changes) {
      // 記録と同じ順に 1 件ずつ同期で帰属を決める (前の change が composition の領域を動かす)
      const attribution = this.compositionTracker?.attribute(change, e) ?? 'none';
      const operation = this.operationDetector.detectOperationType(change, e, attribution);
      const description = this.operationDetector.getOperationDescription(operation);

      const event: ContentChangeEvent = {
        type: 'contentChange',
        inputType: operation.inputType,
        data: operation.text,
        rangeOffset: operation.rangeOffset,
        rangeLength: operation.rangeLength,
        range: operation.range,
        isMultiLine: operation.isMultiLine,
        description,
        ...(operation.deletedLength && { deletedLength: operation.deletedLength }),
        ...(operation.insertedText && { insertedText: operation.insertedText }),
        ...(operation.insertLength && { insertLength: operation.insertLength }),
        ...(operation.deleteDirection && { deleteDirection: operation.deleteDirection }),
        ...(group !== undefined && { edit: { kind: withComposition(kind, attribution), group, replacementSource } }),
      };

      this.onContentChange?.(event);

      if (this.debug) {
        console.log('[EditorController] Operation detected:', {
          type: operation.inputType,
          description,
          text: operation.text.substring(0, 20) + (operation.text.length > 20 ? '...' : ''),
        });
      }
    }

    // 変更後の処理（ステータス更新など）
    this.onAfterChange?.();
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    this.detach();
    this.onContentChange = null;
    this.onAfterChange = null;
    this.onBeforeChange = null;
    this.recordPendingCut = null;
    this.nextEditGroup = null;
    this.beforeReplace = null;
  }
}
