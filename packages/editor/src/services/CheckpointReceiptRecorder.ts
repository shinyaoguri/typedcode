/**
 * CheckpointReceiptRecorder - 署名 cp を受け取ったことを、いつチェーンに記録するかを決める (#1147、ADR-0068 決定 5)
 *
 * `checkpointReceived` は「このイベントは、その署名の発行より後に記録された」という時刻の下界になる。署名が届くたびに
 * 記録すればよいわけではない。正直な記録が検証で落ちたり、時刻の証拠が弱まったりしない時だけ記録する:
 *
 * - **署名の待ち行列に続きがある応答は数えない**。通信が戻ると溜まった cp がまとめて署名されるので、最後の 1 件だけを
 *   記録する (途中の受領は、最後の受領より弱いことしか言わない)
 * - **export の最後の cp の受領は記録しない**。提出した後に、署名で覆われない末尾ができる
 * - **署名を付けた状態の保存が済んでから記録する**。イベントは確定と同時に保存されるが (不変条件 5)、cp の署名は後から
 *   まとめて保存される。先に記録すると、読み直した後に「受領だけがあって署名の無い」状態になり、取り直した署名が記録と
 *   食い違う。保存できなければ記録しない
 * - **最後の cp から 20 秒 (cp を作る間隔) を過ぎた受領は、次の cp を作った後まで待つ**。長い無操作の後の受領だけが末尾に付くと、署名で
 *   挟まれていない区間の上限を超える。手元に持つのは最新の 1 件だけで、次の cp ができる前に終わったら記録しない
 *
 * 1 つの署名 cp に 1 件しか記録しないことと、受領が cp の契機にならないことは `TypingProof` が守る。記録しなかった受領は
 * 下界が 1 つ減るだけで、検証は落ちない。1 タブに 1 つで、`SignedCheckpointService` が呼び、破棄も連動する。
 */

import type { TypingProof } from '@typedcode/shared';
import type { AnySignedCheckpointEnvelope } from './SignedCheckpointService.js';

/**
 * cp を作ってから、待っていた受領を記録するまでの時間 (ms)。cp を作ったイベントの記録を抜け、時計がその時刻を過ぎるのに
 * 足りればよい (時計の刻みが 1ms のブラウザがある。`TypingProof.canRecordCheckpointReceipt`)
 */
const RELEASE_DELAY_MS = 10;

export interface CheckpointReceiptRecorderOptions {
  typingProof: Pick<
    TypingProof,
    'canRecordCheckpointReceipt' | 'contradictsCheckpointReceipt' | 'isExportCheckpoint' | 'recordCheckpointReceived'
  >;
  /** タブのいまの状態の保存を頼み、済むまで待つ。保存できなければ false */
  whenSaved: () => Promise<boolean>;
}

export class CheckpointReceiptRecorder {
  private readonly typingProof: CheckpointReceiptRecorderOptions['typingProof'];
  private readonly whenSaved: () => Promise<boolean>;
  /** まだ記録していない最新の受領。`saved` は、署名を付けた状態の保存が済んだか */
  private held: { envelope: AnySignedCheckpointEnvelope; saved: boolean } | null = null;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: CheckpointReceiptRecorderOptions) {
    this.typingProof = options.typingProof;
    this.whenSaved = options.whenSaved;
  }

  /** チェーンにある受領の記録と食い違う envelope か。食い違うものは cp に付けない */
  contradicts(envelope: AnySignedCheckpointEnvelope): boolean {
    return this.typingProof.contradictsCheckpointReceipt(envelope);
  }

  /** 署名を cp に付けた直後に呼ぶ。`remaining` は、署名の待ち行列に残る cp の数 */
  onSigned(envelope: AnySignedCheckpointEnvelope, remaining: number): void {
    if (this.disposed || remaining > 0) return;
    if (this.typingProof.isExportCheckpoint(envelope.payload.eventIndex)) return;
    const receipt = { envelope, saved: false };
    this.held = receipt;
    void this.whenSaved().then((saved) => {
      // 待っている間に新しい受領に置き換わったか、破棄した
      if (this.held !== receipt) return;
      if (!saved) {
        this.held = null;
        return;
      }
      receipt.saved = true;
      this.release();
    });
  }

  /** 新しい cp を作ったときに、その cp を作った記録の途中で呼ばれる。待っていた受領を、記録が終わってから足す */
  onCheckpointCreated(): void {
    if (!this.held || this.releaseTimer) return;
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      this.release();
    }, RELEASE_DELAY_MS);
  }

  dispose(): void {
    this.disposed = true;
    this.held = null;
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
  }

  /** 待っている受領を、いま記録してよければ記録する。よくなければ次の cp まで持ち続ける */
  private release(): void {
    if (!this.held?.saved || !this.typingProof.canRecordCheckpointReceipt()) return;
    const { envelope } = this.held;
    this.held = null;
    this.typingProof.recordCheckpointReceived(envelope).catch((error: unknown) => {
      // 記録できなくても署名は付いている。下界が 1 つ減るだけなので、署名の連鎖も記録も止めない
      console.error('[CheckpointReceiptRecorder] Failed to record a checkpoint receipt:', error);
    });
  }
}
