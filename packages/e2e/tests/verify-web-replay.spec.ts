import { readFileSync } from 'node:fs';
import { openReplay, type ProofReplay } from '@typedcode/verifier/replay';
import { expect, test } from '@playwright/test';
import { EditorApp, extractProofJson, writeZipVariant } from './helpers/app.js';
import {
  moveSecondEditOutOfBounds,
  writeFrozenLegacyCasual,
  writeFrozenProof,
  writeRetiredProof,
} from './helpers/frozenProofs.js';
import { VerifyWebApp, typeAndExport } from './helpers/verifyWeb.js';

/**
 * 検証 Web の再生と、Node から使う再生 API (`@typedcode/verifier/replay`) が、同じ位置で同じ文書を返すこと。再現できていない
 * 答案・検証に落ちた答案の再生を、再現できたもの・検証済みのものとして見せないこと (#812)。
 *
 * Node 側は、画面に入れたのと同じファイルを公開 API だけで開く。画面側は、シークバーの位置ごとのコードプレビューと、
 * 状態契約 (`#seekbar-replay-state`) を読む。
 */

function openInNode(proofPath: string): ProofReplay {
  const opened = openReplay(JSON.parse(readFileSync(proofPath, 'utf-8')));
  if (opened.status !== 'opened') throw new Error(`the replay did not open: ${opened.code}`);
  return opened.replay;
}

/** 画面の各位置の本文が、Node の再生と一致する */
async function expectSameDocuments(web: VerifyWebApp, replay: ProofReplay, positions: number[]): Promise<void> {
  expect((await web.seekbarRange()).max).toBe(replay.eventCount);
  for (const position of positions) {
    await web.seekTo(position);
    const state = replay.at(position);
    if (state.status !== 'exact') throw new Error(`position ${position} is ${state.status}`);
    // 画面は行に分けて出すので、改行の種類だけは揃えて比べる
    expect(await web.previewContent(), `position ${position}`).toBe(state.content.replaceAll('\r\n', '\n'));
    expect(await web.replayState()).toEqual({ state: 'exact', fromEvent: null, visible: false });
  }
}

const allPositions = (replay: ProofReplay): number[] => Array.from({ length: replay.eventCount + 1 }, (_, i) => i);

test('editor が書き出した答案と凍結 proof を、画面と Node の再生 API が同じ位置で同じ文書にする', async ({
  page,
}, testInfo) => {
  const zipPath = await typeAndExport(new EditorApp(page));
  const exported = await writeZipVariant(zipPath, { renameProof: 'exported', outName: 'exported.zip' });
  const legacy = writeFrozenLegacyCasual(testInfo.outputDir, 'legacy_proof.json');
  const v2 = writeFrozenProof('casual', testInfo.outputDir, 'v2_proof.json');

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([exported, legacy, v2]);

  const exportedReplay = openInNode(await extractProofJson(exported));
  await web.readVerdict('exported_proof.json');
  const step = Math.max(1, Math.floor(exportedReplay.eventCount / 25));
  await expectSameDocuments(web, exportedReplay, [
    ...allPositions(exportedReplay).filter((position) => position % step === 0),
    exportedReplay.eventCount,
  ]);
  expect(exportedReplay.conclusion().status).toBe('complete');

  for (const [name, path] of [
    ['legacy_proof.json', legacy],
    ['v2_proof.json', v2],
  ] as const) {
    const replay = openInNode(path);
    await web.readVerdict(name);
    await expectSameDocuments(web, replay, allPositions(replay));
    expect(replay.conclusion().status).toBe('complete');
  }
});

test('改ざんした答案の再生は、検証に落ちたまま、再現できていない位置を示す', async ({ page }, testInfo) => {
  const outOfBounds = writeFrozenProof('casual', testInfo.outputDir, 'range_proof.json', moveSecondEditOutOfBounds);
  const otherContent = writeFrozenProof('casual', testInfo.outputDir, 'content_proof.json', (proof) => {
    proof.content = `${proof.content}// added after the recording\n`;
  });
  const unsupported = writeRetiredProof(testInfo.outputDir, 'retired_proof.json');

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([outOfBounds, otherContent, unsupported]);

  // 範囲外の編集: Node は止まり、画面はその編集を飛ばして続け、そこから先を再現できていない文書として示す
  const stopped = openInNode(outOfBounds).conclusion();
  if (stopped.status !== 'stopped') throw new Error(`expected stopped, got ${stopped.status}`);
  const { fromEventIndex } = stopped.gap;
  expect(stopped.gap.code).toBe('edit-out-of-bounds');
  expect(await web.readVerdict('range_proof.json')).toMatchObject({ status: 'error', tabStatus: 'error' });
  await web.seekTo(fromEventIndex);
  expect(await web.replayState()).toEqual({ state: 'exact', fromEvent: null, visible: false });
  await web.seekTo(fromEventIndex + 1);
  expect(await web.replayState()).toEqual({ state: 'partial', fromEvent: fromEventIndex, visible: true });
  await page.locator('#seekbar-end').click();
  expect(await web.replayState()).toEqual({ state: 'partial', fromEvent: fromEventIndex, visible: true });

  // 提出された本文だけを書き換えた答案: 途中は記録どおりで、最後の位置の本文だけが記録と違う
  const recorded = openInNode(otherContent);
  expect(recorded.conclusion().status).toBe('content-mismatch');
  expect(await web.readVerdict('content_proof.json')).toMatchObject({ status: 'error', tabStatus: 'error' });
  expect(await web.replayState()).toEqual({ state: 'content-mismatch', fromEvent: null, visible: true });
  await web.seekTo(recorded.eventCount - 1);
  expect(await web.replayState()).toEqual({ state: 'exact', fromEvent: null, visible: false });

  // 対応していない版 (読むのをやめた typing-proof@1。#1403): Node は開かない。画面は、先頭から再現できていないものとして見せる
  expect(openReplay(JSON.parse(readFileSync(unsupported, 'utf-8')))).toMatchObject({
    status: 'unavailable',
    code: 'spec-not-supported',
  });
  const verdict = await web.readVerdict('retired_proof.json');
  expect(verdict.status).not.toBe('success');
  await web.seekTo(1);
  expect(await web.replayState()).toEqual({ state: 'unsupported', fromEvent: 0, visible: true });
});
