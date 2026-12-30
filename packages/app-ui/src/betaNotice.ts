/**
 * beta のビルドの画面に出す印 (#1103): 「BETA」・短い注意書き・安定版へのリンク。
 *
 * 3 つのアプリとも、タイトルバーのすぐ下の帯にする (#1636)。学生が beta のタブで課題を書いて提出する取り違えを防ぐので、いつも見えて
 * いて、閉じるボタンは持たない。beta のビルドかの判定 (shared の `isBetaVersion`) は呼び出し側が持ち、
 * beta でないビルドでは作らない (隠した要素も DOM に置かない)。見た目は `styles/components/_strip.css` と `_beta-notice.css`。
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

/** 印の帯を作り、`root` のタイトルバーのすぐ下に足して返す */
export function addBetaNotice(root: ParentNode, { badge, message, stableLink }: BetaNoticeContent): HTMLElement {
  // ページの上端のランドマーク (header) はタイトルバーが持つので、帯は名前の付いた section にする
  const notice = document.createElement('section');
  notice.className = 'strip beta-notice';
  notice.setAttribute('aria-label', badge);
  notice.dataset.releaseChannel = 'beta';

  const badgeEl = document.createElement('strong');
  badgeEl.className = 'beta-notice-badge';
  badgeEl.textContent = badge;
  const messageEl = document.createElement('span');
  messageEl.className = 'beta-notice-message';
  messageEl.textContent = message;
  notice.append(badgeEl, messageEl);

  if (stableLink) {
    // 新しいタブで開く: 記録中のエディタ・未保存の作問画面・検証結果のある画面から離れさせない
    const link = document.createElement('a');
    link.className = 'beta-notice-link';
    link.dataset.action = 'open-stable';
    link.href = stableLink.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = stableLink.label;
    notice.append(link);
  }
  root.querySelector('.titlebar')?.after(notice);
  return notice;
}
