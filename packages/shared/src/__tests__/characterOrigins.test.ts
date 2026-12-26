/**
 * 答案の文字の由来を数える `countCharacterOrigins` のテスト (#1146)。
 *
 * イベントは小さな記録器 (`V2Recorder`) で、editor が実際に書く並びに合わせて作る: 外部の貼り付けは `externalInput` と挿入、
 * 内部の貼り付けは監査イベントと挿入、複数カーソルとすべて置換は同じ番号 (`edit.group`) の編集を後ろから前へ。
 * 実エディタで同じ値になることは、E2E の `character-origins.spec.ts` が確かめる。
 *
 * どの例も `count` が、残った文字の合計と答案の長さが一致することを確かめる。
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  countCharacterOrigins,
  type CharacterOrigin,
  type CharacterOriginCounts,
  type CharacterOriginLimits,
} from '../characterOrigins.js';
import type { EditKindV2, TextSourceV2 } from '../specs/typingProofV2/constants.js';
import type { InputType, StoredEvent } from '../types.js';
import { V2Recorder } from './fixtures/typingProofV2Fixtures.js';

/** [位置, 消す文字数, 入れる文字列] */
type Change = [offset: number, removed: number, text: string];

const NO_LIMIT: CharacterOriginLimits = { operations: 1e6, heldChars: 1e9, searchedChars: 1e12 };

/** editor が書く並びで記録する */
class EditorLike {
  readonly recorder = new V2Recorder();

  get content(): string {
    return this.recorder.content;
  }

  /** 1 回の操作。編集は記録する順 (後ろから前) に渡し、どれも同じ番号になる */
  edit(kind: EditKindV2, changes: Change[], replacementSource: TextSourceV2 | null = null): this {
    const edit = { kind, group: this.recorder.group(), replacementSource };
    for (const [offset, removed, text] of changes) {
      this.recorder.advance(50).change(offset, removed, text, inputTypeOf(kind), edit);
    }
    return this;
  }

  /** 末尾に 1 文字ずつ打つ */
  type(text: string): this {
    this.recorder.type(text);
    return this;
  }

  /** 外からの貼り付け */
  pasteFromOutside(text: string, offsets: number[] = [this.content.length]): this {
    this.recorder.record({ type: 'externalInput', inputType: 'insertFromPaste', data: text, rangeLength: text.length });
    return this.edit(
      'paste',
      offsets.map((offset): Change => [offset, 0, text])
    );
  }

  copy(text: string): this {
    this.recorder.record({ type: 'copyOperation', data: text, rangeLength: text.length });
    return this;
  }

  /** エディタの中でコピーした文字列の貼り付け */
  pasteFromInside(text: string, offset = this.content.length): this {
    this.recorder.record({
      type: 'contentChange',
      inputType: 'insertFromInternalPaste',
      data: text,
      rangeLength: text.length,
      edit: { kind: 'unknown', group: this.recorder.group(), replacementSource: null },
    });
    return this.edit('paste', [[offset, 0, text]]);
  }

  snapshot(text = this.content): this {
    this.recorder.record({ type: 'contentSnapshot', data: text });
    this.recorder.content = text;
    return this;
  }

  template(text: string): this {
    const data = {
      templateName: 'starter',
      sourceFilename: 'starter.c',
      contentHash: '0'.repeat(64),
      contentLength: text.length,
      content: text,
    };
    this.recorder.record({ type: 'templateInjection', data: data as never });
    this.recorder.content = text;
    return this;
  }

  counts(limits?: CharacterOriginLimits): CharacterOriginCounts | null {
    return countCharacterOrigins(this.recorder.events as unknown as StoredEvent[], this.content, limits);
  }
}

function inputTypeOf(kind: EditKindV2): InputType {
  if (kind === 'undo') return 'historyUndo';
  if (kind === 'redo') return 'historyRedo';
  if (kind === 'delete' || kind === 'cut') return 'deleteContentBackward';
  return kind === 'replaceAll' ? 'replaceContent' : 'insertText';
}

