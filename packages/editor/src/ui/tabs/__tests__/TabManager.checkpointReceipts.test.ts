/**
 * 署名 cp を受け取ったことを typing-proof@2 のチェーンに残す (#1147、ADR-0068 決定 5 / ADR-0069 決定 9)。
 *
 * editor が書いた proof を本物の検証器に通し、正直な記録が通信・保存・無操作のどの途切れ方でも `proven` と `anchored` を
 * 保つことを見る。TabManager・SignedCheckpointService・CheckpointReceiptRecorder・TypingProof・IndexedDB の保存層
 * (fake-indexeddb) は本物で、Monaco・Turnstile・署名サーバの境界だけをスタブする。サーバのスタブは
 * `packages/workers/src/checkpoint.ts` と同じ規則 (タブごとの最後の envelope だけを覚え、同じ内容の再送には同じ envelope を
 * 返し、番号の食い違いは 409) で、署名は shared の発行の関数で作る。時計とタイマーは進めたときだけ進む。
 */

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isIdempotentSigningRetry,
  issueSessionTokenV2,
  signCheckpointV2,
  type SessionStartSigner,
} from '@typedcode/shared/checkpoint';
import {
  checkpointIssueIntervals,
  deriveAssurance,
  projectSpecResult,
  typingProofV1,
  typingProofV2,
  verifyProofBySpec,
  type CheckpointPublicKey,
  type ExportedProofV2,
  type FingerprintComponents,
  type SignedCheckpointInput,
  type StoredEvent,
  type TypingProof,
  type TypingProofV2Detail,
} from '@typedcode/shared';
import { setStorageNamespace } from '../../../core/storageKeys.js';
import { unknownEdit } from '../../../editor/unknownEdit.js';
import {
  EventChainConflictError,
  initSessionStorageService,
  type SessionStorageService,
} from '../../../services/SessionStorageService.js';
import type { SignedCheckpointEnvelopeV2 } from '../../../services/SignedCheckpointService.js';
import type { VerificationUIResult } from '../TabVerificationUI.js';

vi.mock('monaco-editor', () => ({
  editor: {
    createModel: (content: string) => {
      let value = content;
      return {
        getValue: () => value,
        setValue: (next: string) => {
          value = next;
        },
        dispose: () => {},
      };
    },
    setModelLanguage: () => {},
  },
}));

vi.mock('../../../services/TurnstileService.js', () => ({
  isTurnstileConfigured: () => true,
  performTurnstileVerification: vi.fn(),
}));

const ui = vi.hoisted(() => ({ performVerificationWithUI: vi.fn() }));
vi.mock('../TabVerificationUI.js', () => ui);

const spec = vi.hoisted(() => ({ next: 'typing-proof@2' as 'typing-proof@1' | 'typing-proof@2' }));
vi.mock('../../../config/proofSpec.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../config/proofSpec.js')>()),
  resolveNewTabProofSpec: () => spec.next,
}));

vi.mock('../../../i18n/index.js', () => ({ t: (key: string) => key }));

const { TabManager } = await import('../TabManager.js');

type Tab = NonNullable<Awaited<ReturnType<InstanceType<typeof TabManager>['createTab']>>>;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** 最後の cp からこれだけ空けて打つと、その打鍵に次の cp ができる (typing-proof@2 の間隔は 20 秒。ADR-1330) */
const NEXT_CHECKPOINT_MS = 22 * SECOND;
const START = Date.parse('2026-12-20T00:00:00.000Z');
const components = { userAgent: 'checkpoint receipts test', language: 'en' } as unknown as FingerprintComponents;
const FINGERPRINT_HASH = typingProofV1.computeFingerprintHashV1(components);

let signer: SessionStartSigner;
let publicKey: CheckpointPublicKey;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'receipts-test-key', privateKey: pair.privateKey };
  publicKey = {
    keyId: signer.keyId,
    algorithm: 'ECDSA-P256',
    publicKeyJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
    status: 'active',
    validFrom: '2026-01-01T00:00:00.000Z',
    environment: 'production',
  };
});

