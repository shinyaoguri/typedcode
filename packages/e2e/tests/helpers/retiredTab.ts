import type { Page } from '@playwright/test';
import { CASUAL_SESSION_DB } from './app.js';

/**
 * session DB (IndexedDB) に保存されたタブを、読むのをやめた `typing-proof@1` で記録したものに書き換える (#1403)。
 *
 * 今の editor はその仕様で書けないので、保存に残ったタブは作り直せない。行の形は `typing-proof@2` と同じで、仕様の名前と、
 * root の材料を置く欄の名前だけが違う。editor を開いていないページ (`NEUTRAL_PATH`) で呼ぶ (開いている間は保存が行を戻しうる)。
 */
export function markStoredTabsAsRetired(page: Page): Promise<void> {
  return page.evaluate(
    (dbName) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(dbName);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['tabs'], 'readwrite');
          const store = tx.objectStore('tabs');
          const all = store.getAll();
          all.onsuccess = () => {
            const rows = all.result as Array<{ spec?: string; typingProofV2?: unknown }>;
            for (const { typingProofV2, ...row } of rows) {
              if (row.spec !== 'typing-proof@2' || !typingProofV2) {
                reject(new Error(`unexpected stored tab: ${JSON.stringify(row).slice(0, 200)}`));
                tx.abort();
                return;
              }
              store.put({ ...row, spec: 'typing-proof@1', typingProofV1: typingProofV2 });
            }
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    CASUAL_SESSION_DB
  );
}
