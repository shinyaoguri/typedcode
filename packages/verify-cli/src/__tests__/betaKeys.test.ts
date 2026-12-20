/**
 * beta 環境の鍵で署名された proof の CLI の結論と表示 (#845)。staging の鍵 (`stagingKeys.test.ts`) と同じ扱いで、
 * 数えるのは `--allow-beta-keys` を付けたときだけ。staging と beta のフラグは互いに影響しない。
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

let registry: TestKey[];
let stagingKey: TestKey;
let betaKey: TestKey;
let stagingProof: ProofFile;
let betaProof: ProofFile;

beforeAll(async () => {
  stagingKey = await createTestKey('staging');
  betaKey = await createTestKey('beta');
  registry = [await createTestKey('production'), stagingKey, betaKey];
  stagingProof = await buildProof(stagingKey);
  betaProof = await buildProof(betaKey);
});

/** registry と同じく production・staging・beta の鍵が並ぶ */
const verify = (proof: ProofFile, options: { allowStagingKeys?: boolean; allowBetaKeys?: boolean } = {}) =>
  verifyProof(proof, {
    mode: 'fast',
    signedCheckpointKeyRegistry: registry.map((key) => key.registryEntry),
    ...options,
  });

describe('verify-cli: a proof signed by a beta key without --allow-beta-keys (#845)', () => {
  it('stays valid with its integrity intact but leaves the timeline unanchored', async () => {
    const result = await verify(betaProof);

    expect({
      valid: result.valid,
      integrity: result.assurance.integrity,
      temporal: result.assurance.temporal,
    }).toEqual({ valid: true, integrity: 'partial', temporal: 'unanchored' });
  });

  it('names the beta key and --allow-beta-keys, not the staging flag, on the root anchor line', async () => {
    const rootLine = lineStartingWith(plain(formatResult(await verify(betaProof))), 'Root anchor: ');

    expect(rootLine).toBe(
      `Root anchor: unanchored (session start token is signed by a beta key (${betaKey.keyId}) — not counted as a time anchor; pass --allow-beta-keys to count beta keys)`
    );
  });

  it('names the beta key and --allow-beta-keys, not the staging flag, on the anchoring line', async () => {
    const anchoringLine = lineStartingWith(plain(formatResult(await verify(betaProof))), 'Anchoring:   ');

    expect(anchoringLine).toBe(
      `Anchoring:   unavailable (signed checkpoints are signed by a beta key (${betaKey.keyId}) — not counted as time anchors; pass --allow-beta-keys to count beta keys)`
    );
  });

  it('names both flags when the checkpoints are signed by staging and beta keys', async () => {
    const result = await verify(betaProof);
    const signedCheckpoints = {
      ...result.signedCheckpoints!,
      untrustedKeys: [
        { keyId: stagingKey.keyId, environment: 'staging' as const },
        { keyId: betaKey.keyId, environment: 'beta' as const },
      ],
    };

    const text = plain(formatResult({ ...result, signedCheckpoints }));

    expect(lineStartingWith(text, 'Anchoring:   ')).toContain(
      'pass --allow-staging-keys to count staging keys; pass --allow-beta-keys to count beta keys)'
    );
  });
});

describe('verify-cli: the staging and beta flags are independent (#845)', () => {
  it('anchors a beta proof with --allow-beta-keys', async () => {
    const result = await verify(betaProof, { allowBetaKeys: true });

    expect(result.assurance.temporal).toBe('anchored');
  });

  it('does not anchor a beta proof with --allow-staging-keys', async () => {
    const result = await verify(betaProof, { allowStagingKeys: true });

    expect(result.assurance.temporal).toBe('unanchored');
  });

  it('does not anchor a staging proof with --allow-beta-keys', async () => {
    const result = await verify(stagingProof, { allowBetaKeys: true });

    expect(result.assurance.temporal).toBe('unanchored');
  });
});

describe('verify-cli: --allow-beta-keys as a process (#845)', () => {
  it('accepts the flag instead of failing it as an unknown option', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'tc-verify-cli-beta-')), 'beta_proof.json');
    // 既定の registry はテスト鍵を知らない。ここではフラグが usage error にならないことだけを見る
    writeFileSync(path, JSON.stringify(betaProof), 'utf-8');

    const res = runSourceCli(['--mode', 'fast', '--allow-beta-keys', path]);

    expect(plain(res.stderr)).not.toMatch(/unknown/i);
    expect(plain(res.stdout)).toContain('=== TypedCode Proof Verification ===');
  });
});
