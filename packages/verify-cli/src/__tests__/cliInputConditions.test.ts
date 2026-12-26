/**
 * 入力条件の要件 `--require-input-conditions` (#1324 / ADR-1017) を実プロセスの終了コードと出力で固定する。
 *
 * 実プロセスには鍵を注入する口が無いので、問題パッケージの要らない proof だけで見る。照合した結果は verify の
 * `inputConditionsParity.test.ts` (同一プロセス) と e2e の `exam-input-conditions-check.spec.ts` が見る。
 */

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { frozenPath } from './helpers/frozenV2.js';
import { fixture, runSourceCli } from './helpers/runCli.js';

/** 鍵を信頼させなくても通る proof。legacy は verify-cli の fixture、ほかは shared の凍結 proof */
const PROOFS = {
  'typing-proof@2': frozenPath('casual.proof.json'),
  legacy: fixture('proofs', 'valid.json'),
};

function run(args: string[]) {
  const out = join(mkdtempSync(join(tmpdir(), 'tc-verify-cli-input-')), 'result.json');
  const { exitCode, stdout } = runSourceCli([...args, '--mode', 'fast', '--result-json', out]);
  return { exitCode, stdout, entry: JSON.parse(readFileSync(out, 'utf-8'))[0] as Record<string, unknown> };
}

describe('without --require-input-conditions', () => {
  it.each(Object.entries(PROOFS))(
    'keeps exit 0 and prints nothing about input conditions for a %s proof',
    (_spec, path) => {
      const { exitCode, stdout, entry } = run([path]);

      expect(exitCode).toBe(0);
      expect(stdout).not.toMatch(/input conditions/i);
      expect(entry).not.toHaveProperty('inputConditions');
    }
  );
});

describe('with --require-input-conditions', () => {
  it.each([
    ['typing-proof@2', 'input-package-not-provided'],
    ['legacy', 'input-unsupported-spec'],
  ] as const)('rejects a valid %s proof it cannot compare, as a policy violation with %s', (spec, code) => {
    const { exitCode, stdout, entry } = run([PROOFS[spec], '--require-input-conditions']);

    expect(exitCode).toBe(1);
    expect(entry).toMatchObject({
      valid: false,
      integrityValid: true,
      failedCheck: 'policy',
      policyViolations: [code],
      inputConditions: { status: 'not-applicable', code },
    });
    expect(stdout).toContain('Applied:     --require-input-conditions');
    expect(stdout).toContain(`FAIL ${code}:`);
    expect(stdout).toContain(`Not compared (${code}):`);
  });
});
