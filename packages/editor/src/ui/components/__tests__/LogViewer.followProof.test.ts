// @vitest-environment happy-dom
/**
 * 開いている操作ログは、EventRecorder を通らずに proof へ直接記録されたもの (署名を受け取った記録など) も、次の描き直しを
 * 待たずに行にする (`followProof`)。EventRecorder が後から同じ記録を渡しても、行は 1 つのまま (#1386)。
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { EventType, StoredEvent, TypingProof } from '@typedcode/shared';

import { LogViewer } from '../LogViewer.js';

afterEach(() => {
  document.body.innerHTML = '';
});

const event = (type: EventType, sequence: number): StoredEvent =>
  ({
    type,
    sequence,
    timestamp: sequence * 37,
    hash: `${type}-${sequence}`.padEnd(64, '0'),
    data: null,
  }) as unknown as StoredEvent;

function open(events: StoredEvent[]): { viewer: LogViewer; indexes: () => Array<string | undefined> } {
  const entries = document.createElement('div');
  document.body.appendChild(entries);
  const viewer = new LogViewer(entries, { events } as unknown as TypingProof);
  viewer.show();
  return { viewer, indexes: () => [...entries.children].map((row) => (row as HTMLElement).dataset.lastIndex) };
}

describe('LogViewer.followProof (#1386)', () => {
  it('draws the events recorded since the last row, once each', () => {
    const events = [event('humanAttestation', 0)];
    const { viewer, indexes } = open(events);
    expect(indexes()).toEqual(['0']);

    events.push(event('languageSet', 1), event('checkpointReceived', 2));
    viewer.followProof();
    viewer.followProof();
    viewer.addLogEntry(events[2]!, 2);

    expect(indexes()).toEqual(['0', '1', '2']);
  });

  it('draws nothing while the log is closed, and everything when it is opened again', () => {
    const events = [event('humanAttestation', 0)];
    const { viewer, indexes } = open(events);
    viewer.hide();

    events.push(event('checkpointReceived', 1));
    viewer.followProof();
    expect(indexes()).toEqual(['0']);

    viewer.show();
    expect(indexes()).toEqual(['0', '1']);
  });

  it('starts over with the events of the tab it is switched to', () => {
    const { viewer, indexes } = open([event('humanAttestation', 0), event('languageSet', 1)]);
    const other = [event('humanAttestation', 0)];

    viewer.setTypingProof({ events: other } as unknown as TypingProof);
    other.push(event('checkpointReceived', 1));
    viewer.followProof();

    expect(indexes()).toEqual(['0', '1']);
  });
});