/** 署名サーバと、そこまでの通信 */
class SigningServer {
  online = true;
  /** 署名して記録もするが、応答が端末に届かない (残りの回数) */
  lostResponses = 0;
  /** 応答を留めておく (`releaseResponses` まで) */
  holding = false;
  /** 署名してから応答が届くまでの時間 */
  latencyMs = 0;
  /** 届いた要求の checkpointIndex */
  requests: number[] = [];
  inFlight = 0;
  private held: Array<() => void> = [];
  /** タブごとの最後の署名 (KV の record)。書き換えると、古い値を読んだことになる */
  readonly lastEnvelope = new Map<string, SignedCheckpointEnvelopeV2>();

  releaseResponses(): void {
    this.holding = false;
    for (const deliver of this.held.splice(0)) deliver();
  }

  readonly fetch = async (_url: string, init: RequestInit): Promise<Response> => {
    this.inFlight++;
    try {
      const body = JSON.parse(String(init.body)) as SignedCheckpointInput;
      this.requests.push(body.checkpointIndex);
      if (!this.online) throw new TypeError('network down');
      const response = await this.answer(body);
      if (this.lostResponses > 0) {
        this.lostResponses--;
        throw new TypeError('connection reset');
      }
      if (this.holding || this.latencyMs > 0) {
        this.inFlight--; // 届くのを待つ間は、`settle` に片付くのを待たせない
        await new Promise<void>((deliver) => {
          if (this.holding) this.held.push(deliver);
          else setTimeout(deliver, this.latencyMs);
        });
        this.inFlight++;
      }
      return response;
    } finally {
      this.inFlight--;
    }
  };

  private async answer(input: SignedCheckpointInput): Promise<Response> {
    const last = this.lastEnvelope.get(input.tabId);
    if (last && isIdempotentSigningRetry(input, last.payload as never)) return respond(200, { envelope: last });
    if (last && input.checkpointIndex <= last.payload.checkpointIndex) {
      return respond(409, { code: 'CHECKPOINT_CONFLICT', error: 'conflict' });
    }
    const now = Math.max(Date.now(), last ? Date.parse(last.payload.serverTimestamp) + 1 : 0);
    const serverTimestamp = new Date(now).toISOString();
    const firstSeenAt = last?.payload.firstSeenAt ?? serverTimestamp;
    const envelope = await signCheckpointV2(input, { serverTimestamp, firstSeenAt }, signer);
    this.lastEnvelope.set(input.tabId, envelope);
    return respond(200, { envelope });
  }
}
const respond = (status: number, body: unknown): Response =>
  ({ ok: status === 200, status, json: async () => structuredClone(body) }) as unknown as Response;

interface TabManagerInternals {
  fingerprint: string;
  fingerprintComponents: FingerprintComponents;
  persistence: {
    currentSavePromise: Promise<void> | null;
    whenTabSaved: (tabId: string) => Promise<boolean>;
  };
  tabs: Map<string, unknown>;
}

let server: SigningServer;
/** sessionStorage の中身 (再読み込みをまたいで残る) */
let page: Map<string, string>;
let storage: SessionStorageService;
let sessionId: string;
let tabManager: InstanceType<typeof TabManager>;
let tab: Tab;

/** 偽の時計に入れていない本物の待ち (暗号処理と fake-indexeddb を進めるため) */
const letRealWorkRun = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** 時計を進めずに、いま動ける処理 (通信・保存・記録) が全部片付くまで待つ */
async function settle(): Promise<void> {
  let previous = '';
  for (let quiet = 0; quiet < 4; ) {
    await vi.advanceTimersByTimeAsync(0);
    await letRealWorkRun();
    await tabManager.whenEventsAppended(tab.id);
    const { events, checkpoints } = tab.typingProof;
    const busy =
      server.inFlight > 0 ||
      (tabManager as unknown as TabManagerInternals).persistence.currentSavePromise !== null ||
      tab.typingProof.getPendingEvents().length > 0;
    const state = `${events.length}/${checkpoints.filter((cp) => cp.signature).length}/${server.requests.length}`;
    quiet = !busy && state === previous ? quiet + 1 : 0;
    previous = state;
  }
}

/** 時計を進める。デバウンス保存 (100ms) とその続きが、残りの時間より前に片付くように区切る */
async function elapse(ms: number): Promise<void> {
  await settle();
  for (const step of ms > 200 ? [200, ms - 200] : [ms]) {
    await vi.advanceTimersByTimeAsync(step);
    await settle();
  }
}

