/**
 * TerminalHandler - ターミナル関連の処理
 */

import type { AppContext } from '../core/AppContext.js';
import { isLanguageExecutable } from '../config/SupportedLanguages.js';
import { t } from '../i18n/index.js';
import { tabFullFilename } from '../ui/tabs/TabUIController.js';

/**
 * ターミナルに言語の説明を表示する。C のタブでは、続けてコマンド行を出す (#1619)。C のタブどうしの切替では、
 * 出たままのコンパイルのエラーを読みながら直せるよう、ターミナルを消さない
 */
export function showLanguageDescriptionInTerminal(ctx: AppContext, language: string): void {
  if (!ctx.terminal) return;

  // 言語の実行可否に応じてターミナルパネルの状態を更新
  const executable = isLanguageExecutable(language);
  ctx.terminalPanel.setTerminalAvailable(executable);

  const shell = language === 'c' ? ctx.shell : undefined;
  if (shell?.isVisible) return;
  ctx.shell?.hide();
  ctx.terminal.clear();

  const langDesc = ctx.runtime.getLanguageDescription(language);
  for (const line of langDesc) {
    ctx.terminal.writeLine(line);
  }
  if (shell) ctx.terminal.writeLine(t('shell.hint', { file: typedName(ctx, language) }));
  ctx.terminal.writeLine('');
  shell?.show();
}

/** 表示中のタブの名前。そのまま打てるように、空白があれば引用符で囲む */
function typedName(ctx: AppContext, language: string): string {
  const filename = ctx.tabManager?.getActiveTab()?.filename ?? 'main';
  const name = tabFullFilename({ filename, language });
  return /\s/.test(name) ? `"${name}"` : name;
}

/** ターミナルに打った 1 行 (プログラムへの入力・コマンド) を、表示中のタブに記録する */
export function recordTerminalInput(ctx: AppContext, input: string): void {
  ctx.eventRecorder?.record({
    type: 'terminalInput',
    description: `${t('events.terminalInput')}: ${input}`,
  });
}
