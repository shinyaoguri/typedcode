/**
 * SignedCheckpointService - Workers の /api/checkpoint/sign に対する非同期クライアント.
 *
 * 役割:
 * - CheckpointManager の onCheckpointCreated フックを購読し、新規 checkpoint を
 *   Workers に送って ECDSA-P256 署名を取得する。
 * - 取得した envelope を TypingProof.attachSignedCheckpoint で書き戻す。
 * - 書き戻したことを、受領の記録器 (`receipts`。typing-proof@2 のタブだけ) へ知らせる (#1147)。
 * - オフライン/失敗時は指数バックオフで再送。再送は予約した時刻まで送らない (#1008)。例外は、サーバの応答が
 *   無かった cp を提出のときに 1 回だけ早く送ること (#1058)。
 * - 1 tab につき 1 インスタンス。`tabId` は constructor で固定。
 *
 * スコープ外 (将来):
 * - IndexedDB への queue 永続化。現状は in-memory + 既存の TypingProof.checkpoints
 *   のうち未署名のものを restore() で再キューする方式。
 * - 公開鍵の API フェッチ。本番運用時にも registry が source of truth。
 */

import { typingProofV1, typingProofV2 } from '@typedcode/shared';
import type { CheckpointData, SignedCheckpointEnvelope, SignedCheckpointInput } from '@typedcode/shared';
import { SIGNING_FLUSH_RESEND_JITTER_MS, WORKERS_FETCH_TIMEOUT_MS } from '../config/timeouts.js';
import { LEGACY_PROOF_SPEC, type TabProofSpec } from '../config/proofSpec.js';
import type { CheckpointReceiptRecorder } from './CheckpointReceiptRecorder.js';
import type { AnySessionToken } from './sessionToken.js';

/** typing-proof@1 の署名 cp (signed-checkpoint@1) */
export type SignedCheckpointEnvelopeV1 = typingProofV1.SignedEnvelopeV1<typingProofV1.SignedCheckpointPayloadV1>;

/** typing-proof@2 の署名 cp (signed-checkpoint@2。#1175) */
export type SignedCheckpointEnvelopeV2 = typingProofV1.SignedEnvelopeV1<typingProofV2.SignedCheckpointPayloadV2>;

/** どれかの仕様の署名 cp。payload の `sessionId` / `tabId` / `checkpointIndex` / `eventIndex` / `firstSeenAt` は共通 */
export type AnySignedCheckpointEnvelope =
  | SignedCheckpointEnvelope
  | SignedCheckpointEnvelopeV1
  | SignedCheckpointEnvelopeV2;

/**
 * sign の body に足す仕様の申告。cp の仕様は token の種類が決め、この申告は食い違いを早く落とすためのもの
 * (Worker が `SPEC_MISMATCH` で返す)。legacy の body は変えない
 */
function declaredProofSpecOf(spec: TabProofSpec): { proofSpec?: Exclude<TabProofSpec, 'legacy'> } {
  switch (spec) {
    case 'legacy':
      return {};
    case 'typing-proof@1':
    case 'typing-proof@2':
      return { proofSpec: spec };
  }
}

export interface SignedCheckpointServiceOptions {
  apiUrl: string;
  /**
   * このタブの記録の仕様 (#935)。省略は legacy。typing-proof@1 / @2 のタブは、cp の連鎖の hash を
   * その仕様の式で取り、sign の body に `proofSpec` を同送する。仕様は作成後に変わらない
   * (署名の連鎖と Worker の KV の record が、仕様をまたがない)
   */
  spec?: TabProofSpec;
  sessionId: string;
  tabId: string;
  /** 現在の typingProof から initialEventChainHash を取り出す関数 */
  getInitialEventChainHash: () => string | null;
  /**
   * 署名クレデンシャル (ADR-0027)。/api/checkpoint/sign は sessionStartToken 前提なので、
   * null の間は送信せず待機する (トークンが後から届く exam の best-effort 取得に対応するため
   * 毎回引く)。sessionId が token.payload.sessionId と一致している必要があり、`spec` と同じ仕様の token を返すこと (#935)。
   */
  getSessionStartToken: () => AnySessionToken | null;
  /**
   * サーバが token を TOKEN_EXPIRED で拒否したときに呼ぶ (#682)。呼び出し側はその token を使えないと
   * 記憶して取り直す。期限の判定はサーバの応答だけに従う (editor の時計で先読みしない)
   */
  onTokenExpired?(token: AnySessionToken): void;
  /** 署名取得後、checkpoint に envelope を反映する callback */
  attachSignature(eventIndex: number, envelope: AnySignedCheckpointEnvelope): boolean;
  /** 受け取った署名をチェーンに記録する相手 (#1147)。受領を記録しない仕様のタブは渡さない。`dispose` も連動する */
  receipts?: Pick<CheckpointReceiptRecorder, 'contradicts' | 'onSigned' | 'onCheckpointCreated' | 'dispose'>;
  /** デフォルト: navigator.onLine 連動 */
  isOnline?: () => boolean;
  /** デフォルト: window.fetch */
  fetchImpl?: typeof fetch;
  /**
   * n 回目の失敗の後に待つ時間の上限。実際の待ち時間は `[上限/2, 上限)` に `random` で散らす (#1008)。
   * デフォルト: 1000ms, 2000ms, 4000ms, ..., max 60_000ms
   */
  backoffSchedule?: number[];
  /** `[0, 1)` の乱数 (再送時刻のばらつき。#1008)。デフォルト: Math.random */
  random?: () => number;
  /** 時計 (ms。`waitForFlush` の期限の判定。#1009)。デフォルト: Date.now */
  now?: () => number;
  /** 1 リクエスト最大試行回数 (バックオフ枯渇後は drop) */
  maxAttemptsPerCheckpoint?: number;
  /**
   * 復元で記録を切り詰めたタブ (#900 / ADR-0058)。サーバの checkpointIndex と食い違うので
   * 以後の cp を署名に送らない
   */
  recordTrimmed?: boolean;
}

