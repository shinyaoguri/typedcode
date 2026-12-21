/**
 * verificationWorkerCore - 検証 Worker の中身 (メッセージ 1 件ごとの処理)。`verificationWorker.ts` は、これを `self` の
 * メッセージにつなぐだけの薄いアダプタ (テストは Worker を立てずにこれを直接呼ぶ)。
 *
 * - `read`: 提出物 (ZIP・JSON 単体) を verifier で 1 回だけ読み (`services/submissionReading.ts`)、読めた container を `id` で持つ。
 *   一覧とタブの表示に要るもの (`SubmissionReading`) を返す (#1264)
 * - `verify`: proof 1 件を検証する。`submission` が持っている container を指せば、その container の proof を verifier の
 *   提出物の手順 (`verifySubmissionFileWithDetail`) で検証する。持っていなければ (Worker を作り直した後など)、送られた proof を
 *   proof 1 件の入口 (`runProofVerification`) で検証する。どちらも結果は同じ写し (`resultDataOf`) で UI 型にする
 * - `forget`: container を手放す (その提出物の proof の検証がすべて済んだとき。キューが送る)
 *
 * 検証と結果の組み立ては `services/proofVerification.ts` (`@typedcode/verifier` 経由で、最終的には shared の `verifyProofBySpec`) が
 * 持つ。ここに検証ロジックを書き戻さないこと (#211: 再実装が web↔CLI の乖離を生んだ)。
 */

import type { SubmissionContainer } from '@typedcode/verifier';
import { verifySubmissionFileWithDetail } from '@typedcode/verifier/legacy-view';
import {
  findUnsupportedProofReason,
  resultDataOf,
  runProofVerification,
  verifierOptions,
  type RunProofVerificationOptions,
} from '../services/proofVerification.js';
import { readSubmissionInput, type SubmissionReadingOptions } from '../services/submissionReading.js';
import type {
  ProofFile,
  VerificationMode,
  VerificationResultData,
  WorkerRequestMessage,
  WorkerResponseMessage,
  WorkerSubmissionRequest,
  WorkerSubmissionResponse,
} from '../types.js';

export type WorkerRequest = WorkerRequestMessage | WorkerSubmissionRequest;
export type WorkerResponse = WorkerResponseMessage | WorkerSubmissionResponse;

/** Worker からメインスレッドへ送る (`transfer` は移すバッファ) */
export type WorkerPost = (message: WorkerResponse, transfer?: Transferable[]) => void;

/**
 * 検証の既定 (テストから注入する鍵・評価時刻など)。メッセージの `mode`・問題パッケージ・進捗はメッセージごとに決まるので含めない。
 * 本番の Worker は何も渡さない
 */
export type WorkerDefaults = Omit<
  RunProofVerificationOptions,
  'mode' | 'manifest' | 'examPackageV1' | 'onChainProgress'
> &
  Pick<SubmissionReadingOptions, 'limits'>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** メッセージを 1 件ずつ処理する関数を作る。読んだ提出物の container は、この関数ごとに持つ */
export function createVerificationWorkerCore(
  post: WorkerPost,
  defaults: WorkerDefaults = {}
): (request: WorkerRequest) => Promise<void> {
  const { limits, ...verification } = defaults;
  /** 読んだ提出物 (読み込みの ID -> container) */
  const containers = new Map<string, SubmissionContainer>();

  async function read(request: Extract<WorkerSubmissionRequest, { type: 'read' }>): Promise<void> {
    try {
      const { reading, container, transfer } = await readSubmissionInput(request.bytes, {
        format: request.format,
        limits,
      });
      if (container) containers.set(request.id, container);
      post({ type: 'read-result', id: request.id, reading }, transfer);
    } catch (error) {
      post({ type: 'read-error', id: request.id, error: messageOf(error) });
    }
  }

  async function verify(request: WorkerRequestMessage): Promise<void> {
    const { id } = request;
    const mode: VerificationMode = request.mode ?? 'full';
    const container = request.submission ? containers.get(request.submission.id) : undefined;
    const proofData = (container ? container.proofs[request.submission!.index]?.proof : request.proofData) as
      | ProofFile
      | undefined;

    try {
      if (!proofData) {
        post({ type: 'error', id, error: 'Proof data not found' });
        return;
      }
      const totalEvents = proofData.proof?.events?.length ?? 0;

      // メタデータ / events を持たない proof はサポート対象外 (v3.0.0 以降が必要)。
      // Worker 内ではユーザーのロケール設定 (localStorage) を参照できないため、翻訳キーを
      // そのまま送り、メインスレッド側 (VerificationController) で t() 解決する。
      const unsupported = findUnsupportedProofReason(proofData);
      if (unsupported) {
        post({ type: 'error', id, error: unsupported });
        return;
      }

      post({ type: 'progress', id, current: 1, total: 3, phase: 'metadata', totalEvents });

      const options: RunProofVerificationOptions = {
        ...verification,
        mode,
        manifest: request.manifest,
        examPackageV1: request.examPackageV1,
        onChainProgress: (current, total) => {
          post({ type: 'progress', id, current, total, phase: 'chain', totalEvents });
        },
      };
      let result: VerificationResultData;
      if (container) {
        const { detail } = await verifySubmissionFileWithDetail(
          container,
          request.submission!.index,
          verifierOptions(options)
        );
        result = await resultDataOf(proofData, detail.proof, options);
      } else {
        result = await runProofVerification(proofData, options);
      }

      post({ type: 'progress', id, current: 3, total: 3, phase: 'complete', totalEvents });
      post({ type: 'result', id, result });
    } catch (error) {
      post({ type: 'error', id, error: messageOf(error) });
    }
  }

  return async (request) => {
    switch (request.type) {
      case 'read':
        await read(request);
        break;
      case 'verify':
        await verify(request);
        break;
      case 'forget':
        containers.delete(request.id);
        break;
    }
  };
}
