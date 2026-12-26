/**
 * 既定 (typing-proof@2) の editor は legacy の session token を新しく取らない (#937 / #916 の決定 3)。
 *
 * - 切り替えより前に作られて復元された legacy のタブは、legacy のまま記録を続け、手持ちの token
 *   (root に焼いた token・それまでに得た署名専用 token) が使える間だけ署名する
 * - その token が `TOKEN_EXPIRED` で拒否されても、legacy の token は取り直さない (cp は以後、署名なしで残る)
 * - legacy の試験のタブにも、署名専用の legacy の token を取りに行かない
 * - 新仕様のタブの token は従来どおり取り直す (正の対照)
 *
 * 「切り替えより前に作られたタブ」は、作成のときだけ新しいタブの仕様を legacy に差し替えて作る。
 * `isLegacyWritingEnabled` は差し替えず本物 (dev の上書きなし = 既定) を使う。
 *
 * dev で legacy に上書きした editor (`?tcProofSpec=legacy`) も legacy の token を取らない (#963。workers は
 * `proofSpec` を省略した session/start を受けない = #938)。上書きで作る legacy のタブは session/start を通らず
 * root は未アンカー・署名 cp 無しで記録する。これは末尾の describe で、`isLegacyWritingEnabled` も真に差し替えて見る。
 * Monaco / Turnstile / IndexedDB / 署名サービスは node 環境に無いので境界だけスタブし、TypingProof は本物を使う。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { computeHash } from '@typedcode/shared';
import type { ExamSessionContext, FingerprintComponents, SessionStartToken } from '@typedcode/shared';
import type { VerificationUIResult } from '../TabVerificationUI.js';
import type { SignedCheckpointServiceOptions } from '../../../services/SignedCheckpointService.js';
import type { AnySessionToken } from '../../../services/sessionToken.js';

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

const signing = vi.hoisted(() => ({
  services: [] as Array<{ options: Omit<SignedCheckpointServiceOptions, 'apiUrl'> }>,
}));
vi.mock('../../../services/SignedCheckpointService.js', () => ({
  createSignedCheckpointServiceIfEnabled: (options: Omit<SignedCheckpointServiceOptions, 'apiUrl'>) => {
    const service = { retryPendingSignatures: vi.fn(), handleNewCheckpoint: vi.fn(), restore: vi.fn(), options };
    signing.services.push({ options });
    return service;
  },
}));

// 新しいタブの仕様を差し替える (切り替えより前に作られたタブを作るため)。legacy で書いてよいかの判定は、
// `devOverride` が偽なら本物 (既定の editor)、真なら dev で legacy に上書きした editor として真を返す (#963)
const spec = vi.hoisted(() => ({ next: 'legacy' as 'legacy' | 'typing-proof@1', devOverride: false }));
vi.mock('../../../config/proofSpec.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../config/proofSpec.js')>();
  return {
    ...actual,
    resolveNewTabProofSpec: () => spec.next,
    isLegacyWritingEnabled: () => spec.devOverride || actual.isLegacyWritingEnabled(),
  };
});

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

const examContext: ExamSessionContext = {
  examId: 'exam-1',
  problemId: 'p1',
  variant: null,
  packageHash: 'a'.repeat(64),
  problemContentHash: 'b'.repeat(64),
  startToken: 'ABCDEFGH',
};

function legacyToken(label: string): SessionStartToken {
  return {
    keyId: 'k1',
    payload: {
      version: 1,
      sessionId: 'session-1',
      issuedAt: '2026-10-01T00:00:00.000Z',
      serverNonce: 'c'.repeat(64),
      action: 'create_tab',
      hostname: 'localhost',
    },
    signature: `sig-${label}`,
  } as unknown as SessionStartToken;
}

/** session-token@1 の形 (仕様の判別に要る `kind` を持つ)。署名は見ない */
function v1Token(label: string): AnySessionToken {
  return {
    keyId: 'k1',
    payload: {
      kind: 'session-token',
      specVersion: 1,
      proofSpec: 'typing-proof@1',
      sessionId: 'session-1',
      issuedAt: '2026-10-01T00:00:00.000Z',
    },
    signature: `sig-v1-${label}`,
  } as unknown as AnySessionToken;
}

