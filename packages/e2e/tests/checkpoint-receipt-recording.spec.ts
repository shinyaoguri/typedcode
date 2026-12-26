import { writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { typingProofV2 } from '@typedcode/shared';
import { CASUAL_SESSION_DB, EditorApp, readProofJson, type ProofCheckpoint, type ProofEvent } from './helpers/app.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';
import { VerifyWebApp, checkpointReceiptsFromCli, proofNames } from './helpers/verifyWeb.js';

/**
 * typing-proof@2 のタブで、サーバの署名を受け取ったことが `checkpointReceived` としてチェーンに残る (#1147、ADR-0068 の
 * 決定 5)。記録は「受け取った署名の発行より後」という時刻の下界になる。
 *
 * - 受領は、署名を付けた状態の保存が済んでから記録されるので、IndexedDB に受領のイベントが入るのを待ってから進む
 * - 再読み込みで再開しても同じ署名 cp の受領は増えず、export が作った最後の署名 cp の受領は載らない
 * - 受領の hash は proof に載った署名 cp の envelope から計算し直して比べる。verify-cli は同じ突き合わせを自分でも行い、
 *   合わなければ落とす
 * - 受領から読める時刻の範囲 (「A の発行より後、B の発行より前」) が、検証 Web の時刻アンカーのカードと verify-cli に同じ値で出る。
 *   署名 cp を落とした写しでは、受領は落とさず「下界に数えない」件数として出る。この版では記録しない・記録なし・検査を
 *   通らなかったの分け方は verify-web-checkpoint-receipts.spec.ts が見る
 */

const V2_ENTRY = '/casual?tcProofSpec=typing-proof@2';

interface Receipt {
  checkpointIndex: number;
  envelopeHash: string;
}

/** session DB に保存済みの、受領のイベントが指す cp の番号 */
function storedReceiptIndexes(page: Page): Promise<number[]> {
  return page.evaluate(
    (dbName) =>
      new Promise<number[]>((resolve, reject) => {
        const open = indexedDB.open(dbName);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction(['events'], 'readonly').objectStore('events').getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            db.close();
            const rows = all.result as Array<{ eventData: { type: string; data: { checkpointIndex: number } } }>;
            resolve(
              rows
                .filter(({ eventData }) => eventData.type === 'checkpointReceived')
                .map(({ eventData }) => eventData.data.checkpointIndex)
            );
          };
        };
      }),
    CASUAL_SESSION_DB
  );
}

test('署名を受け取ったことが記録に残り、再読み込みをはさんだ export が verify-cli を通って anchored になる', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await page.goto(V2_ENTRY);
  await app.waitReady();
  await app.typeCode('int a = 1;\n');
  await expect.poll(() => storedReceiptIndexes(page), { message: 'the first signature is recorded' }).toContain(0);

  await app.reloadAndResume();
  await app.typeCode('int b = 2;\n');
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();

  const { passed, stdout, stderr, results } = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(passed, stdout + stderr).toBe(true);
  expect(results.map((r) => [r.spec, r.valid, r.temporal])).toEqual([['typing-proof@2', true, 'anchored']]);

  const proof = (await readProofJson(zipPath)) as {
    proof: { events: ProofEvent[] };
    checkpoints: ProofCheckpoint[];
  };
  const { events } = proof.proof;
  const signed = proof.checkpoints.flatMap(({ signature }) =>
    signature ? [signature as unknown as Parameters<typeof typingProofV2.computeCheckpointEnvelopeHashV2>[0]] : []
  );
  const receipts = events.flatMap((event, index) =>
    event.type === 'checkpointReceived' ? [{ index, data: event.data as Receipt }] : []
  );
  const indexes = receipts.map(({ data }) => data.checkpointIndex);

  expect(indexes, 'the receipt recorded before the reload').toContain(0);
  expect(new Set(indexes).size, 'one receipt per signed checkpoint').toBe(indexes.length);
  expect(indexes, 'the checkpoint made by the export').not.toContain(signed.at(-1)!.payload.checkpointIndex);
  for (const { index, data } of receipts) {
    const envelope = signed.find(({ payload }) => payload.checkpointIndex === data.checkpointIndex)!;
    expect(data.envelopeHash).toBe(typingProofV2.computeCheckpointEnvelopeHashV2(envelope));
    expect(index, 'recorded after the event the signature covers').toBeGreaterThan(envelope.payload.eventIndex);
  }

  // 署名 cp を全部落とした写し。受領は対応する署名 cp を失う (受け入れ条件 3: 記録の欠けで、不正の証拠にしない)
  const unsignedPath = test.info().outputPath('unsigned_proof.json');
  writeFileSync(unsignedPath, JSON.stringify({ ...proof, checkpoints: [] }));
  const [unsigned] = runVerifyCliWithResult(unsignedPath, ['--mode', 'fast']).results;

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath, unsignedPath]);
  const [name] = await proofNames(zipPath);
  expect((await web.readVerdict(name!)).temporal).toBe('anchored');
  const shown = await web.checkpointReceipts();

  expect(shown).toEqual(checkpointReceiptsFromCli(results[0]!.checkpointReceipts));
  // 一致するだけでなく、値そのものも proof のとおり (両方が同じ向きに壊れても緑にしない)
  expect([shown.state, shown.count, shown.missingCheckpoint]).toEqual(['available', receipts.length, 0]);
  const first = signed[0]!.payload;
  expect(shown.intervals.find(({ after }) => after === '0')).toMatchObject({
    from: receipts.find(({ data }) => data.checkpointIndex === 0)!.index,
    times: [first.serverTimestamp, expect.any(String)],
  });

  // 区間の番号を押すと、そのイベントを適用した直後までシークバーが動く
  const { from } = shown.intervals.find(({ after }) => after === '0')!;
  await web.openPanelView('evidence');
  await page.locator('#card-anchoring .result-card-header').click();
  await page.locator('#checkpoint-receipts .issue-interval[data-after="0"] button').first().click();
  expect((await web.seekbarRange()).value).toBe(from + 1);

  expect((await web.readVerdict('unsigned_proof.json')).integrity).toBe('proven');
  expect(await web.checkpointReceipts()).toEqual(checkpointReceiptsFromCli(unsigned!.checkpointReceipts));
  expect(await web.checkpointReceipts()).toMatchObject({
    state: 'available',
    count: receipts.length,
    missingCheckpoint: receipts.length,
    intervals: [],
  });
});
