/**
 * バージョンゲート (#223) の表示と exit code。
 *
 * 判定そのもの (`identifyProofSpec` の `support` / `parseExamPackageManifestResult`) は
 * shared のテストの担当。ここは CLI が**その結論をどう出すか**を固定する:
 * - 検証規則を持つ版 (1.2.0) 以外は、新しい版も古い版も exit 1。改ざんではなく「対応していない版」と出す (#995)
 * - 不正形式も exit 1 で、失敗理由に version が出る。自己申告の生値は stdout にも `--result-json` にも補間しない
 * - 試験パッケージは「壊れている」と「この CLI より新しい形式」を出し分けて exit 1
 *
 * 子プロセスで起動する (終了コードは実プロセスの終わり方で決まる, #283)。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { retiredPath } from './helpers/frozenV2.js';
import { fixture, runSourceCli } from './helpers/runCli.js';

const VALID = fixture('proofs', 'valid.json');

/** valid.json の `version` だけを書き換えた proof を一時ファイルに書く (version は typingProofHash の入力ではない)。 */
function proofWithVersion(version: unknown): string {
  const proof = JSON.parse(readFileSync(VALID, 'utf-8')) as Record<string, unknown>;
  if (version === undefined) delete proof.version;
  else proof.version = version;
  const path = join(mkdtempSync(join(tmpdir(), 'tc-verify-cli-version-')), 'versioned_proof.json');
  writeFileSync(path, JSON.stringify(proof), 'utf-8');
  return path;
}

function writeJson(name: string, value: unknown): string {
  const path = join(mkdtempSync(join(tmpdir(), 'tc-verify-cli-tcexam-')), name);
  writeFileSync(path, JSON.stringify(value), 'utf-8');
  return path;
}

interface ResultEntry {
  valid: boolean;
  integrityValid: boolean;
  failedCheck: string | null;
  errorMessage: string | null;
  spec: string | null;
  support?: { status: string; code?: string; declared?: Record<string, unknown> };
}

/** CLI を 1 つの proof で走らせ、stdout・終了コード・`--result-json` の 1 件・三層保証を返す */
function runWithResult(
  proofPath: string,
  extra: string[] = []
): { exitCode: number | null; stdout: string; entry: ResultEntry; integrity: string } {
  const dir = mkdtempSync(join(tmpdir(), 'tc-verify-cli-version-out-'));
  const resultPath = join(dir, 'result.json');
  const bundlePath = join(dir, 'bundle.json');
  const res = runSourceCli([
    '--mode',
    'fast',
    ...extra,
    '--result-json',
    resultPath,
    '--analysis-bundle',
    bundlePath,
    proofPath,
  ]);
  const [entry] = JSON.parse(readFileSync(resultPath, 'utf-8')) as ResultEntry[];
  const [bundle] = JSON.parse(readFileSync(bundlePath, 'utf-8')) as Array<{ assurance: { integrity: string } }>;
  return { exitCode: res.exitCode, stdout: res.stdout, entry: entry!, integrity: bundle!.assurance.integrity };
}

