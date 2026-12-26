/**
 * typing-proof@2 のタブの作成・署名・復元 (#1175)。
 *
 * - PoSW の Worker を作らない (作成・記録・復元のどこでも)
 * - 最初のイベントに作った cp を、タブができたときにそのタブの session-token@2 で署名に出す。取れなくても記録は進む
 * - 署名と root には session-token@2 だけを使う。種類の分からない token は、どの仕様のタブにも使わない
 * - 復元しても typing-proof@2 のまま続き、`edit.group` は前の番号と重ならない
 *
 * Monaco / Turnstile / IndexedDB は node 環境に無いので境界だけスタブし、TypingProof と SignedCheckpointService は本物を
 * 使う (サーバの署名は shared の発行の関数で作る)。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueSessionTokenV2, signCheckpointV2, type SessionStartSigner } from '@typedcode/shared/checkpoint';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  computeHash,
  typingProofV1,
  verifyProofBySpec,
  type FingerprintComponents,
  type ProofWriterSpec,
  type SessionStartToken,
  type SignedCheckpointInput,
  type StoredTabData,
  type TypingProof,
} from '@typedcode/shared';
import { unknownEdit } from '../../../editor/unknownEdit.js';
import type { AnySessionToken } from '../../../services/sessionToken.js';
import { handleWorkerRequest } from '../../../workers/poswWorker.js';
import type { VerificationUIResult } from '../TabVerificationUI.js';

vi.mock('monaco-editor', () => ({
  editor: {
    createModel: (content: string) => ({ getValue: () => content, dispose: () => {} }),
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

const stored = vi.hoisted(() => ({ events: [] as unknown[] }));
vi.mock('../../../services/SessionStorageService.js', () => ({
  getSessionStorageService: () => ({
    getCurrentSessionId: () => 'session-1',
    isInitialized: () => false,
    getEvents: async () => stored.events,
  }),
}));

const spec = vi.hoisted(() => ({ next: 'typing-proof@2' as 'legacy' | 'typing-proof@1' | 'typing-proof@2' }));
vi.mock('../../../config/proofSpec.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../config/proofSpec.js')>()),
  resolveNewTabProofSpec: () => spec.next,
}));

vi.mock('../../../i18n/index.js', () => ({ t: (key: string) => key }));

const { TabManager } = await import('../TabManager.js');

const components = { userAgent: 'TabManager v2 test', language: 'en' } as unknown as FingerprintComponents;
const FINGERPRINT_HASH = typingProofV1.computeFingerprintHashV1(components);
const SPECS: readonly ProofWriterSpec[] = ['legacy', 'typing-proof@1', 'typing-proof@2'];

let signer: SessionStartSigner;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'test-key-1', privateKey: pair.privateKey };
});

function tokenV2(issuedAt = '2026-12-20T00:00:00.000Z'): Promise<AnySessionToken> {
  return issueSessionTokenV2(
    { sessionId: 'session-1', fingerprintHash: FINGERPRINT_HASH },
    { serverNonce: 'c'.repeat(64), issuedAt, turnstileVerified: true, hostname: null, action: null },
    signer
  );
}

/** 識別子だけを持つ token (署名に使う token の選び方を見るためのもの)。`payload` が種類を決める */
function bareToken(payload: Record<string, unknown>): AnySessionToken {
  return {
    payload: { sessionId: 'session-1', issuedAt: '2026-12-21T00:00:00.000Z', ...payload },
    signature: `sig-${JSON.stringify(payload)}`,
    keyId: 'k1',
  } as unknown as AnySessionToken;
}
const TOKEN_V1 = bareToken({ kind: 'session-token', specVersion: 1, proofSpec: 'typing-proof@1' });
const UNKNOWN_TOKENS = {
  'a newer session-token version': bareToken({ kind: 'session-token', specVersion: 3, proofSpec: 'typing-proof@3' }),
  'a session-token that names another proof spec': bareToken({
    kind: 'session-token',
    specVersion: 2,
    proofSpec: 'typing-proof@1',
  }),
  'a token without any identifier': bareToken({}),
};

/** 作成時の認証。`sessionToken` は予算内に届いた token、`late` は予算の後に届いた token */
function verification(sessionToken: AnySessionToken | null, late: AnySessionToken | null = null): VerificationUIResult {
  return {
    verificationState: 'verified',
    verificationDetails: { timestamp: '2026-12-20T00:00:00.000Z' },
    attestationData: {
      verified: true,
      score: 1,
      action: 'create_tab',
      timestamp: '2026-12-20T00:00:00.000Z',
      hostname: 'localhost',
      signature: 'unsigned',
    },
    result: { success: true },
    sessionToken,
    lateSessionToken: Promise.resolve(late),
  } as unknown as VerificationUIResult;
}

