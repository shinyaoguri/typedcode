/**
 * 監視証拠の要件 (#722 / ADR-0061) を実プロセスの終了コードと出力で固定する。
 *
 * - `--require-screenshots`: その proof のチェーンが記録した画像が ZIP にそろい、ハッシュが合うこと
 * - `--require-screen-share`: その proof のチェーンに画面共有の開始があること (空白は報告だけ)
 * - フラグ無しでは従来どおり warning だけで exit 0 (Issue の再現 A / B)
 * - 違反しても整合性 (`integrityValid` / Integrity) は落とさない。違反は受理ポリシーの違反として出す
 *
 * proof は `helpers/monitoringProof.ts` で実 PoSW つきで組む。画像はバイト列の SHA-256 をチェーンに焼く。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { beforeAll, describe, expect, it } from 'vitest';
import { sha256HexOfBytes } from '@typedcode/shared';
import { buildMonitoringProof as buildProof } from './helpers/monitoringProof.js';
import { runSourceCli } from './helpers/runCli.js';

const enc = new TextEncoder();
const IMAGE_1 = enc.encode('screenshot-1');
const IMAGE_2 = enc.encode('screenshot-2');
const IMAGE_3 = enc.encode('screenshot-3');

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'tc-verify-cli-monitoring-'));
}

interface ZipSpec {
  proofs: Array<{ name: string; proof: Record<string, unknown> }>;
  /** undefined = screenshots/ を入れない (剥ぎ取り) */
  screenshots?: Array<{ filename: string; image: Uint8Array; bytes?: Uint8Array; omitFile?: boolean }>;
}

async function writeZip(spec: ZipSpec): Promise<string> {
  const zip = new JSZip();
  for (const { name, proof } of spec.proofs) {
    zip.file(`${name}_proof.json`, JSON.stringify(proof));
    zip.file(`${name}.js`, String(proof.content));
  }
  if (spec.screenshots) {
    const manifest = [];
    for (const shot of spec.screenshots) {
      manifest.push({ filename: shot.filename, imageHash: await sha256HexOfBytes(shot.image) });
      if (!shot.omitFile) zip.file(`screenshots/${shot.filename}`, shot.bytes ?? shot.image);
    }
    zip.file('screenshots/manifest.json', JSON.stringify(manifest));
  }
  const path = join(tempDir(), 'submission.zip');
  writeFileSync(path, await zip.generateAsync({ type: 'uint8array' }));
  return path;
}

function writeJson(proof: Record<string, unknown>): string {
  const path = join(tempDir(), 'tab_proof.json');
  writeFileSync(path, JSON.stringify(proof), 'utf-8');
  return path;
}

const BOTH = ['--require-screenshots', '--require-screen-share'];

interface ResultEntry {
  filename: string;
  valid: boolean;
  integrityValid: boolean;
  failedCheck: string | null;
  policyViolations: string[];
  monitoring?: {
    screenshots: { chainRecorded: number; verified: number; missingFromManifest: number; missingImages: number };
    screenShare: { starts: number; gaps: Array<{ reason: string }> };
    observation: Record<string, number | null>;
  };
}

function runWithResultJson(args: string[]): { exitCode: number | null; stdout: string; entries: ResultEntry[] } {
  const out = join(tempDir(), 'result.json');
  const res = runSourceCli([...args, '--result-json', out]);
  return { exitCode: res.exitCode, stdout: res.stdout, entries: JSON.parse(readFileSync(out, 'utf-8')) };
}

