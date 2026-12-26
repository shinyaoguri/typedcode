/**
 * 新仕様 (exam-package@1 → typing-proof@1、exam-package@2 → typing-proof@2) の試験のタブの作成と #0 humanAttestation (#937 / #1144。legacy の試験は #236 / TabManager.examAttestation.test.ts)。
 *
 * - 解錠の瞬間に Turnstile + session/start (`create_tab`) を始めない (ADR-0006: サーバを試験開始の critical path に置かない)
 * - #0 は試験開始ゲート中の先行取得の結果で作る: token があれば verified の印、未決着なら合成 best-effort の印。action は `exam_start`
 * - #0 の後に言語の決定 (`languageSet`) が続く (root は exam anchor に束縛され、legacy の examOpened は無い)
 *
 * Monaco / Turnstile / IndexedDB / 署名サービスは node 環境に無いので境界だけスタブし、TypingProof は本物を使う。
 * proofSpec は差し替えない (既定 = typing-proof@2 の editor。試験のタブの仕様は、既定ではなく問題パッケージの形式が決める)。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { computeHash } from '@typedcode/shared';
import type { FingerprintComponents, HumanAttestationEventData } from '@typedcode/shared';
import type { VerificationResult } from '../../../services/TurnstileService.js';
import type { AnySessionToken } from '../../../services/sessionToken.js';
import type { ExamBindingV1 } from '../TabManager.js';

vi.mock('monaco-editor', () => ({
  editor: {
    createModel: (content: string) => ({ getValue: () => content }),
    setModelLanguage: () => {},
  },
}));

const turnstile = vi.hoisted(() => ({
  isTurnstileConfigured: () => true,
  performTurnstileVerification: vi.fn(),
}));
vi.mock('../../../services/TurnstileService.js', () => turnstile);

const ui = vi.hoisted(() => ({ performVerificationWithUI: vi.fn() }));
vi.mock('../TabVerificationUI.js', () => ui);

vi.mock('../../../services/SessionStorageService.js', () => ({
  getSessionStorageService: () => ({
    getCurrentSessionId: () => 'session-1',
    isInitialized: () => false,
  }),
}));

vi.mock('../../../services/SignedCheckpointService.js', () => ({
  createSignedCheckpointServiceIfEnabled: () => ({
    retryPendingSignatures: vi.fn(),
    handleNewCheckpoint: vi.fn(),
    restore: vi.fn(),
  }),
}));

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { TabManager } = await import('../TabManager.js');

const components = {
  userAgent: 'Mozilla/5.0 (TabManager Test)',
  language: 'en',
  languages: ['en'],
  platform: 'TestOS',
  hardwareConcurrency: 4,
  deviceMemory: 8,
  timezone: 'UTC',
  timezoneOffset: 0,
  canvas: 'mock-canvas',
  fonts: ['Arial'],
  cookieEnabled: true,
  doNotTrack: 'unspecified',
  maxTouchPoints: 0,
} as unknown as FingerprintComponents;

const examV1: ExamBindingV1 = {
  examId: 'exam-1',
  problemId: 'p1',
  variant: null,
  packageHash: 'a'.repeat(64),
  startToken: 'ABCDEFGH',
  problemContentHash: 'b'.repeat(64),
};

/** ゲート中に得た session-token@1 (action は持たない) */
const gateToken = {
  keyId: 'k1',
  payload: {
    kind: 'session-token',
    specVersion: 1,
    proofSpec: 'typing-proof@1',
    sessionId: 'session-1',
    serverNonce: 'c'.repeat(64),
    issuedAt: '2026-12-07T09:00:00.000Z',
  },
  signature: 'sig',
} as unknown as AnySessionToken;

class MockPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}

  postMessage(message: Record<string, unknown>): void {
    queueMicrotask(() => {
      this.onmessage?.({
        data: {
          type: 'posw-result',
          requestId: message.requestId,
          iterations: message.iterations,
          nonce: 'mock-nonce',
          intermediateHash: 'mock-intermediate-hash',
          computeTimeMs: 1,
        },
      } as MessageEvent);
    });
  }

  terminate(): void {}
}

async function setup() {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const tabManager = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  const internals = tabManager as unknown as { fingerprint: string; fingerprintComponents: FingerprintComponents };
  internals.fingerprint = await computeHash(JSON.stringify(components));
  internals.fingerprintComponents = components;
  return tabManager;
}

describe('TabManager exam-package@1 tab #0 attestation (#937)', () => {
  beforeEach(() => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { hostname: 'localhost' } }));
    vi.stubGlobal('Worker', MockPoswWorker);
    vi.spyOn(TabManager.prototype, 'saveToStorage').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // 署名専用 token の取得は決着させない (タブ作成がそれを待たないことも併せて見る)
    turnstile.performTurnstileVerification.mockReset();
    turnstile.performTurnstileVerification.mockReturnValue(new Promise(() => {}));
    ui.performVerificationWithUI.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('records a verified exam_start #0 from the gate token without an interactive create_tab verification at unlock', async () => {
    const tabManager = await setup();
    const examVerification: VerificationResult = { success: true, score: 1, sessionToken: gateToken };

    const tab = await tabManager.createTab('p1.c', 'c', '', { examV1, examVerification });

    expect(ui.performVerificationWithUI).not.toHaveBeenCalled();
    expect(tab?.typingProof.spec).toBe('typing-proof@1');
    expect(tab?.typingProof.events.map((e) => e.type)).toEqual(['humanAttestation', 'languageSet']);
    const attestation = tab?.typingProof.events[0]?.data as HumanAttestationEventData;
    expect(attestation).toMatchObject({ verified: true, action: 'exam_start', signature: 'session-start-token:k1' });
    expect(tab?.verificationState).toBe('verified');
  });

  it('records a best-effort exam_start #0 when the gate attempt is unresolved at unlock', async () => {
    const tabManager = await setup();

    const tab = await tabManager.createTab('p1.c', 'c', '', { examV1, examVerification: null });

    expect(ui.performVerificationWithUI).not.toHaveBeenCalled();
    const attestation = tab?.typingProof.events[0]?.data as HumanAttestationEventData;
    expect(attestation).toMatchObject({ verified: false, action: 'exam_start', signature: 'unsigned' });
  });

  it('records an exam-package@2 exam as typing-proof@2, bound to the package and not to the gate token (#1144)', async () => {
    const tabManager = await setup();
    const examVerification: VerificationResult = { success: true, score: 1, sessionToken: gateToken };

    const tab = await tabManager.createTab('p1.c', 'c', '', { examV2: examV1, examVerification });

    expect(ui.performVerificationWithUI).not.toHaveBeenCalled();
    expect(tab?.typingProof.spec).toBe('typing-proof@2');
    expect(tab?.typingProof.getTypingProofV2Context()).toEqual({ mode: 'exam', anchor: { type: 'exam', ...examV1 } });
    expect(tab?.typingProof.events.map((e) => e.type)).toEqual(['humanAttestation', 'languageSet']);
  });
});
