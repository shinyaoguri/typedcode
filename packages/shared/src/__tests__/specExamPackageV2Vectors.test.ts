/**
 * exam-package@2 の core・packageHash・署名を固定ベクタで縛る (#1402、system-spec §4.12)。
 *
 * `fixtures/spec-vectors/exam-package-2/` は一度だけ生成した値で、**作り直さない** (README.md)。
 * このテストが落ちたら、ベクタではなく `specs/typingProofV2/examPackage.ts` の式か検査が仕様からずれている。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { importVerifyKeyV1 } from '../specs/typingProofV1/signatures.js';
import {
  computeExamPackageHashV2,
  validateExamPackageCoreV2,
  verifyExamPackageCoreSignatureV2,
  type ExamPackageCoreV2,
} from '../specs/typingProofV2/examPackage.js';
import { computeRootV2, type RootInputV2 } from '../specs/typingProofV2/index.js';
import { expectedHash, jcs, rejectionOf, withField, withoutKey, type Json } from './specV2Samples.js';

const FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'spec-vectors',
  'exam-package-2',
  'exam-package.json'
);
interface VectorCase {
  name: string;
  core: ExamPackageCoreV2;
  signingInput: string;
  packageHash: string;
  signature: string;
}
const vector = JSON.parse(readFileSync(FILE, 'utf8')) as {
  tag: string;
  root: { input: RootInputV2; root: string };
  publicKeyJwk: JsonWebKey;
  cases: VectorCase[];
};
/** SEB の指定・variant・入力条件をすべて持つ core */
const full = vector.cases[1]!;

describe.each(vector.cases)('exam-package@2 vector: $name', ({ core, signingInput, packageHash, signature }) => {
  let publicKey: CryptoKey;
  beforeAll(async () => {
    publicKey = await importVerifyKeyV1(vector.publicKeyJwk);
  });

  it('is accepted, and recomputes to the same signing input and packageHash', () => {
    expect(validateExamPackageCoreV2(core)).toEqual(core);
    expect(jcs(core)).toBe(signingInput);
    expect([computeExamPackageHashV2(core), expectedHash(vector.tag, core)]).toEqual([packageHash, packageHash]);
  });

  it('verifies with the public test key, and not after its SEB or input conditions are rewritten', async () => {
    expect(await verifyExamPackageCoreSignatureV2(core, signature, publicKey)).toBe(true);
    const seb = core.seb === null ? { configKeys: ['a'.repeat(64)] } : null;
    const input = core.input === null ? { externalText: 'deny' as const, assist: null } : null;
    expect(await verifyExamPackageCoreSignatureV2({ ...core, seb }, signature, publicKey)).toBe(false);
    expect(await verifyExamPackageCoreSignatureV2({ ...core, input }, signature, publicKey)).toBe(false);
  });
});

it('binds the root of an exam to the packageHash', () => {
  const { input, root } = vector.root;
  expect(input.anchor).toMatchObject({ packageSpec: 'exam-package@2', packageHash: full.packageHash });
  expect(computeRootV2(input)).toBe(root);
});

describe('exam-package@2 cores that the frozen format rejects', () => {
  const core = full.core as unknown as Json;
  it.each<[string, unknown, string, string]>([
    ['the version of exam-package@1', { ...core, specVersion: 1 }, 'spec-version-mismatch', 'core.specVersion'],
    ['no seb key', withoutKey(core, 'seb'), 'key-set-mismatch', 'core'],
    ['no input key', withoutKey(core, 'input'), 'key-set-mismatch', 'core'],
    ['an unknown key', { ...core, note: '' }, 'key-set-mismatch', 'core'],
    ['no Config Key', withField(core, 'seb.configKeys', []), 'field-invalid', 'core.seb.configKeys'],
    [
      'input conditions that specify nothing',
      { ...core, input: { externalText: null, assist: null } },
      'field-invalid',
      'core.input',
    ],
    [
      'an unknown value for pasting',
      withField(core, 'input.externalText', 'ask'),
      'field-invalid',
      'core.input.externalText',
    ],
    [
      'a typing aid that is not on or off',
      withField(core, 'input.assist.completion', 'words'),
      'field-invalid',
      'core.input.assist.completion',
    ],
    [
      'an unknown typing aid',
      withField(core, 'input.assist', { completion: true, brackets: true, indent: true, ai: true }),
      'key-set-mismatch',
      'core.input.assist',
    ],
  ])('rejects %s', (_name, altered, code, path) => {
    expect(rejectionOf(() => validateExamPackageCoreV2(altered))).toEqual({ code, path });
  });
});
