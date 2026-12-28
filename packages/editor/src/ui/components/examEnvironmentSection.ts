import { escapeHtml } from '@typedcode/shared';
import type { ExamEnvironmentFinding } from '../../app/examEnvironment.js';
import { t } from '../../i18n/index.js';

/**
 * 試験の開始画面の、入力環境を確かめた結果の欄 (#1325 / ADR-1024)。伝えることがあるときだけ、直し方と「もう一度確かめる」を出す。
 * 「開始」の可否には関わらず、フォーカスも監督コードの入力も動かさない。
 *
 * 状態契約: `#exam-gate-environment[data-state]` (`ExamEnvironmentState`) と、その中の `[data-finding]`
 * (`ExamEnvironmentFinding`)。
 */

/** `none` は最初の確認で伝えることが無かった (何も見せない)、`cleared` は確かめ直したら無くなった (無くなったことを見せる) */
type ExamEnvironmentState = 'idle' | 'checking' | 'none' | 'found' | 'cleared';

/** 押したことが分かるように、「確かめています」を見せる最短の時間 */
const MIN_CHECKING_MS = 300;

const ICONS: Record<ExamEnvironmentFinding, string> = {
  'seb-outside': 'codicon codicon-warning',
  'not-checked': 'codicon codicon-question',
  'automation-signs': 'codicon codicon-info',
};

/** 読み上げの領域は、中身を入れる前から DOM に置いておく (後から足すと読み上げられない) */
export const EXAM_ENVIRONMENT_SECTION_HTML = `
  <div class="exam-gate-environment" id="exam-gate-environment" data-state="idle">
    <div class="exam-gate-environment-result" id="exam-gate-environment-result" role="status"></div>
    <button type="button" class="btn btn-secondary exam-gate-recheck" id="exam-gate-recheck" hidden></button>
  </div>`;

export class ExamEnvironmentSection {
  private readonly root: HTMLElement;
  private readonly result: HTMLElement;
  private readonly recheckButton: HTMLButtonElement;
  /** 確認の通し番号。後から始めた確認があれば、前の確認の結果は捨てる */
  private latest = 0;
  private notCheckedInRow = 0;

  constructor(
    overlay: HTMLElement,
    private readonly check: () => Promise<readonly ExamEnvironmentFinding[]>
  ) {
    this.root = overlay.querySelector<HTMLElement>('#exam-gate-environment')!;
    this.result = overlay.querySelector<HTMLElement>('#exam-gate-environment-result')!;
    this.recheckButton = overlay.querySelector<HTMLButtonElement>('#exam-gate-recheck')!;
    this.recheckButton.textContent = t('exam.gate.environment.recheck');
    // 確かめている間も disabled にしない (押したボタンからフォーカスが外れる)
    this.recheckButton.addEventListener('click', () => {
      if (this.root.dataset.state !== 'checking') this.run(true);
    });
  }

  /** 問題パッケージを読み込んだ: 裏で確かめる */
  start(): void {
    this.notCheckedInRow = 0;
    this.recheckButton.hidden = true;
    this.result.replaceChildren();
    this.run(false);
  }

  /** 読み込んだ問題パッケージが無くなった */
  clear(): void {
    this.latest += 1;
    this.recheckButton.hidden = true;
    this.result.replaceChildren();
    this.root.dataset.state = 'idle' satisfies ExamEnvironmentState;
  }

  private run(again: boolean): void {
    this.latest += 1;
    const id = this.latest;
    this.root.dataset.state = 'checking' satisfies ExamEnvironmentState;
    if (again) this.result.innerHTML = line(t('exam.gate.environment.checking'));
    void Promise.all([Promise.resolve().then(() => this.check()), again ? delay(MIN_CHECKING_MS) : undefined])
      .then(([findings]) => findings)
      .catch((error: unknown): ExamEnvironmentFinding[] => {
        console.error('[ExamEnvironmentSection] Check failed:', error);
        return ['not-checked'];
      })
      .then((findings) => {
        if (id === this.latest) this.show(findings, again);
      });
  }

  private show(findings: readonly ExamEnvironmentFinding[], again: boolean): void {
    this.notCheckedInRow = findings.includes('not-checked') ? this.notCheckedInRow + 1 : 0;
    if (findings.length === 0) {
      // 確かめ直したときは、ボタンも残す (押したボタンが消えると、フォーカスの行き先が無くなる)
      this.root.dataset.state = (again ? 'cleared' : 'none') satisfies ExamEnvironmentState;
      this.recheckButton.hidden = !again;
      this.result.innerHTML = again ? line(t('exam.gate.environment.cleared')) : '';
      return;
    }
    this.root.dataset.state = 'found' satisfies ExamEnvironmentState;
    this.recheckButton.hidden = false;
    this.result.innerHTML = [
      ...findings.map((finding) => findingLine(finding, this.message(finding))),
      line(t('exam.gate.environment.canStart')),
    ].join('');
  }

  private message(finding: ExamEnvironmentFinding): string {
    switch (finding) {
      case 'seb-outside':
        return t('exam.gate.environment.sebOutside');
      case 'automation-signs':
        return t('exam.gate.environment.automationSigns');
      case 'not-checked':
        return t(`exam.gate.environment.${this.notCheckedInRow > 1 ? 'notCheckedAgain' : 'notChecked'}`);
    }
  }
}

const line = (text: string): string => `<p>${escapeHtml(text)}</p>`;

const findingLine = (finding: ExamEnvironmentFinding, text: string): string => `
  <p class="exam-gate-finding" data-finding="${finding}">
    <i class="${ICONS[finding]}" aria-hidden="true"></i><span>${escapeHtml(text)}</span>
  </p>`;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
