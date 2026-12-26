/**
 * トップレベルで別のページへ移る導線を出さない (#1054 / ADR-0064 の Decision 4)。
 *
 * SEB には戻るボタンが無く、別のページへ移ると受験に戻れない。出すかどうかは `core/mode.ts` の `allowsPageExits` が決め
 * (SEB 用の入口 `/seb/…` と SEB モード)、`html[data-page-exits="hidden"]` に出す (`core/stateContract.ts`)。
 *
 * - 移るためだけの項目 (設定メニューの検証アプリ・GitHub、About の作者・GitHub・ライセンスの一覧) には `data-page-exit` を付けてあり、
 *   その属性の CSS (`styles/components/_seb.css`) が隠す。後から描くダイアログにも効くので、描く側は属性を付けるだけでよい
 * - 文の中のリンク (利用規約の Turnstile の説明、About のコミット、問題文の Markdown のリンク) は、同じ CSS で文字の見た目にし、
 *   押しても移らないようにする。キーボードで押したとき (Enter は click になる) と中ボタンで押したときは、ここで止める
 * - 保存のための `a[download]` (証明・救出の ZIP) は止めない
 *
 * 押せないリンクの中身 (Turnstile の iframe の中) には届かない。
 */

/** 文書のどこかで、移る導線 (`a[href]`。保存の `a[download]` を除く) が押されたら、移らないように止める */
export function blockPageExits(doc: Document = document): void {
  const stop = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest('a[href]');
    if (anchor && !anchor.hasAttribute('download')) event.preventDefault();
  };
  // capture で受ける (ほかのリスナーが stopPropagation しても止められるように)
  doc.addEventListener('click', stop, true);
  doc.addEventListener('auxclick', stop, true);
}
