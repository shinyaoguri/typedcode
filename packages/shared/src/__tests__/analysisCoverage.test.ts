/**
 * 分析の材料の要約 `AnalysisReport.coverage` (#721) の契約テスト。
 *
 * - 打鍵の試料: 0 / 29 / 30 件を「評価していない・試料不足・足りている」に分ける
 * - 編集の根拠: 行と改行を別々の編集で流し込むと「対応が取れない」量に出て、手入力・正規の補完・括弧の補助・
 *   IME・貼り付けでは出ない
 * - 所見でも判定でもない: signal・analyzerStatus・reviewPriority・Pure Typing は変わらない
 *
 * イベントの並び (keyDown → contentChange → カーソルの移動 → keyUp、貼り付けは監査イベント → 実際の挿入) は、
 * 実ブラウザで記録した proof に合わせてある。
 */

import { describe, expect, it } from 'vitest';
import { summarizeAnalysisCoverage } from '../analysis/coverage.js';
import { runAnalysis } from '../analysis/orchestrator.js';
import { toAggregateBundle } from '../analysis/aggregateBundle.js';
import { buildAnalysisBundle } from '../analysis/bundle.js';
import type { AnalysisInput, AnalysisReport } from '../analysis/types.js';
import { summarizeProcess } from '../processSummary.js';
import type { StoredEvent } from '../types/index.js';
import { evaluatePureTyping } from '../typingProof/structuralEdit.js';

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };

/** 実ブラウザの記録と同じ並びでイベントを積む。時計は呼ぶたびに自分で進む (注入した時刻だけを使う)。 */
class Recording {
  readonly events: StoredEvent[] = [];
  private now = 0;
  private offset = 0;

  wait(ms: number): this {
    this.now += ms;
    return this;
  }

  push(partial: Record<string, unknown>): this {
    this.events.push({
      sequence: this.events.length,
      timestamp: this.now,
      inputType: null,
      data: null,
      rangeOffset: null,
      rangeLength: null,
      range: null,
      ...partial,
    } as unknown as StoredEvent);
    return this;
  }

  keyDown(key: string, extra: Record<string, unknown> = {}): this {
    return this.push({ type: 'keyDown', data: { key, code: `code:${key}`, modifiers: NO_MODIFIERS, ...extra } });
  }

  /** `dwellTime` を渡さなければ、測れなかった打鍵 (試料に数えない) になる。 */
  keyUp(key: string, dwellTime?: number): this {
    const data = {
      key,
      code: `code:${key}`,
      modifiers: NO_MODIFIERS,
      ...(dwellTime === undefined ? {} : { dwellTime }),
    };
    return this.push({ type: 'keyUp', data });
  }

  /** 1 回の編集: contentChange とカーソルの移動。`replaced` は挿入位置の手前で置き換えた文字数。 */
  insert(data: string, inputType: string, replaced = 0): this {
    this.change(data, inputType, replaced);
    return this.cursorMove();
  }

  /** カーソルの移動を伴わない contentChange (1 回の編集が複数の変更に分かれるときの 1 件)。 */
  change(data: string, inputType: string, replaced = 0): this {
    const rangeOffset = this.offset - replaced;
    this.offset = rangeOffset + data.length;
    return this.push({ type: 'contentChange', inputType, data, rangeOffset, rangeLength: replaced });
  }

  cursorMove(): this {
    return this.push({ type: 'cursorPositionChange', data: { lineNumber: 1, column: 1 } });
  }

  /** 打鍵 1 回。`output` は編集に残る文字列 (既定はキーの文字。Enter は改行)。 */
  press(key: string, output: string = key === 'Enter' ? '\n' : key, inputType = 'insertText', replaced = 0): this {
    this.keyDown(key);
    this.wait(1).insert(output, inputType, replaced);
    return this.wait(60).keyUp(key, 60).wait(40);
  }

  type(text: string): this {
    for (const ch of text) {
      if (ch === '\n') this.press('Enter', '\n', 'insertLineBreak');
      else this.press(ch);
    }
    return this;
  }

  evidence() {
    return summarizeAnalysisCoverage(this.events).editEvidence;
  }

  input(): AnalysisInput {
    return {
      proof: { proof: { events: this.events } } as unknown as AnalysisInput['proof'],
      verification: {
        valid: true,
        metadataValid: true,
        chainValid: true,
        isPureTyping: evaluatePureTyping(this.events).isPureTyping,
      } as AnalysisInput['verification'],
    };
  }
}

