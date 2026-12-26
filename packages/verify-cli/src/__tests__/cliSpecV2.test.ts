/**
 * typing-proof@2 を実プロセスの CLI で検証したときの exit code・`--result-json`・表示 (#1141)。
 *
 * 凍結 proof のうち鍵を要らない casual を使う (session の鍵は registry に無く、実プロセスには鍵を注入する口が無い。
 * その鍵の無い証明が落ちることも、ここで見る)。
 * 鍵を注入した検証と問題パッケージの束縛は、Web との一致と一緒に verify の `specWebCliParity.test.ts` が見る。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { frozenPath, loadFrozen } from './helpers/frozenV2.js';
import { buildPostHocV2Fixture } from './helpers/postHocV2.js';
import { runSourceCli } from './helpers/runCli.js';

const CASUAL_V2 = frozenPath('casual.proof.json');

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'tc-verify-cli-spec-v2-'));
}

/** 凍結した exam-package@2 の値を差し替えたファイル */
function examPackageV2File(overrides: Record<string, unknown> = {}): string {
  const path = join(tempDir(), 'exam.tcexam');
  const file = {
    ...loadFrozen<Record<string, unknown>>('exam.package.json'),
    ...overrides,
  };
  writeFileSync(path, JSON.stringify(file), 'utf-8');
  return path;
}

describe('typing-proof@2 through the real CLI', () => {
  it.each(['full', 'fast'])('passes the frozen casual proof in %s mode without mentioning PoSW', (mode) => {
    const out = join(tempDir(), 'result.json');
    const { exitCode, stdout } = runSourceCli([CASUAL_V2, '--mode', mode, '--result-json', out]);

    expect(exitCode).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf-8'))).toEqual([
      expect.objectContaining({
        valid: true,
        failedCheck: null,
        spec: 'typing-proof@2',
        languageHistory: [{ sequence: 2, language: 'python' }],
      }),
    ]);
    expect(stdout).toContain('Spec:            typing-proof@2');
    expect(stdout).not.toContain('PoSW');
  });

  it('exits non-zero when only the declared language is rewritten', () => {
    const proof = loadFrozen<Record<string, unknown>>('casual.proof.json');
    proof.language = 'javascript';
    const dir = tempDir();
    const path = join(dir, 'tampered_proof.json');
    writeFileSync(path, JSON.stringify(proof), 'utf-8');
    const out = join(dir, 'result.json');

    const { exitCode } = runSourceCli([path, '--mode', 'fast', '--result-json', out]);

    expect(exitCode).toBe(1);
    expect(JSON.parse(readFileSync(out, 'utf-8'))).toEqual([
      expect.objectContaining({ valid: false, failedCheck: 'metadata', spec: 'typing-proof@2' }),
    ]);
  });

  it('exits non-zero for a proof signed by keys the real registry does not contain (no way to inject a key)', async () => {
    const dir = tempDir();
    const path = join(dir, 'signed_proof.json');
    writeFileSync(path, JSON.stringify((await buildPostHocV2Fixture()).whileRecording), 'utf-8');
    const out = join(dir, 'result.json');
    const { exitCode } = runSourceCli([path, '--mode', 'fast', '--result-json', out]);

    expect(exitCode).toBe(1);
    expect(JSON.parse(readFileSync(out, 'utf-8'))).toEqual([
      expect.objectContaining({ valid: false, failedCheck: 'rootAnchor' }),
    ]);
  });

  it('reads an exam-package@2 file, so only the missing exam block of the proof is reported', () => {
    const { exitCode, stdout } = runSourceCli([CASUAL_V2, '--exam-package', examPackageV2File()]);

    expect(exitCode).toBe(1);
    expect(stdout).toContain('--exam-package was provided but this proof has no exam block');
  });

  it('names exam-package@2 when the file it read as @2 is malformed', () => {
    const { exitCode, stderr } = runSourceCli([CASUAL_V2, '--exam-package', examPackageV2File({ unexpected: true })]);

    expect(exitCode).toBe(1);
    expect(stderr).toContain('Invalid exam package (exam-package@2)');
  });
});