interface QueuedEntry {
  /** sign 直前に確定するフィールドを除いた基礎情報 */
  base: {
    eventIndex: number;
    chainHash: string;
    contentHash: string;
    clientTimestamp: string;
  };
  attempts: number;
  /**
   * 失敗の後に予約した再送の setTimeout id。これがある間は再送の予約時刻の前なので、この cp を送らない
   * (#1008: 提出時の `waitForFlush` のポーリングや後続の cp の追加が、予約より先に同じ要求を出さない)。
   * 昇順で送るので、先頭の cp が待っている間は後続の cp も送らない。タイマーが発火したら外す
   */
  retryTimer?: ReturnType<typeof setTimeout>;
  /** `retryTimer` の予約時刻 (`now()` の時計) */
  retryAt?: number;
  /**
   * 直近の送信が、サーバの応答の無いまま失敗した (`fetch` の reject = 通信断・タイムアウト)。提出の待ちが再送を
   * 繰り上げてよい印 (#1058)。HTTP の応答があった失敗 (503 など) と、応答を受け取った後の失敗には付けない
   */
  unanswered?: boolean;
}

/**
 * 提出時の署名待ち (`waitForFlush`) の結果の区分 (#1009)。
 * - `complete`: 送るべき cp はすべて署名が付いた (署名に送らない cp = 空の contentHash #571・切り詰めた記録 #900 は数えない)
 * - `timeout`: 期限が来た時点で、まだ署名の付いていない cp が待ち行列に残っている (応答待ちの送信を含む)
 * - `abandoned`: 待ち行列は空だが、このタブで署名を断念した cp がある (試行上限 / token の恒久拒否 / サーバの記録の
 *   期限切れ #1010)。
 *   待ち行列が空でも全件署名ではない
 * - `unavailable`: 署名クレデンシャルが無い (または期限切れと返された token しか無い) か、このタブの署名を
 *   恒久的に止めたので進まず、期限を待たずに返した
 */
export type SigningFlushOutcome = 'complete' | 'timeout' | 'abandoned' | 'unavailable';

/** `waitForFlush` の結果。返した後に変わらない写し (後から届いた応答で書き換わらない) */
export interface SigningFlushResult {
  outcome: SigningFlushOutcome;
  /** 待ち行列が空になった。署名が付いたとは限らない (断念しても空になる) ので、全件署名かは `outcome` で見る */
  flushed: boolean;
  /** 返した時点で待ち行列に残る cp の数 (応答待ちの送信を含む) */
  remaining: number;
  /** この待機の間に実際に添付できた署名の数 */
  attached: number;
  /** このタブで署名を断念した cp の累計 (試行上限 / token の恒久拒否)。待機より前に断念した分も数える */
  abandoned: number;
}

/**
 * 書き出し側の警告の文 (#1009)。全件署名 (`complete`) なら null。それ以外は、未署名の cp が proof に残ることを
 * 件数とともに述べる (export は止めない: 署名は時刻の証拠で、無くても検証の整合は保たれる = ADR-0027 の劣化モード)。
 */
