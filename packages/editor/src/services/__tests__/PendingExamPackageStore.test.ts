// @vitest-environment happy-dom
import { buildExamPackageV1, buildExamPackageV2, EXAM_BUNDLE_SCHEMA } from '@typedcode/shared';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pendingExamPackageKey, setStorageNamespace } from '../../core/storageKeys.js';
import { workspaceNamespace } from '../../core/workspace.js';
import { PendingExamPackageStore, type PickedExamPackage } from '../PendingExamPackageStore.js';

const MIDTERM = workspaceNamespace('exam', 'midterm');
const MIDTERM_B = workspaceNamespace('exam', 'midterm', 'B');
const CODE = 'ABCD2345';
const STATEMENT = '# SECRET-STATEMENT';
let picked: PickedExamPackage;
let pickedV2: PickedExamPackage;

beforeAll(async () => {
  const { privateKey } = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const input = {
    examId: 'midterm',
    problemId: 'bundle',
    variant: null,
    kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
    releaseTime: '2026-12-01T00:00:00.000Z',
    deadline: '2026-12-01T02:00:00.000Z',
    allowed: { languages: ['c'] },
  };
  const bundle = { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'p1', statement: STATEMENT }] };
  const signer = { keyId: 'author-test-1', privateKey };
  picked = { filename: 'midterm.tcexam', file: await buildExamPackageV1(input, bundle, CODE, signer) };
  pickedV2 = {
    filename: 'midterm.tcexam',
    file: await buildExamPackageV2({ ...input, seb: null, input: null }, bundle, CODE, signer),
  };
});

describe('PendingExamPackageStore', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
    setStorageNamespace('');
  });

  it('hands the package only to the workspace it was written for', () => {
    expect(PendingExamPackageStore.put(MIDTERM, picked)).toBe(true);
    setStorageNamespace(MIDTERM_B);
    expect(PendingExamPackageStore.get()).toBeNull();
    setStorageNamespace(MIDTERM);
    expect(PendingExamPackageStore.get()).toEqual(picked);
  });

  it('hands over an exam-package@2 file unchanged (#1144)', () => {
    PendingExamPackageStore.put(MIDTERM, pickedV2);
    setStorageNamespace(MIDTERM);
    expect(PendingExamPackageStore.get()).toEqual(pickedV2);
  });

  it('keeps only the sealed file: neither the proctor code nor the problem text is readable', () => {
    PendingExamPackageStore.put(MIDTERM, picked);

    const stored = sessionStorage.getItem(pendingExamPackageKey(MIDTERM))!;
    expect(Object.keys(JSON.parse(stored))).toEqual(['filename', 'file']);
    expect(stored).not.toContain(CODE);
    expect(stored).not.toContain('SECRET-STATEMENT');
  });

  it('reports a failed write and leaves no earlier package that would open instead', () => {
    PendingExamPackageStore.put(MIDTERM, picked);
    const real = sessionStorage;
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => real.getItem(key),
      removeItem: (key: string) => real.removeItem(key),
      clear: () => real.clear(),
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });

    expect(PendingExamPackageStore.put(MIDTERM, { ...picked, filename: 'revised.tcexam' })).toBe(false);
    setStorageNamespace(MIDTERM);
    expect(PendingExamPackageStore.get()).toBeNull();
  });

  it('ignores a broken value instead of failing the boot', () => {
    for (const raw of ['{broken', 'null', '{"filename":"x","file":{"kind":"exam-package"}}']) {
      sessionStorage.setItem(pendingExamPackageKey(), raw);
      expect(PendingExamPackageStore.get()).toBeNull();
    }
  });
});