/** 予算内に session/start まで通った作成時の認証 */
function anchoredVerification(token: SessionStartToken | null): VerificationUIResult {
  return {
    verificationState: 'verified',
    verificationDetails: { timestamp: '2026-10-01T00:00:00.000Z' },
    attestationData: {
      verified: true,
      score: 1,
      action: 'create_tab',
      timestamp: '2026-10-01T00:00:00.000Z',
      hostname: 'localhost',
      signature: 'session-start-token:k1',
      success: true,
    },
    result: { success: true, score: 1, action: 'create_tab', sessionToken: token },
    sessionToken: token,
    lateSessionToken: Promise.resolve(null),
  } as unknown as VerificationUIResult;
}

class MockPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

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
  addEventListener(): void {}
}

async function setup() {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const tabManager = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  const internals = tabManager as unknown as { fingerprint: string; fingerprintComponents: FingerprintComponents };
  internals.fingerprint = await computeHash(JSON.stringify(components));
  internals.fingerprintComponents = components;
  return tabManager;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('TabManager in the default editor never newly acquires a legacy token (#937)', () => {
  beforeEach(() => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { hostname: 'localhost' } }));
    vi.stubGlobal('Worker', MockPoswWorker);
    vi.spyOn(TabManager.prototype, 'saveToStorage').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    turnstile.performTurnstileVerification.mockReset();
    turnstile.performTurnstileVerification.mockResolvedValue({
      success: true,
      score: 1,
      sessionToken: legacyToken('fresh'),
    });
    ui.performVerificationWithUI.mockReset();
    signing.services.length = 0;
    spec.next = 'legacy';
    spec.devOverride = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps signing a legacy tab made before the switch with the legacy token it already holds', async () => {
    const tabManager = await setup();
    const root = legacyToken('root');
    ui.performVerificationWithUI.mockResolvedValue(anchoredVerification(root));
    const tab = await tabManager.createTab('a.c', 'c', '');
    spec.next = 'typing-proof@1';

    expect(tab?.typingProof.spec).not.toBe('typing-proof@1');
    expect(signing.services[0]?.options.getSessionStartToken()).toBe(root);
  });

  it('does not re-acquire a legacy token after the server rejects the legacy tab token as expired', async () => {
    const tabManager = await setup();
    const root = legacyToken('root');
    ui.performVerificationWithUI.mockResolvedValue(anchoredVerification(root));
    await tabManager.createTab('a.c', 'c', '');
    spec.next = 'typing-proof@1';

    signing.services[0]?.options.onTokenExpired?.(root);
    await flushMicrotasks();

    expect(turnstile.performTurnstileVerification).not.toHaveBeenCalled();
    // 期限切れの token は以後送らない (署名なしで残る)
    expect(signing.services[0]?.options.getSessionStartToken()).toBeNull();
  });

  it('does not request a legacy signing-only token for a legacy exam tab', async () => {
    const tabManager = await setup();
    await tabManager.createTab('answer.c', 'c', '', { examContext, examVerification: null });
    await flushMicrotasks();

    expect(turnstile.performTurnstileVerification).not.toHaveBeenCalled();
  });

  it('still re-acquires a typing-proof@1 token after it is rejected as expired', async () => {
    spec.next = 'typing-proof@1';
    const tabManager = await setup();
    ui.performVerificationWithUI.mockResolvedValue(anchoredVerification(null));
    const tab = await tabManager.createTab('a.c', 'c', '');
    turnstile.performTurnstileVerification.mockReturnValue(new Promise(() => {}));

    expect(tab?.typingProof.spec).toBe('typing-proof@1');
    signing.services[0]?.options.onTokenExpired?.(v1Token('old'));
    await flushMicrotasks();

    expect(turnstile.performTurnstileVerification).toHaveBeenCalledWith(
      'checkpoint_signing',
      expect.objectContaining({ sessionStart: expect.objectContaining({ proofSpec: 'typing-proof@1' }) })
    );
  });
});