export function describeSigningShortfall(result: SigningFlushResult): string | null {
  if (result.outcome === 'complete') return null;
  const parts: string[] = [];
  if (result.remaining > 0) parts.push(`${result.remaining} checkpoint(s) still unsigned`);
  if (result.abandoned > 0) parts.push(`${result.abandoned} checkpoint(s) gave up signing`);
  const detail = parts.length > 0 ? parts.join(', ') : 'signatures missing';
  return `signing ${result.outcome} at export time: ${detail}`;
}

/** `waitForFlush` が待ち行列を見直す間隔 (ms) */
const WAIT_FOR_FLUSH_POLL_MS = 100;

const DEFAULT_BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000, 60000];
const DEFAULT_MAX_ATTEMPTS = 10;

/**
 * サーバに record が無い (`SESSION_RECORD_MISSING`) とき、最後の署名からこれだけ経っていれば、伝播の遅れではなく
 * 記録が消えたとみなす (ms。#1010)。KV の伝播は最大 60 秒ほどで、再送は合計 4 分ほど続くので、どちらより十分に長く取る。
 * サーバの保存期間 (30 日) とは比べない: 後続の保存の失敗などで、record がそれより早く消えることもある。
 */
const RECORD_PROPAGATION_LIMIT_MS = 60 * 60 * 1000;

/**
 * `attempts` 回目の失敗の後に再送まで待つ時間 (ms)。上限 `d` は `backoffSchedule` の `attempts` 番目 (尽きたら最後の値)
 * で、`[d/2, d)` に `random()` (`[0, 1)`) で散らす (#1008)。障害から同時に戻った複数の端末・タブが、同じ時刻に
 * 再送を揃えないため (`SigningTokenRetry` の `signingTokenBackoffMs` と同じ散らし方)。
 */
export function signedCheckpointRetryDelayMs(
  attempts: number,
  backoffSchedule: readonly number[],
  random: () => number
): number {
  const ceiling = backoffSchedule[Math.min(Math.max(0, attempts - 1), backoffSchedule.length - 1)] ?? 60_000;
  return ceiling / 2 + random() * (ceiling / 2);
}

/**
 * VITE_API_URL が設定されていれば SignedCheckpointService を返す。
 * 未設定 (開発環境などで Workers が起動していない) の場合は null。
 */
export function createSignedCheckpointServiceIfEnabled(
  params: Omit<SignedCheckpointServiceOptions, 'apiUrl'>
): SignedCheckpointService | null {
  const apiUrl = import.meta.env?.VITE_API_URL;
  if (!apiUrl) return null;
  return new SignedCheckpointService({ apiUrl, ...params });
}

/**
 * 未署名の checkpoint を Worker に送って ECDSA-P256 envelope を取得し、書き戻すサービス。
 *
 * 注: chain state (previousSignedCheckpointHash, lastCheckpointIndex, lastEventIndex)
 * は内部で保持する。restore() で過去の signed checkpoint を読み込むと正しく resume する。
 */
export class SignedCheckpointService {
  private readonly apiUrl: string;
  private readonly sessionId: string;
  private readonly tabId: string;
  private readonly getInitialEventChainHash: () => string | null;
  private readonly spec: TabProofSpec;
  private readonly getSessionStartToken: () => AnySessionToken | null;
  private readonly onTokenExpired: ((token: AnySessionToken) => void) | null;
  private readonly attachSignature: (eventIndex: number, envelope: AnySignedCheckpointEnvelope) => boolean;
  private readonly receipts: SignedCheckpointServiceOptions['receipts'];
  private readonly isOnline: () => boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly backoffSchedule: number[];
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly maxAttempts: number;
  /**
   * 復元で記録を切り詰めた (#900)。飛びより後の署名済み cp は proof から外れたが、サーバは
   * (sessionId, tabId) ごとにその index を受け取り済みなので、残った最後の署名から index を続けると
   * 409 で断られる。断られると分かっている要求は送らず、以後の cp は未署名のまま残す
   */
  private readonly recordTrimmed: boolean;

