/**
 * 試験を開くリンク (#1603 / ADR-1603) の `#tcexam=…` を、アドレス欄から外して起動の後段へ渡す。
 *
 * 外すのは起動のいちばん初め (`entry.ts`)。数万字になるので残すとアドレス欄や履歴が読めず、配信のときに差し込まれる
 * 計測の script が URL ごと送りうる。利用規約の確認の間に読み込み直しても続けられるように、変数ではなく `history.state` に
 * 置く (同じ履歴の項目にだけ付き、サーバへは送られない)。
 *
 * not-found の初期ロードに乗るので、`main.ts` とその依存を import しない。
 */

import { isExamLinkHash } from '@typedcode/shared';

const STATE_KEY = 'typedcodeExamLink';

function currentState(): Record<string, unknown> {
  const state: unknown = window.history.state;
  return typeof state === 'object' && state !== null ? { ...state } : {};
}

/** リンクの中身を `history.state` へ移し、アドレス欄から消す。リンクでなければ何もしない */
export function stashExamLink(): void {
  const { hash, pathname, search } = window.location;
  if (!isExamLinkHash(hash)) return;
  window.history.replaceState({ ...currentState(), [STATE_KEY]: hash }, '', `${pathname}${search}`);
}

/** 移しておいた中身を取り出す (1 回だけ)。リンクで開いていなければ null */
export function takeExamLink(): string | null {
  const { [STATE_KEY]: hash, ...rest } = currentState();
  if (typeof hash !== 'string') return null;
  window.history.replaceState(rest, '');
  return hash;
}