let refusedZip: string; // 再現 A: 共有を拒否 (optOut)・画像 0 枚
let strippedZip: string; // 再現 B: 撮影イベントは残して screenshots/ を除去
let completeZip: string; // 共有あり・画像がそろう
let monitoredJson: string; // 共有あり・撮影ありの proof JSON 単体
let multiProofZip: string; // 2 つの proof。片方の画像だけ欠ける
let partialZip: string; // manifest はあるが画像ファイルが 1 つ欠ける
let tamperedZip: string; // 画像のバイト列を差し替え
let foreignZip: string; // 記録した画像はそろい、どの proof も記録していない画像が 1 枚混ざる (#1181)
let stoppedZip: string; // 途中で共有が止まり、再開しない
let noShareZip: string;
let roundTripZip: string; // 短い往復に離脱の直後・復帰時 (知らない契機) の撮影が付く (#724)
let emptyManifestZip: string; // manifest はあるが entry が 0 件 // 共有の記録が 1 件も無い (拒否も選択も記録されていない)

beforeAll(async () => {
  const refused = await buildProof('refused', [{ kind: 'optOut' }, { kind: 'type', ch: 'a' }]);
  refusedZip = await writeZip({ proofs: [{ name: 'refused', proof: refused }], screenshots: [] });

  const monitored = await buildProof('monitored', [
    { kind: 'start' },
    { kind: 'capture', image: IMAGE_1 },
    { kind: 'type', ch: 'a' },
    { kind: 'capture', image: IMAGE_2 },
  ]);
  strippedZip = await writeZip({ proofs: [{ name: 'monitored', proof: monitored }] });
  const bothImages = [
    { filename: 'one.jpg', image: IMAGE_1 },
    { filename: 'two.jpg', image: IMAGE_2 },
  ];
  completeZip = await writeZip({ proofs: [{ name: 'monitored', proof: monitored }], screenshots: bothImages });
  monitoredJson = writeJson(monitored);
  partialZip = await writeZip({
    proofs: [{ name: 'monitored', proof: monitored }],
    screenshots: [
      { filename: 'one.jpg', image: IMAGE_1 },
      { filename: 'two.jpg', image: IMAGE_2, omitFile: true },
    ],
  });
  tamperedZip = await writeZip({
    proofs: [{ name: 'monitored', proof: monitored }],
    screenshots: [
      { filename: 'one.jpg', image: IMAGE_1 },
      { filename: 'two.jpg', image: IMAGE_2, bytes: enc.encode('swapped') },
    ],
  });
  foreignZip = await writeZip({
    proofs: [{ name: 'monitored', proof: monitored }],
    screenshots: [...bothImages, { filename: 'three.jpg', image: IMAGE_3 }],
  });

  const other = await buildProof('other', [
    { kind: 'start' },
    { kind: 'capture', image: IMAGE_3 },
    { kind: 'type', ch: 'b' },
  ]);
  multiProofZip = await writeZip({
    proofs: [
      { name: 'monitored', proof: monitored },
      { name: 'other', proof: other },
    ],
    screenshots: bothImages,
  });

  const stopped = await buildProof('stopped', [
    { kind: 'start' },
    { kind: 'capture', image: IMAGE_1 },
    { kind: 'stop' },
    { kind: 'type', ch: 'c' },
  ]);
  stoppedZip = await writeZip({
    proofs: [{ name: 'stopped', proof: stopped }],
    screenshots: [{ filename: 'one.jpg', image: IMAGE_1 }],
  });

  emptyManifestZip = await writeZip({ proofs: [{ name: 'monitored', proof: monitored }], screenshots: [] });

  const roundTrip = await buildProof('roundtrip', [
    { kind: 'start' },
    { kind: 'focus', focused: false },
    { kind: 'capture', image: IMAGE_1, captureType: 'focusLost' },
    { kind: 'focus', focused: true },
    { kind: 'capture', image: IMAGE_2, captureType: 'someFutureTrigger' },
    { kind: 'type', ch: 'e' },
  ]);
  roundTripZip = await writeZip({ proofs: [{ name: 'roundtrip', proof: roundTrip }], screenshots: bothImages });

  const noShare = await buildProof('noshare', [{ kind: 'type', ch: 'd' }]);
  noShareZip = await writeZip({ proofs: [{ name: 'noshare', proof: noShare }] });
}, 120_000);

