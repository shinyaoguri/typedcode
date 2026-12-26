/**
 * 問題を読み込むで選ばれた `.tcclass` を読む (ADR-0014 / ADR-0715)。断る理由を分けて返し、教材の誤りは全部返す。
 * 配布物は shared の `encodeClassPackage` で作る (作問画面の書き出しと同じ)。
 */

import { MAX_CLASS_MATERIALS_TOTAL_BYTES, encodeClassPackage, type ClassPackageInput } from '@typedcode/shared';
import { describe, expect, it } from 'vitest';
import { readClassPackageFile } from '../classPackageIntake.js';

const INPUT: ClassPackageInput = {
  classId: 'week-5',
  allowed: { languages: ['c'] },
  bundle: { schema: 'tcexam-exam/1', problems: [{ problemId: 'p1', statement: '# 1' }] },
};
const bytes = (text: string) => new TextEncoder().encode(text);

describe('readClassPackageFile (ADR-0715)', () => {
  it('reads a package with materials as tcclass/2 with their bytes', () => {
    const text = encodeClassPackage({
      ...INPUT,
      materials: [{ problemId: 'p1', path: 'input.txt', bytes: bytes('10\n') }],
    });

    const intake = readClassPackageFile(text);

    expect(intake.ok && intake.pkg.schema).toBe('tcclass/2');
    expect(intake.ok && 'materials' in intake.pkg && intake.pkg.materials?.map(({ path }) => path)).toEqual([
      'input.txt',
    ]);
  });

  it('reads a package without materials as tcclass/1, as before', () => {
    const intake = readClassPackageFile(encodeClassPackage(INPUT));
    expect(intake.ok && intake.pkg.schema).toBe('tcclass/1');
  });

  it('tells a newer version apart from a broken file', () => {
    const newer = { ...JSON.parse(encodeClassPackage(INPUT)), schema: 'tcclass/4' };
    expect(readClassPackageFile(JSON.stringify(newer))).toEqual({ ok: false, reason: 'newer-version', issues: [] });
    expect(readClassPackageFile('{"schema":"tcclass/1"')).toEqual({
      ok: false,
      reason: 'invalid-structure',
      issues: [],
    });
  });

  it('names every material that breaks the rules, with its problem and path', () => {
    const json = JSON.parse(
      encodeClassPackage({ ...INPUT, materials: [{ problemId: 'p1', path: 'input.txt', bytes: bytes('10\n') }] })
    );
    json.materials.push(
      { ...json.materials[0], path: 'b.txt' },
      { ...json.materials[0], problemId: 'p9', path: 'c.txt' }
    );

    expect(readClassPackageFile(JSON.stringify(json))).toEqual({
      ok: false,
      reason: 'invalid-materials',
      issues: [{ code: 'unknown-problem', problemId: 'p9', path: 'c.txt' }],
    });

    json.materials.pop();
    json.materials[0].sha256 = '0'.repeat(64);
    json.materials[1].sha256 = '1'.repeat(64);
    expect(readClassPackageFile(JSON.stringify(json))).toEqual({
      ok: false,
      reason: 'invalid-materials',
      issues: [
        { code: 'sha256-mismatch', problemId: 'p1', path: 'input.txt' },
        { code: 'sha256-mismatch', problemId: 'p1', path: 'b.txt' },
      ],
    });
  });

  it('refuses materials over the total limit of the package as a material error', () => {
    const json = JSON.parse(
      encodeClassPackage({ ...INPUT, materials: [{ problemId: 'p1', path: 'a', bytes: bytes('x') }] })
    );
    const big = 'A'.repeat(Math.ceil(((MAX_CLASS_MATERIALS_TOTAL_BYTES + 1) * 4) / 3 / 4) * 4);
    json.materials[0].base64 = big;

    const intake = readClassPackageFile(JSON.stringify(json));

    expect(intake.ok ? null : intake.reason).toBe('invalid-materials');
    expect(intake.ok ? [] : intake.issues.map(({ code }) => code)).toContain('materials-too-large');
  });

  it('refuses a class id that cannot name a workspace', () => {
    const json = { ...JSON.parse(encodeClassPackage(INPUT)), classId: '.' };
    expect(readClassPackageFile(JSON.stringify(json))).toEqual({ ok: false, reason: 'unusable-id', issues: [] });
  });
});
