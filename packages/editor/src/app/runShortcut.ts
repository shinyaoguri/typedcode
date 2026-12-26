/**
 * runShortcut - Ctrl+Enter を実行のキーとして空ける (#1309)
 *
 * Windows / Linux の Monaco は、Ctrl+Enter を「下に行を挿入」に割り当てている。Monaco が先に処理して伝播も止めるので、
 * `app/codeExecution.ts` が `document` で待つ実行には届かず、空行だけが学生の編集として記録されていた。
 */

import * as monaco from 'monaco-editor';

/**
 * Monaco の「下に行を挿入」から Ctrl+Enter を外す。コマンドは残る。
 * macOS の Monaco では Cmd+Enter のコマンドなので、実行のキーと重ならず、外さない (OS の見分け方は Monaco と同じ UA)
 */
export function reserveRunShortcut(): void {
  if (navigator.userAgent.includes('Macintosh')) return;
  monaco.editor.addKeybindingRule({
    keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter,
    command: '-editor.action.insertLineAfter',
  });
}
