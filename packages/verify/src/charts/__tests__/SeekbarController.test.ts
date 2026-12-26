/**
 * 再生のシークバーの途中の文書が、検証の内容再生と同じ規則で組み立つこと (#960)。
 *
 * 独自の適用規則だった頃は、内部ペーストの監査マーカー (`rangeOffset` 無し) を `rangeOffset ?? 0` で適用して
 * 文書の先頭を壊し、`contentSnapshot` を無視していた。最後の位置だけは `proof.content` を出すので正しく、
 * 途中だけが崩れる。
 */

import { verifyContentReplay, type StoredEvent } from '@typedcode/shared';
import { openReplay } from '@typedcode/verifier/replay';
import { describe, expect, it } from 'vitest';
import { SeekbarController, type SeekbarControllerOptions } from '../SeekbarController.js';
import { frozenProof, replayOf } from './fixtures/replayOf.js';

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

/** 検証の内容再生 (shared の `verifyContentReplay`) を先頭から index 件まで回した文書 */
function sharedReplayAt(events: StoredEvent[], index: number): string {
  return verifyContentReplay(events.slice(0, index), '').reconstructedContent ?? '';
}

/** finalContent を渡さず (proof.json 単体)、最後の位置も events から組み立てさせる */
function controllerFor(events: StoredEvent[]): SeekbarController {
  const controller = new SeekbarController(NO_DOM);
  controller.initialize(events, replayOf(events, ''), '');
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

  // 公開 API を Node から呼んだ結果と、検証 Web のシークバーが同じ index で同じ本文を出す (#812 受け入れ条件 5。
  // 実物の画面との一致は E2E の verify-web-seekbar.spec.ts)
  it.each([
    'casual-anchored',
    'exam-v2',
    'typing-proof-1/session',
    'typing-proof-1/exam',
    'typing-proof-2/casual',
    'typing-proof-2/session',
  ])('gives the document of the public replay API at every index of the frozen proof %s', (name) => {
    const proof = frozenProof(name);
    const events = proof.proof.events;
    const opened = openReplay(frozenProof(name));
    if (opened.status !== 'opened') throw new Error(opened.code);
    const controller = new SeekbarController(NO_DOM);
    controller.initialize(events, replayOf(events, proof.content), proof.content);

    expect(events.length).toBeGreaterThan(5);
    for (let index = 0; index <= events.length; index++) {
      expect(opened.replay.at(index), `index ${index}`).toEqual({
        status: 'exact',
        position: index,
        content: controller.getContentAtIndex(index),
      });
    }
  });
});