type Summary = Partial<Record<CharacterOrigin, [inserted: number, remaining: number]>>;

/** 区分 → [累計, 残り]。合計が答案の長さと一致することも確かめる */
function count(editor: EditorLike, limits?: CharacterOriginLimits): Summary {
  const counts = editor.counts(limits);
  if (!counts) throw new Error('not counted');
  const sum = (pick: 'inserted' | 'remaining') => counts.origins.reduce((total, entry) => total + entry[pick], 0);
  expect(sum('remaining'), 'the remaining characters add up to the answer').toBe(editor.content.length);
  expect(counts.total).toEqual({ inserted: sum('inserted'), remaining: sum('remaining') });
  return Object.fromEntries(counts.origins.map((entry) => [entry.origin, [entry.inserted, entry.remaining]]));
}

describe('where the characters of an answer came from (#1146)', () => {
  it('keeps the characters pasted from outside in the inserted count after some of them are deleted', () => {
    const editor = new EditorLike().pasteFromOutside('abc').edit('delete', [[1, 1, '']]);
    expect(editor.content).toBe('ac');
    expect(count(editor)).toEqual({ external: [3, 2] });
  });

  it('gives a character that undo brings back its origin, without counting it as inserted again', () => {
    const editor = new EditorLike()
      .pasteFromOutside('abc')
      .edit('delete', [[1, 1, '']])
      .edit('undo', [[1, 0, 'b']]);
    expect(editor.content).toBe('abc');
    expect(count(editor)).toEqual({ external: [3, 3] });
  });

  it('counts the replacement once for every place that a replace-all with text from outside changed', () => {
    const editor = new EditorLike().type('a = a;');
    editor.recorder.replaceAll('a', 'xy', { source: 'pasted' });
    expect(editor.content).toBe('xy = xy;');
    expect(count(editor)).toEqual({ type: [6, 4], external: [4, 4] });
  });

  it('counts one typed character for every cursor', () => {
    const editor = new EditorLike().type('\n\n').edit('type', [
      [2, 0, 'x'],
      [1, 0, 'x'],
      [0, 0, 'x'],
    ]);
    expect(editor.content).toBe('x\nx\nx');
    expect(count(editor), 'three x and the two line breaks').toEqual({ type: [5, 5] });
  });

  it('tells how many of the characters copied inside the editor originally came from outside', () => {
    const editor = new EditorLike().pasteFromOutside('abc').copy('abc').pasteFromInside('abc');
    expect(count(editor)).toEqual({ internalCopy: [3, 3], external: [3, 3] });
    expect(editor.counts()!.internalCopySources).toEqual({
      external: { inserted: 3, remaining: 3 },
      unknown: { inserted: 0, remaining: 0 },
    });
  });

  it.each<[EditKindV2, TextSourceV2 | null, CharacterOrigin]>([
    ['type', null, 'type'],
    ['composition', null, 'composition'],
    ['suggest', null, 'completion'],
    ['snippet', null, 'completion'],
    ['inlineCompletion', null, 'completion'],
    ['paste', null, 'external'],
    ['drop', null, 'external'],
    ['drag', null, 'unknown'],
    ['cut', null, 'unknown'],
    ['delete', null, 'unknown'],
    ['undo', null, 'unknown'],
    ['redo', null, 'unknown'],
    ['command', null, 'unknown'],
    ['codeAction', null, 'unknown'],
    ['program', null, 'unknown'],
    ['unknown', null, 'unknown'],
    ['replace', 'typed', 'type'],
    ['replace', 'pasted', 'external'],
    ['replace', 'mixed', 'external'],
    ['replace', 'internal', 'internalCopy'],
    ['replaceAll', 'unknown', 'unknown'],
  ])('counts the text of a %s edit (replacement source: %s) as %s', (kind, source, origin) => {
    expect(count(new EditorLike().edit(kind, [[0, 0, 'abc']], source))).toEqual({ [origin]: [3, 3] });
  });

  it('counts a template as template, and what is typed into it as typed', () => {
    const editor = new EditorLike().template('int main(void) {}').edit('type', [[16, 0, 'x']]);
    expect(count(editor)).toEqual({ type: [1, 1], template: [17, 17] });
  });

  it('counts a replacement that a recorded document snapshot put in as unknown, and a snapshot that agrees as nothing', () => {
    const editor = new EditorLike().type('abc').snapshot();
    expect(count(editor)).toEqual({ type: [3, 3] });
    expect(count(editor.snapshot('wxyz'))).toEqual({ type: [3, 0], unknown: [4, 4] });
  });

  it('counts an answer that nothing was put into as zero characters, not as a failure', () => {
    expect(new EditorLike().counts()).toEqual({
      total: { inserted: 0, remaining: 0 },
      origins: [],
      internalCopySources: { external: { inserted: 0, remaining: 0 }, unknown: { inserted: 0, remaining: 0 } },
    });
  });

  it('still shows what was inserted when nothing is left of it', () => {
    const editor = new EditorLike().type('ab').edit('delete', [[0, 2, '']]);
    expect(count(editor)).toEqual({ type: [2, 0] });
  });

  it('counts a character outside the BMP as two, like the length of the answer', () => {
    const editor = new EditorLike().pasteFromOutside('𠮷a').edit('composition', [[2, 0, '𩸽']]);
    expect(editor.content).toBe('𠮷𩸽a');
    expect(count(editor)).toEqual({ composition: [2, 2], external: [3, 3] });
  });

  it('gives the same counts when receipts of signed checkpoints are recorded anywhere, even between the edits of one operation', () => {
    // どれも、操作の編集がそろわないと由来をたどれない
    const editor = new EditorLike()
      .type('a\na\na')
      .edit('replaceAll', threeLines('EXT', 1), 'pasted')
      .edit('undo', threeLines('a', 3))
      .edit('drag', [
        [5, 0, 'a\n'],
        [0, 2, ''],
      ]);
    expect(count(editor)).toEqual({ type: [5, 5], external: [9, 0] });
    const events = editor.recorder.events as unknown as StoredEvent[];
    const recorder = new V2Recorder();
    recorder.receiveRaw(0, 'a'.repeat(64));
    const receipt = recorder.events[0] as unknown as StoredEvent;
    expect(receipt.type).toBe('checkpointReceived');

    expect(
      countCharacterOrigins(
        events.flatMap((event) => [receipt, event, receipt]),
        editor.content
      )
    ).toEqual(editor.counts());
  });

  it('counts one operation that holds more edits than a function call can take arguments', () => {
    // 手製の証明は、1 回の操作に何件でも編集を書ける。文字を入れて消すのを繰り返し、本文は短いままにする
    const EDITS = 300_000;
    const edit = { kind: 'type', group: 0, replacementSource: null };
    const events = Array.from({ length: EDITS }, (_, sequence) => ({
      type: 'contentChange',
      sequence,
      data: sequence % 2 === 0 ? 'x' : '',
      rangeOffset: 0,
      rangeLength: sequence % 2,
      edit,
    })) as unknown as StoredEvent[];
    const undo = { ...events[0]!, data: '', rangeLength: 0, edit: { ...edit, kind: 'undo', group: 1 } } as StoredEvent;
    expect(countCharacterOrigins([...events, undo], '')!.total).toEqual({ inserted: EDITS / 2, remaining: 0 });
  });

  it('gives no counts when the replayed text is not the answer', () => {
    const events = new EditorLike().type('abc').recorder.events as unknown as StoredEvent[];
    expect(countCharacterOrigins(events, 'abd')).toBeNull();
    expect(countCharacterOrigins(events, 'abcd')).toBeNull();
  });
});

