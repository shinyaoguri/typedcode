/**
 * TabManager.findSigningToken の仕様別の解決 (#935 / 受け入れ条件 b)。
 *
 * 1 つのセッションに legacy のタブと typing-proof@1 のタブが同居しうる。署名 cp は token の仕様で決まり、
 * 別の仕様の token で署名すると Worker が SPEC_MISMATCH で拒否するので、署名するタブと同じ仕様の token だけを返す。
 */

import { describe, it, expect, vi } from 'vitest';

vi.mock('monaco-editor', () => ({
  editor: {
    createModel: (content: string) => ({ getValue: () => content }),
    setModelLanguage: () => {},
  },
}));

vi.mock('../../../services/TurnstileService.js', () => ({
  isTurnstileConfigured: () => false,
  performTurnstileVerification: vi.fn(),
}));

vi.mock('../TabVerificationUI.js', () => ({
  performVerificationWithUI: vi.fn(),
}));

vi.mock('../../../services/SessionStorageService.js', () => ({
  getSessionStorageService: () => ({
    getCurrentSessionId: () => 'session-1',
    isInitialized: () => false,
  }),
}));

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { TabManager } = await import('../TabManager.js');

type Spec = 'legacy' | 'typing-proof@1';
interface Token {
  payload: Record<string, unknown>;
  signature: string;
}
interface TabManagerInternals {
  tabs: Map<string, unknown>;
  signingOnlyToken: Token | null;
  signingOnlyTokenV1: Token | null;
  findSigningToken: (sessionId: string | undefined, spec: Spec) => Token | null;
}

function legacyToken(issuedAt: string): Token {
  return { payload: { sessionId: 'session-1', issuedAt, version: 1 }, signature: `legacy-${issuedAt}` };
}
function v1Token(issuedAt: string): Token {
  return {
    payload: {
      sessionId: 'session-1',
      issuedAt,
      kind: 'session-token',
      specVersion: 1,
      proofSpec: 'typing-proof@1',
    },
    signature: `v1-${issuedAt}`,
  };
}
function legacyTab(token: Token): unknown {
  return { typingProof: { sessionStartToken: token } };
}
function v1Tab(token: Token): unknown {
  return {
    typingProof: {
      spec: 'typing-proof@1',
      sessionStartToken: null,
      getTypingProofV1Context: () => ({ anchor: { type: 'session', sessionStartToken: token } }),
    },
  };
}

function setup(): TabManagerInternals {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  return new TabManager(
    editor as unknown as ConstructorParameters<typeof TabManager>[0]
  ) as unknown as TabManagerInternals;
}

describe('TabManager.findSigningToken per proof spec (#935)', () => {
  it('returns only a same-spec token even when a newer token of the other spec exists in the same session', () => {
    const tm = setup();
    const legacy = legacyToken('2026-01-01T00:00:00.000Z');
    const v1 = v1Token('2026-01-02T00:00:00.000Z');
    tm.tabs.set('legacy-tab', legacyTab(legacy));
    tm.tabs.set('v1-tab', v1Tab(v1));

    expect(tm.findSigningToken(undefined, 'legacy')).toBe(legacy);
    expect(tm.findSigningToken(undefined, 'typing-proof@1')).toBe(v1);
  });

  it('returns null for a spec that has no token instead of borrowing the other spec token', () => {
    const tm = setup();
    tm.tabs.set('legacy-tab', legacyTab(legacyToken('2026-01-01T00:00:00.000Z')));

    expect(tm.findSigningToken(undefined, 'typing-proof@1')).toBeNull();
  });

  it('keeps the signing-only tokens separate per spec', () => {
    const tm = setup();
    const legacyOnly = legacyToken('2026-02-01T00:00:00.000Z');
    const v1Only = v1Token('2026-03-01T00:00:00.000Z');
    tm.signingOnlyToken = legacyOnly;
    tm.signingOnlyTokenV1 = v1Only;

    expect(tm.findSigningToken(undefined, 'legacy')).toBe(legacyOnly);
    expect(tm.findSigningToken(undefined, 'typing-proof@1')).toBe(v1Only);
  });
});