const PROGRAM_LINES = ['int compute(int a, int b) {', '  int r = a * b;', '  return r;', '}'];
const PROGRAM = `${PROGRAM_LINES.join('\n')}\n`;

/** #721 の再現: 各行 (120 文字以下) と改行を別々の編集で流し込む。打鍵のイベントは無い。 */
function splitInjection(recording = new Recording(), gapMs = 30): Recording {
  for (const line of PROGRAM_LINES) {
    recording.wait(gapMs).insert(line, 'insertReplacementText');
    recording.wait(gapMs).insert('\n', 'insertLineBreak');
  }
  return recording;
}

/** dwell を測れた打鍵を n 回。イベントの総数は計算の下限 (100) を超えるようにカーソルの移動で埋める。 */
function dwellSamples(n: number): Recording {
  const recording = new Recording();
  for (let i = 0; i < n; i++) recording.press('a');
  while (recording.events.length < 100) recording.cursorMove();
  return recording;
}

/** 押下時間と間隔がキーごとに揺れ、ときどき打ち直す入力 (打鍵動態の分析器が所見を出さない)。乱数は使わない。 */
function naturalTyping(n: number): Recording {
  const recording = new Recording();
  for (let i = 0; i < n; i++) {
    const key = i % 12 === 11 ? 'Backspace' : 'abcdefgh'.charAt(i % 8);
    const dwell = 70 + ((i * 37) % 60);
    const flight = 90 + ((i * 53) % 110) + (i % 9 === 8 ? 400 : 0); // ときどき休む
    recording.wait(flight).keyDown(key, { flightTime: flight });
    if (key === 'Backspace') {
      recording.push({ type: 'contentChange', inputType: 'deleteContentBackward', rangeOffset: 0, rangeLength: 1 });
      recording.cursorMove();
    } else {
      recording.wait(1).insert(key, 'insertText');
    }
    recording.wait(dwell).keyUp(key, dwell);
  }
  return recording;
}

describe('coverage: keystroke samples (#721)', () => {
  const samples = (recording: Recording) => summarizeAnalysisCoverage(recording.events).keystrokeSamples;

  it('reports a proof without any key event as not evaluated', () => {
    expect(samples(dwellSamples(0))).toEqual({
      status: 'not-evaluated',
      dwellSamples: 0,
      requiredDwellSamples: 30,
    });
  });

  it('reports keystrokes whose dwell could not be measured as insufficient, not as not evaluated', () => {
    const recording = new Recording().keyDown('a').keyUp('a');
    expect(samples(recording)).toMatchObject({ status: 'insufficient', dwellSamples: 0 });
  });

  it('reports 29 dwell samples as insufficient', () => {
    expect(samples(dwellSamples(29))).toMatchObject({ status: 'insufficient', dwellSamples: 29 });
  });

  it('reports 30 dwell samples as sufficient', () => {
    expect(samples(dwellSamples(30))).toMatchObject({ status: 'sufficient', dwellSamples: 30 });
  });

  it('does not claim sufficient samples when there are too few events to compute the pattern', () => {
    const recording = new Recording();
    for (let i = 0; i < 30; i++) recording.keyUp('a', 60);
    expect(samples(recording)).toMatchObject({ status: 'not-evaluated', dwellSamples: 30 });
  });

  it('never reports insufficient samples for a proof the typing-pattern analyzer commented on', async () => {
    // 均一すぎる打鍵。分析器が所見を出すのは、試料が足りているときだけ
    for (const n of [29, 30, 60]) {
      const report = await runAnalysis(dwellSamples(n).input());
      const commented = report.signals.some((s) => s.analyzerId === 'typing-pattern');
      expect(commented, `${n} samples`).toBe(report.coverage?.keystrokeSamples.status === 'sufficient');
    }
  });

  it('tells a short honest answer (too few samples) apart from an evaluated proof with no findings', async () => {
    const short = await runAnalysis(new Recording().type('x=1;\n').input());
    const evaluated = await runAnalysis(naturalTyping(60).input());
    // signal と analyzerStatus だけでは、この 2 つは同じに見える
    for (const report of [short, evaluated]) {
      expect(report.signals).toEqual([]);
      expect(report.analyzerStatus['typing-pattern']?.status).toBe('ok');
    }
    expect(short.coverage?.keystrokeSamples.status).toBe('insufficient');
    expect(evaluated.coverage?.keystrokeSamples.status).toBe('sufficient');
  });
});