describe('characters that undo and redo bring back (#1146)', () => {
  it('follows two undos in a row, each of which takes back several edits', () => {
    // Monaco は語ごとにまとめて戻す。1 回の undo が戻す編集の数は、記録のどこにも無い
    const editor = new EditorLike().pasteFromOutside('P').type('ab cd');
    editor.edit('undo', [[3, 3, '']]);
    expect(editor.content).toBe('Pab');
    expect(count(editor)).toEqual({ type: [5, 2], external: [1, 1] });
    editor.edit('undo', [[1, 2, '']]);
    expect(count(editor)).toEqual({ type: [5, 0], external: [1, 1] });
  });

  it('brings back the origin of the nearest state when the same text was typed first and pasted later', () => {
    const editor = new EditorLike()
      .type('ab')
      .edit('delete', [[0, 2, '']])
      .pasteFromOutside('ab')
      .edit('delete', [[0, 2, '']]);
    expect(count(editor.edit('undo', [[0, 0, 'ab']])), 'the pasted text').toEqual({ type: [2, 0], external: [2, 2] });
    editor.edit('undo', [[0, 2, '']]);
    expect(count(editor.edit('undo', [[0, 0, 'ab']])), 'the typed text').toEqual({ type: [2, 2], external: [2, 0] });
  });

  it('gives redo the states that undo went back over', () => {
    const editor = new EditorLike().pasteFromOutside('abc').type('d');
    editor.edit('undo', [[3, 1, '']]).edit('undo', [[0, 3, '']]);
    expect(count(editor)).toEqual({ type: [1, 0], external: [3, 0] });
    expect(count(editor.edit('redo', [[0, 0, 'abc']]))).toEqual({ type: [1, 0], external: [3, 3] });
    expect(count(editor.edit('redo', [[3, 0, 'd']]))).toEqual({ type: [1, 1], external: [3, 3] });
  });

  it('forgets the states ahead once something else is edited after an undo', () => {
    const editor = new EditorLike()
      .pasteFromOutside('ab')
      .edit('undo', [[0, 2, '']])
      .type('x');
    // 戻った先で打った後の undo は、打つ前の状態へ戻る
    expect(count(editor.edit('undo', [[0, 1, '']]))).toEqual({ type: [1, 0], external: [2, 0] });
    // 捨てた状態 (`ab`) へ進む redo は、editor では起きない。起きたと書いてあれば、由来はたどれない
    expect(count(editor.edit('redo', [[0, 0, 'ab']]))).toEqual({ type: [1, 0], external: [2, 0], unknown: [2, 2] });
  });

  it('does not reach a state that only the edits given up after an undo would lead to', () => {
    const editor = new EditorLike()
      .type('ab')
      .edit('undo', [[0, 2, '']])
      .type('x');
    // 打った `x` に、捨てた編集 (1 文字目の後の `b`) を重ねると `xb` になる
    expect(count(editor.edit('redo', [[1, 0, 'b']]))).toEqual({ type: [3, 1], unknown: [1, 1] });
  });

  it('looks for the state only after every edit of a multi-cursor undo is applied', () => {
    const editor = new EditorLike()
      .type('a\na\na')
      .edit('replaceAll', threeLines('EXT', 1), 'pasted')
      .edit('undo', threeLines('a', 3));
    expect(editor.content).toBe('a\na\na');
    expect(count(editor)).toEqual({ type: [5, 5], external: [9, 0] });
    expect(count(editor.edit('redo', threeLines('EXT', 1)))).toEqual({ type: [5, 2], external: [9, 9] });
  });

  it('counts what an undo puts in as unknown when no earlier state has the resulting text', () => {
    const editor = new EditorLike().type('ab').edit('undo', [[2, 0, 'zz']]);
    expect(count(editor)).toEqual({ type: [2, 2], unknown: [2, 2] });
  });

  it('does not take a state that is ahead for the result of an undo', () => {
    const editor = new EditorLike()
      .pasteFromOutside('ab')
      .edit('undo', [[0, 2, '']])
      .edit('undo', [[0, 0, 'ab']]);
    expect(count(editor)).toEqual({ external: [2, 0], unknown: [2, 2] });
  });

  it.each<[string, Partial<CharacterOriginLimits>]>([
    ['operations', { operations: 1 }],
    // 2 回の削除で 3 文字。最初の削除を捨てるので、戻れるのは `c` の状態まで
    ['held characters', { heldChars: 2 }],
    ['searched characters', { searchedChars: 1_500 }],
  ])('counts as unknown what an undo brings back from beyond the limit of %s', (_name, limits) => {
    const editor = new EditorLike()
      .pasteFromOutside('abc')
      .edit('delete', [[0, 2, '']])
      .edit('delete', [[0, 1, '']])
      .edit('undo', [[0, 0, 'abc']]);
    expect(count(editor, NO_LIMIT), 'found without the limit').toEqual({ external: [3, 3] });
    expect(count(editor, { ...NO_LIMIT, ...limits })).toEqual({ external: [3, 0], unknown: [3, 3] });
  });

  it('keeps finding the recent states after the oldest ones were given up', () => {
    const editor = new EditorLike().pasteFromOutside('abc').type('defg');
    editor.edit('delete', [[6, 1, '']]).edit('undo', [[6, 0, 'g']]);
    expect(count(editor, { ...NO_LIMIT, operations: 2 })).toEqual({ type: [4, 4], external: [3, 3] });
  });
});

