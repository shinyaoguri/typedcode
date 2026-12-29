/**
 * 作問画面のキーの割り当て (#1512)。VS Code と同じキーにそろえ、ボタンの説明 (`title`) と `aria-keyshortcuts` にも同じ表から出す。
 *
 * - Mac では Cmd だけを見る。Ctrl+P・Ctrl+B・Ctrl+F は、Mac の文字の入力欄でカーソルを動かすキーなので奪わない。保存だけは、
 *   どちらでも効く
 * - Ctrl/Cmd+W と Ctrl/Cmd+Shift+T はブラウザが先に取るので、割り当てない
 */

export type CommandId =
  | 'save'
  | 'save-all'
  | 'split'
  | 'quick-open'
  | 'view-explorer'
  | 'view-search'
  | 'view-replace'
  | 'toggle-sidebar'
  | 'toggle-panel';

const SHORTCUTS: Record<CommandId, { readonly key: string; readonly shift?: true }> = {
  save: { key: 's' },
  'save-all': { key: 's', shift: true },
  split: { key: '\\' },
  'quick-open': { key: 'p' },
  'view-explorer': { key: 'e', shift: true },
  'view-search': { key: 'f', shift: true },
  'view-replace': { key: 'h', shift: true },
  'toggle-sidebar': { key: 'b' },
  'toggle-panel': { key: 'j' },
};

export const IS_MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');

/** 修飾キー (Mac は Cmd、ほかは Ctrl) と組み合わせたキーの表記 */
export function modKey(key: string, shift = false): string {
  return IS_MAC ? `${shift ? '⇧' : ''}⌘${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`;
}

/** 打鍵に割り当てた操作 */
export function commandFor(e: KeyboardEvent, isMac = IS_MAC): CommandId | undefined {
  if (e.altKey || e.isComposing) return undefined;
  // Mac の JIS 配列の ¥ キーは、バックスラッシュでなく ¥ を返す
  const key = e.key === '¥' ? '\\' : e.key.toLowerCase();
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod && !(key === 's' && (e.ctrlKey || e.metaKey))) return undefined;
  return (Object.keys(SHORTCUTS) as CommandId[]).find((id) => {
    const shortcut = SHORTCUTS[id];
    return shortcut.key === key && (shortcut.shift ?? false) === e.shiftKey;
  });
}

/** ボタンの説明に、割り当てたキーを添える */
export function withShortcut(label: string, id: CommandId): string {
  const { key, shift } = SHORTCUTS[id];
  return `${label} (${modKey(key.toUpperCase(), shift)})`;
}

/** `aria-keyshortcuts` の値 */
export function ariaShortcut(id: CommandId): string {
  const { key, shift } = SHORTCUTS[id];
  return [IS_MAC ? 'Meta' : 'Control', ...(shift ? ['Shift'] : []), key.toUpperCase()].join('+');
}
