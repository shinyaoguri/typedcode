/**
 * SEB の記録のための nonce を、ページの URL のクエリに出し入れする (#1052)。
 *
 * SEB は URL の文字列そのものからハッシュを計算し、採点側も記録の中の文字列で同じ計算をする。`URLSearchParams` で
 * 書き直すと、ほかのクエリの書き方 (`%20` と `+` など) が変わるので、文字列のまま足し引きして、ほかの部分を 1 文字も
 * 変えない。
 */

import { typingProofV2 } from '@typedcode/shared';

const { SEB_NONCE_QUERY } = typingProofV2;

function splitFragment(url: string): [base: string, fragment: string] {
  const i = url.indexOf('#');
  return i === -1 ? [url, ''] : [url.slice(0, i), url.slice(i)];
}

/** クエリに nonce を足した URL。nonce は URL で書き換わらない文字だけなので、そのまま入れる */
export function withSebNonce(url: string, nonce: string): string {
  const [base, fragment] = splitFragment(withoutSebNonce(url));
  return `${base}${base.includes('?') ? '&' : '?'}${SEB_NONCE_QUERY}=${nonce}${fragment}`;
}

/** クエリから nonce を外した URL。無ければ同じ文字列を返す */
export function withoutSebNonce(url: string): string {
  const [base, fragment] = splitFragment(url);
  const i = base.indexOf('?');
  if (i === -1) return url;
  const pairs = base.slice(i + 1).split('&');
  // 名前は、サーバと同じ読み方 (percent-encoding を解く) で比べる
  const kept = pairs.filter((pair) => !new URLSearchParams(pair).has(SEB_NONCE_QUERY));
  if (kept.length === pairs.length) return url;
  return `${base.slice(0, i)}${kept.length > 0 ? `?${kept.join('&')}` : ''}${fragment}`;
}