/** 本物の PoSW Worker と同じ計算をその場で返す Worker */
class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}
const workerConstructor = vi.fn();

type SignBody = SignedCheckpointInput & { sessionStartToken: AnySessionToken; proofSpec?: string };
/** sign に届いた要求。`failures` を積むと、その回数だけ送信に失敗させる */
const signServer = { bodies: [] as SignBody[], failures: 0 };

async function signResponse(init: RequestInit): Promise<Response> {
  const body = JSON.parse(String(init.body)) as SignBody;
  signServer.bodies.push(body);
  if (signServer.failures > 0) {
    signServer.failures--;
    throw new TypeError('network down');
  }
  const serverTimestamp = '2026-12-20T00:00:01.000Z';
  const envelope = await signCheckpointV2(body, { serverTimestamp, firstSeenAt: serverTimestamp }, signer);
  return { ok: true, json: async () => ({ envelope }) } as unknown as Response;
}

interface TabManagerInternals {
  fingerprint: string;
  fingerprintComponents: FingerprintComponents;
  findSigningToken: (sessionId: string | undefined, spec: ProofWriterSpec) => AnySessionToken | null;
  buildStoredTabData: (...args: unknown[]) => StoredTabData;
  restoreTabFromIndexedDB: (row: StoredTabData) => Promise<{ typingProof: TypingProof }>;
  loadFromStorageV1: (storage: unknown) => Promise<boolean>;
  loadFromStorageV2: (storage: unknown) => Promise<boolean>;
  tabs: Map<string, { typingProof: TypingProof }>;
}

async function setup() {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const tabManager = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  const internals = tabManager as unknown as TabManagerInternals;
  internals.fingerprint = await computeHash(JSON.stringify(components));
  internals.fingerprintComponents = components;
  return { tabManager, internals };
}

async function createTab(tabManager: InstanceType<typeof TabManager>) {
  const tab = await tabManager.createTab('a.c', 'c', '');
  if (!tab) throw new Error('tab was not created');
  return tab;
}

/** 末尾へ 1 文字打つ (EditorController と同じく、1 回の変更に番号を 1 つ取る) */
async function typeChar(proof: TypingProof, text: string, offset: number): Promise<number> {
  const group = proof.nextEditGroup();
  await proof.recordEvent({
    type: 'contentChange',
    inputType: 'insertText',
    data: text,
    rangeOffset: offset,
    rangeLength: 0,
    edit: unknownEdit(group),
  });
  return group;
}

const throughJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const restorePaths = ['IndexedDB', 'sessionStorage V2', 'sessionStorage V1'] as const;

/** 作ったタブを、別の TabManager (リロード後) で 3 つの復元経路のどれかから戻す */
async function restoreThrough(
  path: (typeof restorePaths)[number],
  created: Awaited<ReturnType<typeof createTab>>,
  content: string
): Promise<TypingProof> {
  const { internals } = await setup();
  const full = throughJson(created.typingProof.serializeState());
  stored.events = full.events;
  if (path === 'IndexedDB') {
    const row = internals.buildStoredTabData(created.id, created, 'session-1', content, full);
    return (await internals.restoreTabFromIndexedDB(throughJson(row))).typingProof;
  }
  const proofState = path === 'sessionStorage V1' ? full : throughJson(created.typingProof.serializeLightweightState());
  const storage = {
    tabOrder: [created.id],
    activeTabId: created.id,
    sessionId: 'session-1',
    tabSwitches: [],
    tabs: {
      [created.id]: {
        id: created.id,
        filename: 'a.c',
        language: 'c',
        content,
        createdAt: created.createdAt,
        proofState,
      },
    },
  };
  if (path === 'sessionStorage V1') await internals.loadFromStorageV1(storage);
  else await internals.loadFromStorageV2(storage);
  return internals.tabs.get(created.id)!.typingProof;
}

