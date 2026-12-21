/**
 * ClassMaterialStore - 授業・課題の教材の中身を置く IndexedDB (ADR-0715 / #1257)
 *
 * - DB は作業スペースごと (`core/storageKeys.ts` の `classMaterialsDbName`。`typedcode-class-materials<接尾辞>`)。
 *   セッション DB (`typedcode-session…`) とも、起動時の容量の試験の DB (`typedcode-storage-probe`) とも別で、
 *   打鍵の記録を持つ DB の版を上げない (ADR-0715 の D4)
 * - 中身は SHA-256 を主キーにして置く。同じ中身は同じ行になるので、作業スペースへ移る前に移動先へ書いても、いま
 *   ある教材を上書きしない。移動をやめても元に戻す処理が要らない
 * - 書き込みは transaction の commit (`settleOnCommit`) で成功とする (#543)
 * - **接続は操作ごとに開いて閉じる**。開いたままにしないので、設定メニューのリセットの `deleteDatabase` を塞がず、
 *   別の版の open (`versionchange`) も操作の間しか待たせない (セッション DB の罠「IndexedDB の接続のライフサイクル (#325)」)。
 *   open が `blocked` になったら待たずに失敗にする (遅れて開いた接続は握らずに閉じる)
 * - 読んだ中身が壊れていないかは、使う側 (`execution/ClassRunFiles.ts`) が SHA-256 で確かめる
 *
 * 教材の中身も、書き込み・読み込みも、ハッシュチェーンに記録しない。
 */

import { classMaterialsDbName } from '../core/storageKeys.js';
import type { StorageNamespace } from '../core/workspace.js';
import type { ClassMaterialContent } from './classMaterials.js';
import { settleOnCommit } from './IndexedDBHelper.js';

/** DB の版。ストアを足す・形を変えるときは上げ、`onupgradeneeded` に `oldVersion` で分けた移行を足す */
export const CLASS_MATERIALS_DB_VERSION = 1;

/** 中身のストア (keyPath `sha256`) */
const CONTENTS_STORE = 'contents';

/** 開く先と、使う IDBFactory (テストで差し替える。既定は `globalThis.indexedDB`) */
export interface ClassMaterialStoreOptions {
  namespace?: StorageNamespace;
  factory?: IDBFactory;
}

function openMaterialsDatabase({ namespace, factory = globalThis.indexedDB }: ClassMaterialStoreOptions) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (!factory) {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    let gaveUp = false;
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(classMaterialsDbName(namespace), CLASS_MATERIALS_DB_VERSION);
    } catch (e) {
      reject(e instanceof Error ? e : new Error('Failed to open the class materials database'));
      return;
    }
    request.onupgradeneeded = () => {
      // 版 1: 中身のストアだけ
      if (!request.result.objectStoreNames.contains(CONTENTS_STORE)) {
        request.result.createObjectStore(CONTENTS_STORE, { keyPath: 'sha256' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (gaveUp) {
        db.close();
        return;
      }
      // 新しい版の open を塞がない
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('Failed to open the class materials database'));
    request.onblocked = () => {
      gaveUp = true;
      reject(new Error('Opening the class materials database was blocked by another connection'));
    };
  });
}

async function withDatabase<T>(options: ClassMaterialStoreOptions, use: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openMaterialsDatabase(options);
  try {
    return await use(db);
  } finally {
    db.close();
  }
}

export const ClassMaterialStore = {
  /**
   * 教材の中身を 1 つの transaction で書き、commit を待つ。1 つでも書けなければ reject し、何も書かない。
   * 同じ SHA-256 の行は同じ中身なので上書きしてよい
   */
  putAll(contents: readonly ClassMaterialContent[], options: ClassMaterialStoreOptions = {}): Promise<void> {
    if (contents.length === 0) return Promise.resolve();
    return withDatabase(
      options,
      (db) =>
        new Promise<void>((resolve, reject) => {
          const transaction = db.transaction([CONTENTS_STORE], 'readwrite');
          settleOnCommit(transaction, 'Failed to save the class materials', resolve, reject);
          const store = transaction.objectStore(CONTENTS_STORE);
          try {
            // 渡された範囲だけを写す (大きなバッファの一部でもよいように)
            for (const { sha256, bytes } of contents) store.put({ sha256, bytes: bytes.slice() });
          } catch (error) {
            // 途中の put が投げたら、前の put も commit させない (abort で settleOnCommit が reject する)
            console.error('[TypedCode] Failed to queue a class material:', error);
            transaction.abort();
          }
        })
    );
  },

  /** SHA-256 で中身を読む。無ければ null。DB を開けない・読めないときは reject */
  get(sha256: string, options: ClassMaterialStoreOptions = {}): Promise<Uint8Array | null> {
    return withDatabase(
      options,
      (db) =>
        new Promise<Uint8Array | null>((resolve, reject) => {
          const request = db.transaction([CONTENTS_STORE], 'readonly').objectStore(CONTENTS_STORE).get(sha256);
          request.onsuccess = () => {
            const row = request.result as { bytes?: unknown } | undefined;
            resolve(row?.bytes instanceof Uint8Array ? row.bytes : null);
          };
          request.onerror = () => reject(request.error ?? new Error('Failed to read a class material'));
        })
    );
  },
};