describe('without monitoring requirements (#722: the default stays a warning)', () => {
  it('keeps exit 0 for a refused share with no screenshots (reproduction A)', () => {
    const res = runSourceCli([refusedZip]);

    expect(res.exitCode).toBe(0);
    expect(res.stdout).not.toContain('--- Acceptance policy ---');
    expect(res.stdout).not.toContain('--- Monitoring ---');
  });

  it('keeps exit 0 with the chainOnly warning for stripped screenshots (reproduction B)', () => {
    const res = runSourceCli([strippedZip]);

    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('screenshots may have been stripped');
    expect(res.stdout).not.toContain('--- Monitoring ---');
  });

  it('leaves the --result-json element without a monitoring field', () => {
    const { entries } = runWithResultJson([strippedZip]);

    expect(entries[0]).not.toHaveProperty('monitoring');
    expect(entries[0]?.policyViolations).toEqual([]);
  });
});

describe('with monitoring requirements (#722)', () => {
  it('rejects a refused share with no screenshots as a policy violation, not as tampering (reproduction A)', () => {
    const { exitCode, stdout, entries } = runWithResultJson([refusedZip, ...BOTH]);

    expect(exitCode).toBe(1);
    expect(entries[0]).toMatchObject({
      valid: false,
      integrityValid: true,
      failedCheck: 'policy',
      policyViolations: ['screenshots-not-recorded', 'screen-share-opted-out'],
    });
    expect(stdout).toContain('Integrity:  PROVEN');
    expect(stdout).toContain('FAIL screen-share-opted-out:');
  });

  it('rejects stripped screenshots with the missing count (reproduction B)', () => {
    const { exitCode, stdout, entries } = runWithResultJson([strippedZip, '--require-screenshots']);

    expect(exitCode).toBe(1);
    expect(entries[0]).toMatchObject({ integrityValid: true, policyViolations: ['screenshots-missing'] });
    expect(entries[0]?.monitoring?.screenshots).toMatchObject({ chainRecorded: 2, missingFromManifest: 2 });
    expect(stdout).toContain('(2 image(s) missing; screenshots/manifest.json is missing or empty)');
  });

  it('reports a manifest without entries the same as a stripped manifest (same as the Web)', () => {
    const stripped = runWithResultJson([strippedZip, '--require-screenshots']);
    const empty = runWithResultJson([emptyManifestZip, '--require-screenshots']);

    expect(empty.entries[0]?.monitoring).toEqual(stripped.entries[0]?.monitoring);
    expect(empty.stdout).toContain('screenshots/manifest.json is missing or empty');
  });

  it('puts the absence and capture counts into --result-json without changing the verdict, even for an unknown trigger (#724)', () => {
    const { exitCode, stdout, entries } = runWithResultJson([roundTripZip, ...BOTH]);

    expect(exitCode).toBe(0);
    expect(entries[0]).toMatchObject({ valid: true, policyViolations: [] });
    expect(entries[0]?.monitoring?.observation).toEqual({
      absences: 1,
      shortAbsences: 1,
      shortAbsenceTotalMs: expect.any(Number),
      absencesWithoutCapture: 0,
      longestCaptureIntervalMs: expect.any(Number),
    });
    expect(stdout).toMatch(/^ {2}Absences: 1 \(1 returned within 5\.0s/m);
  });

  it('says that missing monitoring evidence is not a finding of misconduct', () => {
    const res = runSourceCli([refusedZip, ...BOTH]);

    expect(res.stdout).toContain('not by itself a finding of misconduct');
  });

  it('accepts a proof whose recorded screenshots are all present and whose share was recorded', () => {
    const { exitCode, entries } = runWithResultJson([completeZip, ...BOTH]);

    expect(exitCode).toBe(0);
    expect(entries[0]).toMatchObject({ valid: true, policyViolations: [] });
    expect(entries[0]?.monitoring?.screenshots).toMatchObject({ chainRecorded: 2, verified: 2 });
  });

  it('rejects a proof JSON alone as not inspectable for screenshots, while the share requirement is met', () => {
    const { exitCode, entries } = runWithResultJson([monitoredJson, ...BOTH]);

    expect(exitCode).toBe(1);
    expect(entries[0]?.policyViolations).toEqual(['screenshots-not-inspectable']);
  });

  it('names a manifest entry whose image file is missing (partial loss)', () => {
    const { exitCode, entries } = runWithResultJson([partialZip, '--require-screenshots']);

    expect(exitCode).toBe(1);
    expect(entries[0]?.policyViolations).toEqual(['screenshots-missing']);
    expect(entries[0]?.monitoring?.screenshots).toMatchObject({ verified: 1, missingImages: 1 });
  });

  it('names screenshots-tampered and keeps the existing screenshot failure', () => {
    const { exitCode, stdout, entries } = runWithResultJson([tamperedZip, '--require-screenshots']);

    expect(exitCode).toBe(1);
    expect(entries[0]?.policyViolations).toEqual(['screenshots-tampered']);
    expect(stdout).toContain('Screenshots: ');
    expect(stdout).toContain('FAILED');
  });

  it('rejects an image no proof recorded, without counting it as a mismatch or a loss of a recorded image (#1181)', () => {
    const { exitCode, entries } = runWithResultJson([foreignZip, '--require-screenshots']);

    expect(exitCode).toBe(1);
    expect(entries[0]).toMatchObject({ valid: false, failedCheck: 'other', policyViolations: [] });
    expect(entries[0]?.monitoring?.screenshots).toMatchObject({
      chainRecorded: 2,
      verified: 2,
      missingFromManifest: 0,
      missingImages: 0,
      tampered: 0,
    });
  });

  it('attributes screenshots per proof in a ZIP with several proofs', () => {
    // 画像は monitored の 2 枚だけ。other のチェーンが記録した画像 3 は無い。monitored の画像を other の証拠にしない
    const { exitCode, entries } = runWithResultJson([multiProofZip, '--require-screenshots']);

    expect(exitCode).toBe(1);
    const byName = new Map(entries.map((e) => [e.filename, e]));
    expect(byName.get('monitored_proof.json')).toMatchObject({ valid: true, policyViolations: [] });
    expect(byName.get('other_proof.json')).toMatchObject({ valid: false, policyViolations: ['screenshots-missing'] });
    expect(byName.get('other_proof.json')?.monitoring?.screenshots).toMatchObject({
      chainRecorded: 1,
      verified: 0,
      missingFromManifest: 1,
    });
  });

  it('reports a share stopped mid-session as a gap without failing the proof', () => {
    const { exitCode, stdout, entries } = runWithResultJson([stoppedZip, ...BOTH]);

    expect(exitCode).toBe(0);
    expect(entries[0]?.monitoring?.screenShare.gaps.map((g) => g.reason)).toEqual(['stopped']);
    expect(stdout).toContain('Gaps (reported only; no threshold is applied yet): 1');
    expect(stdout).toContain('sharing stopped (stream_ended)');
  });

  it('names screen-share-not-recorded when the chain records neither a share nor an opt-out', () => {
    const { exitCode, entries } = runWithResultJson([noShareZip, '--require-screen-share']);

    expect(exitCode).toBe(1);
    expect(entries[0]?.policyViolations).toEqual(['screen-share-not-recorded']);
  });

  it('lists the monitoring flags under Applied in the acceptance policy section', () => {
    const res = runSourceCli([completeZip, ...BOTH]);

    expect(res.stdout).toContain('Applied:     --require-screenshots, --require-screen-share');
    expect(res.stdout).toContain('--- Monitoring ---');
  });
});
