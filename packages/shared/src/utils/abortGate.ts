/**
 * 検証の中断 (#1060 / #811 の段階 D)。イベント数に比例する処理が、1 件ごとに `AbortSignal` を見て、一定の仕事量ごとに
 * イベントループの次の task へ譲るための部品。
 *
 * - 譲るのは task で、microtask ではない。PoSW の再計算は同期なので、譲らないと Web Worker に届いた中断の message や
 *   タイマーが、検証が終わるまで処理されない
 * - 間隔は仕事量の見積もりで決め、時計を読まない (検証の入口は時計を使わない。不変条件 15)。譲り方は結果に影響しない
 * - `signal` を渡されたときだけ作る。渡されなければ検証は譲らず、速さは変わらない
 * - 中断は `signal.reason` を投げる。検証の `catch` の中から呼ばない (中断が「検査の失敗」に化ける)
 */

/**
 * どれだけの仕事量ごとに次の task へ譲るか。単位は「PoSW を除くイベント 1 件の検査」で、実測でおよそ 10 µs。譲るのも 1 回
 * 10 µs ほど掛かるので、軽い検査では間隔を空け、PoSW の再計算 (`poswCost`) では数件以下ごとに譲る。
 */
export const YIELD_BUDGET = 256;

/** PoSW を再計算したイベント 1 件の仕事量 (単位は `YIELD_BUDGET`)。SHA-256 の反復 10 回を、軽い検査 1 件と同じに数える */
export function poswCost(iterations: number): number {
  return 1 + iterations / 10;
}

export class AbortGate {
  private readonly signal: AbortSignal;
  private spent = 0;
  private channel: MessageChannel | null = null;
  private resume: (() => void) | null = null;

  constructor(signal: AbortSignal) {
    this.signal = signal;
  }

  /** 中断済みなら `signal.reason` を投げる */
  throwIfAborted(): void {
    this.signal.throwIfAborted();
  }

  /** 1 件ぶん (仕事量 `cost`) 進んだことを伝える。中断済みなら投げ、`YIELD_BUDGET` ごとに次の task へ譲ってからもう一度見る */
  async step(cost = 1): Promise<void> {
    this.throwIfAborted();
    this.spent += cost;
    if (this.spent < YIELD_BUDGET) return;
    this.spent = 0;
    await this.nextTask();
    this.throwIfAborted();
  }

  /** 検証が終わったら必ず呼ぶ (開いた port を残さない) */
  close(): void {
    this.channel?.port1.close();
    this.channel = null;
  }

  /**
   * イベントループの次の task まで待つ。`setTimeout` は使わない (ブラウザは入れ子で 4 ms、Node は 1 ms の下限が掛かる)。
   *
   * - Node: `setImmediate`。`MessageChannel` は使えない: 受け取りながら同じ port へ送り続けると、Node は 1 回の callback で
   *   最大 1,000 件を続けて配り、その間は他の message もタイマーも処理しない
   * - ブラウザ (Worker を含む): `MessageChannel`。`setImmediate` が無く、message は 1 件ずつ別の task になる
   */
  private nextTask(): Promise<void> {
    const { setImmediate } = globalThis as { setImmediate?: (callback: () => void) => unknown };
    if (setImmediate) return new Promise((resolve) => setImmediate(resolve));
    const channel = this.channel ?? this.openChannel();
    return new Promise((resolve) => {
      this.resume = resolve;
      channel.port2.postMessage(null);
    });
  }

  private openChannel(): MessageChannel {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => this.resume?.();
    this.channel = channel;
    return channel;
  }
}

/**
 * 1 件ごとに仕事量を `yield` する処理を、中断も譲りもせずに最後まで進める (同期)。同じ規則を同期版と中断できる版に
 * 書き分けないために、処理の本体は generator 1 つに置く。
 */
export function runToEnd<T>(steps: Generator<number, T>): T {
  let current = steps.next();
  while (!current.done) current = steps.next();
  return current.value;
}

/** 1 件ごとに仕事量を `yield` する処理を進める。`gate` があれば 1 件ごとに中断を見る。無ければ `runToEnd` と同じ */
export async function runSteps<T>(steps: Generator<number, T>, gate: AbortGate | undefined): Promise<T> {
  if (!gate) return runToEnd(steps);
  let current = steps.next();
  while (!current.done) {
    await gate.step(current.value);
    // 待つ間 (microtask) に中断されていれば、次の 1 件 (進捗の通知を含む) へ進まない
    gate.throwIfAborted();
    current = steps.next();
  }
  return current.value;
}
