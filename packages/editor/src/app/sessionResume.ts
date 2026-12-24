/**
 * 起動時に、前のセッションを再開するか新しく始めるかの判断 (起動の Phase 1.5〜2.5)。
 *
 * 判断の材料は 3 つ: リロードの印 (sessionStorage)・開いているタブの残ったセッション (IndexedDB)・復旧ダイアログの
 * 答え。DOM と翻訳は持たず、利用者への問いは引数で受け取る。「新規」のときの前のセッションの片付け方は
 * `sessionStart.ts` が持つ。
 */

import type { SessionSummary } from '@typedcode/shared';
import type { SessionStorageService } from '../services/SessionStorageService.js';
import type { SessionRecoveryChoice } from '../ui/dialogs/SessionRecoveryDialog.js';
import type { ClosedTabPolicy } from '../ui/tabs/TabManager.js';
import { startNewSession } from './sessionStart.js';

/** 起動した時点で残っていたもの */
export interface PreviousSessionState {
  /** リロードの印があったか (beforeunload が立て、`resolveSession` が消す) */
  isReload: boolean;
  /** IndexedDB の最新のセッションに、開いているタブが残っているか */
  hasExistingSession: boolean;
}

/**
 * 判断の結果。`sessionId` は以後このページが書くセッション。
 * - `reload`: リロード。セッションを引き継ぎ、タブは sessionStorage の控えから戻す (IndexedDB より確実に新しい)
 * - `recovered`: 閉じた後の再開。タブは IndexedDB から読む
 * - `fresh`: 新しいセッション (前のセッションが無い・タブが無い・復旧を断った)
 */
export type SessionResolution =
  | { kind: 'reload'; sessionId: string }
  | { kind: 'recovered'; sessionId: string }
  | { kind: 'fresh'; sessionId: string };

export interface ResolveSessionDeps {
  sessionService: Pick<
    SessionStorageService,
    'getSessionSummary' | 'resumeSession' | 'createSession' | 'archiveSessionTabs' | 'clearSession'
  >;
  /** リロードの印を消す (次の起動のためにリセットする) */
  clearReloadFlag: () => void;
  /** 前のセッションを再開するかを利用者に聞く (閉じた後の起動でだけ呼ぶ) */
  askRecovery: (summary: SessionSummary) => Promise<SessionRecoveryChoice>;
  /** 閉じたタブの扱い (#317)。`archive` なら、聞かずに始める新しいセッションでも前の記録を残す */
  closedTabPolicy: ClosedTabPolicy;
}

/** 起動した時点の状態を読む。`reloadFlag` は sessionStorage の印の値 */
export async function readPreviousSession(
  sessionService: Pick<SessionStorageService, 'hasExistingSession'>,
  reloadFlag: string | null
): Promise<PreviousSessionState> {
  return { isReload: reloadFlag === 'true', hasExistingSession: await sessionService.hasExistingSession() };
}

/** 前のセッションを再開するか新しく始めるかを決め、決めたセッションを開く */
export async function resolveSession(
  previous: PreviousSessionState,
  { sessionService, clearReloadFlag, askRecovery, closedTabPolicy }: ResolveSessionDeps
): Promise<SessionResolution> {
  clearReloadFlag();

  if (!previous.hasExistingSession) {
    // 既存セッションなし - 新規セッション作成
    const { sessionId } = await sessionService.createSession();
    console.log('[TypedCode] New session created:', sessionId);
    return { kind: 'fresh', sessionId };
  }

  const summary = await sessionService.getSessionSummary();
  if (!summary || summary.tabs.length === 0) {
    // 開いているタブがない場合は自動的に新規セッション。exam は従来どおり全ストアを消し、それ以外は
    // 閉じたタブ・記録・スクリーンショットを残す (利用者の明示の操作なしに消さない。#317)
    const { sessionId } = await startNewSession(
      sessionService,
      null,
      closedTabPolicy === 'archive' ? 'keep' : 'delete'
    );
    return { kind: 'fresh', sessionId };
  }

  if (previous.isReload) {
    const { sessionId } = await sessionService.resumeSession(summary.sessionId);
    console.log('[TypedCode] Session will be restored from sessionStorage (reload):', sessionId);
    return { kind: 'reload', sessionId };
  }

  // タブを閉じた後の再開 - 利用者に聞く
  const choice = await askRecovery(summary);
  if (choice === 'resume') {
    const { sessionId } = await sessionService.resumeSession(summary.sessionId);
    console.log('[TypedCode] Session recovered:', sessionId);
    return { kind: 'recovered', sessionId };
  }

  // 新規セッションを開始。「前のファイルを残す」は前のタブを閉じたタブにする (events・スクリーンショットは残る)。
  // 「完全に削除する」と exam は clearSession() で全ストア (スクリーンショットを含む) を消す (#317)
  const { sessionId } = await startNewSession(
    sessionService,
    summary.sessionId,
    choice === 'fresh-keep' ? 'keep' : 'delete'
  );
  console.log('[TypedCode] Fresh session started:', sessionId);
  return { kind: 'fresh', sessionId };
}
