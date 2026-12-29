/**
 * SEB の中で受験したことを、Workers の署名つきでチェーンに残す手順 (#1052。ADR-0064 の決定 3、system-spec §4.12)。
 *
 * 1 回の手順は「チェーンの先頭に結びついた nonce を求める → nonce を入れた URL にする → SEB が鍵のハッシュを計算し直すのを
 * 待って読む → 署名を求める → URL から nonce を外す → 記録する」。SEB が nonce の入った URL で計算した値だけを送るのが
 * 要点で、計算し直す前の値を送ると、正しく SEB の中で受けた受験が採点で「鍵が合わない」になる。
 *
 * - URL はページに 1 つなので、全タブを通して 1 回ずつ直列に進める
 * - 失敗したタブは間隔を延ばして試し直す。時機の決め方は `SigningTokenRetry` をそのまま使う (1 周 = 待っている全タブを
 *   1 回ずつ。`online` で早める)
 * - **受験・解錠・入力・書き出しを待たせず、画面にも出さない** (ADR-0006)。記録が付かなければ、採点側で「SEB の記録が
 *   無い」になるだけ。console にも nonce と token は出さない
 *
 * DOM と TabManager には触れず、`deps` で受け取る (配線は `app/sebAttestation.ts`)。
 */

import { SEB_KEY_CHANGE_TIMEOUT_MS, SEB_KEY_POLL_MS } from '../config/timeouts.js';
import type { SebApiResult, SebAttestation, SebAttestationClient } from './SebAttestationClient.js';
import { stripFragment, type SebJsApiInfo } from './sebJsApi.js';
import { withSebNonce, withoutSebNonce } from './sebNonceUrl.js';
import type { SessionTokenV2 } from './sessionToken.js';
import { SigningTokenRetry, type SigningTokenRetryOptions } from './SigningTokenRetry.js';

/** 記録するタブについて、手順の始めに読む値 */
export interface SebAttestationTarget {
  /** そのタブのセッション・仕様で署名に使える token。まだ無ければ null */
  token: SessionTokenV2 | null;
  /** チェーンに確定した最後の hash (イベントが無ければ root) */
  chainHash: string | null;
}

export interface SebAttestationRecorderDeps {
  client: Pick<SebAttestationClient, 'requestNonce' | 'requestAttestation'>;
  page: {
    href(): string;
    /** 履歴を足して URL を変える (`history.state` は保つ) */
    push(url: string): void;
    /** 履歴を足さずに URL を変える (`history.state` は保つ) */
    replace(url: string): void;
  };
  seb: {
    readKeys(): Pick<SebJsApiInfo, 'configKey' | 'browserExamKey'>;
    /** 鍵のハッシュの計算し直しを頼む。終わりは知らされない (macOS の SEB は callback を呼ばない) */
    requestKeyUpdate(): void;
  };
  /** タブのいまの値。閉じたタブは null */
  target(tabId: string): SebAttestationTarget | null;
  /** いまイベントを記録できるか (無操作で中断している間・ほかのタブに譲った後は偽) */
  isRecording(): boolean;
  onTokenExpired(token: SessionTokenV2): void;
  record(tabId: string, attestation: SebAttestation): void;
  wait?: (ms: number) => Promise<void>;
  /** 試し直しの時計と乱数 (テスト用) */
  retry?: Pick<SigningTokenRetryOptions, 'random' | 'setTimer' | 'clearTimer' | 'isOnline'>;
}

const KEY_HASH = /^[0-9a-f]{64}$/;

/** このタブの次の扱い: 終わった (記録した・やめた) か、試し直すか */
type AttemptOutcome = 'done' | 'retry';

export class SebAttestationRecorder {
  private readonly deps: SebAttestationRecorderDeps;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly retry: SigningTokenRetry;
  /** まだ記録していないタブ */
  private readonly pending = new Set<string>();
  /**
   * nonce を外した後、SEB がまだ計算し直していないかもしれない値 (nonce の入った URL のときの Config Key のハッシュ)。
   * これが残っている間に次を始めると、遅れて届く「nonce の無い URL の値」を、次の nonce の値と取り違える
   */
  private leftConfigKey: string | null;
  private stopped = false;

  /**
   * @param staleConfigKey 起動時に URL から古い nonce を外したときの、外す前の Config Key のハッシュ。外していなければ null
   */
  constructor(deps: SebAttestationRecorderDeps, staleConfigKey: string | null = null) {
    this.deps = deps;
    this.leftConfigKey = staleConfigKey;
    this.wait = deps.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.retry = new SigningTokenRetry({
      ...deps.retry,
      acquire: () => this.runOnce(),
      // 「token がある」を「いま試すタブが無い」と読み替える。token の無いタブは、token が届いて `resume` されるまで待つ
      hasToken: () => this.readyTabs().length === 0,
    });
  }

  /** これらのタブに 1 回ずつ記録する。token がまだ無いタブは、`resume` が呼ばれたときに始める */
  start(tabIds: readonly string[]): void {
    for (const tabId of tabIds) this.pending.add(tabId);
    this.resume();
  }

