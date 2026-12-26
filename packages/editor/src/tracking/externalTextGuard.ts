/**
 * externalTextGuard - 禁止した試験で、外からの貼り付けとドロップを受け付けない (#1322 / ADR-1017 の決定 2・3)
 *
 * 記録する側 (`InputDetector`・`FindReplaceTracker`) と、文字列を入れる側 (Monaco・`externalTextDrop.ts`・テンプレートの取込)
 * のどれよりも先に、エディタ領域の capture で止める。止めた操作は記録もログへの出力もされず、拒んだ文字列はどこにも残らない。
 *
 * 何を「外から」とするかは、記録の区別と同じにする: 拒むのは、記録するときに外部入力になる操作だけ。ただし置換欄は、入れた
 * 文字列が「すべて置換」でコードに入るので、出どころを編集に残せるタブでも、欄に入れる時点で拒む。検索欄とコマンドパレットは
 * コードに入らないので拒まない。
 */

import { ignoreWidgetInput, isTextDropOnOverlay } from './findWidgetInput.js';

export interface ExternalTextGuardOptions {
  /** ドロップを受ける領域 (`.workbench`)。Monaco のコンテナの祖先であること (コンテナの capture より先に見るため) */
  dropZone: HTMLElement;
  /** Monaco に渡したコンテナ */
  editorContainer: HTMLElement;
  /** いま拒むか */
  refuses: () => boolean;
  /** 貼る文字列が、このセッションの中のものか (`SessionContentRegistry`) */
  isInternalContent: (text: string) => boolean;
  /** 拒んだ。文字列は渡さない */
  onRefused: () => void;
}

export function attachExternalTextGuard({
  dropZone,
  editorContainer,
  refuses,
  isInternalContent,
  onRefused,
}: ExternalTextGuardOptions): void {
  const refuse = (event: Event): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
    onRefused();
  };

  dropZone.addEventListener(
    'paste',
    (event) => {
      const { target, clipboardData } = event;
      if (!refuses() || !(target instanceof Node) || !editorContainer.contains(target)) return;
      if (ignoreWidgetInput('paste', target, false)) return;
      if (!isInternalContent(clipboardData?.getData('text') ?? '')) refuse(event);
    },
    true
  );

  dropZone.addEventListener(
    'drop',
    (event) => {
      const { target, dataTransfer } = event;
      if (!refuses() || ignoreWidgetInput('drop', target, false)) return;
      if (!isTextDropOnOverlay(target, dataTransfer, editorContainer)) refuse(event);
    },
    true
  );
}