describe('TabManager in a dev editor overridden to legacy never acquires a legacy token either (#963)', () => {
  /** session/start を頼んだ (sessionStart を渡した) ときだけ token が返る、本物の performVerificationWithUI と同じ振る舞い */
  function verificationAnsweringOnlySessionStart(): void {
    ui.performVerificationWithUI.mockImplementation(async (_action: string, _t: unknown, sessionStart?: unknown) =>
      anchoredVerification(sessionStart ? legacyToken('root') : null)
    );
  }

  /** performTurnstileVerification に渡った sessionStart のうち、proofSpec を持たない (= legacy の) 要求 */
  function legacySessionStartRequests(): unknown[] {
    return turnstile.performTurnstileVerification.mock.calls
      .map((call) => (call[1] as { sessionStart?: { proofSpec?: string } } | undefined)?.sessionStart)
      .filter((sessionStart) => sessionStart !== undefined && sessionStart.proofSpec !== 'typing-proof@1');
  }

  beforeEach(() => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { hostname: 'localhost' } }));
    vi.stubGlobal('Worker', MockPoswWorker);
    vi.spyOn(TabManager.prototype, 'saveToStorage').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    turnstile.performTurnstileVerification.mockReset();
    turnstile.performTurnstileVerification.mockResolvedValue({
      success: true,
      score: 1,
      sessionToken: legacyToken('fresh'),
    });
    ui.performVerificationWithUI.mockReset();
    signing.services.length = 0;
    // `?tcProofSpec=legacy` の dev の editor: 新しいタブは legacy で、legacy で書いてよい
    spec.next = 'legacy';
    spec.devOverride = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('creates a casual legacy tab through Turnstile alone, without session/start, leaving the root unanchored', async () => {
    const tabManager = await setup();
    verificationAnsweringOnlySessionStart();

    const tab = await tabManager.createTab('a.c', 'c', '');

    expect(ui.performVerificationWithUI).toHaveBeenCalledTimes(1);
    expect(ui.performVerificationWithUI.mock.calls[0]?.[0]).toBe('create_tab');
    expect(ui.performVerificationWithUI.mock.calls[0]?.[2]).toBeUndefined();
    expect(tab?.typingProof.spec).toBe('legacy');
    expect(tab?.typingProof.sessionStartToken).toBeNull();
    expect(signing.services[0]?.options.getSessionStartToken()).toBeNull();
  });

  it('does not request a legacy signing-only token for a legacy exam tab', async () => {
    const tabManager = await setup();

    await tabManager.createTab('answer.c', 'c', '', { examContext, examVerification: null });
    await flushMicrotasks();

    expect(legacySessionStartRequests()).toEqual([]);
    expect(turnstile.performTurnstileVerification).not.toHaveBeenCalled();
  });

  it('does not re-acquire a legacy token after a legacy tab token is rejected as expired', async () => {
    const tabManager = await setup();
    // 手持ちの legacy の token を root に持つタブ (上書きの editor でも、復元した legacy のタブはこうなりうる)
    const root = legacyToken('root');
    ui.performVerificationWithUI.mockResolvedValue(anchoredVerification(root));
    await tabManager.createTab('a.c', 'c', '');
    expect(signing.services[0]?.options.getSessionStartToken()).toBe(root);

    signing.services[0]?.options.onTokenExpired?.(root);
    await flushMicrotasks();

    expect(legacySessionStartRequests()).toEqual([]);
    expect(turnstile.performTurnstileVerification).not.toHaveBeenCalled();
  });

  it('does not start the exam gate pre-attestation for the legacy spec', async () => {
    const tabManager = await setup();
    const onStateChange = vi.fn();

    const pre = tabManager.startExamPreAttestation(
      { widgetContainer: {} as HTMLElement, parentContainer: {} as HTMLElement, onStateChange },
      'legacy'
    );

    expect(pre).toBeNull();
    expect(onStateChange).not.toHaveBeenCalled();
    expect(turnstile.performTurnstileVerification).not.toHaveBeenCalled();
  });
});
