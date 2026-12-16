/**
 * 入口の接頭辞 (ADR-0064 の Decision 6 / #1049)。
 *
 * Safe Exam Browser (SEB) の中では、既存の入口と作業スペースの URL の前に `/seb` を付けて開く (`/seb/casual`・
 * `/seb/w/exam/…`)。違うのは文書の COEP だけ (`config/deliveryHeaders.ts`。WebKit は `credentialless` を実装していないので
 * `require-corp` にする) で、開くモードも保存領域の名前空間も、接頭辞の無い URL と同じ。
 *
 * **エディタの中で別の場所へ移る URL は、この接頭辞を引き継いで組み立てる**。落とすと、移った先の文書が
 * cross-origin isolated でなくなり、SEB の中で C / C++ が動かなくなる。
 *
 * `vite.config.ts` と `entry.ts` の初期ロードの両方が読むので、ここから何も import しない。
 */

/** SEB 用の入口の接頭辞 */
export const SEB_ENTRY_PREFIX = '/seb';

/** URL の先頭に付く接頭辞。`''` は通常の入口 */
export type EntryPrefix = '' | typeof SEB_ENTRY_PREFIX;

/**
 * URL パスを接頭辞と、残りの (接頭辞の無い入口としての) パスに分ける。`/seb` と `/seb/` の残りは `/`。
 *
 * 接頭辞は小文字の `/seb` だけを、先頭で 1 回だけ認める。配信の規則 (`_headers`) は大文字小文字を区別するので、
 * `/SEB/casual` を受けると、`require-corp` の付かない文書でエディタが開き、実行だけが動かない。受けなければ
 * 「このページはありません」の画面になり、URL の誤りに気付ける。
 */
export function splitEntryPrefix(pathname: string): { entryPrefix: EntryPrefix; rest: string } {
  if (pathname === SEB_ENTRY_PREFIX) return { entryPrefix: SEB_ENTRY_PREFIX, rest: '/' };
  if (!pathname.startsWith(`${SEB_ENTRY_PREFIX}/`)) return { entryPrefix: '', rest: pathname };
  return { entryPrefix: SEB_ENTRY_PREFIX, rest: pathname.slice(SEB_ENTRY_PREFIX.length) };
}
