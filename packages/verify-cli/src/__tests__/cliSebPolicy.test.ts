/**
 * SEB の要件 `--require-seb` (#1053 / ADR-0064) を実プロセスの終了コードと出力で固定する。
 *
 * 実プロセスには鍵を注入する口が無いので、鍵の要らない proof だけで見る。鍵が要る結果 (一致・Config Key が合わない・
 * 束縛を確かめた問題パッケージ) は verify の `cliSebRequirement.test.ts` (同一プロセス) と e2e の `seb-evidence.spec.ts` (tsx で鍵を差し替える) が見る。
 */

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { frozenPath } from './helpers/frozenV1.js';
import { fixture, runSourceCli } from './helpers/runCli.js';

/** 鍵を信頼させなくても通る proof。legacy は verify-cli の fixture、ほかは shared の凍結 proof */
const PROOFS = {
  'typing-proof@2': frozenPath('../typing-proof-2/casual.proof.json'),
  'typing-proof@1': frozenPath('casual.proof.json'),
  legacy: fixture('proofs', 'valid.json'),
};

function run(args: string[]) {
  const out = join(mkdtempSync(join(tmpdir(), 'tc-verify-cli-seb-')), 'result.json');
  const { exitCode, stdout } = runSourceCli([...args, '--mode', 'fast', '--result-json', out]);
  return { exitCode, stdout, entry: JSON.parse(readFileSync(out, 'utf-8'))[0] as Record<string, unknown> };
}

describe('without --require-seb', () => {
  it.each(Object.entries(PROOFS))('keeps exit 0 and prints nothing about SEB for a %s proof', (_spec, path) => {
    const { exitCode, stdout, entry } = run([path]);

    expect(exitCode).toBe(0);
    expect(stdout).not.toContain('SEB');
    expect(entry).not.toHaveProperty('seb');
  });
});

describe('with --require-seb', () => {
  it.each([
    ['typing-proof@2', 'seb-package-not-provided'],
    ['typing-proof@1', 'seb-unsupported-spec'],
    ['legacy', 'seb-unsupported-spec'],
  ] as const)('rejects a valid %s proof it cannot compare, as a policy violation with %s', (spec, code) => {
    const { exitCode, stdout, entry } = run([PROOFS[spec], '--require-seb']);

    expect(exitCode).toBe(1);
    expect(entry).toMatchObject({
      valid: false,
      integrityValid: true,
      failedCheck: 'policy',
      policyViolations: [code],
      seb: { status: 'not-applicable', code },
    });
    expect(stdout).toContain('Applied:     --require-seb');
    expect(stdout).toContain(`FAIL ${code}:`);
  });
});
