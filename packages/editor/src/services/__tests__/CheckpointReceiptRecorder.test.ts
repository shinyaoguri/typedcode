/**
 * 署名 cp の受領を、いつ記録するか (#1147)。
 *
 * 記録してよいかの判定 (`canRecordCheckpointReceipt`) と記録そのものは `TypingProof` が持つので、ここでは答えを切り替え
 * られる控えを渡し、待つ・置き換える・捨てるの規則だけを見る。本物の記録・保存・検証器を通した例は
 * `ui/tabs/__tests__/TabManager.checkpointReceipts.test.ts`。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckpointReceiptRecorder } from '../CheckpointReceiptRecorder.js';
import type { AnySignedCheckpointEnvelope } from '../SignedCheckpointService.js';

/** `checkpointIndex` 番目の署名 cp (イベントは 100 件ごと) */
const envelope = (checkpointIndex: number): AnySignedCheckpointEnvelope =>
  ({ payload: { checkpointIndex, eventIndex: checkpointIndex * 100 } }) as unknown as AnySignedCheckpointEnvelope;

function setup() {
  const recorded: number[] = [];
  const saves: Array<(saved: boolean) => void> = [];
  const proof = { mayRecord: true, exportCheckpoints: [] as number[] };
  const recorder = new CheckpointReceiptRecorder({
    typingProof: {
      canRecordCheckpointReceipt: () => proof.mayRecord,
      isExportCheckpoint: (eventIndex) => proof.exportCheckpoints.includes(eventIndex),
      contradictsCheckpointReceipt: () => false,
      recordCheckpointReceived: async (received) => {
        recorded.push((received as AnySignedCheckpointEnvelope).payload.checkpointIndex);
        return null;
      },
    },
    whenSaved: () => new Promise((settle) => saves.push(settle)),
  });
  /** `n` 回目に頼んだ保存の結果を返す */
  const finishSave = async (n: number, saved = true): Promise<void> => {
    saves[n]!(saved);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { recorder, recorded, saves, proof, finishSave };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('CheckpointReceiptRecorder (#1147)', () => {
  it('records a receipt only after the signature has been saved', async () => {
    const { recorder, recorded, finishSave } = setup();
    recorder.onSigned(envelope(0), 0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recorded).toEqual([]);
    await finishSave(0);
    expect(recorded).toEqual([0]);
  });

  it('drops the receipt when the signature could not be saved', async () => {
    const { recorder, recorded, finishSave } = setup();
    recorder.onSigned(envelope(0), 0);
    await finishSave(0, false);
    recorder.onCheckpointCreated();
    await vi.runAllTimersAsync();
    expect(recorded).toEqual([]);
  });

  it('ignores a signature while more checkpoints are waiting to be signed', async () => {
    const { recorder, saves } = setup();
    recorder.onSigned(envelope(0), 2);
    recorder.onSigned(envelope(1), 1);
    expect(saves).toHaveLength(0);
    recorder.onSigned(envelope(2), 0);
    expect(saves).toHaveLength(1);
  });

  it('ignores the signature of the last checkpoint of an export', () => {
    const { recorder, saves, proof } = setup();
    proof.exportCheckpoints = [100];
    recorder.onSigned(envelope(1), 0);
    expect(saves).toHaveLength(0);
  });

  it('holds a late receipt until the next checkpoint is created', async () => {
    const { recorder, recorded, proof, finishSave } = setup();
    proof.mayRecord = false;
    recorder.onSigned(envelope(0), 0);
    await finishSave(0);
    expect(recorded).toEqual([]);

    proof.mayRecord = true;
    recorder.onCheckpointCreated();
    await vi.runAllTimersAsync();
    expect(recorded).toEqual([0]);
  });

  it('keeps holding a late receipt through a checkpoint after which nothing may be appended', async () => {
    const { recorder, recorded, proof, finishSave } = setup();
    proof.mayRecord = false;
    recorder.onSigned(envelope(0), 0);
    await finishSave(0);
    recorder.onCheckpointCreated();
    await vi.runAllTimersAsync();
    expect(recorded).toEqual([]);

    proof.mayRecord = true;
    recorder.onCheckpointCreated();
    await vi.runAllTimersAsync();
    expect(recorded).toEqual([0]);
  });

  it('holds only the newest of the late receipts', async () => {
    const { recorder, recorded, proof, finishSave } = setup();
    proof.mayRecord = false;
    recorder.onSigned(envelope(0), 0);
    await finishSave(0);
    recorder.onSigned(envelope(1), 0);
    await finishSave(1);

    proof.mayRecord = true;
    recorder.onCheckpointCreated();
    await vi.runAllTimersAsync();
    expect(recorded).toEqual([1]);
  });

  it('keeps the newer receipt when the save of the one it replaced fails', async () => {
    const { recorder, recorded, finishSave } = setup();
    recorder.onSigned(envelope(0), 0);
    recorder.onSigned(envelope(1), 0);
    await finishSave(0, false);
    await finishSave(1);
    expect(recorded).toEqual([1]);
  });

  it('does not record a held receipt twice', async () => {
    const { recorder, recorded, finishSave } = setup();
    recorder.onSigned(envelope(0), 0);
    recorder.onCheckpointCreated();
    await finishSave(0);
    recorder.onCheckpointCreated();
    await vi.runAllTimersAsync();
    expect(recorded).toEqual([0]);
  });

  it.each([
    ['while the save is running', async (_finishSave: (n: number) => Promise<void>) => {}],
    ['while the receipt is held', (finishSave: (n: number) => Promise<void>) => finishSave(0)],
  ])('records nothing after it is disposed %s', async (_when, before) => {
    const { recorder, recorded, saves, proof, finishSave } = setup();
    proof.mayRecord = false;
    recorder.onSigned(envelope(0), 0);
    await before(finishSave);
    recorder.onCheckpointCreated();
    recorder.dispose();

    proof.mayRecord = true;
    recorder.onSigned(envelope(1), 0);
    for (const settle of saves) settle(true);
    recorder.onCheckpointCreated();
    await vi.runAllTimersAsync();
    expect(recorded).toEqual([]);
  });
});
