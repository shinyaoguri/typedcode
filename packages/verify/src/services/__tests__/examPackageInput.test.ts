import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildSamplePackage, makeExamAuthority } from '../../../../shared/src/__tests__/fixtures/examFixtures.js';
import { createTestKeys } from '../../../../shared/src/__tests__/fixtures/recordedProofFixtures.js';
import { examFixtureV2 } from '../../../../shared/src/__tests__/fixtures/typingProofV2Fixtures.js';
import { readExamPackageText } from '../examPackageInput.js';

const FROZEN_V1 = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1/exam.package.json'
);

describe('readExamPackageText', () => {
  it('classifies a file that declares specVersion 2 as exam-package@2 (#1141)', async () => {
    const { file } = await examFixtureV2(await createTestKeys(), { seb: { configKeys: ['a'.repeat(64)] } });
    const input = readExamPackageText(JSON.stringify(file));

    expect(input).toEqual({ ok: true, format: 'exam-package@2', json: file });
  });

  it('refuses the frozen exam-package@1 as a format this verifier no longer reads, not as a broken file (#1403)', () => {
    expect(readExamPackageText(readFileSync(FROZEN_V1, 'utf-8'))).toEqual({
      ok: false,
      errorKey: 'errors.examPackageUnsupportedFormat',
    });
  });

  it('refuses an exam package of a later version as newer than this verifier', () => {
    const newer = { ...JSON.parse(readFileSync(FROZEN_V1, 'utf-8')), specVersion: 3 };

    expect(readExamPackageText(JSON.stringify(newer))).toEqual({
      ok: false,
      errorKey: 'errors.examPackageNewerFormat',
    });
  });

  it('rejects an exam-package@1 file relabelled as specVersion 2 as broken', () => {
    const renamed = { ...JSON.parse(readFileSync(FROZEN_V1, 'utf-8')), specVersion: 2 };

    expect(readExamPackageText(JSON.stringify(renamed))).toEqual({ ok: false, errorKey: 'errors.examInvalidPackage' });
  });

  it('classifies a file without kind / specVersion as a legacy .tcexam manifest', async () => {
    const { manifest } = await buildSamplePackage((await makeExamAuthority()).signer);
    const input = readExamPackageText(JSON.stringify(manifest));

    expect(input.ok && input.format).toBe('tcexam');
  });

  it('rejects an exam-package@2 file whose shape is broken, without falling back to the legacy parser', async () => {
    const { file } = await examFixtureV2(await createTestKeys());

    expect(readExamPackageText(JSON.stringify({ ...file, signature: 'zz' }))).toEqual({
      ok: false,
      errorKey: 'errors.examInvalidPackage',
    });
  });

  it('rejects text that is not JSON', () => {
    expect(readExamPackageText('not json')).toEqual({ ok: false, errorKey: 'errors.examInvalidPackage' });
  });

  it('keeps telling a newer legacy format apart from a broken one (#223)', () => {
    const newer = readExamPackageText(JSON.stringify({ formatVersion: 99 }));

    expect(!newer.ok && newer.errorKey).toBe('errors.examPackageNewerFormat');
  });
});