  /** 新しい token が使えるようになった */
  resume(): void {
    this.retry.request();
  }

  /** 通信が戻った */
  notifyOnline(): void {
    this.retry.notifyOnline();
  }

  /** もう記録しない (ほかのタブにセッションを譲った)。進行中の手順は、URL の後始末だけをする */
  stop(): void {
    this.stopped = true;
    this.retry.dispose();
  }

  private readyTabs(): string[] {
    return [...this.pending].filter((tabId) => this.deps.target(tabId)?.token);
  }

  /** 待っているタブを 1 回ずつ試す。続きが要るかは `hasToken` (残ったタブ) が決めるので、成否は返さない */
  private async runOnce(): Promise<false> {
    for (const tabId of this.readyTabs()) {
      const outcome = await this.attempt(tabId);
      if (outcome === 'done') this.pending.delete(tabId);
    }
    return false;
  }

  /** いまもこのタブに記録できるか。待った後は必ず見直す */
  private canRecord(tabId: string): boolean {
    return !this.stopped && this.deps.isRecording() && this.deps.target(tabId) !== null;
  }

  private async attempt(tabId: string): Promise<AttemptOutcome> {
    if (!this.canRecord(tabId)) return 'retry';
    const { token, chainHash } = this.deps.target(tabId)!;
    if (!token || !chainHash) return 'retry';

    const nonce = await this.deps.client.requestNonce(token, chainHash);
    if (!nonce.ok) return this.handleFailure(nonce, token);
    if (!this.canRecord(tabId)) return 'retry';

    const attestation = await this.attestOnNonceUrl(tabId, token, chainHash, nonce.value);
    if (!attestation) return 'retry';
    if (!attestation.ok) return this.handleFailure(attestation, token);
    if (!this.canRecord(tabId)) return 'retry';
    this.deps.record(tabId, attestation.value);
    return 'done';
  }

  /**
   * URL に nonce を入れ、SEB の値を読んで署名を求める。成否によらず nonce を外す。読めなければ null。
   * 待つ間にチェーンが伸びても、記録するのは `chainHash` より後になるだけで、結びつきは変わらない
   */
  private async attestOnNonceUrl(
    tabId: string,
    token: SessionTokenV2,
    chainHash: string,
    nonce: string
  ): Promise<SebApiResult<SebAttestation> | null> {
    const { page, seb, client } = this.deps;
    await this.settleKeys();
    const before = seb.readKeys();
    // 前の値が分からなければ、変わったことも分からない
    if (!before.configKey || !this.canRecord(tabId)) return null;
    page.push(withSebNonce(page.href(), nonce));
    try {
      seb.requestKeyUpdate();
      const configKeyHash = await this.waitForConfigKeyChange(before.configKey);
      if (!configKeyHash || !KEY_HASH.test(configKeyHash)) {
        console.warn('[SebAttestation] SEB did not report a new Config Key hash; retrying later');
        return null;
      }
      this.leftConfigKey = configKeyHash;
      if (!this.canRecord(tabId)) return null;
      const { browserExamKey } = seb.readKeys();
      return await client.requestAttestation(token, chainHash, {
        nonce,
        url: stripFragment(page.href()),
        configKeyHash,
        // 使わない設定の SEB は値を返さない。前の URL の値のままなら、この URL の値ではない
        browserExamKeyHash:
          browserExamKey !== null && KEY_HASH.test(browserExamKey) && browserExamKey !== before.browserExamKey
            ? browserExamKey
            : null,
      });
    } finally {
      page.replace(withoutSebNonce(page.href()));
      seb.requestKeyUpdate();
    }
  }

  /**
   * 前に nonce を外した後の計算し直しが済むのを待つ。上限まで待っても変わらなければ進む (外した後に計算し直さない SEB
   * なら、遅れて届く値も無い)
   */
  private async settleKeys(): Promise<void> {
    if (this.leftConfigKey === null) return;
    await this.waitForConfigKeyChange(this.leftConfigKey);
    this.leftConfigKey = null;
  }

  /** Config Key のハッシュが `previous` から変わるまで待って、新しい値を返す。上限まで変わらなければ null */
  private async waitForConfigKeyChange(previous: string): Promise<string | null> {
    for (let waited = 0; ; waited += SEB_KEY_POLL_MS) {
      const { configKey } = this.deps.seb.readKeys();
      if (configKey !== null && configKey !== previous) return configKey;
      if (waited >= SEB_KEY_CHANGE_TIMEOUT_MS) return null;
      await this.wait(SEB_KEY_POLL_MS);
    }
  }

  private handleFailure(
    { failure, reason }: Extract<SebApiResult<unknown>, { ok: false }>,
    token: SessionTokenV2
  ): AttemptOutcome {
    console.warn(`[SebAttestation] Could not obtain the record (${failure}): ${reason}`);
    if (failure === 'token-expired') this.deps.onTokenExpired(token);
    return failure === 'give-up' ? 'done' : 'retry';
  }
}
