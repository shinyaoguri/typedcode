/**
 * beta のビルドの画面に出す印 (#1103): 「BETA」・短い注意書き・安定版へのリンク。
 *
 * editor と `/author` が titlebar の中に置く。学生が beta のタブで課題を書いて提出する取り違えを防ぐので、いつも見えて
 * いて、閉じるボタンは持たない。beta のビルドかの判定 (shared の `isBetaVersion`) と置き場所は呼び出し側が持ち、
 * beta でないビルドでは作らない (隠した要素も DOM に置かない)。見た目は `styles/components/_beta-notice.css`。
 *
 * 検証 Web は app-ui に依存しないので、同じ形の帯を自分で持つ (`packages/verify/src/ui/BetaNotice.ts`)。
 *
 * 状態契約: 要素に `data-release-channel="beta"`、リンクに `data-action="open-stable"`。
 */

export interface BetaNoticeContent {
  /** 印の文字 (「BETA」) */
  badge: string;
  /** 注意書き */
  message: string;
  /** 同じアプリの安定版へのリンク。戻る手段の無い所 (Safe Exam Browser の中) では null にして出さない */
  stableLink: { href: string; label: string } | null;
}

/** 印の要素を作って返す (DOM には足さない)。 */
export function createBetaNotice({ badge, message, stableLink }: BetaNoticeContent): HTMLElement {
  const notice = document.createElement('div');
  notice.className = 'beta-notice';
  notice.dataset.releaseChannel = 'beta';

  const badgeEl = document.createElement('strong');
  badgeEl.className = 'beta-notice-badge';
  badgeEl.textContent = badge;
  const messageEl = document.createElement('span');
  messageEl.className = 'beta-notice-message';
  messageEl.textContent = message;
  notice.append(badgeEl, messageEl);

  if (stableLink) {
    // 新しいタブで開く: 記録中のエディタや未保存の作問画面から離れさせない
    const link = document.createElement('a');
    link.className = 'beta-notice-link';
    link.dataset.action = 'open-stable';
    link.href = stableLink.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = stableLink.label;
    notice.append(link);
  }
  return notice;
}
