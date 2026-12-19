/**
 * staging の鍵で署名された proof の CLI の結論と表示 (#321)。
 *
 * registry には production と staging の鍵が並ぶ。verify-cli は既定で production (と手元の development) の
 * 鍵だけを時刻証拠に数え、staging の Worker が発行した token / 署名した cp は `--allow-staging-keys` を
 * 付けたときだけ数える。数えないときも proof は改ざんではないので合否 (exit code) と整合性は落とさず、
 * `Root anchor:` / `Anchoring:` 行に staging の鍵であることを出す。
 *
 * 本物の staging の秘密鍵は持てないので、テスト鍵を staging として registry に注入して `verifyProof` を呼ぶ。
 * PoSW の再計算はスタブ Worker では回せないので `fast` で検証する。
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ProofFile } from '@typedcode/shared';
import { formatResult } from '../output.js';
import { verifyProof } from '../verify.js';
import { buildProof, createTestKey, lineStartingWith, plain, type TestKey } from './helpers/environmentProof.js';
import { runSourceCli } from './helpers/runCli.js';

let productionKey: TestKey;
let stagingKey: TestKey;
let stagingProof: ProofFile;

beforeAll(async () => {
  productionKey = await createTestKey('production');
  stagingKey = await createTestKey('staging');
  stagingProof = await buildProof(stagingKey);
});

/** 本番の registry と同じく production と staging の鍵が並ぶ */
const verifyStaging = (options: { allowStagingKeys?: boolean } = {}) =>
  verifyProof(stagingProof, {
    mode: 'fast',
    signedCheckpointKeyRegistry: [productionKey.registryEntry, stagingKey.registryEntry],
    ...options,
  });

describe('verify-cli: a proof signed by a staging key without --allow-staging-keys (#321)', () => {
  it('does not derive the timeline as anchored', async () => {
    const result = await verifyStaging();

    expect(result.assurance.temporal).toBe('unanchored');
  });

  it('keeps the proof valid and its integrity intact', async () => {
    const result = await verifyStaging();

    expect(result.valid).toBe(true);
    expect(result.assurance.integrity).toBe('partial');
  });

  it('prints the root anchor as unanchored because the token is signed by a staging key', async () => {
    const rootLine = lineStartingWith(plain(formatResult(await verifyStaging())), 'Root anchor: ');

    expect(rootLine).toMatch(/^Root anchor: unanchored \(session start token is signed by a staging key /);
    expect(rootLine).toContain(stagingKey.keyId);
    expect(rootLine).toContain('--allow-staging-keys');
    expect(rootLine).not.toContain('--allow-beta-keys');
  });

  it('prints the anchoring as unavailable because the checkpoints are signed by a staging key', async () => {
    const anchoringLine = lineStartingWith(plain(formatResult(await verifyStaging())), 'Anchoring:   ');

    expect(anchoringLine).toMatch(/^Anchoring: {3}unavailable \(signed checkpoints are signed by a staging key /);
    expect(anchoringLine).toContain(stagingKey.keyId);
  });
});

describe('verify-cli: the same proof with --allow-staging-keys (#321)', () => {
  it('derives the timeline as anchored', async () => {
    const result = await verifyStaging({ allowStagingKeys: true });

    expect(result.assurance.temporal).toBe('anchored');
  });

  it('derives the same integrity as without the flag', async () => {
    const withFlag = await verifyStaging({ allowStagingKeys: true });
    const withoutFlag = await verifyStaging();

    expect(withFlag.assurance.integrity).toBe(withoutFlag.assurance.integrity);
  });

  it('prints the root anchor and the anchoring as verified', async () => {
    const text = plain(formatResult(await verifyStaging({ allowStagingKeys: true })));

    expect(lineStartingWith(text, 'Root anchor: ')).toMatch(/^Root anchor: VERIFIED/);
    expect(lineStartingWith(text, 'Anchoring:   ')).toMatch(/^Anchoring: {3}VERIFIED/);
  });
});

describe('verify-cli: --allow-staging-keys as a process (#321)', () => {
  it('accepts the flag instead of failing it as an unknown option', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tc-verify-cli-staging-'));
    const path = join(dir, 'staging_proof.json');
    // 既定の registry はテスト鍵を知らない。ここではフラグが usage error にならないことだけを見る
    writeFileSync(path, JSON.stringify(stagingProof), 'utf-8');

    const res = runSourceCli(['--mode', 'fast', '--allow-staging-keys', path]);

    expect(plain(res.stderr)).not.toMatch(/unknown/i);
    expect(plain(res.stdout)).toContain('=== TypedCode Proof Verification ===');
  });
});
