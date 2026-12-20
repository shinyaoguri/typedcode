/**
 * 指定した環境の鍵で署名した proof と、その鍵の registry のエントリを作る (#321 / #845)。
 *
 * 本物の staging / beta の秘密鍵は持てないので、テスト鍵にその環境を付けて registry に注入する。PoSW は固定値の
 * スタブ Worker なので、`fast` でしか検証できない。
 */

import {
  TypingProof,
  computeHash,
  createSessionStartToken,
  createSignedCheckpointEnvelope,
  type CheckpointKeyEnvironment,
  type CheckpointPublicKey,
  type FingerprintComponents,
  type ProofFile,
} from '@typedcode/shared';

export interface TestKey {
  keyId: string;
  privateKey: CryptoKey;
  registryEntry: CheckpointPublicKey;
}

/** verify-cli の tsconfig は rootDir が src なので、shared のテスト fixture を相対 import できない。 */
export async function createTestKey(environment: CheckpointKeyEnvironment): Promise<TestKey> {
  const keyPair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const publicKeyJwk = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey;
  const keyId = `test-${environment}-${Math.random().toString(16).slice(2, 10)}`;
  return {
    keyId,
    privateKey: keyPair.privateKey,
    registryEntry: {
      keyId,
      algorithm: 'ECDSA-P256',
      publicKeyJwk,
      status: 'active',
      validFrom: '2020-01-01T00:00:00Z',
      environment,
    },
  };
}

/** 固定値の PoSW を返す Worker スタブ (fast モードでしか検証しない)。 */
class PoswWorkerStub {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  postMessage(message: Record<string, unknown>): void {
    queueMicrotask(() => {
      if (!this.onmessage) return;
      if (message.type !== 'compute-posw') return;
      const data = {
        type: 'posw-result',
        requestId: message.requestId,
        iterations: message.iterations,
        nonce: 'stub-nonce',
        intermediateHash: 'stub-intermediate-hash',
        computeTimeMs: 1,
      };
      this.onmessage({ data } as MessageEvent);
    });
  }

  terminate(): void {
    // no-op
  }
}

const components: FingerprintComponents = {
  userAgent: 'TypedCode verify-cli staging key test',
  language: 'en',
  languages: ['en'],
  platform: 'FixtureOS',
  hardwareConcurrency: 4,
  deviceMemory: 8,
  screen: { width: 1, height: 1, availWidth: 1, availHeight: 1, colorDepth: 24, pixelDepth: 24, devicePixelRatio: 1 },
  timezone: 'UTC',
  timezoneOffset: 0,
  canvas: 'fixture',
  webgl: { vendor: 'fixture', renderer: 'fixture' },
  fonts: ['Arial'],
  cookieEnabled: true,
  doNotTrack: 'unspecified',
  maxTouchPoints: 0,
};

const SERVER_NONCE = 'd4'.repeat(32);
const SESSION_ID = 'session-cli-staging';
const ISSUED_AT_MS = Date.parse('2026-06-12T00:00:00.000Z');

/**
 * `key` の token で root をアンカーし、最終イベントに同じ鍵で署名 cp を 1 つ付けた proof
 * (= その環境の Worker と正直にやり取りしたセッション)。
 */
export async function buildProof(key: TestKey): Promise<ProofFile> {
  const fingerprintHash = await computeHash(JSON.stringify(components, null, 0));
  const token = await createSessionStartToken(
    { sessionId: SESSION_ID, fingerprintHash },
    {
      serverNonce: SERVER_NONCE,
      issuedAt: new Date(ISSUED_AT_MS).toISOString(),
      turnstileVerified: true,
      hostname: 'staging.typedcode.pages.dev',
      action: 'create_tab',
    },
    { keyId: key.keyId, privateKey: key.privateKey }
  );
  const proof = new TypingProof();
  await proof.initializeAnchored(
    fingerprintHash,
    components,
    SERVER_NONCE,
    token,
    new PoswWorkerStub() as unknown as Worker
  );
  let content = '';
  for (const ch of 'ok') {
    await proof.recordEvent({
      type: 'contentChange',
      inputType: 'insertText',
      data: ch,
      rangeOffset: content.length,
      rangeLength: 0,
    });
    content += ch;
  }
  const exported = await proof.exportProof(content);
  const events = exported.proof.events;
  const lastIndex = events.length - 1;
  const last = events[lastIndex]!;
  const contentHash = last.data
    ? await computeHash(typeof last.data === 'string' ? last.data : JSON.stringify(last.data))
    : '';
  const serverTimestamp = new Date(ISSUED_AT_MS + 1_000).toISOString();
  const signature = await createSignedCheckpointEnvelope(
    {
      sessionId: SESSION_ID,
      tabId: 'tab-1',
      checkpointIndex: 0,
      eventIndex: lastIndex,
      initialEventChainHash: exported.typingProofData.initialEventChainHash ?? '',
      chainHash: last.hash,
      contentHash,
      previousSignedCheckpointHash: null,
      totalEventsSincePrevious: lastIndex + 1,
      clientTimestamp: serverTimestamp,
    },
    { serverTimestamp, firstSeenAt: serverTimestamp },
    { keyId: key.keyId, privateKey: key.privateKey }
  );
  const checkpoints = [{ eventIndex: lastIndex, hash: last.hash, timestamp: last.timestamp, contentHash, signature }];
  return { ...exported, checkpoints, content, language: 'javascript' };
}

/** 色付けは TTY 依存 (module load 時に決まる) なので、比較前に ANSI を落とす。 */
export function plain(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI エスケープの除去そのものが目的
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

/** 出力のうち、`prefix` で始まる行 */
export const lineStartingWith = (text: string, prefix: string): string | undefined =>
  text.split('\n').find((line) => line.startsWith(prefix));
