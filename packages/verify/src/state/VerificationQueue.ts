/**
 * VerificationQueue - 検証キュー管理
 * 複数ファイルの検証を 1 本の Worker で 1 件ずつ処理し、進捗を通知する。
 *
 * - 待ち行列はイベント数の少ない順 (同数は到着順)。重い proof の後ろで軽い proof の結果が待たされないため (#331)。
 *   処理中の 1 件は動かさない
 * - 項目ごとに `cancel` (未検証のまま止める。`onCancelled` を呼ぶ) と `remove` (ファイルを消したとき。
 *   コールバックは呼ばず per-item の状態も消す) ができる。処理中の項目は Worker を terminate して作り直す
 *   (Worker は 1 本なので他の項目を巻き込まない)
 * - パース済みの proof は完了 (result / error / cancel / remove) で手放す。再検証 (`reverifyWithManifest` /
 *   `requeue`) は呼び出し側がタブの持つ proof を渡す (タブは表示のために元から proof を持っている)
 * - Worker から遅れて届いたメッセージ (作り直す前の Worker のもの・処理中でない id のもの) は捨てる
 * - Worker 自体の障害 (`onerror`・構築の失敗) では、その個体を terminate して捨て、処理中の項目を
 *   エラーにし、次の項目は新しい Worker で処理する。障害が続けば待ち項目をエラーで終える (#700)
 * - 提出物 (ZIP・JSON 単体) は Worker が読む (`readSubmission`。#1264)。読めた提出物は Worker が持ち、その proof の項目
 *   (`QueueItem.submission`) は proof を送らずに提出物の位置で指す。Worker を作り直したら新しい Worker は提出物を持たないので、
 *   proof を送って proof 1 件の入口で検証させる。読み込みの途中で Worker を作り直したら、新しい Worker に読ませ直す。
 *   提出物の項目がすべて済んだら (`endSubmission` の後)、Worker に提出物を手放させる
 * - 一括の読み込みの間は次の検証を始めない (`setHeld`)。読み込みも同じ 1 本の Worker が行うので、間に検証を挟むと、画面に出る
 *   (サイドバーと提出物の一覧) のが、ほとんどの検証の済んだ後になる (#1443)
 */

import type {
  QueueItem,
  ProofFile,
  SubmissionRef,
  VerificationResultData,
  VerificationMode,
  WorkerRequestMessage,
  WorkerResponseMessage,
  ProgressDetails,
} from '../types.js';
import type { ExamPackageManifest } from '@typedcode/shared';
import type { SubmissionInput } from '@typedcode/verifier';
import type { SubmissionFormat, SubmissionReading } from '../services/submissionReading.js';
import type { WorkerRequest, WorkerResponse } from '../workers/verificationWorkerCore.js';

export interface ProgressCallbackParams {
  id: string;
  progress: number;
  details: ProgressDetails;
}

export type ProgressCallback = (params: ProgressCallbackParams) => void;
export type CompleteCallback = (id: string, result: VerificationResultData) => void;
export type ErrorCallback = (id: string, error: string) => void;
export type CancelledCallback = (id: string) => void;

/** 待ち行列・処理中の 1 件。proof 本体は parsedDataMap に置く (rawData の写しは持たない)。 */
interface QueueEntry {
  id: string;
  filename: string;
  /** 並べ替えの重み = proof のイベント数。 */
  weight: number;
}

/** Worker に読ませている途中の提出物。Worker を作り直したら同じバイト列を読ませ直す */
interface PendingRead {
  input: SubmissionInput;
  format: SubmissionFormat;
  resolve: (read: { id: string; reading: SubmissionReading }) => void;
  reject: (error: Error) => void;
}

/** 並べ替えの重み。イベント数 (proof の形が壊れていれば 0 = 先に回して早く error を返す)。 */
function eventCount(proofData: ProofFile): number {
  const events = proofData?.proof?.events;
  return Array.isArray(events) ? events.length : 0;
}

