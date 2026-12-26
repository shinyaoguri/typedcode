import type { SessionStorage } from '../sessionSigning.js';

/**
 * Durable Object の保存先 (同期 KV API とアラーム) の模擬。値は本物と同じく複製して持つ。
 *
 * `batches` は、間に await を挟まずに続けて行った書き込みの組。本物はこの組を 1 つの書き込みとして確定するので、
 * 「片方だけ残る」ことが起きない。
 */
export class FakeSessionStorage implements SessionStorage {
  readonly rows = new Map<string, unknown>();
  alarm: number | null = null;
  batches: string[][] = [];
  failNextPut = false;
  private batchOpen = false;

  readonly kv: SessionStorage['kv'] = {
    get: (key) => structuredClone(this.rows.get(key)),
    put: (key, value) => {
      if (this.failNextPut) {
        this.failNextPut = false;
        throw new Error('simulated storage failure');
      }
      this.write(`put ${key}`);
      this.rows.set(key, structuredClone(value));
    },
    delete: (key) => {
      this.write(`delete ${key}`);
      return this.rows.delete(key);
    },
    list: ({ prefix, limit }) =>
      [...this.rows]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .slice(0, limit)
        .map(([key, value]): [string, unknown] => [key, structuredClone(value)]),
  };

  async setAlarm(scheduledTimeMs: number): Promise<void> {
    this.write('setAlarm');
    this.alarm = scheduledTimeMs;
  }

  async deleteAlarm(): Promise<void> {
    this.write('deleteAlarm');
    this.alarm = null;
  }

  async deleteAll(): Promise<void> {
    // compatibility_date が 2026-02-24 より前の本物と同じく、アラームは消さない
    this.write('deleteAll');
    this.rows.clear();
  }

  private write(operation: string): void {
    if (!this.batchOpen) {
      this.batchOpen = true;
      this.batches.push([]);
      queueMicrotask(() => {
        this.batchOpen = false;
      });
    }
    this.batches.at(-1)!.push(operation);
  }
}