/** `removed` 文字の行 3 つを、`text` に置き換える編集 (後ろから前。editor は undo の編集も同じ順に書く) */
const threeLines = (text: string, removed: number): Change[] =>
  [2, 1, 0].map((line): Change => [line * (removed + 1), removed, text]);

describe('characters that were only moved (#1146)', () => {
  // どの例も、外部の `foo bar;` と打鍵の残りを動かす
  const lines = (eol: string) => new EditorLike().pasteFromOutside('foo bar;').type(`${eol}b${eol}c`);

  it.each<[string, Change[], string]>([
    [
      'forward',
      [
        [8, 0, 'foo'],
        [0, 3, ''],
      ],
      ' bar;foo\nb\nc',
    ],
    [
      'back',
      [
        [4, 4, ''],
        [0, 0, 'bar;'],
      ],
      'bar;foo \nb\nc',
    ],
  ])('keep their origin and are not counted again when text is dragged %s', (_name, changes, result) => {
    const editor = lines('\n').edit('drag', changes);
    expect(editor.content).toBe(result);
    expect(count(editor)).toEqual({ type: [4, 4], external: [8, 8] });
  });

  it.each(['\n', '\r\n'])('keep their origin when a line is moved down and up again (line break %j)', (eol) => {
    const n = eol.length;
    const editor = lines(eol);
    // Monaco は、動かす行の隣の行を「改行 + 行」で消して「行 + 改行」で入れる
    editor.edit('command', [
      [8, n + 1, ''],
      [0, 0, `b${eol}`],
    ]);
    expect(editor.content).toBe(`b${eol}foo bar;${eol}c`);
    expect(count(editor)).toEqual({ type: [2 + 2 * n, 2 + 2 * n], external: [8, 8] });
    // 最後の行から上へ動かすときは、逆に「行 + 改行」を消して「改行 + 行」を入れる
    editor.edit('command', [
      [1 + n + 8 + n + 1, 0, `${eol}foo bar;`],
      [1 + n, 8 + n, ''],
    ]);
    expect(editor.content).toBe(`b${eol}c${eol}foo bar;`);
    expect(count(editor)).toEqual({ type: [2 + 2 * n, 2 + 2 * n], external: [8, 8] });
  });

  it.each<[string, string, Change[]]>([
    [
      'down',
      'a\nEXT',
      [
        [1, 4, ''],
        [0, 0, 'EXT\n'],
      ],
    ],
    [
      'up',
      'EXT\na',
      [
        [5, 0, '\nEXT'],
        [0, 4, ''],
      ],
    ],
  ])('keep the origin of a line and of its line break apart when a line is moved %s', (_name, text, changes) => {
    const editor = new EditorLike();
    for (const part of text.split(/(EXT)/).filter(Boolean)) {
      if (part === 'EXT') editor.pasteFromOutside(part);
      else editor.type(part);
    }
    editor.edit('command', changes);
    // 改行だけを消すと、打鍵の文字が 1 つ減る
    editor.edit('delete', [[editor.content.indexOf('\n'), 1, '']]);
    expect(count(editor)).toEqual({ type: [2, 1], external: [3, 3] });
  });

  it('are put back with their origin by undo', () => {
    const editor = lines('\n')
      .edit('drag', [
        [8, 0, 'foo'],
        [0, 3, ''],
      ])
      .edit('undo', [
        [5, 3, ''],
        [0, 0, 'foo'],
      ]);
    expect(editor.content).toBe('foo bar;\nb\nc');
    expect(count(editor)).toEqual({ type: [4, 4], external: [8, 8] });
  });

  it('are unknown when the text that comes back is not the text that went away', () => {
    // 字下げを直しながらの行の移動
    const editor = new EditorLike().pasteFromOutside('{\n}\nx\n').edit('command', [
      [3, 2, ''],
      [2, 0, '  x\n'],
    ]);
    expect(count(editor)).toEqual({ external: [6, 4], unknown: [4, 4] });
  });

  it('carry their origin only once when the same text goes in twice', () => {
    const editor = new EditorLike().pasteFromOutside('ab').edit('drag', [
      [0, 2, ''],
      [0, 0, 'ab'],
      [0, 0, 'ab'],
    ]);
    expect(count(editor)).toEqual({ external: [2, 2], unknown: [2, 2] });
  });

  it('do not make the count slow when one operation moves the same text a great many times', () => {
    // 手製の証明の例。消えた文字列を探す時間が件数の 2 乗で増えると、この件数で時間切れになる
    const edit = { group: 1, replacementSource: null };
    const typed = { type: 'contentChange', data: 'a', rangeOffset: 0, rangeLength: 0, edit: { ...edit, kind: 'type' } };
    const moved = { ...typed, rangeLength: 1, edit: { ...edit, kind: 'command', group: 2 } };
    const events = [typed, ...Array.from({ length: 400_000 }, () => moved)] as unknown as StoredEvent[];
    expect(countCharacterOrigins(events, 'a')!.total).toEqual({ inserted: 1, remaining: 1 });
  }, 5_000);

  it('are counted as inserted again by an edit that is not a move', () => {
    const editor = new EditorLike().pasteFromOutside('ab').edit('program', [
      [0, 2, ''],
      [0, 0, 'ab'],
    ]);
    expect(count(editor)).toEqual({ external: [2, 0], unknown: [2, 2] });
  });
});

