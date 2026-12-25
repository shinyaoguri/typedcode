import { test, expect } from '@playwright/test';
import { EditorApp, claimsRootAnchor, readProofJson } from './helpers/app.js';
import type { ProofCheckpoint } from './helpers/app.js';
import { injectApiFault } from './helpers/faults.js';
import type { ApiFault } from './helpers/faults.js';
import { expectRejectedByPolicy } from './helpers/strictPolicy.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * Workers の API 障害 (#435): `/api/checkpoint/sign` が 503・abort で失敗しても export でき、proof は
 * 署名の無い checkpoint のまま (root は session/start で既にアンカー済み) 検証に通る
 * (ADR-0017 (b) の degraded fallback)。
 *
 * `/api/session/start` の障害は fault-session-start.spec.ts。API ごとにファイルを分けている理由
 * (Slow Test の回避 / #525) と注入が漏れない根拠はそちらの冒頭を参照。
 *
 * 既定の typing-proof@2 は PoSW を持たないので、verify-cli が `--mode fast` でも integrity は `proven` になる。
 */

/** checkpoint は最初のイベントと、200 イベントごとか 20 秒ごとにできる (typing-proof@2)。それを確実に超える打鍵。 */
const CHECKPOINT_TRIGGER_CODE = 'int total = 0;\nfor (int i = 0; i < 10; i++) {\ntotal += i;\n}\n';

for (const fault of ['503', 'abort'] as const satisfies readonly ApiFault[]) {
  test(`checkpoint/sign が ${fault} でも export でき、署名の無い checkpoint のまま検証に通る`, async ({ page }) => {
    // 401 TOKEN_INVALID は別経路 (トークンの取り直し) なので、ここでは 503 / abort だけを使う。
    const injected = await injectApiFault(page, 'checkpoint/sign', fault);
    const app = new EditorApp(page);
    await app.openCasualFresh();

    await app.typeCode(CHECKPOINT_TRIGGER_CODE);
    // checkpoint ができて sign が呼ばれた (= 注入が空振りしていない) ことを待つ。
    await expect.poll(() => injected.calls(), { timeout: 30_000 }).toBeGreaterThan(0);
    await app.waitForSynced();

    const zipPath = await app.exportAllTabs();
    const proof = (await readProofJson(zipPath)) as { checkpoints?: ProofCheckpoint[] };
    // session/start は生きているので root はアンカーされている。
    expect(claimsRootAnchor(proof)).toBe(true);
    const checkpoints = proof.checkpoints ?? [];
    expect(checkpoints.length).toBeGreaterThan(0);
    expect(checkpoints.filter((cp) => cp.signature)).toEqual([]);

    // root だけのサーバ時刻証拠 = temporal は partial。
    const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
    expect(result.passed, result.stdout + result.stderr).toBe(true);
    expect(result.verdicts).toHaveLength(1);
    expect(result.verdicts[0]!.assurance.integrity).toBe('proven');
    expect(result.verdicts[0]!.assurance.temporal).toBe('partial');

    // 署名 0 件は `--require-signed-checkpoints` が受理ポリシーの違反として拒否する。末尾だけ未署名の proof
    // (`--require-signed-checkpoints` は通り `--require-final-anchor` で落ちる) との見分け方は
    // verify-cli-strict-sparse.spec.ts と packages/workers/docs/runbook.md (#1012)。
    expectRejectedByPolicy(zipPath, ['--require-signed-checkpoints'], ['signed-checkpoints-missing']);
  });
}
