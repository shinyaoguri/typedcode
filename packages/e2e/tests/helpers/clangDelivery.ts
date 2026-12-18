import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { CLANG_ASSETS_ORIGIN } from '../../../code-runtime/src/origins.js';

/**
 * clang の bundle の配信 (assets.typedcode.dev) を、テストが操る配信に差し替える (#1069)。外部の配信には出ない (PR ゲート)。
 *
 * - `respondWith('stream')` (既定): 要求を route で 307 にし、テストの中の HTTP サーバへ回す。本文はテストが `send` した分だけ
 *   届き、`end` で終わり、`cut` で途中で切れる (分割して遅く届く応答・本文の途中切断)。route の `fulfill` は本文を一度に
 *   返すので、遅く届く本文はこの形でしか作れない。リダイレクト先は ACAO `*` を返す (別 origin へのリダイレクトの後の
 *   origin は `null`)。dev サーバは CSP を付けないので、`connect-src` に無い 127.0.0.1 へ回しても通る
 * - `respondWith({ status })`: route がその状態で返す (HTTP 503 など)
 * - `respondWith('network-error')`: route が要求を落とす (通信断。fetch が reject する)
 *
 * 本文はゼロ埋めのバイト列で、bundle として読めない。取得の段階 (量・割合・失敗) を見るためのもので、取得の後の読み込みは
 * 失敗する (取得の失敗にはならない)。実物の clang を読む実行は `@nightly` の spec が外部の配信で見る
 */

export type ClangReply = 'stream' | 'network-error' | { status: number };

export class ClangDelivery {
  /** clang の bundle への要求の数 (route が受けた数。リダイレクトの後の要求は数えない) */
  requests = 0;
  private reply: ClangReply = 'stream';
  private readonly responses: http.ServerResponse[] = [];
  private sent = 0;

  private constructor(private readonly server: http.Server) {}

  /** テストの中の配信を起こし、ページの clang の bundle の要求をそこへ回す */
  static async start(page: Page): Promise<ClangDelivery> {
    let delivery: ClangDelivery | null = null;
    const server = http.createServer((_req, res) => delivery?.accept(res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    delivery = new ClangDelivery(server);
    const port = (server.address() as AddressInfo).port;
    const ready = delivery;
    await page.route(`${CLANG_ASSETS_ORIGIN}/**`, async (route) => {
      ready.requests++;
      const reply = ready.reply;
      if (reply === 'network-error') return route.abort('internetdisconnected');
      if (reply !== 'stream') return route.fulfill({ status: reply.status, body: 'unavailable' });
      return route.fulfill({
        status: 307,
        headers: { location: `http://127.0.0.1:${port}/clang.bin`, 'access-control-allow-origin': '*' },
      });
    });
    return delivery;
  }

  /** 次からの要求への応答を変える */
  respondWith(reply: ClangReply): void {
    this.reply = reply;
  }

  /** テストの中の配信が受けた要求の数 (= 本文を流し始めた応答の数) */
  get streams(): number {
    return this.responses.length;
  }

  /** 今の応答で送った本文のバイト数 */
  get sentBytes(): number {
    return this.sent;
  }

  /** n 本目の応答 (1 始まり) が届くまで待つ */
  async waitForStream(n = this.responses.length + 1, timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.responses.length < n) {
      if (Date.now() > deadline)
        throw new Error(`clang の bundle の要求が ${n} 本目まで届かない (${this.responses.length} 本)`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** 今の応答の本文の累計が total バイトになるまで送る */
  async sendUntil(total: number): Promise<void> {
    const res = this.current();
    if (total < this.sent) throw new Error(`already sent ${this.sent} bytes (> ${total})`);
    const chunk = total - this.sent;
    this.sent = total;
    if (chunk === 0) return;
    if (!res.write(Buffer.alloc(chunk))) {
      await new Promise<void>((resolve) => res.once('drain', () => resolve()));
    }
  }

  /** 今の応答の本文を終える */
  async end(): Promise<void> {
    const res = this.current();
    await new Promise<void>((resolve) => res.end(() => resolve()));
  }

  /** 今の応答を本文の途中で切る (接続ごと閉じる) */
  cut(): void {
    this.current().socket?.destroy();
  }

  async close(): Promise<void> {
    for (const res of this.responses) res.socket?.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private accept(res: http.ServerResponse): void {
    // 長さを付けない (chunked)。本文の長さはテストが決める
    res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'application/octet-stream' });
    res.flushHeaders();
    this.responses.push(res);
    this.sent = 0;
  }

  private current(): http.ServerResponse {
    const res = this.responses.at(-1);
    if (!res) throw new Error('clang の bundle の要求がまだ届いていない (waitForStream を先に)');
    return res;
  }
}
