import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildSamplePackage, makeExamAuthority } from '../../../../shared/src/__tests__/fixtures/examFixtures.js';
import { createV1TestKeys } from '../../../../shared/src/__tests__/fixtures/typingProofV1Fixtures.js';
import { examFixtureV2 } from '../../../../shared/src/__tests__/fixtures/typingProofV2Fixtures.js';
import { readExamPackageText } from '../examPackageInput.js';

const FROZEN_V1 = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1/exam.package.json'
);

describe('readExamPackageText', () => {
  it('classifies a file that declares kind / specVersion as exam-package@1 and keeps the parsed JSON', () => {
    const text = readFileSync(FROZEN_V1, 'utf-8');
    const input = readExamPackageText(text);

    expect(input).toEqual({ ok: true, format: 'exam-package@1', json: JSON.parse(text) });
  });

  it('classifies a file that declares specVersion 2 as exam-package@2 (#1141)', async () => {
    const { file } = await examFixtureV2(await createV1TestKeys(), { seb: { configKeys: ['a'.repeat(64)] } });
    const input = readExamPackageText(JSON.stringify(file));

    expect(input).toEqual({ ok: true, format: 'exam-package@2', json: file });
  });

  it.each([2, 3])('rejects an exam-package@1 file renamed to specVersion %i instead of reading it as @1', (version) => {
    const renamed = { ...JSON.parse(readFileSync(FROZEN_V1, 'utf-8')), specVersion: version };

    expect(readExamPackageText(JSON.stringify(renamed))).toEqual({ ok: false, errorKey: 'errors.examInvalidPackage' });
  });

  it('classifies a file without kind / specVersion as a legacy .tcexam manifest', async () => {
    const { manifest } = await buildSamplePackage((await makeExamAuthority()).signer);
    const input = readExamPackageText(JSON.stringify(manifest));

    expect(input.ok && input.format).toBe('tcexam');
  });

  it('rejects an exam-package@1 file whose shape is broken, without falling back to the legacy parser', () => {
    const broken = { ...JSON.parse(readFileSync(FROZEN_V1, 'utf-8')), signature: 'zz' };

    expect(readExamPackageText(JSON.stringify(broken))).toEqual({ ok: false, errorKey: 'errors.examInvalidPackage' });
  });

  it('rejects text that is not JSON', () => {
    expect(readExamPackageText('not json')).toEqual({ ok: false, errorKey: 'errors.examInvalidPackage' });
  });

  it('keeps telling a newer legacy format apart from a broken one (#223)', () => {
    const newer = readExamPackageText(JSON.stringify({ formatVersion: 99 }));

    expect(!newer.ok && newer.errorKey).toBe('errors.examPackageNewerFormat');
  });
});