function newTabManager(): InstanceType<typeof TabManager> {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const created = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  const internals = created as unknown as TabManagerInternals;
  internals.fingerprint = FINGERPRINT_HASH;
  internals.fingerprintComponents = components;
  return created;
}

/** タブを作る。最初のイベントの cp は、作成の中で署名に出る */
async function openTab(): Promise<void> {
  const created = await tabManager.createTab('a.c', 'c', '');
  if (!created) throw new Error('tab was not created');
  tab = created;
  await settle();
}

/** `afterMs` 待ってから、末尾へ 1 文字打つ */
async function type(text: string, afterMs: number): Promise<void> {
  await elapse(afterMs);
  const proof = tab.typingProof;
  const content = tab.model.getValue();
  tab.model.setValue(content + text);
  await proof.recordEvent({
    type: 'contentChange',
    inputType: 'insertText',
    data: text,
    rangeOffset: content.length,
    rangeLength: 0,
    edit: unknownEdit(proof.nextEditGroup()),
  });
  await settle();
}

/** 保存されたものだけから、タブを別の TabManager で戻す (ページの再読み込み) */
async function reload(): Promise<void> {
  const tabId = tab.id;
  tab.signedCheckpointService?.dispose();
  tabManager.suspendPersistence();
  tabManager = newTabManager();
  if (!(await tabManager.loadFromStorage())) throw new Error('nothing was restored');
  tab = tabManager.getTab(tabId)!;
  await settle();
}

const receiptIndexes = (proof: TypingProof): number[] =>
  proof.events
    .filter((event) => event.type === 'checkpointReceived')
    .map((event) => (event.data as unknown as { checkpointIndex: number }).checkpointIndex);

/** 最後の受領のイベントの番号 */
const lastReceiptAt = (events: ReadonlyArray<{ type: string }>): number =>
  events.map((event) => event.type).lastIndexOf('checkpointReceived');

/** 署名の付いた cp の envelope (作った順) */
const signedCheckpoints = (proof: TypingProof): SignedCheckpointEnvelopeV2[] =>
  proof.checkpoints.flatMap((cp) => (cp.signature as unknown as SignedCheckpointEnvelopeV2 | undefined) ?? []);

/** 通信を戻す (ブラウザの `online` の代わりに、待っている署名を送り直させる) */
async function reconnect(): Promise<void> {
  server.online = true;
  tab.signedCheckpointService!.retryPendingSignatures();
  await settle();
}

/** サーバは署名したが応答が届かず、そのまま `idleMs` のあいだ通信が切れていた。戻ると、元の時刻の署名が届く */
async function receiveAfterIdle(idleMs: number): Promise<void> {
  server.online = false;
  await elapse(idleMs);
  await reconnect();
  await elapse(SECOND);
  expect(signedCheckpoints(tab.typingProof)).toHaveLength(2);
  expect(receiptIndexes(tab.typingProof)).toEqual([0]);
}

/** 提出する proof。署名を待つので、最後の cp の署名も入る */
async function exportProof(): Promise<ExportedProofV2> {
  const proof = await tab.typingProof.exportProofV2(tab.model.getValue());
  await elapse(SECOND);
  return JSON.parse(JSON.stringify(proof)) as ExportedProofV2;
}