describe('characters copied inside the editor (#1146)', () => {
  const sources = (editor: EditorLike, limits?: CharacterOriginLimits) => {
    const { external, unknown } = editor.counts(limits)!.internalCopySources;
    return { external: [external.inserted, external.remaining], unknown: [unknown.inserted, unknown.remaining] };
  };

  it('are only those that the session had when they were pasted; the second cursor of a paste from outside is not a copy', () => {
    const editor = new EditorLike().type('\n').pasteFromOutside('EXT', [1, 0]);
    expect(editor.content).toBe('EXT\nEXT');
    expect(count(editor)).toEqual({ type: [1, 1], external: [6, 6] });
  });

  it('have no source from outside when the copied text was typed', () => {
    const editor = new EditorLike().type('abc').copy('abc').pasteFromInside('abc');
    expect(count(editor)).toEqual({ type: [3, 3], internalCopy: [3, 3] });
    expect(sources(editor)).toEqual({ external: [0, 0], unknown: [0, 0] });
  });

  it('keep the source they had when copied after the original is deleted', () => {
    const editor = new EditorLike()
      .pasteFromOutside('abc')
      .copy('abc')
      .edit('delete', [[0, 3, '']])
      .pasteFromInside('abc');
    expect(count(editor)).toEqual({ internalCopy: [3, 3], external: [3, 0] });
    expect(sources(editor)).toEqual({ external: [3, 3], unknown: [0, 0] });
  });

  it('keep the first source through a copy of a copy', () => {
    const editor = new EditorLike()
      .pasteFromOutside('abc')
      .copy('abc')
      .pasteFromInside('abc')
      .copy('abcabc')
      .pasteFromInside('abcabc');
    expect(count(editor)).toEqual({ internalCopy: [9, 9], external: [3, 3] });
    expect(sources(editor)).toEqual({ external: [9, 9], unknown: [0, 0] });
  });

  it('have an unknown source, character by character, where the possible originals came from different places', () => {
    // 外部の `ab` と、`a` だけが外部で `b` は打鍵の `ab`
    const editor = new EditorLike().pasteFromOutside('ab').type('-').pasteFromOutside('a');
    expect(count(editor), 'the second a is text of the session').toEqual({
      type: [1, 1],
      internalCopy: [1, 1],
      external: [2, 2],
    });
    editor.type('b').copy('ab').pasteFromInside('ab');
    expect(count(editor)).toEqual({ type: [2, 2], internalCopy: [3, 3], external: [2, 2] });
    expect(sources(editor), 'a is from outside either way, b is not').toEqual({ external: [2, 2], unknown: [1, 1] });
  });

  it('have a known source when every possible original came from the same place', () => {
    const editor = new EditorLike().pasteFromOutside('ab-ab').copy('ab').pasteFromInside('ab');
    expect(sources(editor)).toEqual({ external: [2, 2], unknown: [0, 0] });
  });

  it('have an unknown source when looking for the original goes beyond the limit', () => {
    const editor = new EditorLike().pasteFromOutside('ab').copy('ab').pasteFromInside('ab');
    expect(sources(editor, { ...NO_LIMIT, searchedChars: 10 })).toEqual({ external: [0, 0], unknown: [2, 2] });
  });
});