describe('proof version gate (#223 / #995)', () => {
  it('passes a proof at the supported version, without a support field in --result-json', () => {
    const { exitCode, entry } = runWithResult(VALID);
    expect(exitCode).toBe(0);
    expect(entry.spec).toBe('legacy-typing-proof@1.2.0');
    expect(entry).not.toHaveProperty('support');
  });

  it.each(['1.0.0', '1.1.0', '1.3.0', '2.0.0', '0.1.0'])(
    'rejects version %s as unsupported (exit 1), and says so in --result-json',
    (version) => {
      const { exitCode, entry } = runWithResult(proofWithVersion(version));
      expect(exitCode).toBe(1);
      expect(entry).toMatchObject({
        valid: false,
        integrityValid: false,
        failedCheck: 'version',
        spec: null,
        support: { status: 'unsupported', code: 'version-not-registered', declared: { version } },
      });
      expect(entry.errorMessage).toContain(`Unsupported proof version ${version}`);
    }
  );

  it('reports the integrity of an unsupported version as not-evaluated, without calling it tampering', () => {
    const { stdout, integrity } = runWithResult(proofWithVersion('2.0.0'));
    expect(integrity).toBe('not-evaluated');
    expect(stdout).toMatch(/^Integrity:\s+NOT EVALUATED/m);
    expect(stdout).not.toMatch(/tamper/i);
  });

  it('keeps a tampered proof of the supported version as failed, not as not-evaluated', () => {
    const proof = JSON.parse(readFileSync(VALID, 'utf-8')) as { content: string };
    proof.content += 'x';
    const { exitCode, entry, integrity } = runWithResult(writeJson('tampered_proof.json', proof));
    expect({ exitCode, failedCheck: entry.failedCheck, integrity }).toEqual({
      exitCode: 1,
      failedCheck: 'metadata',
      integrity: 'failed',
    });
    expect(entry).not.toHaveProperty('support');
  });

  it.each([
    ['--require-root-anchor'],
    ['--require-signed-checkpoints'],
    ['--require-final-anchor'],
    ['--require-anchor-density'],
  ])('keeps blaming the version when %s is also set, because the policy was never evaluated', (flag) => {
    const { exitCode, entry } = runWithResult(proofWithVersion('1.1.0'), [flag]);
    expect({ exitCode, failedCheck: entry.failedCheck }).toEqual({ exitCode: 1, failedCheck: 'version' });
  });

  it('rejects a proof with no version (exit 1) as malformed', () => {
    const { exitCode, stdout, entry } = runWithResult(proofWithVersion(undefined));
    expect(exitCode).toBe(1);
    expect(stdout).toContain('Proof version is missing or not in MAJOR.MINOR.PATCH form');
    expect(entry).toMatchObject({ failedCheck: 'version', support: { status: 'malformed', code: 'version-missing' } });
  });

  it('never prints a malformed self-declared version (no line forging through proof.version)', () => {
    const hostile = 'HOSTILE-MARKER\n  ✓ Verification PASSED\u001b[32m';
    const { exitCode, stdout, entry } = runWithResult(proofWithVersion(hostile));
    expect(exitCode).toBe(1);
    expect(stdout).not.toContain('HOSTILE-MARKER');
    expect(JSON.stringify(entry)).not.toContain('HOSTILE-MARKER');
    // 偽造された合格行が行頭に現れていない (本物の結論は FAILED)
    expect(stdout).not.toMatch(/^\s*✓ Verification PASSED/m);
  });

  it('does not crash on an unsupported proof whose events are unreadable', () => {
    const proof = JSON.parse(readFileSync(VALID, 'utf-8')) as { version: string; proof: { events: unknown[] } };
    proof.version = '2.0.0';
    proof.proof.events = [null, { type: 'contentChange' }];
    const { exitCode, entry } = runWithResult(writeJson('unreadable-events_proof.json', proof));
    expect({ exitCode, failedCheck: entry.failedCheck }).toEqual({ exitCode: 1, failedCheck: 'version' });
  });

  it('blames a broken structure of the supported version on metadata, not on the version', () => {
    const proof = JSON.parse(readFileSync(VALID, 'utf-8')) as { typingProofData: { metadata?: unknown } };
    delete proof.typingProofData.metadata;
    const { exitCode, entry, integrity } = runWithResult(writeJson('no-metadata_proof.json', proof));
    expect({ exitCode, failedCheck: entry.failedCheck, support: entry.support, integrity }).toEqual({
      exitCode: 1,
      failedCheck: 'metadata',
      support: { status: 'malformed', declared: { version: '1.2.0' }, code: 'structure-invalid' },
      integrity: 'not-evaluated',
    });
  });
});

describe('the retired typing-proof@1 and exam-package@1 (#1403)', () => {
  it.each(['casual', 'session', 'exam'])(
    'reports the frozen %s proof as an unsupported version, never as broken or tampered',
    (name) => {
      const { exitCode, stdout, entry, integrity } = runWithResult(retiredPath(`${name}.proof.json`));

      expect({ exitCode, integrity }).toEqual({ exitCode: 1, integrity: 'not-evaluated' });
      expect(entry).toMatchObject({
        valid: false,
        failedCheck: 'version',
        spec: null,
        support: {
          status: 'unsupported',
          code: 'kind-not-registered',
          declared: { kind: 'typing-proof', specVersion: 1 },
        },
      });
      expect(stdout).not.toMatch(/tamper/i);
    }
  );

  it('refuses an exam-package@1 file as a format it no longer reads, not as a malformed file', () => {
    const res = runSourceCli(['--mode', 'fast', '--exam-package', retiredPath('exam.package.json'), VALID]);

    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('Unsupported exam package (exam-package@1)');
    expect(res.stderr).toContain('ask the exam administrator for a new one');
    expect(res.stderr).not.toContain('Invalid exam package');
  });

  it('refuses an exam package newer than this verifier with the "up-to-date" guidance', () => {
    const newer = { ...JSON.parse(readFileSync(retiredPath('exam.package.json'), 'utf-8')), specVersion: 3 };
    const res = runSourceCli(['--mode', 'fast', '--exam-package', writeJson('newer.tcexam', newer), VALID]);

    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('Unsupported exam package (exam-package@3)');
    expect(res.stderr).toContain('Use an up-to-date verify-cli');
  });
});

describe('exam package format version (#223)', () => {
  const MANIFEST_STUB = { examId: 'e', problemId: 'p', variant: null };

  it('tells a newer package format apart from a broken one: exit 1 with "up-to-date" guidance', () => {
    const pkg = writeJson('newer.tcexam', { ...MANIFEST_STUB, formatVersion: 2 });
    const res = runSourceCli(['--mode', 'fast', '--exam-package', pkg, VALID]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('format version is not supported');
    expect(res.stderr).toContain('Use an up-to-date verify-cli');
  });

  it('reports a malformed package as malformed, without the newer-format guidance', () => {
    const pkg = writeJson('broken.tcexam', { formatVersion: 1 });
    const res = runSourceCli(['--mode', 'fast', '--exam-package', pkg, VALID]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('malformed');
    expect(res.stderr).not.toContain('up-to-date');
  });
});
