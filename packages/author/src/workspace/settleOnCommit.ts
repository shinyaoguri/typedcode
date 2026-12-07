/**
 * readwrite の transaction を commit で成功、error / abort で失敗として待つ (#543)。
 *
 * editor の `services/IndexedDBHelper.ts` の `settleOnCommit` の複製 (#807)。author は editor を import しない
 * (アプリ間の import を持たない。ADR-0052) ので、依存がこの 1 関数だけになる `folderHandleStore.ts` のために写した。
 * 片方を直したらもう片方も直す (どちらも IndexedDB の仕様に沿った 20 行ほどで、変わる頻度は低い)。
 *
 * request の success は「その操作が transaction の中で通った」だけで、commit される保証ではない
 * (後から abort されると書いた内容は捨てられる)。書き込みは `oncomplete` で成功とし、`onerror` と
 * `onabort` で失敗とする。`onabort` を待たないと、abort された transaction の Promise は永遠に
 * settle しない。
 *
 * error の後には abort も来るので、失敗の通知は 1 回だけにする。abort の理由は `transaction.error` に入るが、
 * `abort()` を明示的に呼んだときは null なので、その場合も Error を作る。
 *
 * `oncomplete` / `onerror` / `onabort` を上書きするので、呼び出し側はこれらを自分で設定しない。
 * request の `onerror` で `preventDefault()` した失敗は transaction を止めないので、ここには来ない。
 */
export function settleOnCommit(
  transaction: IDBTransaction,
  failureMessage: string,
  onCommit: () => void,
  onFailure: (error: Error) => void
): void {
  let failed = false;
  const fail = (event: Event) => {
    if (failed) return;
    failed = true;
    // error は request から bubble してくるので、request の error が理由を持つ
    const target = event.target as { error?: DOMException | null } | null;
    const cause = target?.error ?? transaction.error;
    const reason = cause ? `${cause.name}: ${cause.message}` : 'transaction aborted';
    onFailure(new Error(`${failureMessage}: ${reason}`, cause ? { cause } : undefined));
  };
  transaction.oncomplete = () => {
    if (!failed) onCommit();
  };
  transaction.onerror = fail;
  transaction.onabort = fail;
}
