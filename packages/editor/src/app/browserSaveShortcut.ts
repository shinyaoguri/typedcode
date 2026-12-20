/**
 * Cmd+S / Ctrl+S でブラウザの「ページを保存」を開かせない (#1203)。
 *
 * 開くと window がフォーカスを失い、保存の手癖が離脱 (`focusChange`) として証明に残る。エディタは入力のたびに自動で
 * 保存しているので、代わりの保存はしない。
 */

type SaveKey = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>;

/** ブラウザの「ページを保存」(Shift 付きの「名前を付けて保存」も) に当たる組み合わせか。Alt 付きは文字の入力に使う */
export function isBrowserSaveShortcut(e: SaveKey): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's';
}

/**
 * 画面のどこにフォーカスがあっても効くように、`document` の capture で受ける。伝播は止めない
 * (打鍵の記録とターミナルの Ctrl+S が、同じ keydown を後で受けるため)。
 */
export function preventBrowserSave(): void {
  document.addEventListener(
    'keydown',
    (e) => {
      if (isBrowserSaveShortcut(e)) e.preventDefault();
    },
    { capture: true }
  );
}
