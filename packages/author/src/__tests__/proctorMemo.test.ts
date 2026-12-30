import { describe, expect, it } from 'vitest';
import type { CreatedExamPackage } from '../examPackageAuthoring.js';
import { t } from '../i18n/index.js';
import { buildProctorMemo } from '../proctorMemo.js';

function fakeResult(): CreatedExamPackage {
  return {
    proctorToken: 'VRKKXZEX',
    packageHash: '8da5e05b4b2d6ee2b3d86d9998395bc1e60e9df23bb3d4b312f787d999756a58',
    manifest: {
      formatVersion: 1,
      examId: '2026-spring-cs101-final',
      problemId: 'p1',
      variant: null,
      kdf: { algorithm: 'argon2id', salt: '00', params: { memKiB: 1, iterations: 1, parallelism: 1 } },
      cipher: { algorithm: 'AES-256-GCM', iv: '00', ciphertext: 'AA==' },
      releaseTime: '2026-06-10T01:00:00.000Z',
      deadline: '2026-06-10T04:00:00.000Z',
      allowed: { languages: ['c'] },
      keyId: 'exam-202606-26021f',
      algorithm: 'ECDSA-P256',
      signature: 'ab',
    },
  };
}

describe('buildProctorMemo', () => {
  const memo = buildProctorMemo(fakeResult(), 'p1.tcexam', new Date('2026-06-08T03:00:00.000Z'));

  it('shows the proctor code grouped for readability', () => {
    expect(memo).toContain('VRKK-XZEX');
  });

  it('records the bound packageHash so the teacher can cross-check later', () => {
    expect(memo).toContain('8da5e05b4b2d6ee2b3d86d9998395bc1e60e9df23bb3d4b312f787d999756a58');
  });

  it('records the problem file name, examId, problemId and keyId', () => {
    expect(memo).toContain('p1.tcexam');
    expect(memo).toContain('2026-spring-cs101-final');
    expect(memo).toContain('exam-202606-26021f');
  });

  it('does not include a schedule (timing is managed by Moodle)', () => {
    // releaseTime/deadline は UI から廃止したので控えにも出さない。
    expect(memo).not.toContain('2026-06-10T01:00:00.000Z');
    expect(memo).not.toContain('2026-06-10T04:00:00.000Z');
  });

  it('has no code to keep for an exam without a proctor code, only where to put the exam (#1624)', () => {
    const omitted = buildProctorMemo({ ...fakeResult(), proctorToken: 'N0C0DE' }, 'p1.tcexam', new Date(0));
    expect([
      omitted.includes('N0C0'),
      omitted.includes(t('author.memo.note1')),
      omitted.includes(t('author.memo.note2')),
    ]).toEqual([false, false, false]);
    expect(omitted).toContain(`${t('author.result.proctorCodeLabel')}: ${t('author.token.omitted')}`);
    expect(omitted).toContain(t('author.token.omittedNotice'));
  });

  it('stamps the injected generation time', () => {
    expect(memo).toContain('2026-06-08T03:00:00.000Z');
  });
});
