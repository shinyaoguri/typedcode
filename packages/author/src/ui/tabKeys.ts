/**
 * タブの一覧 (WAI-ARIA の tablist) をキーボードで移るときの、移る先の番号 (`BottomPanel`・`EditorArea`。#1495)。
 * 左右の矢印は端で反対側へ回り、Home・End は両端へ移る。それ以外のキーと、修飾キーを伴う打鍵は undefined
 */
export function tabIndexAfterKey(e: KeyboardEvent, index: number, count: number): number | undefined {
  if (index < 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return undefined;
  const last = count - 1;
  switch (e.key) {
    case 'ArrowRight':
      return index === last ? 0 : index + 1;
    case 'ArrowLeft':
      return index === 0 ? last : index - 1;
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return undefined;
  }
}