/**
 * 応答 (result / error) を 1 件も返せないまま Worker 自体の障害が続いてよい回数。これに達したら
 * 処理中と待ち行列の項目をすべてエラーで終える (#700)。モジュールの読み込み失敗のように作り直しても
 * 直らない障害で、項目の数だけ Worker を作り直し続けないため。一過性の障害は 1〜2 回の作り直しで
 * 抜けられるよう、1 ではなく小さい数にする。到達後に新しく enqueue された項目は、カウンタを戻さないので
 * 新しい Worker を 1 本だけ試し、それも障害ならその時点の項目をすべてエラーで終える (利用者の操作 1 回に
 * Worker 1 本で、自動の無限再試行にはならない)。
 */
export const MAX_CONSECUTIVE_WORKER_FAILURES = 3;

export class VerificationQueue {
  private queue: QueueEntry[] = [];
  private processing: QueueEntry | null = null;
  private worker: Worker | null = null;
  private isProcessing = false;
  private mode: VerificationMode = 'full';
  /** 応答を返せないまま続いた Worker 障害の回数 (Worker が result / error を返せば 0 に戻す)。 */
  private consecutiveWorkerFailures = 0;

  /** 次の検証を始めずに待つか (`setHeld`) */
  private isHeld: () => boolean = () => false;

  private onProgressCallback: ProgressCallback | null = null;
  private onCompleteCallback: CompleteCallback | null = null;
  private onErrorCallback: ErrorCallback | null = null;
  private onCancelledCallback: CancelledCallback | null = null;

  // 待ち行列・処理中の項目のパース済みデータ (完了で手放す)
  private parsedDataMap: Map<string, ProofFile> = new Map();
  private modeMap: Map<string, VerificationMode> = new Map();
  // 試験モード (ADR-0006): grader が後から読み込んだ問題パッケージ (per item)
  private manifestMap: Map<string, ExamPackageManifest> = new Map();
  /** 項目 ID -> exam-package@2 (JSON.parse した値。`manifestMap` とは同時に持たない。#941) */
  private sealedExamPackageMap: Map<string, unknown> = new Map();

  /**
   * 項目 ID -> Worker が読んだ提出物の位置 (#1264)。完了しても残す (並べ直し・再検証も、Worker がまだ持っていればその提出物で
   * 検証する)。`remove` で消す
   */
  private submissionMap: Map<string, SubmissionRef> = new Map();
  /** いまの Worker が持っている提出物 (読み込みの ID)。Worker を捨てたら空にする */
  private heldSubmissions: Set<string> = new Set();
  /** 提出物ごとの、まだ済んでいない項目 (読み込みの ID -> 項目 ID)。読めた提出物ごとに作り、手放したら消す */
  private pendingBySubmission: Map<string, Set<string>> = new Map();
  /** 項目をすべて渡し終えた提出物 (`endSubmission`)。済んでいない項目が無くなったら手放す */
  private endedSubmissions: Set<string> = new Set();
  /** Worker に読ませている途中の提出物 (読み込みの ID -> 読み込み) */
  private pendingReads: Map<string, PendingRead> = new Map();
  private readCount = 0;

  /**
   * Workerを初期化
   */
  initialize(): void {
    if (this.worker) return;

    const worker = new Worker(new URL('../workers/verificationWorker.ts', import.meta.url), { type: 'module' });

    // 作り直す前の Worker から遅れて届いたものは捨てる (cancel / remove 直後のメッセージ対策)。
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      if (worker !== this.worker) return;
      const msg = event.data;
      if (msg.type === 'read-result' || msg.type === 'read-error') this.handleReadMessage(msg);
      else this.handleWorkerMessage(msg);
    };

    // Worker 自体の障害。読み込みに失敗した Worker は後続の要求にも応答しないので、使い回さない。
    worker.onerror = (error) => {
      if (worker !== this.worker) return;
      console.error('[VerificationQueue] Worker error:', error);
      this.handleWorkerFailure(`Worker error: ${error.message}`);
    };