describe('coverage: edits without an observed basis (#721)', () => {
  it('counts every character of lines and line breaks injected as separate edits as unattributed', () => {
    expect(splitInjection().evidence()).toMatchObject({
      insertedChars: PROGRAM.length,
      unattributedChars: PROGRAM.length,
      unattributedEdits: 8,
    });
  });

  it('leaves no unattributed character when the same program is typed by hand', () => {
    expect(new Recording().type(PROGRAM).evidence()).toMatchObject({
      insertedChars: PROGRAM.length,
      keystrokeChars: PROGRAM.length,
      unattributedChars: 0,
      unattributedEdits: 0,
    });
  });

  it('does not let the last typed key explain an injection that follows it', () => {
    const recording = splitInjection(new Recording().type('// go\n'), 1);
    expect(recording.evidence()).toMatchObject({ keystrokeChars: 6, unattributedChars: PROGRAM.length });
  });

  it('lets one unused keystroke explain at most one of the injected edits', () => {
    const recording = splitInjection(new Recording().keyDown('ArrowDown').keyUp('ArrowDown'), 1);
    expect(recording.evidence()).toMatchObject({ unattributedEdits: 7 });
  });

  it('does not treat a synthetic keystroke (isTrusted false) as the basis of an edit', () => {
    const recording = new Recording()
      .keyDown('Tab', { isTrusted: false })
      .insert('return value;', 'insertReplacementText');
    expect(recording.evidence().unattributedChars).toBe('return value;'.length);
  });

  it('does not treat a keystroke older than the window as the basis of an edit', () => {
    const recording = new Recording().keyDown('Tab').keyUp('Tab').wait(1_001).insert('return value;', 'insertText');
    expect(recording.evidence().unattributedChars).toBe('return value;'.length);
  });

  it('keeps voice input (insertions with no keystroke) as neutral unattributed edits without any signal', async () => {
    const recording = new Recording().wait(500).insert('set the total', 'insertReplacementText');
    const report = await runAnalysis(recording.input());
    expect(report.coverage).toMatchObject({
      keystrokeSamples: { status: 'not-evaluated' },
      editEvidence: { unattributedChars: 13, unattributedEdits: 1 },
    });
    expect(report.signals).toEqual([]);
  });
});