/** 公式の Web・CLI と同じ写しで、保証の水準と、失敗した検査と、下界を読む */
async function verify(proof: ExportedProofV2) {
  const result = await verifyProofBySpec(proof, {
    mode: 'full',
    trust: { checkpointKeyEnvironments: ['production'], checkpointKeys: [publicKey], examAuthorityKeys: [] },
    evaluationTime: new Date(Date.now()).toISOString(),
  });
  const events = proof.proof.events as unknown as StoredEvent[];
  const projected = projectSpecResult({ proof, events, spec: result }).result;
  const signed = projected.signedCheckpoints;
  const { integrity, temporal } = deriveAssurance({
    evaluated: true,
    metadataValid: projected.metadataValid,
    chainValid: projected.chainValid,
    rootAnchored: projected.rootAnchored ?? false,
    signedCheckpoints: {
      anchored: signed?.anchored ?? false,
      valid: signed?.valid ?? false,
      sparse: signed?.density?.sparse,
      postHocSuspected: signed?.temporal?.postHocSuspected,
      terminal: signed?.coverage.terminalAnchored ?? false,
    },
    sessionTokenMismatch: projected.sessionTokenMismatch ?? false,
    isPureTyping: projected.isPureTyping,
    poswSkipped: projected.poswSkipped ?? false,
  });
  return {
    levels: { integrity, temporal },
    failures: Object.values(result.checks).flatMap((check) => (check.status === 'fail' ? [check.code] : [])),
    receipts: (result.detail as TypingProofV2Detail | undefined)?.checkpointReceipts ?? null,
  };
}
const HONEST = { integrity: 'proven', temporal: 'anchored' };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: START });
  spec.next = 'typing-proof@2';
  server = new SigningServer();
  globalThis.indexedDB = new IDBFactory();
  setStorageNamespace('');
  page = new Map();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => page.get(key) ?? null,
    setItem: (key: string, value: string) => page.set(key, value),
    removeItem: (key: string) => page.delete(key),
  });
  vi.stubGlobal('navigator', {
    userAgent: 'checkpoint receipts test',
    get onLine() {
      return server.online;
    },
  });
  vi.stubGlobal('fetch', server.fetch);
  vi.stubEnv('VITE_API_URL', 'http://api.test');
  for (const method of ['log', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});

  storage = await initSessionStorageService();
  sessionId = (await storage.createSession()).sessionId;
  const sessionToken = await issueSessionTokenV2(
    { sessionId, fingerprintHash: FINGERPRINT_HASH },
    {
      serverNonce: 'c'.repeat(64),
      issuedAt: new Date(START).toISOString(),
      turnstileVerified: true,
      hostname: null,
      action: null,
    },
    signer
  );
  ui.performVerificationWithUI.mockResolvedValue({
    verificationState: 'verified',
    verificationDetails: { timestamp: new Date(START).toISOString() },
    attestationData: {
      verified: true,
      score: 1,
      action: 'create_tab',
      timestamp: new Date(START).toISOString(),
      hostname: 'localhost',
      signature: 'unsigned',
    },
    result: { success: true },
    sessionToken,
    lateSessionToken: Promise.resolve(null),
  } as unknown as VerificationUIResult);
  tabManager = newTabManager();
});