    this.worker = worker;
  }

  /**
   * デフォルト検証モードを設定 (個別 enqueue で上書き可)
   */
  setMode(mode: VerificationMode): void {
    this.mode = mode;
  }

  /** `isHeld` が true の間は、処理中の 1 件だけを終え、次を始めない。false に戻ったら `resume` を呼ぶ */
  setHeld(isHeld: () => boolean): void {
    this.isHeld = isHeld;
  }

  /** 待っている項目があれば始める */
  resume(): void {
    if (!this.isProcessing) this.processNext();
  }

  /**
   * キューにアイテムを追加。modeOverride で個別アイテムのモードを指定可
   */
  enqueue(item: QueueItem, modeOverride?: VerificationMode): void {
    // JSONをパースして保存
    let proofData: ProofFile;
    try {
      proofData = JSON.parse(item.rawData) as ProofFile;
    } catch (error) {
      // JSON.parse の例外は原文 (答案) の断片を文言に含むので、console に渡さない (#1337)
      console.error(`[VerificationQueue] The proof is not valid JSON (id ${item.id}, ${item.rawData.length} chars)`);
      this.onErrorCallback?.(item.id, `JSON parse error: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.modeMap.set(item.id, modeOverride ?? this.mode);
    if (item.submission) this.submissionMap.set(item.id, item.submission);
    else this.submissionMap.delete(item.id);
    this.schedule(item.id, item.filename, proofData);
  }

  /**
   * 提出物 (ZIP・JSON 単体のバイト列か、フォルダのファイルの一覧) を Worker に読ませる (#1264 / #1281)。読めた提出物は Worker が持ち、返す `id` を `QueueItem.submission` で指す。
   * 読めなかった提出物も resolve する (`reading.status: 'unreadable'`)。reject するのは、Worker が読み込みの途中で例外を
   * 返したときと、Worker の障害が続いて読ませる Worker が無くなったときだけ
   */
  readSubmission(
    input: SubmissionInput,
    format: SubmissionFormat
  ): Promise<{ id: string; reading: SubmissionReading }> {
    const id = `submission-${++this.readCount}`;
    return new Promise((resolve, reject) => {
      this.pendingReads.set(id, { input, format, resolve, reject });
      if (this.ensureWorker()) this.postRead(id);
    });
  }

  /**
   * Worker が読んだ提出物の proof を、すべて `enqueue` し終えた (#1264)。その項目がすべて済んだら Worker に提出物を手放させる
   * (済んでいなければ、最後の項目が済んだとき)
   */
  endSubmission(id: string): void {
    if (!this.pendingBySubmission.has(id)) return;
    this.endedSubmissions.add(id);
    this.releaseSubmissionIfDone(id);
  }

  /**
   * 試験モード (ADR-0006): 既に読み込み済みの proof を、後から渡された問題パッケージ
   * (.tcexam) で再検証する。キューは完了した proof を手放しているので、呼び出し側 (タブ) の proof を渡す。
   */
  reverifyWithManifest(id: string, manifest: ExamPackageManifest, proofData: ProofFile): void {
    this.manifestMap.set(id, manifest);
    this.sealedExamPackageMap.delete(id);
    this.schedule(id, '', proofData);
  }

  /** `reverifyWithManifest` の exam-package@2 版 (#941)。形は呼び出し側が確かめ済みで、束縛の検証は shared の仕様の入口が行う。 */
  reverifyWithSealedExamPackage(id: string, examPackage: unknown, proofData: ProofFile): void {
    this.sealedExamPackageMap.set(id, examPackage);
    this.manifestMap.delete(id);
    this.schedule(id, '', proofData);
  }

  /**
   * キャンセルした項目を並べ直す (再検証)。モードは**いまの既定**を使う (重い full をキャンセルし、
   * fast に切り替えてから再検証する、という逃げ道のため)。問題パッケージは読み込み済みなら引き続き使う。
   */
  requeue(id: string, proofData: ProofFile): void {
    this.modeMap.set(id, this.mode);
    this.schedule(id, '', proofData);
  }

  /**
   * 項目の検証をやめ、`onCancelled` を呼ぶ。待ち行列にあれば外し、処理中なら Worker を作り直して次へ進む。
   * どちらにも無い id は何もしない (false を返す)。
   */
  cancel(id: string): boolean {
    if (!this.detach(id)) return false;
    this.onCancelledCallback?.(id);
    return true;
  }

  /**
   * 項目をキューから消す (ファイルを一覧から消したとき)。外し方は `cancel` と同じで、コールバックは
   * 呼ばず、その id の per-item 状態 (モード・問題パッケージ) も消す。
   */
  remove(id: string): void {
    this.detach(id);
    this.parsedDataMap.delete(id);
    this.modeMap.delete(id);
    this.manifestMap.delete(id);
    this.sealedExamPackageMap.delete(id);
    this.submissionMap.delete(id);
  }

  /** proof を parsedDataMap に置き、イベント数の少ない順の位置に挿入する。処理中でなければ始める。 */
  private schedule(id: string, filename: string, proofData: ProofFile): void {
    this.parsedDataMap.set(id, proofData);
    const submission = this.submissionMap.get(id);
    if (submission) this.pendingBySubmission.get(submission.id)?.add(id);
    // 同じ id が待ち行列に残っていれば置き換える (同じ proof を 2 回検証しない)
    this.queue = this.queue.filter((entry) => entry.id !== id);
    const entry: QueueEntry = { id, filename, weight: eventCount(proofData) };
    const at = this.queue.findIndex((queued) => queued.weight > entry.weight);
    if (at === -1) this.queue.push(entry);
    else this.queue.splice(at, 0, entry);

    this.resume();
  }

  /**
   * 待ち行列・処理中から id を外す。処理中なら Worker を terminate して作り直し、次へ進む。
   * 外したものがあれば true。
   */
  private detach(id: string): boolean {
    const before = this.queue.length;
    this.queue = this.queue.filter((entry) => entry.id !== id);
    const wasWaiting = this.queue.length !== before;
    const wasProcessing = this.processing?.id === id;

    if (wasProcessing) {
      this.discardWorker();
      this.finishProcessing();
      this.resumeReads();
    } else if (wasWaiting) {
      this.parsedDataMap.delete(id);
      this.settleSubmissionItem(id);
    }
    return wasWaiting || wasProcessing;
  }

  /**
   * いまの Worker を terminate して参照を捨てる。次の項目は `processNext` が新しい Worker で処理する。新しい Worker は提出物を
   * 持たないので、その項目は proof を送って検証させる
   */
  private discardWorker(): void {
    this.worker?.terminate();
    this.worker = null;
    this.heldSubmissions.clear();
  }

  /** Worker が無ければ作る。作れなければ Worker の障害として扱い、false を返す */
  private ensureWorker(): boolean {
    if (this.worker) return true;
    try {
      this.initialize();
      return true;
    } catch (error) {
      console.error('[VerificationQueue] Failed to create worker:', error);
      this.handleWorkerFailure(`Worker error: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** 読み込みを Worker に送る。バイト列は移さず写す (Worker を作り直したら読ませ直すので、手元に残す) */
  private postRead(id: string): void {
    const read = this.pendingReads.get(id);
    if (!read || !this.worker) return;
    const request: WorkerRequest = { type: 'read', id, input: read.input, format: read.format };
    this.worker.postMessage(request);
  }

  /** 読み込みの途中で Worker を作り直したら、途中の読み込みを新しい Worker に読ませ直す */
  private resumeReads(): void {
    if (this.pendingReads.size === 0 || !this.ensureWorker()) return;
    for (const id of this.pendingReads.keys()) this.postRead(id);
  }

  /** 途中の読み込みをすべて reject する (Worker の障害が続いたとき・キューを終えたとき) */
  private rejectReads(reason: string): void {
    const reads = [...this.pendingReads.values()];
    this.pendingReads.clear();
    for (const read of reads) read.reject(new Error(reason));
  }

  /** Worker からの読み込みの結果。読めた提出物は、いまの Worker が持つ */
  private handleReadMessage(msg: Extract<WorkerResponse, { type: 'read-result' | 'read-error' }>): void {
    const read = this.pendingReads.get(msg.id);
    if (!read) return;
    this.pendingReads.delete(msg.id);
    // 応答を返せた Worker は動いている。連続障害の数え直し。
    this.consecutiveWorkerFailures = 0;
    if (msg.type === 'read-error') {
      read.reject(new Error(msg.error));
      return;
    }
    if (msg.reading.status === 'readable') {
      this.heldSubmissions.add(msg.id);
      this.pendingBySubmission.set(msg.id, new Set());
    }
    read.resolve({ id: msg.id, reading: msg.reading });
  }

  /** 項目が済んだ (結果・エラー・キャンセル・削除)。その提出物の項目がすべて済んでいれば、Worker に提出物を手放させる */
  private settleSubmissionItem(id: string): void {
    const submission = this.submissionMap.get(id);
    if (!submission) return;
    this.pendingBySubmission.get(submission.id)?.delete(id);
    this.releaseSubmissionIfDone(submission.id);
  }

  private releaseSubmissionIfDone(id: string): void {
    if (!this.endedSubmissions.has(id) || (this.pendingBySubmission.get(id)?.size ?? 0) > 0) return;
    this.endedSubmissions.delete(id);
    this.pendingBySubmission.delete(id);
    if (this.heldSubmissions.delete(id)) {
      const request: WorkerRequest = { type: 'forget', id };
      this.worker?.postMessage(request);
    }
  }

  /**
   * Worker 自体の障害。個体を捨て、処理中の項目を 1 度だけエラーにして次へ進む。障害の連続が上限に
   * 達したら、処理中と待ち行列の項目をすべてエラーで終える (Worker をそれ以上作らない)。
   */
  private handleWorkerFailure(reason: string): void {
    this.discardWorker();
    this.consecutiveWorkerFailures++;

    if (this.consecutiveWorkerFailures >= MAX_CONSECUTIVE_WORKER_FAILURES) {
      this.failAll(reason);
      this.rejectReads(reason);
      return;
    }
    if (this.processing) {
      const { id } = this.processing;
      this.finishProcessing();
      this.onErrorCallback?.(id, reason);
    }
    this.resumeReads();
  }

  /** 処理中と待ち行列の項目をすべてエラーで終える (Worker 障害が続いたとき)。 */
  private failAll(reason: string): void {
    const entries = [...(this.processing ? [this.processing] : []), ...this.queue];
    this.queue = [];
    this.processing = null;
    this.isProcessing = false;
    for (const { id } of entries) {
      this.parsedDataMap.delete(id);
      this.settleSubmissionItem(id);
    }
    for (const [index, { id }] of entries.entries()) {
      this.onErrorCallback?.(
        id,
        index === 0 ? reason : `${reason} (verification worker failed repeatedly; not verified)`
      );
    }
  }

  /** 処理中の項目を終え (proof を手放し)、次へ進む。 */
  private finishProcessing(): void {
    if (this.processing) this.release(this.processing.id);
    this.processing = null;
    this.processNext();
  }

  /** 完了した項目の proof を手放す。同じ id が並べ直されて待っていれば残す。 */
  private release(id: string): void {
    if (this.queue.some((entry) => entry.id === id)) return;
    this.parsedDataMap.delete(id);
    this.settleSubmissionItem(id);
  }

  /**
   * 次のアイテムを処理
   */
  private processNext(): void {
    const next = this.isHeld() ? undefined : this.queue.shift();
    if (!next) {
      this.isProcessing = false;
      this.processing = null;
      return;
    }

    this.isProcessing = true;
    this.processing = next;

    const proofData = this.parsedDataMap.get(next.id);
    if (!proofData) {
      this.processing = null;
      this.onErrorCallback?.(next.id, 'Proof data not found');
      this.processNext();
      return;
    }

    if (!this.ensureWorker()) return;

    // Worker が提出物を持っていれば、proof を送らずにその位置で指す (#1264)
    const submission = this.submissionMap.get(next.id);
    const held = submission !== undefined && this.heldSubmissions.has(submission.id);
    const message: WorkerRequestMessage = {
      type: 'verify',
      id: next.id,
      ...(held ? { submission } : { proofData }),
      mode: this.modeMap.get(next.id) ?? this.mode,
      manifest: this.manifestMap.get(next.id),
      sealedExamPackage: this.sealedExamPackageMap.get(next.id),
    };

    this.worker!.postMessage(message);
  }

  /**
   * Workerからのメッセージを処理
   */
  private handleWorkerMessage(msg: WorkerResponseMessage): void {
    // 処理中でない id のメッセージ (キャンセル済み・消した項目の遅延メッセージ) は捨てる
    if (msg.id !== this.processing?.id) return;
    // 応答を返せた Worker は動いている。連続障害の数え直し。
    if (msg.type === 'result' || msg.type === 'error') this.consecutiveWorkerFailures = 0;

    switch (msg.type) {
      case 'progress':
        if (msg.current !== undefined && msg.total !== undefined && msg.phase) {
          const progress = Math.round((msg.current / msg.total) * 100);
          const details: ProgressDetails = {
            phase: msg.phase,
            current: msg.current,
            total: msg.total,
            totalEvents: msg.totalEvents,
          };
          try {
            this.onProgressCallback?.({
              id: msg.id,
              progress,
              details,
            });
          } catch (error) {
            console.error('[VerificationQueue] Error in onProgressCallback:', error);
          }
        }
        break;

      case 'result':
        // proof を手放して次へ進めてから (キューの状態を更新してから) コールバックを呼ぶ。
        // 結果表示に要る proof はタブ (VerifyTabState.proofData) が持っている。
        this.finishProcessing();
        if (msg.result) {
          try {
            this.onCompleteCallback?.(msg.id, msg.result);
          } catch (error) {
            console.error('[VerificationQueue] Error in onCompleteCallback:', error);
          }
        }
        break;

      case 'error':
        this.finishProcessing();
        this.onErrorCallback?.(msg.id, msg.error ?? 'Unknown error');
        break;
    }
  }

  /**
   * キューの長さを取得（処理中のアイテムは含まない）
   */
  getQueueLength(): number {
    return this.queue.length;
  }

  /**
   * 現在処理中のアイテムを取得
   */
  getCurrentProcessing(): Pick<QueueItem, 'id' | 'filename'> | null {
    return this.processing ? { id: this.processing.id, filename: this.processing.filename } : null;
  }

  /**
   * 処理中かどうかを取得
   */
  isCurrentlyProcessing(): boolean {
    return this.isProcessing;
  }

  /**
   * 進捗コールバックを設定
   */
  setOnProgress(callback: ProgressCallback): void {
    this.onProgressCallback = callback;
  }

  /**
   * 完了コールバックを設定
   */
  setOnComplete(callback: CompleteCallback): void {
    this.onCompleteCallback = callback;
  }

  /**
   * エラーコールバックを設定
   */
  setOnError(callback: ErrorCallback): void {
    this.onErrorCallback = callback;
  }

  /**
   * キャンセルのコールバックを設定 (`cancel` で外したときに呼ぶ。`remove` では呼ばない)
   */
  setOnCancelled(callback: CancelledCallback): void {
    this.onCancelledCallback = callback;
  }

  /**
   * キューをクリア
   */
  clear(): void {
    const waiting = this.queue;
    this.queue = [];
    for (const { id } of waiting) this.settleSubmissionItem(id);
    this.parsedDataMap.clear();
    this.modeMap.clear();
    this.manifestMap.clear();
    this.sealedExamPackageMap.clear();
    // 処理中のアイテムはそのまま完了を待つ
  }

  /**
   * Workerを終了
   */
  terminate(): void {
    this.discardWorker();
    this.queue = [];
    this.parsedDataMap.clear();
    this.modeMap.clear();
    this.manifestMap.clear();
    this.sealedExamPackageMap.clear();
    this.submissionMap.clear();
    this.pendingBySubmission.clear();
    this.endedSubmissions.clear();
    this.rejectReads('Verification queue terminated');
    this.processing = null;
    this.isProcessing = false;
  }
}
