import { test, expect } from '@playwright/test';
import { writeFrozenLegacyExam, writeFrozenProof } from './helpers/frozenProofs.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';
import { VerifyWebApp, recordedOperationsFromCli } from './helpers/verifyWeb.js';

/**
 * typing-proof@2 で増えた記録 (編集の原因・検索と置換・撮影の失敗・実行環境の確認) と、答案の文字の由来の「操作の記録」カード
 * (#1145・#1146)。
 *
 * 凍結 proof を検証 Web と verify-cli に入れ、カードの状態契約 (`#card-recorded-operations[data-state]` と中の `data-*`) が
 * verify-cli の `--result-json` の `recordedOperations` と同じ値になることを、3 つの状態で見る:
 * 中身がある (`@2`) / この版では記録しない (legacy 1.2.0。0 件と出さない) / 検査を通らなかった (チェーンの切れた `@2`。中身を出さない)。
 *
 * editor で操作したものが出ることは find-replace-recording.spec.ts と character-origins.spec.ts、文言と無害化は verify の `RecordedOperationsCard.test.ts` が見る。
 */

test('操作の記録カードが、中身・この版では記録しない・検査を通らなかったを分け、verify-cli と同じ値を出す (#1145)', async ({
  page,
}) => {
  const outDir = test.info().outputPath('frozen');
  const paths = {
    'v2_proof.json': writeFrozenProof('casual', outDir, 'v2_proof.json'),
    'legacy_proof.json': writeFrozenLegacyExam(outDir, 'legacy_proof.json').proof,
    'broken_proof.json': writeFrozenProof('casual', outDir, 'broken_proof.json', (proof) => {
      const edited = proof.proof.events.find((event) => event.type === 'contentChange') as unknown as {
        edit: { kind: string };
      };
      edited.edit.kind = 'suggest';
    }),
  };
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load(Object.values(paths));

  const states: Record<string, string | null> = {};
  for (const [name, path] of Object.entries(paths)) {
    const cli = runVerifyCliWithResult(path, ['--mode', 'fast']);
    await web.readVerdict(name);
    const shown = await web.recordedOperations();
    expect(shown, name).toEqual(recordedOperationsFromCli(cli.results[0]!.recordedOperations));
    states[name] = shown.state;
    // 中身を出さない状態で、件数・一覧・文字数を 0 として出さない
    if (shown.state !== 'available') {
      expect([shown.editCauses, shown.findReplace, shown.screenshotFailures]).toEqual([[], [], null]);
      expect(shown.characterOrigins).toEqual({ state: null, counts: {}, copiedFromOutside: null });
    }
  }
  expect(states).toEqual({
    'v2_proof.json': 'available',
    'legacy_proof.json': 'not-recorded-by-spec',
    'broken_proof.json': 'chain-check-failed',
  });

  // 一覧の番号を押すと、そのイベントを適用した直後までシークバーが動く
  await web.readVerdict('v2_proof.json');
  await page.locator('#card-recorded-operations .result-card-header').click();
  await page.locator('#card-recorded-operations [data-action="replace"] button').first().click();
  expect((await web.seekbarRange()).value).toBe(22);
});
