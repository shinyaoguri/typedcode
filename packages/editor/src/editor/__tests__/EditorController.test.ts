/**
 * EditorController が編集ごとの composition の帰属を detector に渡すことのテスト (#720)。
 *
 * 帰属は記録と同じ `event.changes` の順に 1 件ずつ同期で決める (前の change が composition の領域を
 * 動かすため)。帰属の判定そのものは `tracking/__tests__/CompositionTracker.test.ts` が見る。
 */

import { describe, expect, it, vi } from 'vitest';
import type { ModelContentChange, ModelContentChangedEvent } from '../types.js';
import { MONACO_EDIT_REASONS } from '../../tracking/__tests__/fixtures/monacoEditReasons.js';

vi.mock('../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { EditorController } = await import('../EditorController.js');
const { OperationDetector } = await import('../../tracking/OperationDetector.js');

function change(rangeOffset: number, rangeLength: number, text: string): ModelContentChange {
  return {
    rangeOffset,
    rangeLength,
    text,
    range: {
      startLineNumber: 1,
      startColumn: rangeOffset + 1,
      endLineNumber: 1,
      endColumn: rangeOffset + 1 + rangeLength,
    },
  } as ModelContentChange;
}

/** onDidChangeModelContent だけを持つ偽の editor。`emit` で内容変更を流す。 */
function fakeEditor() {
  let listener: ((e: ModelContentChangedEvent) => void) | null = null;
  return {
    editor: {
      onDidChangeModelContent: (l: (e: ModelContentChangedEvent) => void) => {
        listener = l;
        return { dispose: () => (listener = null) };
      },
    } as never,
    emit: (changes: ModelContentChange[], event: object = {}) =>
      listener?.({ changes, isFlush: false, isUndoing: false, isRedoing: false, ...event } as ModelContentChangedEvent),
  };
}

/** attribute の呼び出し順を記録し、決めた順の帰属を返す偽の tracker。 */
function fakeTracker(attributions: Array<'none' | 'composing' | 'committed'>) {
  const calls: string[] = [];
  return {
    calls,
    tracker: {
      attach: vi.fn(),
      detach: vi.fn(),
      attribute: (c: ModelContentChange) => {
        calls.push(`attribute:${c.text}`);
        return attributions.shift() ?? 'none';
      },
    },
  };
}

describe('EditorController composition attribution (#720)', () => {
  it('passes each change attribution to the detector in recording order', () => {
    const fake = fakeEditor();
    const { calls, tracker } = fakeTracker(['composing', 'none']);
    const detector = new OperationDetector();
    const detect = vi.spyOn(detector, 'detectOperationType');
    const recorded: string[] = [];
    const controller = new EditorController({
      operationDetector: detector,
      compositionTracker: tracker as never,
      onContentChange: (event) => {
        calls.push(`record:${event.data}`);
        recorded.push(event.inputType);
      },
    });
    controller.attach(fake.editor);

    fake.emit([change(3, 0, 'にほん'), change(40, 0, 'int x = 1;')]);

    expect(detect.mock.calls.map((call) => call[2])).toEqual(['composing', 'none']);
    expect(recorded).toEqual(['insertCompositionText', 'insertReplacementText']);
    expect(calls).toEqual(['attribute:にほん', 'record:にほん', 'attribute:int x = 1;', 'record:int x = 1;']);
  });

  it('classifies without composition when no tracker is given', () => {
    const fake = fakeEditor();
    const recorded: string[] = [];
    const controller = new EditorController({
      operationDetector: new OperationDetector(),
      onContentChange: (event) => recorded.push(event.inputType),
    });
    controller.attach(fake.editor);

    fake.emit([change(3, 0, '日本')]);

    expect(recorded).toEqual(['insertReplacementText']);
  });

  it('attaches and detaches the tracker together with the controller', () => {
    const fake = fakeEditor();
    const { tracker } = fakeTracker([]);
    const controller = new EditorController({
      operationDetector: new OperationDetector(),
      compositionTracker: tracker as never,
    });

    controller.attach(fake.editor);
    controller.detach();

    expect(tracker.attach).toHaveBeenCalledWith(fake.editor);
    expect(tracker.detach).toHaveBeenCalledTimes(1);
  });
});

describe('EditorController before-change callback (#908)', () => {
  it('runs once per content change, before any change in it is recorded', () => {
    const fake = fakeEditor();
    const calls: string[] = [];
    const controller = new EditorController({
      operationDetector: new OperationDetector(),
      onContentChange: (event) => calls.push(`record:${event.data}`),
    });
    controller.setBeforeChangeCallback(() => calls.push('before'));
    controller.attach(fake.editor);

    fake.emit([change(0, 0, 'a'), change(5, 0, 'b')]);
    fake.emit([change(1, 0, 'c')]);

    expect(calls).toEqual(['before', 'record:a', 'record:b', 'before', 'record:c']);
  });

  it('stops calling once the callback is cleared with null', () => {
    const fake = fakeEditor();
    const before = vi.fn();
    const controller = new EditorController({ operationDetector: new OperationDetector() });
    controller.setBeforeChangeCallback(before);
    controller.attach(fake.editor);

    fake.emit([change(0, 0, 'a')]);
    controller.setBeforeChangeCallback(null);
    fake.emit([change(1, 0, 'b')]);

    expect(before).toHaveBeenCalledTimes(1);
  });
});

describe('EditorController pending cut (#1210)', () => {
  it('records a pending cut after the before-change callback and before any change in the event', () => {
    const fake = fakeEditor();
    const calls: string[] = [];
    const controller = new EditorController({
      operationDetector: new OperationDetector(),
      onContentChange: (event) => calls.push(`record:${event.data}`),
    });
    controller.setRecordPendingCutCallback(() => calls.push('cut'));
    controller.setBeforeChangeCallback(() => calls.push('before'));
    controller.attach(fake.editor);

    fake.emit([change(0, 0, 'a'), change(5, 0, 'b')]);

    expect(calls).toEqual(['before', 'cut', 'record:a', 'record:b']);
  });
});

describe('EditorController edit groups (#1175)', () => {
  /** 番号を 1 から順に返す供給元と、記録された edit を集める controller */
  function controllerWith(source: (() => number | undefined) | null) {
    const fake = fakeEditor();
    const events: Array<{ data: string; edit?: unknown }> = [];
    const controller = new EditorController({
      operationDetector: new OperationDetector(),
      onContentChange: (event) => events.push(event),
    });
    if (source) controller.setEditGroupSource(source);
    controller.attach(fake.editor);
    return { fake, events };
  }

  it('takes one number per content change event and stamps it on every change of that event', () => {
    let last = 0;
    const { fake, events } = controllerWith(() => ++last);

    fake.emit([change(0, 0, 'a'), change(5, 0, 'b')]);
    fake.emit([change(1, 0, 'c')]);

    expect(events.map((event) => [event.data, event.edit])).toEqual([
      ['a', { kind: 'unknown', group: 1, replacementSource: null }],
      ['b', { kind: 'unknown', group: 1, replacementSource: null }],
      ['c', { kind: 'unknown', group: 2, replacementSource: null }],
    ]);
  });

  it.each([
    ['no source is set', null],
    ['the source has no tab to number for', () => undefined],
  ])('adds no edit key when %s', (_label, source) => {
    const { fake, events } = controllerWith(source);

    fake.emit([change(0, 0, 'a')]);

    expect(events.map((event) => 'edit' in event)).toEqual([false]);
  });
});

describe('EditorController edit reasons (#1143)', () => {
  const reason = (metadata: object) => ({ detailedReasons: [{ metadata }] });
  const TYPED = reason(MONACO_EDIT_REASONS.type.metadata);
  const REPLACED_ALL = reason(MONACO_EDIT_REASONS.replaceAll.metadata);

  function setUp(attributions: Array<'none' | 'composing' | 'committed'> = []) {
    const fake = fakeEditor();
    const calls: unknown[] = [];
    const controller = new EditorController({
      operationDetector: new OperationDetector(),
      compositionTracker: fakeTracker(attributions).tracker as never,
      onContentChange: (event) => calls.push(event.edit),
    });
    controller.attach(fake.editor);
    return { fake, controller, calls };
  }

  it('records the reason that Monaco gave for the change event', () => {
    const { fake, controller, calls } = setUp();
    controller.setEditGroupSource(() => 1);

    fake.emit([change(0, 0, 'a')], TYPED);
    fake.emit([change(0, 1, '')], { isUndoing: true });

    expect(calls).toEqual([
      { kind: 'type', group: 1, replacementSource: null },
      { kind: 'undo', group: 1, replacementSource: null },
    ]);
  });

  it('records as composition only the changes that the composition tracker attributed to a conversion', () => {
    const { fake, controller, calls } = setUp(['composing', 'none']);
    controller.setEditGroupSource(() => 1);

    fake.emit([change(0, 0, 'に'), change(9, 0, 'x')], TYPED);

    expect(calls).toEqual([
      { kind: 'composition', group: 1, replacementSource: null },
      { kind: 'type', group: 1, replacementSource: null },
    ]);
  });

  it('asks for the replacement source once per replacement, before its edits and after the before-change callback', () => {
    const { fake, controller, calls } = setUp();
    controller.setEditGroupSource(() => 4);
    controller.setBeforeChangeCallback(() => calls.push('before change'));
    controller.setBeforeReplaceCallback((kind, group) => {
      calls.push([kind, group]);
      return 'pasted';
    });

    fake.emit([change(8, 1, 'xy'), change(0, 1, 'xy')], REPLACED_ALL);

    const edit = { kind: 'replaceAll', group: 4, replacementSource: 'pasted' };
    expect(calls).toEqual(['before change', ['replaceAll', 4], edit, edit]);
  });

  it('records the replacement source as unknown when nothing tells it', () => {
    const { fake, controller, calls } = setUp();
    controller.setEditGroupSource(() => 1);

    fake.emit([change(0, 1, 'xy')], REPLACED_ALL);

    expect(calls).toEqual([{ kind: 'replaceAll', group: 1, replacementSource: 'unknown' }]);
  });

  it.each([
    ['the edit is not a replacement', () => 1, TYPED],
    ['no tab numbers the edit', () => undefined, REPLACED_ALL],
  ])('does not ask for a replacement source when %s', (_label, group, event) => {
    const { fake, controller } = setUp();
    const beforeReplace = vi.fn(() => 'typed' as const);
    controller.setEditGroupSource(group);
    controller.setBeforeReplaceCallback(beforeReplace);

    fake.emit([change(0, 1, 'xy')], event);

    expect(beforeReplace).not.toHaveBeenCalled();
  });
});