describe('coverage: edits with an observed basis (#721)', () => {
  it('attributes a completion accepted with Tab to the editor-assist share', () => {
    const recording = new Recording().type('calcu').press('Tab', 'calculateTotal', 'replaceContent', 5);
    expect(recording.evidence()).toMatchObject({ keystrokeChars: 5, editorAssistChars: 14, unattributedChars: 0 });
  });

  it('attributes a completion accepted with Enter to the editor-assist share', () => {
    const recording = new Recording().type('calcu').press('Enter', 'calculateTotal', 'replaceContent', 5);
    expect(recording.evidence()).toMatchObject({ editorAssistChars: 14, unattributedChars: 0 });
  });

  it('accepts both the completion and the typed character of a commit character', () => {
    const recording = new Recording().type('con').keyDown('.');
    recording.insert('console', 'replaceContent', 3).insert('.', 'insertText').keyUp('.', 60);
    expect(recording.evidence()).toMatchObject({ keystrokeChars: 4, editorAssistChars: 7, unattributedChars: 0 });
  });

  it('keeps a completion accepted with the mouse as unattributed, not as a keystroke', () => {
    const recording = new Recording().type('calcu').wait(800);
    recording.push({ type: 'mousePositionChange', data: { x: 1, y: 1 } }).insert('calculateTotal', 'replaceContent', 5);
    expect(recording.evidence()).toMatchObject({ keystrokeChars: 5, unattributedChars: 14, unattributedEdits: 1 });
  });

  it('attributes auto-closed brackets and typing over them to the keystrokes', () => {
    const recording = new Recording().type('f').press('(', '()', 'insertReplacementText');
    recording.press(')', ')', 'replaceContent', 1);
    expect(recording.evidence()).toMatchObject({ keystrokeChars: 2, editorAssistChars: 2, unattributedChars: 0 });
  });

  it('attributes the brackets put around a selection, recorded as two changes of one edit', () => {
    const recording = new Recording().type('ab').keyDown('(');
    recording.change(')', 'insertText').change('(', 'insertText').cursorMove().keyUp('(', 60);
    expect(recording.evidence()).toMatchObject({ insertedChars: 4, keystrokeChars: 4, unattributedChars: 0 });
  });

  it('attributes every change of one completion (the name and its added import) to the accepting key', () => {
    const recording = new Recording().keyDown('Tab');
    recording
      .change('calculateTotal', 'replaceContent')
      .change('import calc;', 'insertText')
      .cursorMove()
      .keyUp('Tab', 60);
    expect(recording.evidence()).toMatchObject({ editorAssistChars: 26, unattributedChars: 0 });
  });

  it('attributes auto-indented line breaks to the Enter key', () => {
    const recording = new Recording().press('Enter', '\r\n    ', 'insertParagraph');
    recording.press('Enter', '\r\n        \r\n    ', 'insertParagraph');
    expect(recording.evidence()).toMatchObject({ keystrokeChars: 6, editorAssistChars: 16, unattributedChars: 0 });
  });

  it('attributes the repeats of a held key, which are recorded with a single keyDown', () => {
    const recording = new Recording().keyDown('z').wait(1).insert('z', 'insertText').wait(1_500);
    recording.insert('z', 'insertText').wait(30).insert('z', 'insertText').keyUp('z');
    expect(recording.evidence()).toMatchObject({ keystrokeChars: 3, unattributedChars: 0 });
  });

  it('stops attributing repeats once the window lost focus', () => {
    const recording = new Recording().keyDown('z').insert('z', 'insertText');
    recording
      .push({ type: 'focusChange', data: { focused: false } })
      .wait(5_000)
      .insert('z', 'insertText');
    expect(recording.evidence()).toMatchObject({ keystrokeChars: 1, unattributedChars: 1 });
  });

  it('counts IME composition edits on their own, without calling them unattributed', () => {
    const recording = new Recording().keyDown('Process').insert('に', 'insertCompositionText').keyUp('Process', 60);
    recording.insert('にほん', 'insertCompositionText', 1).insert('日本', 'insertFromComposition', 3);
    expect(recording.evidence()).toMatchObject({ insertedChars: 6, imeChars: 6, unattributedChars: 0 });
  });

  it('counts an external paste once, as recorded separately', () => {
    const recording = new Recording().keyDown('Control').keyDown('v');
    recording.push({ type: 'externalInput', inputType: 'insertFromPaste', data: 'int z = 1;\n' }).keyUp('v');
    recording.wait(8).insert('int z = 1;\r\n', 'insertParagraph');
    expect(recording.evidence()).toMatchObject({
      insertedChars: 12,
      recordedSeparatelyChars: 12,
      unattributedChars: 0,
    });
  });

  it('recognises a pasted text whose line breaks were converted to the document form', () => {
    // 空行だけの貼り付けは Enter と同じ形なので、監査イベントと照合できなければ「対応が取れない」に落ちる
    const recording = new Recording().push({ type: 'externalInput', inputType: 'insertFromPaste', data: '\n\n' });
    recording.insert('\r\n\r\n', 'insertParagraph');
    expect(recording.evidence()).toMatchObject({ recordedSeparatelyChars: 4, unattributedChars: 0 });
  });

  it('does not let one paste explain the same text inserted again later', () => {
    const recording = new Recording().push({ type: 'externalInput', inputType: 'insertFromPaste', data: 'int z;' });
    recording.insert('int z;', 'insertReplacementText').insert('int z;', 'insertReplacementText');
    expect(recording.evidence()).toMatchObject({ recordedSeparatelyChars: 6, unattributedChars: 6 });
  });

  it('counts a verified internal paste as recorded separately and its audit marker as nothing', () => {
    const recording = new Recording().type('ab;').push({
      type: 'contentChange',
      inputType: 'insertFromInternalPaste',
      data: 'ab;',
      rangeLength: 3,
    });
    recording.insert('ab;', 'insertReplacementText');
    expect(recording.evidence()).toMatchObject({ insertedChars: 6, recordedSeparatelyChars: 3, unattributedChars: 0 });
  });

  it('does not let a self-reported internal-paste marker explain text the session never contained', () => {
    const recording = new Recording().keyDown('v').push({
      type: 'contentChange',
      inputType: 'insertFromInternalPaste',
      data: 'int answer = 42;',
    });
    recording.insert('int answer = 42;', 'insertReplacementText');
    expect(recording.evidence()).toMatchObject({ recordedSeparatelyChars: 0, unattributedChars: 16 });
  });

  it('counts a multi-line bulk insertion and an undo as recorded separately', () => {
    const recording = new Recording().insert(PROGRAM, 'insertParagraph').insert('xy', 'historyUndo');
    expect(recording.evidence()).toMatchObject({
      recordedSeparatelyChars: PROGRAM.length + 2,
      unattributedChars: 0,
    });
  });

  it('splits the inserted characters into shares that add up to the total', () => {
    const recording = splitInjection(new Recording().type('f').press('(', '()', 'insertReplacementText'));
    recording.insert('日本', 'insertFromComposition').insert(PROGRAM, 'insertParagraph');
    const e = recording.evidence();
    expect(e.keystrokeChars + e.editorAssistChars + e.imeChars + e.recordedSeparatelyChars + e.unattributedChars).toBe(
      e.insertedChars
    );
  });
});

