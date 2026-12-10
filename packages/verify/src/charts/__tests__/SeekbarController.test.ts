/**
 * 再生のシークバーの途中の文書が、shared の再生 (`applyReplayEventTolerant`) と同じ規則で組み立つこと (#960)。
 *
 * 独自の適用規則だった頃は、内部ペーストの監査マーカー (`rangeOffset` 無し) を `rangeOffset ?? 0` で適用して
 * 文書の先頭を壊し、`contentSnapshot` を無視していた。最後の位置だけは `proof.content` を出すので正しく、
 * 途中だけが崩れる。
 */

import { applyReplayEventTolerant, type StoredEvent } from '@typedcode/shared';
import { describe, expect, it } from 'vitest';
import { SeekbarController, type SeekbarControllerOptions } from '../SeekbarController.js';

const NO_DOM: SeekbarControllerOptions = {
  floatingSeekbar: null,
  slider: null,
  progressBar: null,
  timeDisplay: null,
  eventCountDisplay: null,
  startButton: null,
  prevButton: null,
  playButton: null,
  playIcon: null,
  nextButton: null,
  endButton: null,
  contentPreview: null,
};

let seq = 0;
function ev(fields: Partial<StoredEvent> & Pick<StoredEvent, 'type'>): StoredEvent {
  seq++;
  return {
    sequence: seq,
    timestamp: seq * 100,
    inputType: null,
    data: null,
    rangeOffset: null,
    rangeLength: null,
    range: null,
    previousHash: null,
    hash: `h${seq}`,
    description: null,
    isMultiLine: null,
    deletedLength: null,
    insertedText: null,
    insertLength: null,
    deleteDirection: null,
    selectedText: null,
    ...fields,
  } as StoredEvent;
}

/** shared の再生を先頭から index 個まで順に適用した文書 */
function sharedReplayAt(events: StoredEvent[], index: number): string {
  let content = '';
  for (const event of events.slice(0, index)) content = applyReplayEventTolerant(content, event);
  return content;
}

/** finalContent を渡さず (proof.json 単体)、最後の位置も events から組み立てさせる */
function controllerFor(events: StoredEvent[]): SeekbarController {
  const controller = new SeekbarController(NO_DOM);
  controller.initialize(events, '');
  return controller;
}

describe('SeekbarController.getContentAtIndex (#960)', () => {
  // 文書 `hello` から `lo` を内部コピーし、末尾に貼る
  const internalPaste = [
    ev({ type: 'contentChange', inputType: 'insertText', data: 'hello', rangeOffset: 0, rangeLength: 0 }),
    // 監査マーカー (editor の StaticEventListeners が記録する形。rangeOffset 無し)
    ev({ type: 'contentChange', inputType: 'insertFromInternalPaste', data: 'lo', rangeLength: 2 }),
    // 実際の貼り付け
    ev({ type: 'contentChange', inputType: 'insertFromPaste', data: 'lo', rangeOffset: 5, rangeLength: 0 }),
  ];

  it('does not apply the internal-paste audit marker to the document', () => {
    const controller = controllerFor(internalPaste);
    expect(controller.getContentAtIndex(1)).toBe('hello');
    expect(controller.getContentAtIndex(2)).toBe('hello');
    expect(controller.getContentAtIndex(3)).toBe('hellolo');
  });

  it('matches the shared replay at every index of the internal-paste sequence', () => {
    const controller = controllerFor(internalPaste);
    for (let i = 0; i <= internalPaste.length; i++) {
      expect(controller.getContentAtIndex(i), `index ${i}`).toBe(sharedReplayAt(internalPaste, i));
    }
  });

  it('replaces the document with a contentSnapshot', () => {
    const events = [
      ev({ type: 'contentChange', inputType: 'insertText', data: 'abc', rangeOffset: 0, rangeLength: 0 }),
      ev({ type: 'contentSnapshot', data: 'snapshot body' }),
      ev({ type: 'contentChange', inputType: 'insertText', data: '!', rangeOffset: 13, rangeLength: 0 }),
    ];
    const controller = controllerFor(events);
    expect(controller.getContentAtIndex(2)).toBe('snapshot body');
    expect(controller.getContentAtIndex(3)).toBe('snapshot body!');
    for (let i = 0; i <= events.length; i++) {
      expect(controller.getContentAtIndex(i), `index ${i}`).toBe(sharedReplayAt(events, i));
    }
  });

  it('locates an event without rangeOffset from its range', () => {
    const events = [
      ev({ type: 'contentChange', inputType: 'insertText', data: 'ab\ncd', rangeOffset: 0, rangeLength: 0 }),
      ev({
        type: 'contentChange',
        inputType: 'insertText',
        data: 'X',
        rangeLength: 0,
        range: { startLineNumber: 2, startColumn: 2, endLineNumber: 2, endColumn: 2 },
      }),
      ev({ type: 'contentChange', inputType: 'insertText', data: '.', rangeOffset: 6, rangeLength: 0 }),
    ];
    const controller = controllerFor(events);
    expect(controller.getContentAtIndex(2)).toBe('ab\ncXd');
    expect(controller.getContentAtIndex(3)).toBe(sharedReplayAt(events, 3));
  });
});