  /** Worker に未送信 (or 失敗中) の checkpoint */
  private readonly queue: Map<number, QueuedEntry> = new Map();
  /** 直近の正しく署名された checkpoint payload のハッシュ。連鎖計算用 */
  private previousSignedCheckpointHash: string | null = null;
  /** 直近に署名要求した checkpoint index (連続性確保) */
  private lastCheckpointIndex = -1;
  /** 直近に署名要求した eventIndex (totalEventsSincePrevious 計算用) */
  private lastEventIndex = -1;
  /**
   * このセッション(タブ)で確定した firstSeenAt (#151)。
   * KV は結果整合で他コロへの伝播に最大 ~60s かかるため、cp 周期 (10〜20s) 内のコロ切替で
   * サーバが existing=null と誤認し**別の firstSeenAt** で署名して返すことがある。
   * verifier は全 envelope の firstSeenAt 完全一致を要求するので、不一致 envelope を
   * attach すると正直な proof が丸ごと fail する。既知値と食い違う envelope は破棄して
   * バックオフ再送する (伝播後のリトライは正しい firstSeenAt で署名される)。
   */
  private knownFirstSeenAt: string | null = null;
  /** 最後の署名の serverTimestamp。サーバの record が消えたかの判定に使う (#1010) */
  private lastServerTimestamp: string | null = null;
  /** 添付できた署名の累計 (`waitForFlush` の `attached` は待機の前後の差。#1009) */
  private attachedCount = 0;
  /** 署名を断念した cp の累計 (試行上限 / token の恒久拒否 #1009 / サーバの記録の期限切れ #1010) */
  private abandonedCount = 0;
  /**
   * このタブの署名を恒久的に止めた。サーバが token を恒久拒否した (TOKEN_INVALID / TOKEN_SESSION_MISMATCH) か、
   * サーバの record が消えた (SESSION_RECORD_MISSING。#1010)。リトライで回復しない失敗なので、以降の署名は諦めて
   * queue を空にする (export の waitForFlush を timeout まで空回りさせないため)。
   */
  private signingStopped = false;
  /**
   * サーバが TOKEN_EXPIRED (最大有効期間超過。#227) で拒否した token の署名。
   * 恒久失敗ではない: 同じセッションの別タブが新しい token を持てば署名は通る。
   * なのでこの token でだけ送出を止め (queue と試行回数は保つ)、`getSessionStartToken` が
   * 別の token を返し始めたら再開する。期限は editor の時計で判定せず、サーバの判定に従う。
   */
  private expiredTokenSignature: string | null = null;
  /** online/offline リスナのデタッチ用 */
  private onlineListener: (() => void) | null = null;
  /**
   * flush() の単一実行ガード。
   *
   * これが true の間、追加の flush() 呼び出しは no-op で即座にリターンする。
   * 旧実装では複数の flush() が並列に走り、同じ eventIndex に対する signOne()
   * を二重発火させ得た (応答が遅い checkpoint の直後に別の checkpoint が来た
   * ケース)。ネットワーク不安定下でサーバ応答が遅延すると顕在化し、
   * 同一 checkpointIndex に対して異なる serverTimestamp の envelope が二発返って
   * 上書きされ、後続の `previousSignedCheckpointHash` 連鎖が壊れていた。
   */
  private flushing = false;
  /** disposed flag */
  private disposed = false;

