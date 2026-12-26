import { test, expect } from '@playwright/test';
import { writeFrozenLegacyExam, writeFrozenProof } from './helpers/frozenProofs.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';
import { VerifyWebApp, checkpointReceiptsFromCli } from './helpers/verifyWeb.js';

/**
 * 署名チェックポイントを受け取った記録が無い proof で、検証 Web の時刻アンカーのカードと verify-cli が理由を分けて出す
 * (#1147、ADR-0068 の決定 3)。
 *
 * 凍結 proof を両方に入れ、節の状態契約 (`#checkpoint-receipts[data-state]` と中の `data-*`) が、verify-cli の
 * `--result-json` の `checkpointReceipts` と同じ値になることを、3 つの状態で見る: この版では記録しない (legacy 1.2.0) / 記録なし
 * (`@2` で受領が 0 件) / 検査を通らなかった (チェーンの切れた `@2`)。どれも件数を 0 と出さない。
 *
 * 受領のある proof (区間と、下界に数えない受領) は、editor で記録したものを checkpoint-receipt-recording.spec.ts が見る。
 */

test('受領の記録が無い理由を、検証 Web と verify-cli が同じ値で分け、0 件と出さない (#1147)', async ({ page }) => {
  const outDir = test.info().outputPath('frozen');
  const paths = {
    'legacy_proof.json': writeFrozenLegacyExam(outDir, 'legacy_proof.json').proof,
    'none_proof.json': writeFrozenProof('casual', outDir, 'none_proof.json'),
    'broken_proof.json': writeFrozenProof('casual', outDir, 'broken_proof.json', (proof) => {
      proof.proof.events[3]!.timestamp = 0;
    }),
  };
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load(Object.values(paths));

  const states: Record<string, string | null> = {};
  for (const [name, path] of Object.entries(paths)) {
    const cli = runVerifyCliWithResult(path, ['--mode', 'fast']);
    await web.readVerdict(name);
    const shown = await web.checkpointReceipts();
    expect(shown, name).toEqual(checkpointReceiptsFromCli(cli.results[0]!.checkpointReceipts));
    expect([shown.count, shown.intervals], name).toEqual([null, []]);
    states[name] = shown.state;
  }
  expect(states).toEqual({
    'legacy_proof.json': 'not-recorded-by-spec',
    'none_proof.json': 'no-record',
    'broken_proof.json': 'check-failed',
  });
});