beforeEach(() => {
  spec.next = 'typing-proof@2';
  stored.events = [];
  signServer.bodies = [];
  signServer.failures = 0;
  workerConstructor.mockClear();
  turnstile.performTurnstileVerification.mockReset();
  ui.performVerificationWithUI.mockReset();
  vi.stubEnv('VITE_API_URL', 'http://api.test');
  vi.stubGlobal(
    'Worker',
    class extends InProcessPoswWorker {
      constructor() {
        super();
        workerConstructor();
      }
    }
  );
  vi.stubGlobal('navigator', { onLine: true }); // node の navigator は onLine を持たず、オフライン扱いになる
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => signResponse(init))
  );
  vi.spyOn(TabManager.prototype, 'saveToStorage').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('creating a typing-proof@2 tab', () => {
  it('asks session/start for a session-token@2 and binds the root to it', async () => {
    const { tabManager } = await setup();
    const token = await tokenV2();
    ui.performVerificationWithUI.mockResolvedValue(verification(token));

    const tab = await createTab(tabManager);

    expect(ui.performVerificationWithUI.mock.calls[0]?.[2]).toEqual({
      sessionId: 'session-1',
      fingerprintHash: FINGERPRINT_HASH,
      proofSpec: 'typing-proof@2',
    });
    expect(tab.typingProof.getTypingProofV2Context()).toEqual({
      mode: 'casual',
      anchor: { type: 'session', serverNonce: 'c'.repeat(64), sessionStartToken: token },
    });
  });

  it('never creates a PoSW worker, whichever way the tab is created', async () => {
    const { tabManager } = await setup();
    ui.performVerificationWithUI.mockResolvedValue(verification(await tokenV2()));

    const tab = await createTab(tabManager);
    await tabManager.createTabFromTemplate('b.c', 'c', '', null);
    await typeChar(tab.typingProof, 'a', 0);

    expect(workerConstructor).not.toHaveBeenCalled();
  });

  it('records the language right after the attestation', async () => {
    const { tabManager } = await setup();
    ui.performVerificationWithUI.mockResolvedValue(verification(null));

    const tab = await createTab(tabManager);

    expect(tab.typingProof.events.map((event) => event.type)).toEqual(['humanAttestation', 'languageSet']);
  });
});

describe('signing the first checkpoint', () => {
  const signedEventIndexes = (proof: TypingProof) =>
    proof.checkpoints.filter((cp) => cp.signature).map((cp) => cp.eventIndex);

  it('signs the checkpoint of the first event with the session-token@2 of the tab as soon as the tab exists', async () => {
    const { tabManager } = await setup();
    const token = await tokenV2();
    ui.performVerificationWithUI.mockResolvedValue(verification(token));

    const tab = await createTab(tabManager);
    await vi.waitFor(() => expect(signedEventIndexes(tab.typingProof)).toEqual([0]));

    expect(signServer.bodies).toHaveLength(1);
    expect(signServer.bodies[0]).toMatchObject({
      eventIndex: 0,
      checkpointIndex: 0,
      proofSpec: 'typing-proof@2',
      sessionStartToken: token,
    });
  });

  it('signs the checkpoint of the first event of a tab created from a template, with the token of the session', async () => {
    const { tabManager } = await setup();
    ui.performVerificationWithUI.mockResolvedValue(verification(await tokenV2()));
    await createTab(tabManager);

    const tab = await tabManager.createTabFromTemplate('b.c', 'c', '', null);

    await vi.waitFor(() => expect(signedEventIndexes(tab!.typingProof)).toEqual([0]));
  });

  it('keeps recording while the first signature fails, and attaches it when the retry succeeds', async () => {
    const { tabManager } = await setup();
    ui.performVerificationWithUI.mockResolvedValue(verification(await tokenV2()));
    signServer.failures = 1;

    const tab = await createTab(tabManager);
    await vi.waitFor(() => expect(signServer.bodies).toHaveLength(1));
    await typeChar(tab.typingProof, 'a', 0);

    expect(tab.typingProof.events.at(-1)?.type).toBe('contentChange');
    expect(signedEventIndexes(tab.typingProof)).toEqual([]);
    await vi.waitFor(() => expect(signedEventIndexes(tab.typingProof)).toEqual([0]), { timeout: 3000 });
  });

  it.each(['legacy', 'typing-proof@1'] as const)(
    'asks for no signature when a %s tab is created, because its first checkpoint comes at the 100th event',
    async (tabSpec) => {
      spec.next = tabSpec;
      const { tabManager } = await setup();
      ui.performVerificationWithUI.mockResolvedValue(verification(null));

      const tab = await createTab(tabManager);

      expect(tab.typingProof.checkpoints).toEqual([]);
      expect(signServer.bodies).toEqual([]);
    }
  );
});

