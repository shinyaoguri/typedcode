import { test, expect, type Page } from '@playwright/test';
import { EditorApp, writeZipVariant } from './helpers/app.js';
import { VerifyWebApp, typeAndExport } from './helpers/verifyWeb.js';

/**
 * verify Web の記録の再生 (シークバー) が、変化の無い表示を描き直さないようにしても古くならないこと (#1081)。
 *
 * シークバーはコードプレビューを「描いた本文と子ノード」と比べて同じなら置き換えず、本文の再構成も直前の位置を
 * 覚えて省く。結果パネルが同じ `#code-preview code` に書く経路と、同じ件数の別答案への切り替えがあるので、
 * 実物の画面で手動シーク (スライダー・ボタン)・見どころへのジャンプ (`verify:seek-to-event`。分析の証拠と同じ経路)・
 * 答案の切り替え・×60 の再生のあとに、前の表示 (前の位置や前の答案の本文) が残らないことを見る。入れるのは editor で
 * 打鍵して export した proof と、その変種。
 *
 * 2 つ目の答案は 1 つ目の proof の本文に入る文字だけを大文字にした変種 (件数・位置・時刻は同じ)。どの位置でも
 * 「答案 B の本文 = 答案 A の本文を大文字にしたもの」になるので、途中の本文を再生し直さずに突き合わせられる
 * (B はチェーンが壊れて error になるが、結果パネルと再生は同じ規則で描かれる)。
 * 位置はスライダー (`#seekbar-slider`) の値 (適用済みのイベント数) で読み、本文は `previewContent` で読む。
 * マーカー (統合グラフの Chart.js の注釈) は画面から読めないので、verify のユニット `SeekbarPlayback.test.ts` が見る。
 */

/** proof の本文に入る文字 (挿入・スナップショット・テンプレート) だけを大文字にする。件数と位置は変えない */
function upperCaseDocument(proof: Record<string, unknown>): void {
  const events = (proof.proof as { events: Array<{ type: string; data: unknown }> }).events;
  for (const event of events) {
    if ((event.type === 'contentChange' || event.type === 'contentSnapshot') && typeof event.data === 'string') {
      event.data = event.data.toUpperCase();
    } else if (event.type === 'templateInjection' && event.data && typeof event.data === 'object') {
      const data = event.data as { content?: unknown };
      if (typeof data.content === 'string') data.content = data.content.toUpperCase();
    }
  }
  if (typeof proof.content === 'string') proof.content = proof.content.toUpperCase();
}

/** スライダーの位置 (適用済みのイベント数) と全件数 */
async function seekbarPosition(page: Page): Promise<{ index: number; total: number }> {
  const slider = page.locator('#seekbar-slider');
  return { index: Number(await slider.inputValue()), total: Number(await slider.getAttribute('max')) };
}

async function seekWithSlider(page: Page, index: number): Promise<void> {
  await page.locator('#seekbar-slider').fill(String(index));
  await expect.poll(async () => (await seekbarPosition(page)).index).toBe(index);
}

/** 分析カード・プロセス要約の見どころと同じ経路 (`verify:seek-to-event`) で、イベント eventIndex の適用後へ飛ぶ */
async function jumpToEvent(page: Page, eventIndex: number): Promise<void> {
  await page.evaluate((i) => {
    document.dispatchEvent(new CustomEvent('verify:seek-to-event', { detail: { eventIndex: i } }));
  }, eventIndex);
  await expect.poll(async () => (await seekbarPosition(page)).index).toBe(eventIndex + 1);
}

async function selectAnswer(web: VerifyWebApp, filename: string): Promise<void> {
  await web.selectFile(filename);
  await expect.poll(() => web.displayedFilename()).toBe(filename);
}

test('シーク・見どころへのジャンプ・同じ件数の別答案への切り替え・再生のあとに、前のプレビューが残らない (#1081)', async ({
  page,
}) => {
  const zipPath = await typeAndExport(new EditorApp(page));
  const zipA = await writeZipVariant(zipPath, { renameProof: 'a', outName: 'a.zip' });
  const zipB = await writeZipVariant(zipPath, { renameProof: 'b', outName: 'b.zip', mutateProof: upperCaseDocument });

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipA, zipB]);

  // 答案 A: 最後の位置 (読み込み直後) から途中へシークする
  await selectAnswer(web, 'a_proof.json');
  const { total } = await seekbarPosition(page);
  expect(total).toBeGreaterThan(10);
  const finalA = await web.previewContent();
  expect(finalA).toContain('main');

  const middle = Math.floor(total / 2);
  await seekWithSlider(page, middle);
  const middleA = await web.previewContent();
  // 大文字にすると変わる本文の位置で比べる (同じなら古い表示を見分けられない)
  expect(middleA).not.toBe(middleA.toUpperCase());

  // 同じ件数の答案 B に切り替えると、最後の位置で B の本文を出す。同じ位置へ戻しても A の本文を出さない
  await selectAnswer(web, 'b_proof.json');
  expect(await seekbarPosition(page)).toEqual({ index: total, total });
  expect(await web.previewContent()).toBe(finalA.toUpperCase());
  await seekWithSlider(page, middle);
  expect(await web.previewContent()).toBe(middleA.toUpperCase());

  // 見どころへのジャンプ (B → A の順に同じイベントへ飛び、切り替えのあとも A の本文を出す)
  const target = middle + 3;
  await jumpToEvent(page, target);
  const jumpedB = await web.previewContent();
  await selectAnswer(web, 'a_proof.json');
  expect(await web.previewContent()).toBe(finalA);
  await jumpToEvent(page, target);
  const jumpedA = await web.previewContent();
  expect(jumpedB).toBe(jumpedA.toUpperCase());

  // ボタンでの手動シーク: 1 つ戻して進めると同じ本文、先頭は空、終端は最終の本文
  await page.locator('#seekbar-prev').click();
  await expect.poll(async () => (await seekbarPosition(page)).index).toBe(target);
  await page.locator('#seekbar-next').click();
  await expect.poll(async () => (await seekbarPosition(page)).index).toBe(target + 1);
  expect(await web.previewContent()).toBe(jumpedA);
  await page.locator('#seekbar-start').click();
  await expect.poll(async () => (await seekbarPosition(page)).index).toBe(0);
  expect(await web.previewContent()).toBe('');
  await page.locator('#seekbar-end').click();
  await expect.poll(async () => (await seekbarPosition(page)).index).toBe(total);
  expect(await web.previewContent()).toBe(finalA);

  // 実時間 ×60 で途中から終端まで再生すると、最終の本文で止まる
  await seekWithSlider(page, middle);
  for (let i = 0; i < 3; i++) await page.locator('#seekbar-speed').click(); // = → ×1 → ×10 → ×60
  await page.locator('#seekbar-play').click();
  await expect.poll(async () => (await seekbarPosition(page)).index, { timeout: 60_000 }).toBe(total);
  await expect.poll(() => web.previewContent()).toBe(finalA);
});
