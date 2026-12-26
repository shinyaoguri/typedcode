/**
 * ExamNotices - 試験中に、条件と合わない状態が続くときの帯 (#1326 / ADR-1027)。
 *
 * 帯 (`StandingNotice`) に、「もう一度確かめる」・「監督者に見せる内容」と、閉じられるものには「閉じる」を足す。保存の失敗は、
 * 条件の警告より上に出して救出を案内する。編集・実行・提出はふさがず、フォーカスも動かさない。
 *
 * 状態契約: `[data-banner]` の中の `[data-action]` = `recheck` / `details` / `dismiss` / `rescue`、開いた内容は
 * `[data-exam-notice-details]`。
 */

import { t } from '../../i18n/index.js';
import type { ExamDeviation, ExamDeviationReason } from '../../app/examDeviations.js';
import { hideStandingNotice, noticeText, showStandingNotice } from './StandingNotice.js';

export interface ExamNoticesOptions {
  /** 試験の名前 (examId)。受験者を分けうる variant は入れない。作業スペースの無い以前の試験では null */
  examName: string | null;
  /** 確かめ直す。まだ続いていれば true */
  onRecheck: (reason: ExamDeviationReason) => boolean;
  onDismiss: (reason: ExamDeviationReason) => void;
  onRescue: () => void;
  announce: (message: string) => void;
  now?: () => Date;
}

/** 受験者が閉じられる理由。SEB の外は、開き直せば直せるので閉じさせない */
const DISMISSIBLE: ReadonlySet<ExamDeviationReason> = new Set(['external-text-inserted', 'external-text-refused']);

export class ExamNotices {
  private deviations: readonly ExamDeviation[] = [];
  private saveFailed = false;
  private lastSavedAt: Date | null = null;
  /** 日本語入力の途中。確定するまで帯を足さない (帯が入ると、変換の候補の位置がずれる) */
  private composing = false;
  private readonly shown = new Set<ExamDeviationReason | 'save-failed'>();

  constructor(private readonly options: ExamNoticesOptions) {}

  setDeviations(deviations: readonly ExamDeviation[]): void {
    this.deviations = deviations;
    this.render();
  }

  setComposing(composing: boolean): void {
    this.composing = composing;
    this.render();
  }

  /** 保存の結果が変わった */
  setSaved(result: 'saved' | 'failed'): void {
    this.saveFailed = result === 'failed';
    if (result === 'saved') this.lastSavedAt = this.now();
    this.render();
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private render(): void {
    const wanted = new Set([
      ...(this.saveFailed ? (['save-failed'] as const) : []),
      ...this.deviations.map(({ reason }) => reason),
    ]);
    for (const name of this.shown) {
      if (wanted.has(name)) continue;
      hideStandingNotice(name);
      this.shown.delete(name);
    }
    if (this.composing) return;
    for (const name of wanted) {
      if (this.shown.has(name)) continue;
      this.shown.add(name);
      this.show(name);
    }
    // 保存できていない間は「この端末に保存されています」と言わない
    const saved = document.querySelector<HTMLElement>('[data-banner="seb-outside"] [data-saved-note]');
    if (saved) saved.hidden = this.saveFailed;
  }

  private show(name: ExamDeviationReason | 'save-failed'): void {
    const banner = showStandingNotice(name);
    const actions = document.createElement('span');
    actions.className = 'standing-notice-actions';
    if (name === 'save-failed') {
      actions.append(actionButton('rescue', 'exam.rescueButton', () => this.options.onRescue()));
      banner.append(actions);
    } else {
      this.addConsultation(banner, actions, name);
    }
    this.options.announce(noticeText(banner));
  }

  private addConsultation(banner: HTMLElement, actions: HTMLElement, reason: ExamDeviationReason): void {
    if (reason === 'seb-outside') {
      const note = document.createElement('span');
      note.dataset.savedNote = '';
      note.dataset.i18n = 'exam.consultation.savedHere';
      note.textContent = t('exam.consultation.savedHere');
      banner.append(note);
    }

    const result = document.createElement('span');
    result.className = 'standing-notice-result';
    result.setAttribute('role', 'status');

    const details = document.createElement('div');
    details.id = `${reason}-details`;
    details.className = 'standing-notice-details';
    details.dataset.examNoticeDetails = '';
    details.hidden = true;
    const detailsButton = actionButton('details', 'exam.consultation.details', () => {
      details.hidden = !details.hidden;
      detailsButton.setAttribute('aria-expanded', String(!details.hidden));
      if (!details.hidden) this.fillDetails(details, reason);
    });
    detailsButton.setAttribute('aria-expanded', 'false');
    detailsButton.setAttribute('aria-controls', details.id);

    actions.append(
      actionButton('recheck', 'exam.consultation.recheck', () => {
        const continues = this.options.onRecheck(reason);
        if (continues) result.textContent = t('exam.consultation.unchanged', { time: this.now().toLocaleTimeString() });
      }),
      detailsButton
    );
    if (DISMISSIBLE.has(reason)) {
      actions.append(actionButton('dismiss', 'exam.consultation.dismiss', () => this.options.onDismiss(reason)));
    }
    banner.append(result, actions, details);
  }

  /** 開いた時点の内容。答案の中身・拒んだ文字列・受験者を示す情報は入れない (ADR-1027 決定 2) */
  private fillDetails(details: HTMLElement, reason: ExamDeviationReason): void {
    const since = this.deviations.find((deviation) => deviation.reason === reason)?.since;
    const time = (at: Date | null): string => at?.toLocaleString() ?? t('exam.consultation.notSavedYet');
    const text = [
      [t('exam.consultation.whatHappened'), t(`exam.consultation.reasons.${reason}`)],
      [t('exam.consultation.when'), time(since === undefined ? null : new Date(since))],
      [t('exam.consultation.lastSaved'), time(this.lastSavedAt)],
      ...(this.options.examName === null ? [] : [[t('exam.consultation.examName'), this.options.examName]]),
    ]
      .map(([label, value]) => `${label}: ${value}`)
      .join('\n');

    const content = document.createElement('pre');
    content.textContent = text;
    const copied = document.createElement('span');
    copied.setAttribute('role', 'status');
    const copy = actionButton('copy', 'exam.consultation.copy', () => {
      navigator.clipboard.writeText(text).then(
        () => (copied.textContent = t('exam.consultation.copied')),
        (error: unknown) => {
          console.warn('[ExamNotices] Could not copy the details:', error);
          copied.textContent = t('exam.consultation.copyFailed');
        }
      );
    });
    details.replaceChildren(content, copy, copied);
  }
}

function actionButton(action: string, labelKey: Parameters<typeof t>[0], onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'standing-notice-btn';
  button.dataset.action = action;
  // 言語を切り替えたら data-i18n で訳し直される
  button.dataset.i18n = labelKey;
  button.textContent = t(labelKey);
  button.addEventListener('click', onClick);
  return button;
}
