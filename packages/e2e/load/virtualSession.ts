/**
 * 1 セッション (1 人・1 タブ) ぶんの記録と、本物の `SignedCheckpointService` (#1013)。
 *
 * 打鍵・PoSW・イベント列は作らない。cp のハッシュは seed から作った合成値で、署名の経路が読む項目だけを埋める。
 */

import type { CheckpointData } from '@typedcode/shared';
import { TYPING_PROOF_V2_SPEC } from '../../editor/src/config/proofSpec.js';
import {
  SignedCheckpointService,
  type AnySignedCheckpointEnvelope,
} from '../../editor/src/services/SignedCheckpointService.js';
import type { SignedEnvelope, SignedRecord } from './chainCheck.js';
import { seededHex64, seededRandom } from './seededRandom.js';
import { BENCH_API_URL, type SigningServer } from './signingServer.js';

/** 1 つの cp に入るイベントの数 (合成値。署名の経路の処理量には関わらない) */
const EVENTS_PER_CHECKPOINT = 50;

interface RecordedCheckpoint {
  checkpoint: CheckpointData;
  createdAt: number;
  /** 署名が付いた時刻 (ms)。まだなら null */
  signedAt: number | null;
  envelope: SignedEnvelope | null;
}

export class VirtualSession {
  readonly sessionId: string;
  readonly tabId = 'tab-1';
  /** 回線が通じているか (false の間は送っても届かない) */
  connected = true;
  /** ブラウザの `navigator.onLine` */
  onLine = true;
  readonly service: SignedCheckpointService;
  private readonly recorded: RecordedCheckpoint[] = [];
  private readonly byEventIndex = new Map<number, RecordedCheckpoint>();
  /** このセッションのブラウザの `window`。service が `online` イベントを購読する先 */
  private readonly window = new EventTarget();

  private constructor(
    server: SigningServer,
    private readonly seed: number,
    index: number,
    token: Awaited<ReturnType<SigningServer['issueToken']>>
  ) {
    this.sessionId = token.payload.sessionId;
    const rootHash = seededHex64(seed, `root:${index}`);
    this.service = withWindow(
      this.window,
      () =>
        new SignedCheckpointService({
          apiUrl: BENCH_API_URL,
          spec: TYPING_PROOF_V2_SPEC,
          sessionId: this.sessionId,
          tabId: this.tabId,
          getInitialEventChainHash: () => rootHash,
          getSessionStartToken: () => token,
          attachSignature: (eventIndex, envelope) => this.attach(eventIndex, envelope),
          isOnline: () => this.onLine,
          fetchImpl: server.fetchFor(() => this.connected),
          random: seededRandom(seed, `backoff:${index}`),
        })
    );
  }

  static async create(server: SigningServer, seed: number, index: number): Promise<VirtualSession> {
    const token = await server.issueToken(`bench-${seed}-${index}`);
    return new VirtualSession(server, seed, index, token);
  }

  /** 新しい cp を 1 つ作り、本物のクライアントに渡す (`CheckpointManager` のフックと同じ入口) */
  createCheckpoint(): void {
    const position = this.recorded.length;
    const eventIndex = (position + 1) * EVENTS_PER_CHECKPOINT - 1;
    const checkpoint: CheckpointData = {
      eventIndex,
      hash: seededHex64(this.seed, `${this.sessionId}:chain:${position}`),
      timestamp: 0,
      contentHash: seededHex64(this.seed, `${this.sessionId}:content:${position}`),
    };
    const entry: RecordedCheckpoint = { checkpoint, createdAt: performance.now(), signedAt: null, envelope: null };
    this.recorded.push(entry);
    this.byEventIndex.set(eventIndex, entry);
    this.service.handleNewCheckpoint(checkpoint);
  }

  /** ブラウザがオンラインに戻る (`navigator.onLine` が true になり、`online` イベントが出る) */
  goOnline(): void {
    this.onLine = true;
    this.window.dispatchEvent(new Event('online'));
  }

  get checkpointCount(): number {
    return this.recorded.length;
  }

  get signedCount(): number {
    return this.recorded.reduce((n, c) => n + (c.envelope ? 1 : 0), 0);
  }

  /** 最後の cp が作られた時刻と、署名が付いた時刻 (まだなら null) */
  get tail(): { createdAt: number; signedAt: number | null } {
    const last = this.recorded.at(-1);
    if (!last) throw new Error('no checkpoint yet');
    return { createdAt: last.createdAt, signedAt: last.signedAt };
  }

  signedRecord(): SignedRecord {
    return {
      sessionId: this.sessionId,
      tabId: this.tabId,
      envelopes: this.recorded.flatMap((c) => (c.envelope ? [c.envelope] : [])),
    };
  }

  private attach(eventIndex: number, envelope: AnySignedCheckpointEnvelope): boolean {
    const entry = this.byEventIndex.get(eventIndex);
    if (!entry) return false;
    entry.envelope = envelope as SignedEnvelope;
    entry.signedAt = performance.now();
    return true;
  }
}

/**
 * service は作るときに global の `window` へ `online` のリスナを付ける。Node に `window` は無いので、作る間だけ
 * そのセッションの EventTarget を見せる (作った後は元に戻し、ほかのコードにブラウザだと思わせない)。
 */
function withWindow<T>(window: EventTarget, create: () => T): T {
  const scope = globalThis as { window?: unknown };
  scope.window = window;
  try {
    return create();
  } finally {
    delete scope.window;
  }
}
