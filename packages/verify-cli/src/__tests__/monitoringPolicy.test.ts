/**
 * 監視証拠の要件 (#722 / ADR-0061) を `verifyProof` の戻り値で固定する (同一プロセス)。
 *
 * 実プロセスの終了コードと出力は `cliMonitoringPolicy.test.ts`。ここは合流の規則を見る:
 * - 要件を立てなければ `policy` も `monitoring` も変えない
 * - 違反は `policy.violations` に足され、`valid` だけを落とす (`integrityValid` と Integrity は落とさない)
 * - 監視の違反だけで落ちたときは `errorMessage` がその理由になる (チェーンの成功の文言を出さない)
 * - 整合性が落ちた proof では要約も評価もしない
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { checkScreenshotArtifacts, sha256HexOfBytes, type MonitoringScreenshotInput } from '@typedcode/shared';
import { verifyProof, type ProofFile } from '../verify.js';
import { buildMonitoringProof } from './helpers/monitoringProof.js';

const enc = new TextEncoder();
const IMAGE = enc.encode('screenshot');

let monitored: ProofFile;
let refused: ProofFile;
let complete: MonitoringScreenshotInput;
const stripped: MonitoringScreenshotInput = { entries: [], manifestPresent: false };

beforeAll(async () => {
  monitored = (await buildMonitoringProof('monitored', [
    { kind: 'start' },
    { kind: 'capture', image: IMAGE },
    { kind: 'type', ch: 'a' },
  ])) as unknown as ProofFile;
  refused = (await buildMonitoringProof('refused', [
    { kind: 'optOut' },
    { kind: 'type', ch: 'a' },
  ])) as unknown as ProofFile;
  const imageHash = await sha256HexOfBytes(IMAGE);
  complete = {
    entries: await checkScreenshotArtifacts({
      entries: [{ filename: 'one.jpg', imageHash }],
      getImageBytes: async () => IMAGE,
      chainImageHashes: new Set([imageHash]),
    }),
    manifestPresent: true,
  };
}, 60_000);

describe('verifyProof with monitoring requirements (#722)', () => {
  it('leaves the policy and the result shape unchanged when no monitoring requirement is set', async () => {
    const result = await verifyProof(refused, { mode: 'fast', monitoringScreenshots: stripped });

    expect(result.valid).toBe(true);
    expect(result.policy.monitoringApplied).toBeUndefined();
    expect(result).not.toHaveProperty('monitoring');
  });

  it('fails a refused share as a policy violation while keeping integrity proven', async () => {
    const result = await verifyProof(refused, {
      mode: 'fast',
      requireScreenShare: true,
      requireScreenshots: true,
      monitoringScreenshots: stripped,
    });

    expect(result.valid).toBe(false);
    expect(result.integrityValid).toBe(true);
    expect(result.assurance.integrity).not.toBe('failed');
    expect(result.policy.violations.map((v) => v.code)).toEqual(['screenshots-not-recorded', 'screen-share-opted-out']);
    expect(result.errorMessage).toBe(result.policy.violations[0]?.message);
  });

  it('fails stripped screenshots with the missing count and attaches the monitoring summary', async () => {
    const result = await verifyProof(monitored, {
      mode: 'fast',
      requireScreenshots: true,
      monitoringScreenshots: stripped,
    });

    expect(result.valid).toBe(false);
    expect(result.policy.violations).toEqual([
      expect.objectContaining({ code: 'screenshots-missing', missingImages: 1, manifestPresent: false }),
    ]);
    expect(result.monitoring?.screenshots).toMatchObject({ chainRecorded: 1, missingFromManifest: 1 });
  });

  it('accepts a proof whose recorded screenshot is present and whose share was recorded', async () => {
    const result = await verifyProof(monitored, {
      mode: 'fast',
      requireScreenshots: true,
      requireScreenShare: true,
      monitoringScreenshots: complete,
    });

    expect(result.valid).toBe(true);
    expect(result.policy.violations).toEqual([]);
    expect(result.policy.monitoringApplied).toEqual({ requireScreenshots: true, requireScreenShare: true });
  });

  it('treats a proof JSON alone (no screenshots given) as not inspectable', async () => {
    const result = await verifyProof(monitored, { mode: 'fast', requireScreenshots: true });

    expect(result.policy.violations.map((v) => v.code)).toEqual(['screenshots-not-inspectable']);
  });

  it('does not summarize or evaluate monitoring for a proof whose chain was tampered', async () => {
    const tampered = structuredClone(monitored) as ProofFile;
    const events = tampered.proof.events as Array<{ data: unknown }>;
    events[events.length - 1]!.data = 'z';

    const result = await verifyProof(tampered, {
      mode: 'fast',
      requireScreenshots: true,
      requireScreenShare: true,
      monitoringScreenshots: stripped,
    });

    expect(result.valid).toBe(false);
    expect(result.policy.evaluated).toBe(false);
    expect(result.policy.violations).toEqual([]);
    expect(result).not.toHaveProperty('monitoring');
  });
});