  constructor(options: SignedCheckpointServiceOptions) {
    this.apiUrl = options.apiUrl.replace(/\/$/, '');
    this.spec = options.spec ?? LEGACY_PROOF_SPEC;
    this.sessionId = options.sessionId;
    this.tabId = options.tabId;
    this.getInitialEventChainHash = options.getInitialEventChainHash;
    this.getSessionStartToken = options.getSessionStartToken;
    this.onTokenExpired = options.onTokenExpired ?? null;
    this.attachSignature = options.attachSignature;
    this.receipts = options.receipts;
    this.isOnline = options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine));
    // fetch は this===window バインディングを要求するので、参照を渡しただけだと
    // Illegal invocation になる。明示的に bind しておく。
    if (options.fetchImpl) {
      this.fetchImpl = options.fetchImpl;
    } else if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
      this.fetchImpl = window.fetch.bind(window);
    } else if (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function') {
      this.fetchImpl = globalThis.fetch.bind(globalThis);
    } else {
      this.fetchImpl = null as unknown as typeof fetch;
    }
    this.backoffSchedule = options.backoffSchedule ?? DEFAULT_BACKOFF_MS;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? Date.now;
    this.maxAttempts = options.maxAttemptsPerCheckpoint ?? DEFAULT_MAX_ATTEMPTS;
    this.recordTrimmed = options.recordTrimmed ?? false;
    if (this.recordTrimmed) {
      console.warn(
        `[SignedCheckpointService] tab ${this.tabId}: the record was trimmed on restore; checkpoints are not sent for signing (#900)`
      );
    }

    if (typeof window !== 'undefined') {
      this.onlineListener = () => this.flush();
      window.addEventListener('online', this.onlineListener);
    }
  }

  /**
   * 既存 (restore された) checkpoints から chain state を再構築。
   * - signed なものは previousSignedCheckpointHash を更新
   * - unsigned なものは queue に再 enqueue (ただし対応 event hash 等の context は外から
   *   流入する形ではなく checkpoint そのものから組み立てる)
   *
   * 待ち行列に入れるのは、最後の署名から chain state を読み終えた後にする。読み終えるまでの間に
   * `retryPendingSignatures` が来ても、古い chain state のまま署名しない (#1197)。
   *
   * このメソッドは tab restore 時に 1 度だけ呼ぶ。
   */
  async restore(checkpoints: readonly CheckpointData[]): Promise<void> {
    // signed checkpoint のうち、payload.sessionId / tabId が一致するものだけ chain state に
    // 取り込む (他セッションの遺物は無視)
    const ourSigned = checkpoints.filter(
      (cp) =>
        cp.signature && cp.signature.payload.sessionId === this.sessionId && cp.signature.payload.tabId === this.tabId
    );

    if (ourSigned.length > 0) {
      const last = ourSigned[ourSigned.length - 1]!.signature!;
      this.previousSignedCheckpointHash = await this.linkHashOf(last);
      this.lastCheckpointIndex = last.payload.checkpointIndex;
      this.lastEventIndex = last.payload.eventIndex;
      this.knownFirstSeenAt = last.payload.firstSeenAt;
      this.lastServerTimestamp = last.payload.serverTimestamp;
    }

    // 未署名 checkpoint を queue に再投入
    for (const cp of checkpoints) {
      if (cp.signature) continue; // 既に署名済みの skip
      this.enqueueFromCheckpoint(cp);
    }

    if (this.queue.size > 0) {
      void this.flush();
    }
  }

  /**
   * CheckpointManager のフックから呼ばれるエントリポイント。
   */
  handleNewCheckpoint(checkpoint: CheckpointData): void {
    this.enqueueFromCheckpoint(checkpoint);
    void this.flush();
    this.receipts?.onCheckpointCreated();
  }

  /**
   * Pending な checkpoint 件数 (UI / export 待機用)
   */
  pendingCount(): number {
    return this.queue.size;
  }

  /**
   * Pending が全て 0 になるか timeout まで待機。
   * ProofExporter の flush フェーズで呼ぶ。
   *
   * 送信 (`flush`) の完了は待たない (#1009): 応答待ちの fetch や連続送信が残っていても、`timeoutMs` が過ぎたら
   * 返す。送信は裏で続き (単一フライトのまま)、後から届いた応答は live の checkpoint に添付されるだけで、
   * 同じ cp を送り直さず、返した結果も変えない。結果は全件署名・期限超過・試行断念・署名できないを区別する。
   *
   * 通信が戻った直後の提出 (#1058) のために、次の 2 つをする:
   * - 先頭の cp がサーバの応答の無いまま再送を待っていれば、その再送を 1 回の待ちにつき 1 度だけ繰り上げる
   * - 署名が付いたら、期限をそこから `timeoutMs` 後まで延ばす。待ちの始まりから `maxWaitMs` は超えない
   *   (省略は延長なし)
   */
  async waitForFlush(timeoutMs: number, maxWaitMs = timeoutMs): Promise<SigningFlushResult> {
    const startedAt = this.now();
    let deadline = startedAt + timeoutMs;
    const attachedBefore = this.attachedCount;
    let attachedSeen = attachedBefore;
    let expedited = false;
    let unavailable = false;
    while (this.queue.size > 0) {
      if (this.attachedCount > attachedSeen) {
        attachedSeen = this.attachedCount;
        deadline = Math.max(deadline, Math.min(this.now() + timeoutMs, startedAt + maxWaitMs));
      }
      const left = deadline - this.now();
      if (left <= 0) break;
      // 署名クレデンシャルが無い / 恒久拒否された間は進展しないので timeout まで待たない
      // (ADR-0027 の劣化モード: 署名なしで export を続行する)。
      if (this.signingStopped || !this.resolveUsableToken()) {
        unavailable = true;
        break;
      }
      // online であれば送信を起こす (送信中なら単一フライトで何もしない。再送の予約時刻の前も送らない = #1008)。
      // 完了は待たず、待ち行列を見直す間隔か期限の早い方で起きる
      if (this.isOnline()) {
        if (!expedited) expedited = this.expediteUnansweredRetry();
        void this.flush();
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(WAIT_FOR_FLUSH_POLL_MS, left)));
    }
    const remaining = this.queue.size;
    let outcome: SigningFlushOutcome;
    if (remaining > 0) outcome = unavailable ? 'unavailable' : 'timeout';
    else outcome = this.abandonedCount > 0 ? 'abandoned' : 'complete';
    return {
      outcome,
      flushed: remaining === 0,
      remaining,
      attached: this.attachedCount - attachedBefore,
      abandoned: this.abandonedCount,
    };
  }

  /**
   * 署名クレデンシャルが後から使えるようになったときに pending を再送する (exam の best-effort 取得・復元したタブが
   * 一覧に入ったとき = #1197)。
   */
  retryPendingSignatures(): void {
    void this.flush();
  }

  /**
   * リスナを解除。tab close 時に呼ぶ。
   */
  dispose(): void {
    this.disposed = true;
    this.receipts?.dispose();
    for (const entry of this.queue.values()) {
      if (entry.retryTimer) clearTimeout(entry.retryTimer);
    }
    this.queue.clear();
    if (this.onlineListener && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineListener);
      this.onlineListener = null;
    }
  }

  // ---- internal ---------------------------------------------------------

  private enqueueFromCheckpoint(cp: CheckpointData): void {
    // 切り詰めた記録 (#900) は署名しない: restore の再送と新しい cp の両方をここで止める。
    // queue が空のままなので、export の waitForFlush は即座に抜ける
    if (this.recordTrimmed) return;
    // data の無いイベント (削除の contentChange は data: '') に乗った cp は contentHash が空文字になる。
    // 署名 API は 64 桁 hex を要求して 400 で拒否し、昇順処理のため後続の署名まで止まる (#571)。
    // この cp は署名せずに飛ばす: 失うのはこの点の時刻アンカーだけで、次の cp で署名が再開する。
    // totalEventsSincePrevious は最後に署名した cp から数えるので、連鎖は崩れない。
    if (!cp.contentHash) return;
    const eventIndex = cp.eventIndex;
    if (this.queue.has(eventIndex)) return;
    this.queue.set(eventIndex, {
      base: {
        eventIndex,
        chainHash: cp.hash,
        contentHash: cp.contentHash,
        clientTimestamp: new Date().toISOString(),
      },
      attempts: 0,
    });
  }

  /**
   * sign 直前に最新の chain state を取り込んで完全な input を構築。
   */
  private buildInput(entry: QueuedEntry): SignedCheckpointInput | null {
    const initialHash = this.getInitialEventChainHash();
    if (!initialHash) return null;
    return {
      sessionId: this.sessionId,
      tabId: this.tabId,
      checkpointIndex: this.lastCheckpointIndex + 1,
      eventIndex: entry.base.eventIndex,
      initialEventChainHash: initialHash,
      chainHash: entry.base.chainHash,
      contentHash: entry.base.contentHash,
      previousSignedCheckpointHash: this.previousSignedCheckpointHash,
      totalEventsSincePrevious: entry.base.eventIndex - this.lastEventIndex,
      clientTimestamp: entry.base.clientTimestamp,
    };
  }

  /** 次に送る cp。連鎖整合を保つため eventIndex の昇順で処理する */
  private nextEntry(): QueuedEntry | null {
    let next: QueuedEntry | null = null;
    for (const entry of this.queue.values()) {
      if (next === null || entry.base.eventIndex < next.base.eventIndex) next = entry;
    }
    return next;
  }

  private async flush(): Promise<void> {
    if (this.disposed) return;
    // single-flight: 既に flush 中なら追加呼び出しは何もしない。
    // (signOne 中の await でループを抜けた後、queue に残りがあれば自分の while で
    //  処理するので取り零しは無い。新規 checkpoint で void this.flush() されても
    //  この guard で no-op に。)
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (!this.disposed && this.queue.size > 0) {
        if (!this.isOnline()) return;
        // ADR-0027: sign は sessionStartToken 前提。token が無い間は送っても 401 なので
        // 待機する (次の handleNewCheckpoint / retryPendingSignatures で再開)。
        if (this.signingStopped || !this.resolveUsableToken()) return;
        const entry = this.nextEntry();
        if (!entry) return;
        // 再送の予約時刻の前 (#1008)。予約したタイマーが flush を起こすまで、この cp も後続も送らない
        if (entry.retryTimer !== undefined) return;
        const ok = await this.signOne(entry.base.eventIndex, entry);
        // 失敗時は予約した再送のタイマーに委ねる (online 復帰・次の handleNewCheckpoint・waitForFlush の flush は
        // 予約時刻より前なら上の判定で何もしない = #1008。提出の待ちが予約を繰り上げるのは
        // `expediteUnansweredRetry` だけ = #1058)。token 待ちなどタイマーの無い待機は、それらの契機で再開する
        if (!ok) return;
      }
    } finally {
      this.flushing = false;
    }
  }

  private async signOne(eventIndex: number, entry: QueuedEntry): Promise<boolean> {
    if (this.disposed) return false;
    if (!this.fetchImpl) return false;
    const input = this.buildInput(entry);
    if (!input) {
      console.warn('[SignedCheckpointService] initialEventChainHash unavailable, skipping sign');
      return false;
    }
    const sessionStartToken = this.resolveUsableToken();
    if (!sessionStartToken) return false; // flush 側のガードと同じ待機 (token 到着で再開)
    entry.attempts++;
    entry.unanswered = false;
    try {
      const res = await this.fetchImpl(`${this.apiUrl}/api/checkpoint/sign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // ADR-0027: token は署名 payload には含まれない認証情報なので body に同送する。
        body: JSON.stringify({ ...input, sessionStartToken, ...declaredProofSpecOf(this.spec) }),
        // 無応答だと flushing が解除されず署名が詰まる。タイムアウトは catch → handleFailure で
        // 通常の失敗と同じ backoff 再試行になる (clientTimestamp は entry 固定なので ADR-0003 の冪等再送に乗る) (#324)
        signal: AbortSignal.timeout(WORKERS_FETCH_TIMEOUT_MS),
      }).catch((err: unknown) => {
        entry.unanswered = true;
        throw err;
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as {
          code?: string;
          error?: string;
          serverTimestamp?: string;
        };
        // token の恒久拒否はリトライで回復しない: 以降の署名を諦め queue を空にする。
        if (errBody.code === 'TOKEN_INVALID' || errBody.code === 'TOKEN_SESSION_MISMATCH') {
          return this.stopSigning(`session token permanently rejected (${errBody.code})`);
        }
        // サーバの record が消えた (#1010): 続きの署名は作れないので、このタブの署名を止める。最後の署名から
        // 間もないなら KV の伝播の遅れ (#151) なので、下の通常の失敗と同じく再送する。
        if (errBody.code === 'SESSION_RECORD_MISSING' && this.isRecordGone(errBody.serverTimestamp)) {
          return this.stopSigning(
            `the server no longer has the signing record (last signed ${this.lastServerTimestamp})`
          );
        }
        // 最大有効期間超過 (#227) は恒久失敗ではない: queue を保ったまま、この token での送出だけ止める。
        // 試行回数も戻す (新しい token が届くまでの空打ちで maxAttempts を使い切らせない)。
        if (errBody.code === 'TOKEN_EXPIRED') {
          console.warn(
            '[SignedCheckpointService] session token expired (TOKEN_EXPIRED); pausing signing until a newer token is available'
          );
          this.expiredTokenSignature = sessionStartToken.signature;
          entry.attempts--;
          // 取り直しを頼む (#682)。取り直した token は getSessionStartToken から返り、queue はそのまま送られる
          this.onTokenExpired?.(sessionStartToken);
          // 応答待ちの間に別タブが新しい token を解決していたら、flush のループを続けてそのまま再送する
          // (return false だとループを抜け、次の checkpoint まで再開しない)。無ければガードで待機に入る。
          return this.resolveUsableToken() !== null;
        }
        return this.handleFailure(
          eventIndex,
          entry,
          `HTTP ${res.status} ${errBody.code ?? ''} ${errBody.error ?? ''}`.trim()
        );
      }
      const body = (await res.json()) as { envelope: AnySignedCheckpointEnvelope };
      if (!body?.envelope) {
        return this.handleFailure(eventIndex, entry, 'response missing envelope');
      }
      const envelope = body.envelope;
      // #151: 既知の firstSeenAt と食い違う envelope は KV 伝播遅延の疑い。attach すると
      // verifier の完全一致要求で proof 丸ごと fail するため、破棄して再送に回す。
      if (this.knownFirstSeenAt !== null && envelope.payload.firstSeenAt !== this.knownFirstSeenAt) {
        return this.handleFailure(
          eventIndex,
          entry,
          `firstSeenAt mismatch (expected ${this.knownFirstSeenAt}, got ${envelope.payload.firstSeenAt}) — KV propagation lag suspected (#151), discarding envelope`
        );
      }
      // #1147: チェーンには、この checkpointIndex の別の envelope を受け取ったことが残っている (復元の後に、サーバが
      // 署名し直した envelope が届いた)。付けると受領の記録と食い違って proof が落ちるので、同じく捨てて再送に回す。
      if (this.receipts?.contradicts(envelope)) {
        return this.handleFailure(
          eventIndex,
          entry,
          `envelope of checkpoint #${envelope.payload.checkpointIndex} contradicts its recorded receipt (#1147), discarding envelope`
        );
      }
      const attached = this.attachSignature(eventIndex, envelope);
      if (!attached) {
        // checkpoint が cleanup 済み等で見つからない場合は queue から外すだけ
        this.queue.delete(eventIndex);
        return true;
      }
      // 連鎖 state を更新
      this.previousSignedCheckpointHash = await this.linkHashOf(envelope);
      this.lastCheckpointIndex = envelope.payload.checkpointIndex;
      this.lastEventIndex = envelope.payload.eventIndex;
      this.lastServerTimestamp = envelope.payload.serverTimestamp;
      if (this.knownFirstSeenAt === null) this.knownFirstSeenAt = envelope.payload.firstSeenAt;
      this.attachedCount++;
      this.queue.delete(eventIndex);
      this.receipts?.onSigned(envelope, this.queue.size);
      return true;
    } catch (err) {
      return this.handleFailure(eventIndex, entry, err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * 今送れる署名用 token。無い、またはサーバが TOKEN_EXPIRED で拒否済みの token のままなら null
   * (より新しい token が解決されるまで待つ)。
   */
  private resolveUsableToken(): AnySessionToken | null {
    const token = this.getSessionStartToken();
    if (!token) return null;
    if (this.expiredTokenSignature !== null && token.signature === this.expiredTokenSignature) return null;
    return token;
  }

  /** 次の cp の `previousSignedCheckpointHash` になる、この cp の連鎖 hash (仕様ごとの式) */
  private async linkHashOf(envelope: AnySignedCheckpointEnvelope): Promise<string> {
    switch (this.spec) {
      case 'typing-proof@2':
        return typingProofV2.computeCheckpointLinkHashV2(envelope.payload as typingProofV2.SignedCheckpointPayloadV2);
      case 'typing-proof@1':
        return typingProofV1.computeCheckpointLinkHashV1(envelope.payload as typingProofV1.SignedCheckpointPayloadV1);
      case 'legacy': {
        const { hashSignedCheckpointPayload } = await import('@typedcode/shared/checkpoint');
        return hashSignedCheckpointPayload(envelope.payload as SignedCheckpointEnvelope['payload']);
      }
    }
  }

  /** 署名を恒久的に止め、待ち行列を空にする (cp は未署名のまま proof に残る)。`signOne` の戻り値として false を返す */
  private stopSigning(reason: string): false {
    console.warn(`[SignedCheckpointService] tab ${this.tabId}: ${reason}; signing stopped for this tab`);
    this.signingStopped = true;
    this.abandonedCount += this.queue.size;
    for (const entry of this.queue.values()) {
      if (entry.retryTimer) clearTimeout(entry.retryTimer);
    }
    this.queue.clear();
    return false;
  }

  /** 最後の署名からの経過が、KV の伝播の遅れでは説明できない長さか。どちらの時刻もサーバのもの (端末の時計は使わない) */
  private isRecordGone(serverNow: string | undefined): boolean {
    if (serverNow === undefined || this.lastServerTimestamp === null) return false;
    return Date.parse(serverNow) - Date.parse(this.lastServerTimestamp) > RECORD_PROPAGATION_LIMIT_MS;
  }

  private handleFailure(eventIndex: number, entry: QueuedEntry, reason: string): boolean {
    // 応答待ちの間にタブを破棄した (#1008)。破棄したタブの service は再送を予約しない
    if (this.disposed) return false;
    if (entry.attempts >= this.maxAttempts) {
      console.warn(
        `[SignedCheckpointService] giving up on checkpoint event=${eventIndex} after ${entry.attempts} attempts: ${reason}`
      );
      this.abandonedCount++;
      this.queue.delete(eventIndex);
      return false;
    }
    this.scheduleRetry(entry, signedCheckpointRetryDelayMs(entry.attempts, this.backoffSchedule, this.random));
    return false;
  }

  /** `delay` ms 後の再送を予約する。前の予約があれば置き換える */
  private scheduleRetry(entry: QueuedEntry, delay: number): void {
    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    entry.retryAt = this.now() + delay;
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = undefined;
      void this.flush();
    }, delay);
  }

  /**
   * 先頭の cp が、サーバの応答の無いまま失敗して再送を待っていれば、その予約を短いばらつきの後へ繰り上げる (#1058)。
   * 予約の方が早ければ、予約のまま待つ。サーバが応答した失敗 (503 など) の予約は動かさない (#1008)。
   * 送るのは今までどおり予約のタイマーで、失敗すれば通常のバックオフの予約に戻る。
   * @returns 繰り上げの対象があったか (呼び出し側は、1 回の待ちで 1 度しか使わない)
   */
  private expediteUnansweredRetry(): boolean {
    const entry = this.nextEntry();
    if (entry?.retryTimer === undefined || entry.retryAt === undefined || !entry.unanswered) return false;
    const delay = this.random() * SIGNING_FLUSH_RESEND_JITTER_MS;
    if (this.now() + delay < entry.retryAt) this.scheduleRetry(entry, delay);
    return true;
  }
}
