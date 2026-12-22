/**
 * sandbox runner (iframe) から親 (エディタ) へのメッセージの形と、その検査 (#290)。
 *
 * runner は opaque origin なので `e.origin` は `'null'` で識別に使えない。親は
 * `e.source === iframe.contentWindow` (SandboxRunner 側) とこの形の検査の両方を通ったものだけを扱う。
 * runId が今の run と違うもの・型の合わないフィールドを持つものは捨てる (古い run の遅れた出力や、
 * 形の違うメッセージで状態を壊さないため)。
 *
 * runner のスクリプトは静的なページ (#897) なので、runId は親の `run` で初めて runner に渡る。準備応答の `ready`
 * だけは runId を持たない (持っていて今の run と違えば捨てる)。それ以外は今の run の runId が必須。
 *
 * runner → 親:
 * - `{ type: 'ready' }`: runner がメッセージを受けられるようになった (runId なし)
 * - `{ type: 'stdout' | 'stderr', runId, text }`: 出力
 * - `{ type: 'done', runId, outcome: 'success' | 'failure', exitCode }`: Worker 内の実行が完了した
 * - `{ type: 'fatal', runId, message }`: Worker を作れない / Worker が error イベントで落ちた
 * - p5.js だけ (#1297): `{ type: 'image', runId, saveId, width, height, bytes }` (頼まれた canvas の PNG。中身の検査は
 *   `savedImage.ts`)、`{ type: 'image-failed', runId, saveId, reason }`、`{ type: 'notice', runId, notice }` (決まった種類の
 *   知らせ。文はアプリの翻訳が持つ)
 *
 * 親 → runner: `{ type: 'run', runId, code, outputBudgetChars }`。p5.js のスケッチ (#1296) だけ、入力ファイルの写しを
 * `files` で足す (JS / TS には付けない)。p5.js の canvas の画像を頼むとき (#1297) は `{ type: 'save-image', saveId }`。
 * runId は付けない: p5.js のコードは runner と同じページで動き、`document.open()` で runner の listener を外して後からの
 * メッセージを自分で受け取れるので、付けると run の結果を偽れるようになる (`run` はコードを読む前に届くので見えない)
 */

import type { ExecutionFile } from '../files/executionFiles.js';

export type SandboxMessage =
  | { type: 'ready' }
  | { type: 'stdout' | 'stderr'; text: string }
  | { type: 'done'; outcome: 'success' | 'failure'; exitCode: number }
  | { type: 'fatal'; message: string }
  | { type: 'image'; saveId: number; width: number; height: number; bytes: ArrayBuffer }
  | { type: 'image-failed'; saveId: number; reason: 'no-canvas' | 'failed' }
  | { type: 'notice'; notice: SandboxNotice };

/** runner からの知らせの種類。`save-unsupported` = `save()` か `saveCanvas()` が呼ばれた (保存はしていない。#1297) */
export type SandboxNotice = 'save-unsupported';

/** 親 → runner の実行要求 */
export interface SandboxRunRequest {
  type: 'run';
  runId: string;
  code: string;
  outputBudgetChars: number;
  files?: readonly ExecutionFile[];
}

/** 親 → runner の、canvas の画像の要求 (#1297) */
export interface SandboxSaveImageRequest {
  type: 'save-image';
  saveId: number;
}

/**
 * 受け取ったメッセージを検査して、今の run (`runId`) に宛てた正しい形のものだけを返す。
 * それ以外 (別の run・未知の type・フィールドの型違い・オブジェクトでない) は null。
 */
export function parseSandboxMessage(data: unknown, runId: string): SandboxMessage | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  // ready は run の前に送られるので runId を持たない
  if (d.type === 'ready') return d.runId === undefined || d.runId === runId ? { type: 'ready' } : null;
  if (typeof d.runId !== 'string' || d.runId !== runId) return null;
  switch (d.type) {
    case 'stdout':
    case 'stderr':
      return typeof d.text === 'string' ? { type: d.type, text: d.text } : null;
    case 'done':
      if ((d.outcome === 'success' || d.outcome === 'failure') && Number.isInteger(d.exitCode)) {
        return { type: 'done', outcome: d.outcome, exitCode: d.exitCode as number };
      }
      return null;
    case 'fatal':
      return typeof d.message === 'string' ? { type: 'fatal', message: d.message } : null;
    case 'image': {
      const { saveId, width, height, bytes } = d;
      if (typeof saveId !== 'number' || typeof width !== 'number' || typeof height !== 'number') return null;
      return bytes instanceof ArrayBuffer ? { type: 'image', saveId, width, height, bytes } : null;
    }
    case 'image-failed':
      if (typeof d.saveId !== 'number' || (d.reason !== 'no-canvas' && d.reason !== 'failed')) return null;
      return { type: 'image-failed', saveId: d.saveId, reason: d.reason };
    case 'notice':
      return d.notice === 'save-unsupported' ? { type: 'notice', notice: d.notice } : null;
    default:
      return null;
  }
}
