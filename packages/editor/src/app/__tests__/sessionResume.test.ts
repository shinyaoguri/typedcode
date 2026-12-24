/**
 * 起動時に前のセッションを再開するか新しく始めるかの判断。fake-indexeddb の本物の SessionStorageService を通し、
 * リロードの印と利用者の答えだけを渡す。「新規」の片付け方の詳細は sessionStart.test.ts が見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import type { StoredTabData } from '@typedcode/shared';
import { setStorageNamespace } from '../../core/storageKeys.js';
import { SessionStorageService } from '../../services/SessionStorageService.js';
import type { SessionRecoveryChoice } from '../../ui/dialogs/SessionRecoveryDialog.js';
import type { ClosedTabPolicy } from '../../ui/tabs/TabManager.js';
import { readPreviousSession, resolveSession } from '../sessionResume.js';

const tab = (sessionId: string): StoredTabData => ({
  id: 'a',
  sessionId,
  filename: 'a.c',
  language: 'c',
  content: 'int a;',
  createdAt: 1000,
  lastModifiedAt: 1000,
  lastWrittenEventIndex: -1,
  currentHash: null,
  startTime: 1000,
  verificationState: 'pending',
});

describe('resolving the session at startup', () => {
  let service: SessionStorageService;

  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory();
    // 「完全に削除する」が消すプログラムの引数などの置き場。node 環境には無い
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    setStorageNamespace('');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    service = new SessionStorageService();
    await service.initialize();
  });

  afterEach(() => {
    service.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** 開いているタブが 1 つ残っているセッションを作る */
  async function leaveSession(): Promise<string> {
    const { sessionId } = await service.createSession();
    await service.saveTab(tab(sessionId));
    return sessionId;
  }

  async function start(
    opts: { reloadFlag?: string | null; answer?: SessionRecoveryChoice; closedTabPolicy?: ClosedTabPolicy } = {}
  ) {
    const askRecovery = vi.fn(async () => opts.answer ?? 'resume');
    const clearReloadFlag = vi.fn();
    const session = await resolveSession(await readPreviousSession(service, opts.reloadFlag ?? null), {
      sessionService: service,
      clearReloadFlag,
      askRecovery,
      closedTabPolicy: opts.closedTabPolicy ?? 'archive',
    });
    return { session, askRecovery, clearReloadFlag };
  }

  it('continues the same session from sessionStorage without asking after a reload', async () => {
    const previous = await leaveSession();
    const { session, askRecovery, clearReloadFlag } = await start({ reloadFlag: 'true' });

    expect(session).toEqual({ kind: 'reload', sessionId: previous });
    expect(askRecovery).not.toHaveBeenCalled();
    expect(clearReloadFlag).toHaveBeenCalledOnce();
  });

  it('asks after the browser tab was closed, and recovers the previous session when the user resumes', async () => {
    const previous = await leaveSession();
    const { session, askRecovery } = await start({ answer: 'resume' });

    expect(session).toEqual({ kind: 'recovered', sessionId: previous });
    expect(askRecovery).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: previous, tabs: [expect.objectContaining({ id: 'a' })] })
    );
  });

  it('only creates a session, without asking or clearing, when none is left even if the reload flag is set', async () => {
    const clearSession = vi.spyOn(service, 'clearSession');
    const { session, askRecovery, clearReloadFlag } = await start({ reloadFlag: 'true', closedTabPolicy: 'delete' });

    expect(session).toEqual({ kind: 'fresh', sessionId: service.getCurrentSessionId() });
    expect(clearSession).not.toHaveBeenCalled();
    expect(askRecovery).not.toHaveBeenCalled();
    expect(clearReloadFlag).toHaveBeenCalledOnce();
  });

  it('starts a fresh session and keeps the previous tabs as closed tabs when the user declines but keeps them', async () => {
    const previous = await leaveSession();
    const { session } = await start({ answer: 'fresh-keep' });

    expect(session.kind).toBe('fresh');
    expect(session.sessionId).not.toBe(previous);
    expect(await service.getTab('a')).toMatchObject({ archived: true, content: 'int a;' });
  });

  it('starts a fresh session and deletes the previous one when the user chooses to delete it', async () => {
    const previous = await leaveSession();
    const { session } = await start({ answer: 'fresh-delete' });

    expect(session.kind).toBe('fresh');
    expect(session.sessionId).not.toBe(previous);
    expect(await service.getTab('a')).toBeNull();
  });

  it.each<[string, ClosedTabPolicy, boolean]>([
    ['keeps', 'archive', true],
    ['deletes', 'delete', false],
  ])('%s closed tabs without asking when the open tabs are gone and the policy is %s', async (_, policy, kept) => {
    const previous = await leaveSession();
    await service.archiveSessionTabs(previous, 2000);
    const askRecovery = vi.fn(async () => 'resume' as const);

    // 状態を読んだ後に最後のタブが無くなった場合も、要約のタブの数で判断する
    const session = await resolveSession(
      { isReload: true, hasExistingSession: true },
      { sessionService: service, clearReloadFlag: () => {}, askRecovery, closedTabPolicy: policy }
    );

    expect(session.kind).toBe('fresh');
    expect(askRecovery).not.toHaveBeenCalled();
    expect((await service.getTab('a')) !== null).toBe(kept);
  });

  it('does not start a session when the previous one cannot be resumed', async () => {
    await leaveSession();
    vi.spyOn(service, 'resumeSession').mockRejectedValueOnce(new Error('gone'));

    await expect(start({ answer: 'resume' })).rejects.toThrow('gone');
  });
});
