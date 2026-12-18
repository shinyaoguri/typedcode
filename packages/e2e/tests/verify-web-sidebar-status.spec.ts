import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { writeFrozenProof } from './helpers/frozenProofs.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 検証 Web で ZIP の proof の検証が進む (待ち → 検証中 → 判定) あいだ、状態が変わるたびにサイドバーの一覧全体を
 * 作り直さない (#1090)。
 *
 * 旧実装は proof の状態が変わるたびに一覧全体を描き直していたので、proof が N 個の ZIP では検証中と判定の 2 回ずつで
 * 行を延べ約 2N² 行作っていた (200 個で約 80,000 行)。いまは状態が変わった行だけを書き換えるので、作る行は最初の描画の
 * N 行と、最初に検証の済んだ proof を自動で開くときの一覧の描き直し (行の選択) の N 行だけになる。行の作り直しは
 * #1079 の spec (`verify-web-sidebar-rows.spec.ts`) と同じく `#file-list` の childList を MutationObserver で数える。
 * 時間は測らない (前後の時間は PR に手で記録した)。
 *
 * 書き換えた行が、同じ状態から一覧全体を描き直した行と同じことも、状態契約 (`data-filename` / `data-status`) で見る
 * (行を選ぶと一覧全体が描き直される)。判定の値そのものは読まないので verify-cli とは突き合わせない (判定の一致は
 * verify-web-parity が見る)。proof は shared の凍結 proof (casual) を名前を変えて詰め、fast で検証する。editor の
 * export を要さない。
 *
 * 凍結 proof を 50 個・200 個詰めた ZIP を `#file-input` から `?mode=fast` で入れ、全件の検証が終わるまでに `#file-list` の
 * childList に足されたファイル行 (MutationObserver) が 2N 以下 (状態の変わるたびに描き直すと 200 個で 80,400 行)。
 */

/** 凍結 proof (casual) を `p0_proof.json` 〜 `p{n-1}_proof.json` として詰めた ZIP を書き、そのパスと名前を返す */
async function writeProofsZip(count: number): Promise<{ zip: string; names: string[] }> {
  const outDir = test.info().outputPath('proofs');
  const proof = readFileSync(writeFrozenProof('casual', outDir, 'casual_proof.json'), 'utf-8');
  const names = Array.from({ length: count }, (_, i) => `p${i}_proof.json`);
  const zip = new JSZip();
  for (const name of names) zip.file(name, proof);
  const path = join(outDir, `proofs-${count}.zip`);
  await writeFile(path, await zip.generateAsync({ type: 'nodebuffer' }));
  return { zip: path, names };
}

/** `#file-list` の直下に足されたファイル行を数え始める (読み込みの前に呼ぶ。#1079 の spec と同じ数え方) */
async function startCountingRows(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __tcRowsAdded: number };
    w.__tcRowsAdded = 0;
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.classList.contains('file-item')) w.__tcRowsAdded++;
        }
      }
    }).observe(document.getElementById('file-list')!, { childList: true });
  });
}

async function rowsAdded(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __tcRowsAdded: number }).__tcRowsAdded);
}

test.describe('verify Web sidebar rows while proofs are verified (#1090)', () => {
  for (const count of [50, 200]) {
    test(`a ZIP of ${count} proofs creates at most two rows per proof until all of them are verified`, async ({
      page,
    }) => {
      const web = new VerifyWebApp(page);
      await web.open('fast');
      const { zip, names } = await writeProofsZip(count);
      await startCountingRows(page);

      await web.addFiles([zip]);
      const settled = await web.waitSettled(count);

      expect(settled.map((r) => r.filename).sort()).toEqual([...names].sort());
      // 最初の描画の N 行 + 最初に済んだ proof を自動で開く描き直しの N 行。状態の更新では作らない
      // (状態が変わるたびに描き直すと 50 個で約 5,000 行、200 個で約 80,000 行)
      expect(await rowsAdded(page)).toBeLessThanOrEqual(2 * count);

      // 書き換えた行は、同じ状態から一覧全体を描き直した行と同じ
      await page.locator('#file-list .file-item').last().click();
      expect(await web.fileStates()).toEqual(settled);
    });
  }
});
