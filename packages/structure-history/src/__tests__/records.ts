/**
 * 合成した記録 (#1022)。人の打ち方をまねたものではなく、分析が取り出すべき変化が分かっている列。
 *
 * エディタと同じ書き手 (`TypingProof` の typing-proof@2) で記録し、JSON を通し、検証してから再生を開く。
 * ハッシュの合わないイベントを直接組んだ列を使うと、「検証済みの記録から取り出せる」ことを確かめられないため。
 */

import {
  TypingProof,
  type CodeExecutionOutcome,
  type FingerprintComponents,
  type InputType,
  type RecordEventInput,
} from '@typedcode/shared';
import { officialTrustSnapshot, type VerifyOptions } from '@typedcode/verifier';
import { openReplay, verifyAndOpenReplay, type ProofReplay } from '@typedcode/verifier/replay';

const COMPONENTS = { lang: 'ja-JP' } as unknown as FingerprintComponents;

export const VERIFY_OPTIONS: VerifyOptions = {
  trust: officialTrustSnapshot(),
  evaluationTime: '2026-12-31T00:00:00.000Z',
};

/** 本文を文字列で指しながら記録する */
export class Recorder {
  content = '';
  /** 次に記録するイベントの番号 */
  count = 0;
  #proof = new TypingProof();
  #group = 0;

  static async start(language: string | null = 'c'): Promise<Recorder> {
    const recorder = new Recorder();
    await recorder.#proof.initializeV2({
      mode: 'casual',
      fingerprintComponents: COMPONENTS,
      anchor: { type: 'none' },
    });
    if (language !== null) await recorder.language(language);
    return recorder;
  }

  async #record(event: RecordEventInput): Promise<number> {
    await this.#proof.recordEvent(event);
    return this.count++;
  }

  async language(language: string): Promise<void> {
    await this.#proof.recordLanguageSet(language);
    this.count++;
  }

  /** `offset` から `deleted` 文字を `text` に置き換える編集 1 件 */
  async edit(
    offset: number,
    deleted: number,
    text: string,
    inputType: InputType = 'insertText',
    group = this.#group++
  ): Promise<number> {
    const position = (at: number) => {
      const lines = this.content.slice(0, at).split('\n');
      return { line: lines.length, column: lines.at(-1)!.length + 1 };
    };
    const start = position(offset);
    const end = position(offset + deleted);
    const index = await this.#record({
      type: 'contentChange',
      inputType,
      data: text,
      rangeOffset: offset,
      rangeLength: deleted,
      range: {
        startLineNumber: start.line,
        startColumn: start.column,
        endLineNumber: end.line,
        endColumn: end.column,
      },
      edit: { kind: 'type', group, replacementSource: null },
    });
    this.content = this.content.slice(0, offset) + text + this.content.slice(offset + deleted);
    return index;
  }

  /** 同じ編集の番号を分け合う編集に使う番号 (複数カーソル・すべて置換) */
  group(): number {
    return this.#group++;
  }

  /** `needle` の (最初に現れる) 位置。`needle` の中の `|` が位置を指し、無ければ先頭 */
  at(needle: string): number {
    const mark = needle.indexOf('|');
    const text = needle.replace('|', '');
    const found = this.content.indexOf(text);
    if (found === -1) throw new Error(`not in the document: ${text}`);
    return found + Math.max(mark, 0);
  }

  /** 1 文字ずつ打つ (`where` の省略は末尾) */
  async type(text: string, where: number | string = this.content.length): Promise<this> {
    let offset = typeof where === 'string' ? this.at(where) : where;
    for (const char of text) await this.edit(offset++, 0, char, char === '\n' ? 'insertLineBreak' : 'insertText');
    return this;
  }

  /** `where` の直前の `count` 文字を、1 文字ずつ消す */
  async backspace(where: string, count: number): Promise<this> {
    let offset = this.at(where);
    for (let i = 0; i < count; i++) await this.edit(--offset, 1, '', 'deleteContentBackward');
    return this;
  }

  /** `text` を 1 回の編集で消す */
  async cut(text: string): Promise<number> {
    return this.edit(this.at(text), text.length, '', 'deleteByCut');
  }

  /** 本文に作用しないイベント 1 件 */
  async other(): Promise<number> {
    return this.#record({ type: 'cursorPositionChange', data: { lineNumber: 1, column: 1 } });
  }

  async template(content: string): Promise<number> {
    this.content = content;
    return this.#record({ type: 'templateInjection', data: { content } as never });
  }

  async snapshot(): Promise<number> {
    return this.#record({ type: 'contentSnapshot', data: this.content });
  }

  /** 実行の開始と結果。開始のイベントの番号を返す */
  async run(outcome: CodeExecutionOutcome | null, exitCode: number | null = null): Promise<number> {
    const base = { filename: 'main.c', language: 'c' };
    const start = await this.#record({ type: 'codeExecution', data: { phase: 'start', ...base } });
    if (outcome) {
      await this.#record({
        type: 'codeExecution',
        data: { phase: 'result', ...base, outcome, exitCode, elapsedMs: 10 },
      });
    }
    return start;
  }

  /** 書き出してファイルから読み直した proof */
  async exported(): Promise<unknown> {
    return JSON.parse(JSON.stringify(await this.#proof.exportProofV2(this.content)));
  }

  /** 書き出し、検証し、検証したのと同じ複製を再生として開く */
  async replay(): Promise<ProofReplay> {
    return openVerified(await this.exported());
  }

  /** 検証を省いて開く (件数の多いテスト用) */
  async unverifiedReplay(): Promise<ProofReplay> {
    const opened = openReplay(await this.exported());
    if (opened.status !== 'opened') throw new Error(`unexpected ${opened.status}: ${opened.code}`);
    return opened.replay;
  }
}

export async function openVerified(proof: unknown): Promise<ProofReplay> {
  const opened = await verifyAndOpenReplay(proof, VERIFY_OPTIONS);
  if (opened.status !== 'opened') throw new Error(`unexpected ${opened.status}: ${opened.code}`);
  return opened.replay;
}
