/**
 * 作問画面の下のパネルの「指摘」(#1444)。教材に足りないもの・読めないもの・配布できない理由の一覧で、選ぶとそのファイルを開く。
 * VS Code の「問題」パネルに当たるが、作問画面で「問題」は試験の問題を指すので「指摘」と呼ぶ。
 *
 * 状態契約: `#author-issues-panel` に `data-finding-count`。項目は `button[data-finding]` (値は理由の種類) に
 * `data-severity` (`error` / `warning`)・属する問題定義の `data-problem` (あれば)・開くファイルの `data-open-path`。
 * 文言は `checkLabels.ts` の `findingText` (textContent で入れる)
 */

import { t } from '../i18n/index.js';
import { type Finding, findingFile, findingSeverity } from '../verification/problemFindings.js';
import { findingText } from './checkLabels.js';
import { el } from './dom.js';

export class IssuesPanel {
  readonly element: HTMLElement;
  /** 今出している一覧の中身。同じなら作り直さない (打鍵のたびに、選んでいる項目のフォーカスを失わないため) */
  private shown: string | null = null;

  constructor(private readonly onOpen: (path: string) => void) {
    const root = el('section', 'author-issues-panel');
    root.id = 'author-issues-panel';
    this.element = root;
    this.render([], () => false);
  }

  render(findings: readonly Finding[], exists: (path: string) => boolean): void {
    const next = JSON.stringify(findings.map((finding) => [finding, findingFile(finding, exists)]));
    if (next === this.shown) return;
    this.shown = next;
    this.element.dataset.findingCount = String(findings.length);
    if (findings.length === 0) {
      this.element.replaceChildren(el('p', 'author-issues-empty', t('author.findings.empty')));
      return;
    }
    const list = el('ul', 'author-findings');
    list.append(
      ...findings.map((finding) => {
        const item = el('li');
        item.append(this.button(finding, findingFile(finding, exists)));
        return item;
      })
    );
    this.element.replaceChildren(list);
  }

  private button(finding: Finding, openPath: string): HTMLButtonElement {
    const severity = findingSeverity(finding);
    const button = el('button', 'author-finding');
    button.type = 'button';
    button.dataset.finding = finding.issue.kind;
    button.dataset.severity = severity;
    if (finding.problem !== null) button.dataset.problem = finding.problem;
    button.dataset.openPath = openPath;
    button.title = t('author.findings.open', { path: openPath });
    const icon = el('i', severity === 'error' ? 'fas fa-circle-xmark' : 'fas fa-triangle-exclamation');
    icon.setAttribute('aria-hidden', 'true');
    button.append(
      icon,
      el('span', 'visually-hidden', `${t(`author.findings.${severity}`)}: `),
      el('span', 'author-finding-text', findingText(finding))
    );
    button.addEventListener('click', () => this.onOpen(openPath));
    return button;
  }
}
