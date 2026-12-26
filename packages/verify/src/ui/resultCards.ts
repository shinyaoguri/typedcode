/**
 * 結果の区画 (`.result-card`) の開閉。見出しの行 (`button`) を押すと開閉する。
 *
 * 開いているかどうかは `.expanded` と見出しの `aria-expanded` の両方が持つので、変えるときは必ずここを通す。
 */

export function setCardExpanded(card: Element, expanded: boolean): void {
  card.classList.toggle('expanded', expanded);
  card.querySelector('.result-card-header')?.setAttribute('aria-expanded', String(expanded));
}

/** 画面にあるすべての区画の見出しを押せるようにする。初めの開閉は index.html の `.expanded` が決める */
export function wireResultCards(): void {
  for (const card of document.querySelectorAll('.result-card')) {
    setCardExpanded(card, card.classList.contains('expanded'));
    card
      .querySelector('.result-card-header')
      ?.addEventListener('click', () => setCardExpanded(card, !card.classList.contains('expanded')));
  }
}
