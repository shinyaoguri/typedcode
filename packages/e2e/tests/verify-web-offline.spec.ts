import { readFileSync, writeFileSync } from 'node:fs';
import { test, expect, type BrowserContext } from '@playwright/test';
import JSZip from 'jszip';
import { writeFrozenProof, writeFrozenProofV2 } from './helpers/frozenProofs.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp, defaultVerifyUrl, expectWebCliParity } from './helpers/verifyWeb.js';

/**
 * 検証 Web が、外への通信を止めても同じ結果を出す (#1265 受け入れ条件 3)。
 *
 * 検証 Web の配信元だけを通し、ほかの origin への要求と WebSocket をブラウザの側ですべて拒否する。同じ ZIP (受理できる proof 2 件と、
 * 同梱ソースを差し替えた proof・本文を書き換えた proof) を、通信のできる画面と止めた画面に入れて判定を比べ、verify-cli とも比べる。
 * 検証の間は、外への要求を試みもしない (画面を開くときのアイコンの CSS の読み込みは検証ではないので数えない)。
 *
 * 同じ条件の Node 側 (SDK・verify-cli・Web の組み立て) は、verify の単体テスト submissionWorkerParity.test.ts が見る。
 */

/** `allowed` 以外の origin への要求を拒否し、試みた URL を積む */
async function blockOtherOrigins(context: BrowserContext, allowed: string): Promise<string[]> {
  const attempts: string[] = [];
  const isOutside = (url: URL) => url.host !== new URL(allowed).host;
  await context.route(isOutside, (route) => {
    attempts.push(route.request().url());
    return route.abort('internetdisconnected');
  });
  await context.routeWebSocket(isOutside, (socket) => {
    attempts.push(socket.url());
    return socket.close();
  });
  return attempts;
}

test('外への通信をすべて拒否しても、検証 Web の判定が、通信のできるときと verify-cli と一致する (#1265)', async ({
  page,
  context,
}) => {
  const outDir = test.info().outputPath('frozen');
  const session = writeFrozenProof('session', outDir, 'session_proof.json');
  const { content } = JSON.parse(readFileSync(session, 'utf-8')) as { content: string };
  const proofs = {
    'session_proof.json': session,
    'replace_proof.json': writeFrozenProofV2(outDir, 'replace_proof.json'),
    'edited_proof.json': writeFrozenProof('casual', outDir, 'edited_proof.json', (proof) => {
      proof.content += 'edited';
    }),
  };
  const zip = new JSZip();
  for (const [name, path] of Object.entries(proofs)) zip.file(name, readFileSync(path));
  // main.js は session の同梱ソース。別のフォルダには、同じ proof と、差し替えたソースを置く
  zip.file('main.js', content);
  zip.file('swapped/swapped_proof.json', readFileSync(session));
  zip.file('swapped/main.js', 'THIS IS NOT THE VERIFIED CONTENT');
  const zipPath = test.info().outputPath('submission.zip');
  writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }));
  const names = [...Object.keys(proofs), 'swapped_proof.json'];

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  const online = await web.readVerdicts(names);

  const attempts = await blockOtherOrigins(context, defaultVerifyUrl());
  await web.open('fast');
  // 拒否が効いていること (対照): 画面からも、検証と同じ Worker からも、外へは届かない
  const reached = await page.evaluate(async () => {
    const probe = "fetch('https://example.com/probe').then(() => true, () => false)";
    const url = URL.createObjectURL(new Blob([`${probe}.then((ok) => postMessage(ok))`], { type: 'text/javascript' }));
    const fromWorker = new Promise<boolean>((resolve) => {
      new Worker(url).onmessage = (event) => resolve(event.data as boolean);
    });
    const fromPage = fetch('https://example.com/probe').then(
      () => true,
      () => false
    );
    return Promise.all([fromPage, fromWorker]);
  });
  expect(reached).toEqual([false, false]);
  expect(attempts.filter((url) => url === 'https://example.com/probe')).toHaveLength(2);

  attempts.length = 0;
  await web.load([zipPath]);
  const offline = await web.readVerdicts(names);

  expect(attempts, '検証の間に試みた外への要求').toEqual([]);
  expect(offline).toEqual(online);
  expect(Object.fromEntries(offline.map(({ filename, status }) => [filename, status === 'error']))).toEqual({
    'session_proof.json': false,
    'replace_proof.json': false,
    'edited_proof.json': true,
    'swapped_proof.json': true,
  });
  expectWebCliParity(offline, runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast'], { frozenCheckpointKey: true }));
});
