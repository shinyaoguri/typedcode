// @vitest-environment happy-dom
/**
 * SEB の記録 (#1052) の配線。手順そのものは `services/__tests__/SebAttestationRecorder.test.ts`。
 *
 * ここでは、起動時に古い nonce を URL から外すことと、本物の履歴・偽の SEB・偽の API を通して、渡したタブに
 * 記録が渡ることを見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventRecorder } from '../../core/EventRecorder.js';
import type { TabManager } from '../../ui/tabs/TabManager.js';
import { createSebAttestation, removeStaleSebNonce } from '../sebAttestation.js';

vi.mock('../../i18n/index.js', () => ({ t: (key: string) => key }));

const sebWindow = window as unknown as { SafeExamBrowser?: unknown };
/** 偽の SEB の Config Key のハッシュ: いまの URL の長さを 64 桁にしたもの (URL が変われば変わる) */
const keyForUrl = () => window.location.href.split('#')[0]!.length.toString(16).padStart(64, '0');

beforeEach(() => {
  window.history.replaceState({ kept: 1 }, '', '/exam');
  sebWindow.SafeExamBrowser = {
    security: {
      get configKey() {
        return keyForUrl();
      },
    },
  };
});

afterEach(() => {
  delete sebWindow.SafeExamBrowser;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('removeStaleSebNonce', () => {
  it('removes a nonce left by the previous page, keeping the other query, the fragment and the history state', () => {
    window.history.replaceState({ kept: 1 }, '', '/exam?a=1&sebNonce=old&b=2#top');
    const before = keyForUrl();

    expect(removeStaleSebNonce()).toBe(before);

    expect(window.location.search + window.location.hash).toBe('?a=1&b=2#top');
    expect(window.history.state).toEqual({ kept: 1 });
  });

  it('removes the nonce outside SEB too', () => {
    delete sebWindow.SafeExamBrowser;
    window.history.replaceState(null, '', '/exam?sebNonce=old');

    expect(removeStaleSebNonce()).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('does not touch the history when there is no nonce', () => {
    const replaceState = vi.spyOn(window.history, 'replaceState');
    expect(removeStaleSebNonce()).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
    replaceState.mockRestore();
  });
});

describe('createSebAttestation', () => {
  const token = {
    payload: { kind: 'session-token', specVersion: 2, proofSpec: 'typing-proof@2', sessionId: 's1' },
    signature: 't1',
  };
  const tab = (id: string, spec: string, hashes: string[]) => ({
    id,
    typingProof: { spec, events: hashes.map((hash) => ({ hash })), getInitialEventChainHash: () => 'e'.repeat(64) },
  });

  function setup() {
    const tabs = [
      tab('v2', 'typing-proof@2', ['1'.repeat(64), '2'.repeat(64)]),
      tab('empty', 'typing-proof@2', []),
      tab('later', 'typing-proof@2', ['3'.repeat(64)]),
    ];
    const tabManager = {
      getAllTabs: () => tabs,
      getTab: (id: string) => tabs.find((candidate) => candidate.id === id) ?? null,
      signingTokenForTab: () => token,
      setOnSigningTokenAdopted: vi.fn(),
      handleSigningTokenExpired: vi.fn(),
    } as unknown as TabManager;
    const recordToTabId = vi.fn();
    return {
      tabManager,
      recordToTabId,
      eventRecorder: { isRecording: true, recordToTabId } as unknown as EventRecorder,
    };
  }

  it('records the attestation in the given tabs, bound to the last event or to the root, and in a tab given later (#1051)', async () => {
    let issued = 0;
    vi.stubEnv('VITE_API_URL', 'https://api.test');
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const { chainHash, nonce, url: page, configKeyHash, browserExamKeyHash } = JSON.parse(init.body as string);
      if (url.endsWith('/nonce')) return Response.json({ nonce: `${chainHash}.${++issued}` });
      const payload = {
        kind: 'seb-attestation',
        specVersion: 1,
        proofSpec: 'typing-proof@2',
        sessionId: 's1',
        chainHash: nonce.split('.')[0],
        nonce,
        url: page,
        configKeyHash,
        browserExamKeyHash,
        serverTimestamp: '2026-12-01T00:00:00.000Z',
        environment: 'staging',
      };
      return Response.json({
        attestation: { payload, signature: '0'.repeat(128), keyId: 'k1', algorithm: 'ECDSA-P256' },
      });
    });
    const { tabManager, eventRecorder, recordToTabId } = setup();

    const recorder = createSebAttestation(tabManager, eventRecorder, null)!;
    recorder.start(['v2', 'empty']);
    await vi.waitFor(() => expect(recordToTabId).toHaveBeenCalledTimes(2));

    expect(recordToTabId.mock.calls.map(([id, event]) => [id, event.type, event.data.payload.chainHash])).toEqual([
      ['v2', 'sebAttestation', '2'.repeat(64)],
      ['empty', 'sebAttestation', 'e'.repeat(64)],
    ]);

    recorder.start(['later']);
    await vi.waitFor(() => expect(recordToTabId).toHaveBeenCalledTimes(3));
    expect(recordToTabId.mock.lastCall?.[0]).toBe('later');
    expect(window.location.search).toBe('');
    expect(window.history.state).toEqual({ kept: 1 });
  });

  it('does nothing in a build without the signing API', () => {
    vi.stubEnv('VITE_API_URL', '');
    const { tabManager, eventRecorder } = setup();
    expect(createSebAttestation(tabManager, eventRecorder, null)).toBeNull();
    expect(tabManager.setOnSigningTokenAdopted).not.toHaveBeenCalled();
  });
});