afterEach(() => {
  tab.signedCheckpointService?.dispose();
  tabManager.suspendPersistence();
  storage.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('the receipts of an honest record', () => {
  it('cover every signed checkpoint except the last one of the export, and leave the proof anchored', async () => {
    await openTab();
    for (const char of 'abcdef') await type(char, 12 * SECOND);
    const proof = await exportProof();

    const { levels, receipts } = await verify(proof);
    const signed = signedCheckpoints(tab.typingProof).map(({ payload }) => payload.checkpointIndex);
    expect(levels).toEqual(HONEST);
    expect(receipts!.lowerBounds.map((bound) => bound.checkpointIndex)).toEqual(signed.slice(0, -1));
    expect(signed.length).toBeGreaterThan(2);
  });

  it('do not count as a lower bound, and do not fail the proof, when their checkpoint is not in the proof', async () => {
    await openTab();
    for (const char of 'abcd') await type(char, NEXT_CHECKPOINT_MS);
    const proof = await exportProof();
    const last = receiptIndexes(tab.typingProof).at(-1)!;
    proof.checkpoints = proof.checkpoints!.filter((cp) => cp.signature!.payload.checkpointIndex < last);

    const { levels, receipts } = await verify(proof);
    expect(levels.integrity).toBe('proven');
    expect(receipts!.lowerBounds.map((bound) => bound.checkpointIndex)).not.toContain(last);
    expect(receipts!.missingCheckpointEventIndexes).toEqual([lastReceiptAt(proof.proof.events)]);
  });
});

describe('a rewritten record', () => {
  type Event = ExportedProofV2['proof']['events'][number];

  /**
   * イベントの列を書き換え、チェーン・cp・署名・最後の hash を作り直す (署名まで取り直せる改竄者の役)。落ちる理由が
   * 受領の記録だけになる。書き換えた所より前の署名は元のまま
   */
  async function forge(proof: ExportedProofV2, rewrite: (events: Event[]) => Event[]): Promise<ExportedProofV2> {
    const forged = structuredClone(proof);
    const signedEvents = forged.checkpoints!.map((cp) => forged.proof.events[cp.eventIndex]!);
    const timestamps = forged.proof.events.map((event) => event.timestamp);
    let previousHash = forged.typingProofData.initialEventChainHash;
    forged.proof.events = rewrite([...forged.proof.events]).map((event, sequence) => {
      Object.assign(event, { sequence, timestamp: timestamps[sequence], previousHash });
      previousHash = typingProofV2.computeEventHashV2({ ...event });
      return Object.assign(event, { hash: previousHash });
    });
    let previous: typingProofV2.SignedCheckpointPayloadV2 | null = null;
    for (const [i, cp] of forged.checkpoints!.entries()) {
      const { sequence: eventIndex, hash, timestamp } = signedEvents[i]!;
      if (cp.hash !== hash) {
        const payload = {
          ...cp.signature!.payload,
          eventIndex,
          chainHash: hash,
          previousSignedCheckpointHash: previous && typingProofV2.computeCheckpointLinkHashV2(previous),
          totalEventsSincePrevious: eventIndex - (previous?.eventIndex ?? -1),
        };
        Object.assign(cp, { eventIndex, hash, timestamp });
        cp.signature = await typingProofV2.createSignedCheckpointV2(payload, signer);
      }
      previous = cp.signature!.payload;
    }
    Object.assign(forged.typingProofData, { finalEventChainHash: previousHash });
    forged.proof.finalHash = previousHash;
    forged.typingProofHash = typingProofV2.computeFinalHashV2(forged.typingProofData);
    return forged;
  }

  /** 受領が 3 件以上あり、最後の受領より後に打鍵がある proof */
  async function recordedProof(): Promise<ExportedProofV2> {
    await openTab();
    for (const char of 'abcde') await type(char, 12 * SECOND);
    await type('f', SECOND);
    return exportProof();
  }

  it('fails when only the hash in a receipt is changed', async () => {
    const proof = await recordedProof();
    const receipt = proof.proof.events[lastReceiptAt(proof.proof.events)]!;
    Object.assign(receipt.data as object, { envelopeHash: 'f'.repeat(64) });
    expect((await verify(proof)).failures).toContain('hash-mismatch');
  });

  it('fails when the hash in a receipt is changed and the rest of the proof is rebuilt around it', async () => {
    const proof = await recordedProof();
    const forged = await forge(proof, (events) => {
      Object.assign(events[lastReceiptAt(events)]!.data as object, { envelopeHash: 'f'.repeat(64) });
      return events;
    });
    expect((await verify(forged)).failures).toEqual(['checkpoint-receipt-mismatch']);
  });

  it('fails when a receipt is moved before the event of its checkpoint and the rest is rebuilt around it', async () => {
    const proof = await recordedProof();
    const forged = await forge(proof, (events) => {
      const [receipt] = events.splice(lastReceiptAt(events), 1);
      const { checkpointIndex } = receipt!.data as unknown as { checkpointIndex: number };
      const signed = proof.checkpoints!.find((cp) => cp.signature!.payload.checkpointIndex === checkpointIndex)!;
      events.splice(signed.eventIndex, 0, receipt!);
      return events;
    });
    expect((await verify(forged)).failures).toEqual(['checkpoint-receipt-order']);
  });

  it('passes when nothing is changed (control for the rebuilding)', async () => {
    const proof = await recordedProof();
    expect((await verify(await forge(proof, (events) => events))).failures).toEqual([]);
  });
});

describe('an unreliable network', () => {
  it('records a checkpoint once when its response is lost and it is sent again', async () => {
    await openTab();
    await type('a', 10 * SECOND);
    server.lostResponses = 2;
    await type('b', 12 * SECOND);
    await elapse(5 * SECOND);

    expect(server.requests.filter((checkpointIndex) => checkpointIndex === 1)).toHaveLength(3);
    expect(receiptIndexes(tab.typingProof)).toEqual([0, 1]);
    await type('c', SECOND);
    expect((await verify(await exportProof())).levels).toEqual(HONEST);
  });

  it('records only the newer checkpoint when a response arrives after a newer checkpoint was made', async () => {
    await openTab();
    server.holding = true;
    await type('a', NEXT_CHECKPOINT_MS);
    await type('b', NEXT_CHECKPOINT_MS);
    expect(tab.typingProof.checkpoints).toHaveLength(3);
    server.releaseResponses();
    await elapse(SECOND);

    expect(receiptIndexes(tab.typingProof)).toEqual([0, 2]);
    await type('c', SECOND);
    expect((await verify(await exportProof())).levels).toEqual(HONEST);
  });

  it('says only that 15 minutes offline lie after the issue of A and before the issue of B', async () => {
    await openTab();
    await elapse(SECOND);
    const receiptOfA = tab.typingProof.events.length - 1;
    server.online = false;
    for (let i = 0; i < 45; i++) await type('a', 20 * SECOND);
    expect(Date.now() - START).toBeGreaterThan(15 * MINUTE);
    expect(tab.typingProof.checkpoints).toHaveLength(46);

    const lastOffline = tab.typingProof.events.length - 1;
    server.latencyMs = 200;
    await reconnect();
    while (signedCheckpoints(tab.typingProof).length < 46) await elapse(200);
    await type('b', SECOND);
    await elapse(100);
    // 復旧して 1 件ずつ続けて届いた 45 件のうち、記録するのは最後の 1 件
    expect(receiptIndexes(tab.typingProof)).toEqual([0, 45]);
    const proof = await exportProof();

    const { levels, receipts } = await verify(proof);
    const signed = signedCheckpoints(tab.typingProof).map(({ payload }) => payload);
    const [a, b] = [0, 45].map((checkpointIndex) => {
      const { serverTimestamp } = signed.find((payload) => payload.checkpointIndex === checkpointIndex)!;
      return { checkpointIndex, serverTimestamp };
    });
    const intervals = checkpointIssueIntervals({
      lowerBounds: receipts!.lowerBounds,
      signedCheckpoints: signed,
      eventCount: proof.proof.events.length,
    });
    expect(levels.integrity).toBe('proven');
    expect(
      intervals.filter((interval) => interval.toEventIndex > receiptOfA && interval.fromEventIndex <= lastOffline)
    ).toEqual([{ fromEventIndex: receiptOfA, toEventIndex: lastOffline, issuedAfter: a, issuedBefore: b }]);
  });
});

describe('a person who stops typing', () => {
  it.each([
    ['at once', 0],
    ['after 21 seconds', 21 * SECOND],
  ])('adds no event and no checkpoint for 10 minutes when every signature arrives %s', async (_label, latencyMs) => {
    await openTab();
    await elapse(SECOND);
    server.latencyMs = latencyMs;
    await type('a', NEXT_CHECKPOINT_MS);
    await elapse(latencyMs);
    await elapse(SECOND);
    const size = (): number[] => [tab.typingProof.events.length, tab.typingProof.checkpoints.length];
    const before = size();
    for (let waitedMs = 0; waitedMs < 10 * MINUTE; waitedMs += 5 * SECOND) await elapse(5 * SECOND);
    expect(signedCheckpoints(tab.typingProof)).toHaveLength(2);
    expect(size()).toEqual(before);
  });

  it('keeps a response that came after 5 idle minutes until the next checkpoint, so the proof stays anchored', async () => {
    await openTab();
    server.lostResponses = 1;
    await type('a', NEXT_CHECKPOINT_MS);
    await receiveAfterIdle(5 * MINUTE);

    server.holding = true; // 次の cp の応答は、作った直後の記録より後に届く
    await type('b', SECOND);
    await elapse(100);
    expect(tab.typingProof.events.slice(-2).map((event) => event.type)).toEqual([
      'contentChange',
      'checkpointReceived',
    ]);
    expect(tab.typingProof.checkpoints.at(-1)!.eventIndex).toBe(tab.typingProof.events.length - 2);
    expect(receiptIndexes(tab.typingProof)).toEqual([0, 1]);
    // cp を作ったイベントの記録の途中では足さない (足すと、番号の飛びを疑う警告が出る)
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('Sequence'));
    server.releaseResponses();
    await elapse(SECOND);
    expect(receiptIndexes(tab.typingProof)).toEqual([0, 1, 2]);
    await type('c', SECOND);
    expect((await verify(await exportProof())).levels).toEqual(HONEST);
  });

  it('keeps the proof valid when it is exported the moment the late response could be recorded', async () => {
    await openTab();
    server.lostResponses = 1;
    await type('a', NEXT_CHECKPOINT_MS);
    await receiveAfterIdle(5 * MINUTE);
    await type('b', SECOND);
    expect((await verify(await exportProof())).levels).toEqual(HONEST);
  });

  it('never records a response that came after 40 idle seconds when the next checkpoint is that of the export', async () => {
    await openTab();
    server.lostResponses = 1;
    await type('a', NEXT_CHECKPOINT_MS);
    await type('b', 100);
    await receiveAfterIdle(40 * SECOND);
    const proof = await exportProof();

    expect(receiptIndexes(tab.typingProof)).toEqual([0]);
    expect(tab.typingProof.events.length).toBe(proof.proof.events.length);
    expect((await verify(proof)).levels).toEqual(HONEST);
  });
});

describe('an export', () => {
  it('gets no receipt after its last event, and recording goes on with the next checkpoint', async () => {
    await openTab();
    await type('a', SECOND);
    const first = await exportProof();
    await elapse(5 * SECOND);
    expect(tab.typingProof.events.length).toBe(first.proof.events.length);

    await type('b', NEXT_CHECKPOINT_MS);
    await elapse(SECOND);
    const exported = first.checkpoints!.at(-1)!.signature!.payload.checkpointIndex;
    expect(receiptIndexes(tab.typingProof)).toEqual([0, exported + 1]);
    await type('c', SECOND);
    expect((await verify(await exportProof())).levels).toEqual(HONEST);
  });

  it('stays anchored when the response of an earlier checkpoint arrives while it is running', async () => {
    await openTab();
    server.holding = true;
    await type('a', NEXT_CHECKPOINT_MS);
    await type('b', SECOND);
    const exporting = tab.typingProof.exportProofV2(tab.model.getValue());
    server.releaseResponses();
    const exported = await exporting;
    await elapse(SECOND);

    expect(tab.typingProof.events.length).toBe(exported.proof.events.length);
    expect((await verify(JSON.parse(JSON.stringify(exported)))).levels).toEqual(HONEST);
  });
});

describe('closing and reloading', () => {
  /** 署名を cp に付けたが、その状態をまだ保存していない (デバウンスの 100ms の間) ところまで進める */
  async function attachWithoutSaving(): Promise<void> {
    await openTab();
    await elapse(SECOND);
    server.holding = true;
    await type('a', NEXT_CHECKPOINT_MS);
    await elapse(SECOND);
    server.releaseResponses();
    await settle();
    expect(signedCheckpoints(tab.typingProof)).toHaveLength(2);
  }

  it('records nothing before the signature is saved, so a reload at that moment signs and records it again', async () => {
    await attachWithoutSaving();
    expect(receiptIndexes(tab.typingProof)).toEqual([0]);
    await reload();
    expect(server.requests.filter((checkpointIndex) => checkpointIndex === 1)).toHaveLength(2);

    await type('b', SECOND);
    await elapse(SECOND);
    expect(receiptIndexes(tab.typingProof)).toEqual([0, 1]);
    await type('c', SECOND);
    expect((await verify(await exportProof())).levels).toEqual(HONEST);
  });

  it('does not record a checkpoint again after a reload right after its receipt', async () => {
    await attachWithoutSaving();
    await elapse(100);
    expect(receiptIndexes(tab.typingProof)).toEqual([0, 1]);
    await reload();

    await type('b', SECOND);
    await elapse(SECOND);
    expect(receiptIndexes(tab.typingProof)).toEqual([0, 1]);
    expect((await verify(await exportProof())).levels).toEqual(HONEST);
  });

  it('discards an envelope that contradicts the receipt in the restored chain, and attaches the recorded one', async () => {
    await attachWithoutSaving();
    await elapse(SECOND);
    const [previous, received] = signedCheckpoints(tab.typingProof);
    // 署名の無い状態だけが残り、サーバは最後の署名をまだ読めない (KV の伝播の遅れ)
    const key = [...page.keys()].find((name) => page.get(name)!.includes(tab.id))!;
    const saved = JSON.parse(page.get(key)!);
    delete saved.tabs[tab.id].proofState.checkpoints[1].signature;
    page.set(key, JSON.stringify(saved));
    server.lastEnvelope.set(tab.id, previous!);
    await reload();
    await type('b', SECOND);
    expect(server.requests.filter((checkpointIndex) => checkpointIndex === 1).length).toBeGreaterThan(1);
    expect(signedCheckpoints(tab.typingProof)).toEqual([previous]);

    server.lastEnvelope.set(tab.id, received!);
    await elapse(5 * SECOND);
    expect(signedCheckpoints(tab.typingProof)[1]).toEqual(received);
    expect((await verify(await exportProof())).levels).toEqual(HONEST);
  });

  it('records no late response after the signing of the tab is disposed', async () => {
    await openTab();
    server.lostResponses = 1;
    await type('a', NEXT_CHECKPOINT_MS);
    await receiveAfterIdle(5 * MINUTE);
    tab.signedCheckpointService!.dispose();
    await type('b', SECOND);
    await elapse(SECOND);
    expect(receiptIndexes(tab.typingProof)).toEqual([0]);
  });

  it.each([
    ['closed', () => tabManager.deleteTab(tab.id)],
    ['stopped by another page', () => tabManager.suspendPersistence()],
  ])('records nothing in a tab that is %s before the signature is saved', async (_label, stop) => {
    await attachWithoutSaving();
    const { typingProof, id } = tab;
    stop();
    await elapse(SECOND);
    expect(receiptIndexes(typingProof)).toEqual([0]);
    expect((await storage.getEvents(id)).filter((event) => event.type === 'checkpointReceived')).toHaveLength(1);
  });

  it.each([
    ['IndexedDB', () => vi.spyOn(storage, 'saveTab').mockRejectedValue(new Error('write failed'))],
    [
      'sessionStorage',
      () =>
        vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => {
          throw new DOMException('full', 'QuotaExceededError');
        }),
    ],
  ])('does not record a checkpoint whose signature cannot be saved to %s', async (_label, breakStorage) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await attachWithoutSaving();
    const broken = breakStorage();
    await elapse(SECOND);
    broken.mockRestore();
    await elapse(5 * SECOND);
    expect(receiptIndexes(tab.typingProof)).toEqual([0]);

    await type('b', NEXT_CHECKPOINT_MS);
    await elapse(SECOND);
    expect(receiptIndexes(tab.typingProof)).toEqual([0, 2]);
    await type('c', SECOND);
    expect((await verify(await exportProof())).levels).toEqual(HONEST);
  });
});

