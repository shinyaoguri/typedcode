/**
 * 試験中の「相談」の配線 (#1326 / ADR-1027): 起きたことを状態 (`examDeviations.ts`) と帯 (`ui/components/ExamNotices.ts`) に
 * つなぐ。どこからも編集を止めず、チェーンにも書かない。
 */

import type { editor } from 'monaco-editor';
import { ExamNotices } from '../ui/components/ExamNotices.js';
import { isPersistFailure, type SyncStatus } from '../ui/tabs/syncStatus.js';
import { announceNotification } from './AppHelpers.js';
import { ExamDeviations } from './examDeviations.js';

export interface ExamConsultationOptions {
  examName: string | null;
  editor: Pick<editor.ICodeEditor, 'onDidCompositionStart' | 'onDidCompositionEnd' | 'onDidChangeModelContent'>;
  /** 全タブのいまの本文 */
  answers: () => readonly string[];
  /** SEB の指定がある試験を、SEB の外で開いているか */
  sebOutside: boolean;
  onRescue: () => void;
}

export class ExamConsultation {
  private readonly deviations: ExamDeviations;
  private readonly notices: ExamNotices;

  constructor(private readonly options: ExamConsultationOptions) {
    const { examName, editor, sebOutside, onRescue } = options;
    this.notices = new ExamNotices({
      examName,
      onRecheck: (reason) => this.deviations.recheck(reason),
      onDismiss: (reason) => this.deviations.dismiss(reason),
      onRescue,
      announce: announceNotification,
    });
    this.deviations = new ExamDeviations({
      now: Date.now,
      schedule: (task, ms) => {
        const timer = setTimeout(task, ms);
        return () => clearTimeout(timer);
      },
      onChange: (deviations) => this.notices.setDeviations(deviations),
    });

    editor.onDidCompositionStart(() => this.notices.setComposing(true));
    editor.onDidCompositionEnd(() => this.notices.setComposing(false));
    editor.onDidChangeModelContent(() => this.deviations.answerChanged());
    if (sebOutside) this.deviations.sebOutside();
  }

  externalTextRefused(): void {
    this.deviations.refused();
  }

  /** 文字列は、答案から消えたかを見るためだけに持つ */
  externalTextInserted(text: string): void {
    if (text === '') return;
    const inserted = lf(text);
    this.deviations.insertedExternalText(() => this.options.answers().some((answer) => lf(answer).includes(inserted)));
  }

  syncStatusChanged(status: SyncStatus): void {
    if (isPersistFailure(status)) this.notices.setSaved('failed');
    else if (status === 'synced') this.notices.setSaved('saved');
  }
}

/** クリップボードと本文で改行が違うことがある */
const lf = (text: string): string => text.replace(/\r\n?/g, '\n');