describe('any sequence of edits (#1146)', () => {
  /** 1 文字ごとの由来を、状態ごとに全文で持つ素朴な数え方。実装は差分だけを持つので、違う作りの 2 つを突き合わせる */
  class NaiveOrigins {
    states: Array<{ text: string; origins: CharacterOrigin[] }> = [{ text: '', origins: [] }];
    at = 0;
    readonly inserted: Partial<Record<CharacterOrigin, number>> = {};

    get now() {
      return this.states[this.at]!;
    }

    push(origins: CharacterOrigin[], text: string): void {
      this.states = [...this.states.slice(0, this.at + 1), { text, origins }];
      this.at++;
    }

    insert(origin: CharacterOrigin, changes: Change[]): void {
      let { text } = this.now;
      const origins = [...this.now.origins];
      for (const [offset, removed, added] of changes) {
        origins.splice(offset, removed, ...Array.from({ length: added.length }, () => origin));
        text = text.slice(0, offset) + added + text.slice(offset + removed);
        if (added) this.inserted[origin] = (this.inserted[origin] ?? 0) + added.length;
      }
      this.push(origins, text);
    }

    summary(): Summary {
      const entries = Object.entries(this.inserted) as [CharacterOrigin, number][];
      return Object.fromEntries(
        entries.map(([origin, inserted]) => [
          origin,
          [inserted, this.now.origins.filter((each) => each === origin).length],
        ])
      );
    }
  }

  /** 前後の共通部分を除いた 1 か所の置き換え (undo / redo を 1 件の編集として書く) */
  function difference(from: string, to: string): Change {
    let start = 0;
    while (start < Math.min(from.length, to.length) && from[start] === to[start]) start++;
    let end = 0;
    while (end < Math.min(from.length, to.length) - start && from.at(-1 - end) === to.at(-1 - end)) end++;
    return [start, from.length - start - end, to.slice(start, to.length - end)];
  }

  const step = fc.record({
    action: fc.constantFrom('type', 'cursors', 'paste', 'copy', 'delete', 'drag', 'command', 'undo', 'undo', 'redo'),
    a: fc.nat(1_000),
    b: fc.nat(1_000),
    c: fc.nat(1_000),
  });

  it('leaves exactly the characters of the answer, with the origins a full copy of every state gives', async () => {
    let undone = 0;
    await fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 60, size: 'max' }), (steps) => {
        const editor = new EditorLike();
        const naive = new NaiveOrigins();
        let pastes = 0;
        for (const { action, a, b, c } of steps) {
          const { length } = editor.content;
          const [from, to] = [a % (length + 1), b % (length + 1)].sort((x, y) => x - y) as [number, number];
          const apply = (kind: EditKindV2, origin: CharacterOrigin, changes: Change[]) => {
            editor.edit(kind, changes);
            naive.insert(origin, changes);
          };
          if (action === 'type') apply('type', 'type', [[from, 0, 'ab\n'[c % 3]!]]);
          else if (action === 'command') apply('command', 'unknown', [[from, 0, '\t']]);
          else if (action === 'delete' && to > from) apply('delete', 'type', [[from, to - from, '']]);
          else if (action === 'cursors' && to > from) {
            apply('type', 'type', [
              [to, 0, 'x'],
              [from, 0, 'x'],
            ]);
          } else if (action === 'paste') {
            // 毎回、まだ使っていない 1 文字 (一、丁、丂…) を入れる。同じ文字列が本文に残っていれば、台帳は内部と認める。
            // 番号だと、`外1` と `0;` のような断片のコピーが並んで、貼る前の本文に `外10;` ができる (#1494)
            const text = `外${String.fromCodePoint(0x4e00 + pastes++)};`;
            editor.pasteFromOutside(text, [from]);
            naive.insert('external', [[from, 0, text]]);
          } else if (action === 'copy' && to > from) {
            const text = editor.content.slice(from, to);
            const at = c % (length + 1);
            editor.copy(text).pasteFromInside(text, at);
            naive.insert('internalCopy', [[at, 0, text]]);
          } else if (action === 'drag' && to > from && to < length) {
            const text = editor.content.slice(from, to);
            const target = to + 1 + (c % (length - to));
            editor.edit('drag', [
              [target, 0, text],
              [from, to - from, ''],
            ]);
            const origins = [...naive.now.origins];
            const moved = origins.slice(from, to);
            origins.splice(target, 0, ...moved);
            origins.splice(from, to - from);
            naive.push(origins, editor.content);
          } else if (action === 'undo' || action === 'redo') {
            const direction = action === 'undo' ? -1 : 1;
            const goal = naive.states[naive.at + direction * (1 + (c % 3))]?.text;
            if (goal === undefined || goal === editor.content) continue;
            let at = naive.at + direction;
            while (naive.states[at]!.text !== goal) at += direction;
            editor.edit(action, [difference(editor.content, goal)]);
            naive.at = at;
            undone++;
          }
        }
        expect(naive.now.text).toBe(editor.content);
        expect(count(editor)).toEqual(naive.summary());
      }),
      { numRuns: 300 }
    );
    expect(undone, 'the sequences do contain undo and redo').toBeGreaterThan(1_000);
  });
});