describe('coverage in the analysis report (#721)', () => {
  it('does not raise reviewPriority or add a signal for a split injection with no keystrokes', async () => {
    const report = await runAnalysis(splitInjection().input());
    expect(report.coverage?.editEvidence.unattributedChars).toBe(PROGRAM.length);
    expect(report.signals).toEqual([]);
    expect(report.reviewPriority).toBe(0);
  });

  it('leaves the Pure Typing evaluation of a split injection as it was', () => {
    expect(evaluatePureTyping(splitInjection().events)).toMatchObject({
      isPureTyping: true,
      nonBenignBulkInsertCount: 0,
    });
  });

  it('keeps the coverage unchanged when only unhashed event fields are rewritten', async () => {
    const baseline = splitInjection(new Recording().type('a(b)\n'));
    const tampered = baseline.input();
    tampered.proof.proof.events = baseline.events.map((event) => ({
      ...event,
      insertLength: 1,
      insertedText: 'x',
      deletedLength: 99,
      description: 'typed by hand',
      selectedText: 'x',
      isMultiLine: true,
    }));
    const report = await runAnalysis(tampered);
    expect(report.coverage).toEqual((await runAnalysis(baseline.input())).coverage);
    expect(report.coverage?.editEvidence.insertedChars).toBe(PROGRAM.length + 5);
  });

  it('is counted before the analyzers run, so an analyzer cannot change it', async () => {
    const report = await runAnalysis(splitInjection().input(), [
      {
        id: 'mutating',
        version: '1.0.0',
        analyze(input) {
          input.proof.proof.events.length = 0;
          return [];
        },
      },
    ]);
    expect(report.coverage?.editEvidence.unattributedEdits).toBe(8);
  });

  it('is left out, without stopping the analysis, when the proof has no event list', async () => {
    const input = { proof: { proof: {} }, verification: { isPureTyping: true } } as unknown as AnalysisInput;
    const report = await runAnalysis(input, [{ id: 'quiet', version: '1.0.0', analyze: () => [] }]);
    expect(report).not.toHaveProperty('coverage');
    expect(report.analyzerStatus['quiet']?.status).toBe('ok');
  });

  it('counts past events whose fields have unexpected types instead of throwing', () => {
    const junk = [null, 1, 'x', [], {}, { key: 1 }, { key: 'a', code: 2, dwellTime: 'long' }];
    // 打鍵を離す前に届いた場合も読む (押し続けの終わりの判定が data を見る)
    const held = { type: 'keyDown', timestamp: 0, data: { key: 'a', code: 'KeyA' } };
    const types = ['keyDown', 'keyUp', 'contentChange', 'externalInput', 'focusChange', 'visibilityChange'];
    const events = types.flatMap((type) =>
      junk.flatMap((data) => [held, { type, data, inputType: 7, timestamp: null, range: {} }])
    ) as unknown as StoredEvent[];
    events.push(undefined as unknown as StoredEvent);
    expect(summarizeAnalysisCoverage(events).editEvidence.insertedChars).toBe(1);
  });

  it('never reaches the Tier S aggregate bundle', async () => {
    const recording = splitInjection();
    const analysis: AnalysisReport = await runAnalysis(recording.input());
    const tierA = buildAnalysisBundle({
      integrityValid: true,
      processSummary: summarizeProcess(recording.events),
      analysis,
      assurance: {
        integrity: 'proven',
        temporal: 'unanchored',
        provenance: { pureTyping: true, notableSignals: 0, reviewPriority: 0 },
      },
    });
    expect(tierA.analysis.coverage).toBeDefined();
    expect(JSON.stringify(toAggregateBundle(tierA))).not.toMatch(/coverage|unattributed|dwell/i);
  });
});
