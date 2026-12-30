/**
 * 1 回の run の記録 (ADR-0021)。start と result の 2 イベントを作り、result は終わり方が重なっても 1 回だけ出す (#1349)。
 */

import type { CodeExecutionEventData, CodeExecutionOutcome, CodeExecutionSource, EventType } from '@typedcode/shared';

/** 記録するイベント */
export interface RunRecordEvent {
  type: EventType;
  data?: CodeExecutionEventData;
  description: string;
}

export interface RunRecordHooks {
  /** イベントを記録する */
  record: (event: RunRecordEvent) => void;
  /** result を記録する直前に 1 回呼ぶ */
  onFinish: (outcome: CodeExecutionOutcome) => void;
}

export class RunRecord {
  private startedAt = 0;
  private finished = false;
  /** 失敗するまで出さずに持っている start */
  private heldStart: RunRecordEvent | null = null;

  /**
   * @param keepSuccess false なら、成功した run は何も記録しない (ターミナルの `gcc`。#1619)。成功以外で終わったら、
   *   start と result を続けて記録する。コンパイルが通っただけで「成功した実行」に数えられないようにする
   */
  constructor(
    private readonly target: { readonly filename: string; readonly language: string },
    private readonly hooks: RunRecordHooks,
    private readonly keepSuccess = true
  ) {}

  /** `sources` は複数のソースの run (#713) だけが持つ、置いたファイルの名前とチェーンの根。result には載せない */
  start(description: string, sources: CodeExecutionSource[] | undefined): void {
    this.startedAt = performance.now();
    const { filename, language } = this.target;
    const start: RunRecordEvent = {
      type: 'codeExecution',
      data: { phase: 'start', filename, language, ...(sources ? { sources } : {}) },
      description,
    };
    if (this.keepSuccess) this.hooks.record(start);
    else this.heldStart = start;
  }

  /** 結果を記録する。失敗・停止を含む全終端経路から呼んでよく、記録するのは最初の 1 回だけ */
  finish(outcome: CodeExecutionOutcome, exitCode: number | null): void {
    if (this.finished) return;
    this.finished = true;
    this.hooks.onFinish(outcome);
    if (this.heldStart) {
      if (outcome === 'success') return;
      this.hooks.record(this.heldStart);
    }
    const { filename, language } = this.target;
    this.hooks.record({
      type: 'codeExecution',
      data: {
        phase: 'result',
        filename,
        language,
        outcome,
        exitCode,
        elapsedMs: Math.round(performance.now() - this.startedAt),
      },
      description: `${filename}: ${outcome}${exitCode !== null ? ` (exit ${exitCode})` : ''}`,
    });
  }
}