describe('choosing the session token of a typing-proof@2 tab', () => {
  it('neither binds nor signs with a session-token@1 of the same session', async () => {
    const { tabManager, internals } = await setup();
    ui.performVerificationWithUI.mockResolvedValue(verification(TOKEN_V1));

    const tab = await createTab(tabManager);

    expect(tab.typingProof.getTypingProofV2Context()?.anchor).toEqual({ type: 'none' });
    expect(internals.findSigningToken(undefined, 'typing-proof@2')).toBeNull();
    expect(internals.findSigningToken(undefined, 'typing-proof@1')).toBe(TOKEN_V1);
    expect(signServer.bodies).toEqual([]);
  });

  it.each(Object.entries(UNKNOWN_TOKENS))(
    'uses %s for a tab of no spec, neither in the root nor to sign',
    async (_label, unknown) => {
      for (const tabSpec of SPECS) {
        spec.next = tabSpec;
        const { tabManager, internals } = await setup();
        // 作成時に届いた token と、予算の後に届いた token の両方が種類の分からないもの
        ui.performVerificationWithUI.mockResolvedValue(verification(unknown, unknown));

        const tab = await createTab(tabManager);
        await Promise.resolve();

        const anchor = (tab.typingProof.getTypingProofV1Context() ?? tab.typingProof.getTypingProofV2Context())?.anchor;
        expect(anchor ?? { type: 'none' }).toEqual({ type: 'none' });
        expect(tab.typingProof.sessionStartToken).toBeNull();
        expect(SPECS.map((each) => internals.findSigningToken(undefined, each))).toEqual([null, null, null]);
      }
    }
  );

  it('re-acquires an expired token as a session-token@2 and leaves the token of the other specs alone', async () => {
    const { tabManager, internals } = await setup();
    const expired = await tokenV2();
    const fresh = await tokenV2('2026-12-20T01:00:00.000Z');
    ui.performVerificationWithUI.mockResolvedValue(verification(expired, TOKEN_V1));
    // 通信を挟むので、拒否の処理が片付いた後に届く
    turnstile.performTurnstileVerification.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { success: true, sessionToken: fresh };
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const { signature } = (JSON.parse(String(init.body)) as SignBody).sessionStartToken as SessionStartToken;
        if (signature !== expired.signature) return signResponse(init);
        return { ok: false, status: 401, json: async () => ({ code: 'TOKEN_EXPIRED' }) } as unknown as Response;
      })
    );

    const tab = await createTab(tabManager);
    await vi.waitFor(() => expect(tab.typingProof.checkpoints[0]?.signature).toBeDefined());

    expect(turnstile.performTurnstileVerification).toHaveBeenCalledWith(
      'checkpoint_signing',
      expect.objectContaining({ sessionStart: expect.objectContaining({ proofSpec: 'typing-proof@2' }) })
    );
    expect(internals.findSigningToken(undefined, 'typing-proof@2')).toBe(fresh);
    expect(internals.findSigningToken(undefined, 'typing-proof@1')).toBe(TOKEN_V1);
  });
});

describe('restoring a typing-proof@2 tab', () => {
  it.each(restorePaths)(
    'continues as typing-proof@2 through %s with new edit groups and no PoSW worker, and the proof verifies',
    async (path) => {
      const { tabManager } = await setup();
      ui.performVerificationWithUI.mockResolvedValue(verification(null));
      const created = await createTab(tabManager);
      const before = [await typeChar(created.typingProof, 'a', 0), await typeChar(created.typingProof, 'b', 1)];
      spec.next = 'typing-proof@1'; // 既定が別の仕様でも、復元したタブの仕様は変わらない

      const restored = await restoreThrough(path, created, 'ab');
      const after = await typeChar(restored, 'c', 2);
      const proof = throughJson(await restored.exportProofV2('abc'));
      const result = await verifyProofBySpec(proof, {
        mode: 'full',
        trust: {
          checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
          checkpointKeys: [],
          examAuthorityKeys: [],
        },
        evaluationTime: '2026-12-21T00:00:00.000Z',
      });

      expect([restored.spec, after > Math.max(...before)]).toEqual(['typing-proof@2', true]);
      expect([result.support.spec, result.integrity]).toEqual(['typing-proof@2', 'proven']);
      expect(workerConstructor).not.toHaveBeenCalled();
    }
  );
});
