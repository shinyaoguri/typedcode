/**
 * `settleOnCommit` (editor の `IndexedDBHelper` の複製) は commit で成功、error / abort で失敗を 1 回だけ知らせる (#543)。
 * fake-indexeddb の transaction で、成功・request の失敗に続く abort・`abort()` の明示呼び出しを見る。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { settleOnCommit } from '../settleOnCommit.js';

const STORE = 'items';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = new IDBFactory().open('settle-test', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

describe('settleOnCommit', () => {
  let db: IDBDatabase;

  beforeEach(async () => {
    db = await openDb();
  });

  afterEach(() => {
    db.close();
  });

  /** transaction を settleOnCommit で待ち、onCommit / onFailure の呼ばれ方を集める */
  function watch(transaction: IDBTransaction): Promise<{ commits: number; failures: Error[] }> {
    const seen = { commits: 0, failures: [] as Error[] };
    settleOnCommit(
      transaction,
      'Failed to write',
      () => {
        seen.commits += 1;
      },
      (error) => {
        seen.failures.push(error);
      }
    );
    // complete / abort のどちらかで終わった後、遅れて来る通知が無いことまで見るため 1 タスク待つ
    return new Promise((resolve) => {
      transaction.addEventListener('complete', () => setTimeout(() => resolve(seen), 0));
      transaction.addEventListener('abort', () => setTimeout(() => resolve(seen), 0));
    });
  }

  it('reports a commit exactly once when the transaction completes', async () => {
    const transaction = db.transaction([STORE], 'readwrite');
    const seen = watch(transaction);
    transaction.objectStore(STORE).add({ id: 'a' });

    expect(await seen).toEqual({ commits: 1, failures: [] });
  });

  it('fails with a message of its own when abort() leaves transaction.error null', async () => {
    const transaction = db.transaction([STORE], 'readwrite');
    const seen = watch(transaction);
    // 待ちの request があると、その AbortError が先に error として bubble するので、request を出さずに abort する
    transaction.abort();

    const { commits, failures } = await seen;
    expect(commits).toBe(0);
    expect(failures.map((e) => e.message)).toEqual(['Failed to write: transaction aborted']);
  });

  it('reports a request error followed by the abort it causes only once, with the request error as the reason', async () => {
    const transaction = db.transaction([STORE], 'readwrite');
    const seen = watch(transaction);
    const store = transaction.objectStore(STORE);
    store.add({ id: 'a' });
    store.add({ id: 'a' }); // ConstraintError → error が bubble し、続けて abort

    const { commits, failures } = await seen;
    expect(commits).toBe(0);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.message).toMatch(/^Failed to write: ConstraintError/);
  });
});
