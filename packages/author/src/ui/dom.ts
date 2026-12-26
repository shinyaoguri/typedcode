/** 要素を 1 つ作る。文字列は textContent で入れる (教材や実行結果の文字列を HTML にしない) */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** アイコンだけのボタン。名前は title と aria-label で持つ */
export function iconButton(action: string, label: string, icon: string): HTMLButtonElement {
  const button = el('button', 'author-icon-btn');
  button.type = 'button';
  button.dataset.action = action;
  button.title = label;
  button.setAttribute('aria-label', label);
  const glyph = el('i', icon);
  glyph.setAttribute('aria-hidden', 'true');
  button.append(glyph);
  return button;
}
