/**
 * CopyDetector - コードのコピーと切り取りを検出して、クリップボードに入った文字列を知らせる (#1210)
 *
 * 文字列は、Monaco が `copy` / `cut` イベントの中でクリップボードへ書いたものを読む。Monaco の選択は
 * `window.getSelection()` に入らず、自前で組み立てると、選択が無いときの行のコピーや複数カーソルで、実際に入る文字列と
 * ずれる。クリップボードのデータを読めるのは、イベントを配っている間だけ。
 *
 * 検証側は、コピーした文字列がその時点の本文にあることを確かめるので、切り取りは**本文から消す編集の記録より先に**
 * 知らせる。本文を消す時点は入力の経路で違う (monaco-editor 0.57):
 * - EditContext: 同じ `cut` イベントの中。編集を記録する直前に `reportPendingCut` を呼んでもらう
 * - textarea (SEB の WebKit など): イベントの後のタスク。`cut` がコンテナまで上がってきたときに知らせる
 * - EditContext で、メニューから: `copy` イベントの後に `cut` イベント無しで消す。コピーとして知らせる
 */

import type * as monaco from 'monaco-editor';
import { isInFindWidget } from '@typedcode/app-ui/find-widget';
import type { CursorPosition } from '@typedcode/shared';

export interface CopiedText {
  text: string;
  /** コピー・切り取りを始めたときのカーソルの位置 */
  position: CursorPosition | null;
}

type CopySource = Pick<monaco.editor.ICodeEditor, 'getContainerDomNode' | 'getDomNode' | 'getPosition'>;

interface PendingCut {
  event: ClipboardEvent;
  position: CursorPosition | null;
}

export class CopyDetector {
  /** まだ知らせていない切り取り。`cut` イベントを配っている間だけ持つ */
  private pendingCut: PendingCut | null = null;

  constructor(
    private readonly editor: CopySource,
    private readonly onCopied: (copied: CopiedText) => void
  ) {
    const container = editor.getContainerDomNode();
    container.addEventListener('copy', (event) => {
      if (this.isFromCode(event.target)) this.report({ event, position: editor.getPosition() });
    });
    container.addEventListener(
      'cut',
      (event) => {
        this.pendingCut = this.isFromCode(event.target) ? { event, position: editor.getPosition() } : null;
      },
      true
    );
    container.addEventListener('cut', () => this.reportPendingCut());
  }

  /** まだ知らせていない切り取りがあれば知らせる。編集を記録する直前に呼ぶ */
  reportPendingCut(): void {
    const cut = this.pendingCut;
    this.pendingCut = null;
    // 途中で止められてコンテナまで上がってこなかった切り取りを、後の関係ない編集で知らせない
    if (cut && cut.event.eventPhase !== Event.NONE) this.report(cut);
  }

  /**
   * コードの入力欄から起きたか。コンテナの中でも、次の 2 つは外部の文字列を持ちうるので拾わない。拾うと、それを内部の
   * 貼り付けに見せられる (#732 と同じ洗浄の経路)
   * - 検索・置換の窓の入力欄
   * - 定義を覗く窓など、中に開いた別のエディタ (ライブラリの型定義を表示する)
   */
  private isFromCode(target: EventTarget | null): boolean {
    return (
      target instanceof Element &&
      target.closest('.monaco-editor') === this.editor.getDomNode() &&
      !isInFindWidget(target)
    );
  }

  private report({ event, position }: PendingCut): void {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (text !== '') this.onCopied({ text, position });
  }
}
