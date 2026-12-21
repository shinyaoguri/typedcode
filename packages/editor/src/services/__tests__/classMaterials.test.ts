/**
 * 教材入りの配布物 (`tcclass/2`) を、開く問題 (対応だけ) と IndexedDB へ書く中身に分ける純粋関数と、受け渡しで読んだ
 * 対応の検査 (ADR-0715 / #1257)。
 */

import type { ClassPackage, ClassPackageWithMaterials } from '@typedcode/shared';
import { describe, expect, it } from 'vitest';
import { materialsSignature, parseClassMaterialRefs, splitClassPackage } from '../classMaterials.js';

const PKG: ClassPackage = {
  schema: 'tcclass/1',
  classId: 'week-5',
  allowed: { languages: ['c'] },
  bundle: {
    schema: 'tcexam-exam/1',
    problems: [
      { problemId: 'p1', statement: '# 1' },
      { problemId: 'p2', statement: '# 2' },
    ],
  },
};
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const bytes = (text: string) => new TextEncoder().encode(text);

describe('splitClassPackage (ADR-0715)', () => {
  it('opens a tcclass/1 package as it is, with no materials to write', () => {
    expect(splitClassPackage(PKG)).toEqual({ problems: { package: PKG, materials: [] }, contents: [] });
  });

  it('keeps only which material belongs to which problem, and writes a content shared by two problems once', () => {
    const pkg: ClassPackageWithMaterials = {
      ...PKG,
      schema: 'tcclass/2',
      materials: [
        { problemId: 'p1', path: 'input.txt', bytes: bytes('10\n'), sha256: SHA_A },
        { problemId: 'p2', path: 'data/in.txt', bytes: bytes('10\n'), sha256: SHA_A },
        { problemId: 'p2', path: 'b.txt', bytes: bytes('b'), sha256: SHA_B },
      ],
    };

    const { problems, contents } = splitClassPackage(pkg);

    expect(problems).toEqual({
      package: PKG,
      materials: [
        { problemId: 'p1', path: 'input.txt', size: 3, sha256: SHA_A },
        { problemId: 'p2', path: 'data/in.txt', size: 3, sha256: SHA_A },
        { problemId: 'p2', path: 'b.txt', size: 1, sha256: SHA_B },
      ],
    });
    expect(contents.map(({ sha256 }) => sha256)).toEqual([SHA_A, SHA_B]);
  });
});

describe('parseClassMaterialRefs (ADR-0715)', () => {
  const ref = { problemId: 'p1', path: 'input.txt', size: 3, sha256: SHA_A };

  it('accepts references that follow the rules of the package', () => {
    expect(parseClassMaterialRefs([ref], ['p1'])).toEqual([ref]);
  });

  it.each([
    ['a value that is not a list', { ...ref }],
    ['a SHA-256 that is not 64 lowercase hex digits', [{ ...ref, sha256: SHA_A.toUpperCase() }]],
    ['a negative size', [{ ...ref, size: -1 }]],
    ['a path the package rules refuse', [{ ...ref, path: '../input.txt' }]],
    ['a problem the package does not have', [{ ...ref, problemId: 'p9' }]],
  ])('refuses all of the references when one has %s', (_case, raw) => {
    expect(parseClassMaterialRefs(raw, ['p1'])).toBeNull();
  });
});

describe('materialsSignature (ADR-0715)', () => {
  it('ignores the order and tells a changed content or name apart', () => {
    const a = { path: 'a.txt', sha256: SHA_A };
    const b = { path: 'b.txt', sha256: SHA_B };
    expect(materialsSignature([a, b])).toBe(materialsSignature([b, a]));
    expect(materialsSignature([a, b])).not.toBe(materialsSignature([a, { ...b, sha256: SHA_A }]));
    expect(materialsSignature([a, b])).not.toBe(materialsSignature([a, { ...b, path: 'c.txt' }]));
  });
});
