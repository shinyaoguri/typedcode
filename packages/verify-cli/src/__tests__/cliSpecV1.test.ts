/**
 * typing-proof@1 を実プロセスの CLI で検証したときの exit code・`--result-json`・表示 (#933 / #916 D1)。
 *
 * 凍結 proof のうち鍵を要らないもの (casual。署名 cp も token も無い) だけが、registry の鍵のまま実プロセスで通る。
 * session / exam の proof はテスト鍵を信頼しないと通らず、**実プロセスには鍵を注入する口が無い**ので、
 * 本物の registry では失敗する (それ自体がこのテストの検査項目)。鍵を注入した束縛・署名 cp の検証は `specV1.test.ts`。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { frozenPath, loadFrozen } from './helpers/frozenV1.js';
import { runSourceCli } from './helpers/runCli.js';

interface Entry {
  filename: string;
  valid: boolean;
  failedCheck: string | null;
  errorMessage: string | null;
  spec?: string | null;
  languageHistory?: Array<{ sequence: number; language: string }> | null;
}

const CASUAL = frozenPath('casual.proof.json');

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'tc-verify-cli-spec-v1-'));
}

function writeJson(dir: string, name: string, value: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(value), 'utf-8');
  return path;
}

function run(args: string[]): { exitCode: number | null; stdout: string; stderr: string; entries: Entry[] } {
  const out = join(tempDir(), 'result.json');
  const res = runSourceCli([...args, '--result-json', out]);
  let entries: Entry[] = [];
  try {
    entries = JSON.parse(readFileSync(out, 'utf-8')) as Entry[];
  } catch {
    // 検証に入る前に落ちた (引数・パッケージの不正) ときは書かれない
  }
  return { ...res, entries };
}

describe('typing-proof@1 through the real CLI', () => {
  it.each(['full', 'fast'])(
    'passes the frozen casual proof in %s mode and reports the spec and language history',
    (mode) => {
      const { exitCode, stdout, entries } = run([CASUAL, '--mode', mode]);

      expect(exitCode).toBe(0);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        valid: true,
        failedCheck: null,
        spec: 'typing-proof@1',
        languageHistory: [{ sequence: 1, language: 'python' }],
      });
      expect(stdout).toContain('Spec:            typing-proof@1');
      expect(stdout).toContain('event #1: python');
      expect(stdout.includes('PoSW:        1,000 iterations/event')).toBe(true);
    }
  );

  it('exits non-zero when only the declared language is rewritten', () => {
    const proof = loadFrozen<Record<string, unknown>>('casual.proof.json');
    proof.language = 'javascript';

    const { exitCode, entries } = run([writeJson(tempDir(), 'tampered_proof.json', proof), '--mode', 'fast']);

    expect(exitCode).toBe(1);
    expect(entries[0]).toMatchObject({ valid: false, failedCheck: 'metadata', spec: 'typing-proof@1' });
  });

  it.each(['fast', 'full'])('exits non-zero in %s mode when posw.iterations is rewritten to 10000', (mode) => {
    const proof = loadFrozen<{ proof: { events: Array<{ posw: { iterations: number } }> } }>('casual.proof.json');
    proof.proof.events[2]!.posw.iterations = 10000;

    const { exitCode, entries } = run([writeJson(tempDir(), 'tampered_proof.json', proof), '--mode', mode]);

    expect(exitCode).toBe(1);
    expect(entries[0]).toMatchObject({ valid: false, failedCheck: 'chain' });
  });

  describe('the PoSW line (#1185)', () => {
    type Posw = { iterations: number; intermediateHash: string };
    const poswLine = (stdout: string): string => stdout.split('\n').find((line) => line.startsWith('PoSW:')) ?? '';

    /** 最初のイベントの PoSW だけを書き換えた casual のコピー */
    function withFirstPosw(overrides: Partial<Posw>): string {
      const proof = loadFrozen<{ proof: { events: Array<{ posw: Posw }> } }>('casual.proof.json');
      Object.assign(proof.proof.events[0]!.posw, overrides);
      return writeJson(tempDir(), 'tampered_proof.json', proof);
    }

    it('says VERIFIED only after every PoSW was recomputed and matched', () => {
      const { exitCode, stdout } = run([CASUAL, '--mode', 'full']);

      expect(exitCode).toBe(0);
      expect(poswLine(stdout)).toBe('PoSW:        1,000 iterations/event — VERIFIED');
    });

    it('says NOT CHECKED with the spec iteration count when verification stopped before the recomputation', () => {
      const { exitCode, stdout } = run([withFirstPosw({ iterations: 999 }), '--mode', 'full']);

      expect(exitCode).toBe(1);
      expect(poswLine(stdout)).toBe('PoSW:        1,000 iterations/event — NOT CHECKED (an earlier check failed)');
    });

    it('says FAILED when a recomputed PoSW does not match', () => {
      const { exitCode, stdout } = run([withFirstPosw({ intermediateHash: '0'.repeat(64) }), '--mode', 'full']);

      expect(exitCode).toBe(1);
      expect(poswLine(stdout)).toBe('PoSW:        1,000 iterations/event — FAILED');
    });

    it('says SKIPPED in fast mode even when the chain is rejected', () => {
      const { exitCode, stdout } = run([withFirstPosw({ iterations: 999 }), '--mode', 'fast']);

      expect(exitCode).toBe(1);
      expect(poswLine(stdout)).toBe('PoSW:        1,000 iterations/event — SKIPPED (fast mode)');
    });
  });

  it('exits non-zero for a proof signed by keys the real registry does not contain (no way to inject a key)', () => {
    const { exitCode, entries } = run([frozenPath('session.proof.json'), '--mode', 'fast']);

    expect(exitCode).toBe(1);
    expect(entries[0]).toMatchObject({ valid: false, failedCheck: 'rootAnchor' });
  });

  it('exits non-zero when --exam-package is given for a proof that has no exam block', () => {
    const { exitCode, stdout } = run([CASUAL, '--mode', 'fast', '--exam-package', frozenPath('exam.package.json')]);

    expect(exitCode).toBe(1);
    expect(stdout).toContain('--exam-package was provided but this proof has no exam block');
  });

  it('exits non-zero before verifying anything when the exam-package@1 file is malformed', () => {
    const dir = tempDir();
    const broken = loadFrozen<Record<string, unknown>>('exam.package.json');
    broken.unexpected = true;

    const { exitCode, stderr, entries } = run([CASUAL, '--exam-package', writeJson(dir, 'broken.tcexam', broken)]);

    expect(exitCode).toBe(1);
    expect(stderr).toContain('Invalid exam package (exam-package@1)');
    expect(entries).toHaveLength(0);
  });
});
