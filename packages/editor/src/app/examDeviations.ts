/**
 * 試験中に、条件と合わない状態が続いているか (#1326 / ADR-1027 の「相談」の段階)。
 *
 * ここで持つのは状態だけで、画面は `ui/components/ExamNotices.ts`。端末の中だけで数え、記録も送信もしない。再読み込みで 0 に戻る。
 */

export type ExamDeviationReason =
  /** SEB の指定がある試験を、SEB の外で受けている。開き直すまで直らず、閉じられない */
  | 'seb-outside'
  /** 禁止なのに、外からの文字列が答案に入った。答案から消えると直る */
  | 'external-text-inserted'
  /** 外からの貼り付けとドロップが、`REFUSAL_WINDOW_MS` に `REFUSALS_TO_CONSULT` 回以上拒まれた */
  | 'external-text-refused';

export interface ExamDeviation {
  reason: ExamDeviationReason;
  /** その状態になった時刻 (Unix ms) */
  since: number;
}

/** うっかりの繰り返しと、使えないと気付いていない状態を分ける目安。不正の基準ではない (ADR-1027 決定 1) */
export const REFUSALS_TO_CONSULT = 3;
export const REFUSAL_WINDOW_MS = 60_000;

export interface ExamDeviationsOptions {
  now: () => number;
  /** `ms` 後に呼ぶ。返り値で取り消す */
  schedule: (task: () => void, ms: number) => () => void;
  onChange: (deviations: readonly ExamDeviation[]) => void;
}

export class ExamDeviations {
  private readonly active = new Map<ExamDeviationReason, number>();
  /** 受験者が閉じた理由。同じ理由では出し直さない */
  private readonly dismissed = new Set<ExamDeviationReason>();
  private refusals: number[] = [];
  private cancelSettle: (() => void) | null = null;
  /** 入った外からの文字列が、まだ答案にあるか */
  private inserted: (() => boolean)[] = [];

  constructor(private readonly options: ExamDeviationsOptions) {}

  sebOutside(): void {
    this.start('seb-outside');
  }

  /** 外からの貼り付けかドロップを拒んだ */
  refused(): void {
    this.refusals = [...this.recentRefusals(), this.options.now()];
    this.cancelSettle?.();
    // 最後に拒んでから `REFUSAL_WINDOW_MS` の間に拒まれなければ、直ったとみなす
    this.cancelSettle = this.options.schedule(() => this.end('external-text-refused'), REFUSAL_WINDOW_MS);
    if (this.refusals.length >= REFUSALS_TO_CONSULT) this.start('external-text-refused');
  }

  /** 禁止なのに外からの文字列が答案に入った。`remains` は、それがまだ答案にあるか */
  insertedExternalText(remains: () => boolean): void {
    this.inserted.push(remains);
    this.start('external-text-inserted');
  }

  /** 答案が変わった。取り消しで外からの文字列が消えたかを見る */
  answerChanged(): void {
    if (this.active.has('external-text-inserted')) this.recheck('external-text-inserted');
  }

  /** 確かめ直す。まだ続いていれば true */
  recheck(reason: ExamDeviationReason): boolean {
    if (!this.active.has(reason)) return false;
    if (this.continues(reason)) return true;
    this.end(reason);
    return false;
  }

  dismiss(reason: ExamDeviationReason): void {
    this.dismissed.add(reason);
    this.end(reason);
  }

  private continues(reason: ExamDeviationReason): boolean {
    switch (reason) {
      case 'seb-outside':
        return true;
      case 'external-text-refused':
        return this.recentRefusals().length >= REFUSALS_TO_CONSULT;
      case 'external-text-inserted':
        this.inserted = this.inserted.filter((remains) => remains());
        return this.inserted.length > 0;
    }
  }

  private recentRefusals(): number[] {
    const from = this.options.now() - REFUSAL_WINDOW_MS;
    return this.refusals.filter((at) => at > from);
  }

  private start(reason: ExamDeviationReason): void {
    if (this.active.has(reason) || this.dismissed.has(reason)) return;
    this.active.set(reason, this.options.now());
    this.changed();
  }

  private end(reason: ExamDeviationReason): void {
    if (this.active.delete(reason)) this.changed();
  }

  private changed(): void {
    this.options.onChange([...this.active].map(([reason, since]) => ({ reason, since })));
  }
}