describe('waiting until a tab is saved', () => {
  /** 保存を待ち始めて `interrupt` を挟み、保存の時間が過ぎた後の答え。答えが出なければ undefined */
  async function answerAfter(interrupt: () => unknown): Promise<boolean | undefined> {
    await openTab();
    await elapse(SECOND);
    let answer: boolean | undefined;
    void (tabManager as unknown as TabManagerInternals).persistence.whenTabSaved(tab.id).then((saved) => {
      answer = saved;
    });
    interrupt();
    await elapse(SECOND);
    return answer;
  }

  it('answers true once the tab is written', async () => {
    expect(await answerAfter(() => {})).toBe(true);
  });

  it.each([
    ['the tab is closed', () => tabManager.deleteTab(tab.id)],
    ['every tab is closed', () => tabManager.closeAllTabs()],
    ['saving is stopped', () => tabManager.suspendPersistence()],
    ['IndexedDB cannot be used', () => vi.spyOn(storage, 'isInitialized').mockReturnValue(false)],
    [
      'another page has written a different chain for the tab',
      () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const conflict = new EventChainConflictError(tab.id, tab.typingProof.events.length, 'theirs', 'ours');
        vi.spyOn(storage, 'appendEvent').mockRejectedValue(conflict);
        void tab.typingProof.recordEvent({ type: 'keyDown', data: null });
      },
    ],
  ])('answers false when %s', async (_label, interrupt) => {
    expect(await answerAfter(interrupt)).toBe(false);
  });

  it('gives no answer for a tab that is not listed yet, until it is saved after it is listed', async () => {
    const { tabs } = tabManager as unknown as TabManagerInternals;
    expect(await answerAfter(() => tabs.delete(tab.id))).toBeUndefined();
    const waiting = (tabManager as unknown as TabManagerInternals).persistence.whenTabSaved(tab.id);
    tabs.set(tab.id, tab);
    await elapse(SECOND);
    expect(await waiting).toBe(true);
  });

  it('answers false at once when saving is already stopped', async () => {
    await openTab();
    tabManager.suspendPersistence();
    expect(await (tabManager as unknown as TabManagerInternals).persistence.whenTabSaved(tab.id)).toBe(false);
  });
});
