/**
 * verificationWorker - ハッシュ鎖検証用Web Worker
 * メインスレッドをブロックせずに、提出物の読み込み (#1264) とハッシュ鎖・PoSW の検証を行う
 *
 * ここはメッセージの入出力だけを担う薄いアダプタ。メッセージごとの処理は `verificationWorkerCore.ts`、検証と結果の組み立ては
 * `services/proofVerification.ts` (`@typedcode/verifier` 経由で、最終的には shared の `verifyProofBySpec`) が持つ。
 * Worker 内に検証ロジックを書き戻さないこと (#211: 再実装が web↔CLI の乖離を生んだ)。
 */

import { createVerificationWorkerCore, type WorkerRequest } from './verificationWorkerCore.js';

const handle = createVerificationWorkerCore((message, transfer) =>
  self.postMessage(message, { transfer: transfer ?? [] })
);

// メッセージハンドラ
self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  await handle(event.data);
};
