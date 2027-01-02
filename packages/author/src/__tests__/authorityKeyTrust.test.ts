/** 書き出した試験を受験者が開けるかの判定 (#1664)。登録簿は引数で渡す */
import type { ExamAuthorityKey } from '@typedcode/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { type GeneratedAuthorityKey, generateAuthorityKey } from '../authorityKey.js';
import { examKeyTrust, isRegisteredKeyId } from '../authorityKeyTrust.js';
import { createExamBundlePackage, createExamBundlePackageV2, importAuthoritySigner } from '../examPackageAuthoring.js';

const RELEASE = '2027-02-01T00:00:00.000Z';
const KDF = { memKiB: 256, iterations: 1, parallelism: 1 };
let key: GeneratedAuthorityKey;
let entry: ExamAuthorityKey;

beforeAll(async () => {
  key = await generateAuthorityKey({ keyId: 'exam-test', now: new Date('2027-01-01T00:00:00Z') });
  entry = key.registryEntry;
});

async function exported(create: typeof createExamBundlePackage | typeof createExamBundlePackageV2) {
  const signer = await importAuthoritySigner(key.privateJwk, key.keyId);
  const { manifest } = await create(
    {
      examId: 'midterm',
      problems: [{ problemId: 'p1', statement: '# P1\n' }],
      languages: ['c'],
      releaseTime: RELEASE,
      deadline: '2999-12-31T23:59:59.999Z',
      proctorToken: 'ABCD2345',
      kdfParams: KDF,
    },
    signer
  );
  return manifest;
}

describe('isRegisteredKeyId', () => {
  it('looks the keyId up in the registry', () => {
    expect([isRegisteredKeyId('exam-test', [entry]), isRegisteredKeyId('exam-tset', [entry])]).toEqual([true, false]);
  });
});

describe('examKeyTrust', () => {
  for (const [format, create] of [
    ['exam-package@2', createExamBundlePackageV2],
    ['legacy', createExamBundlePackage],
  ] as const) {
    it(`tells a registered key, an unregistered one and a mismatched one apart (${format})`, async () => {
      const manifest = await exported(create);
      const other = await generateAuthorityKey({ keyId: key.keyId, now: new Date('2027-01-01T00:00:00Z') });
      expect([
        await examKeyTrust(manifest, [entry]),
        await examKeyTrust(manifest, []),
        await examKeyTrust(manifest, [other.registryEntry]),
      ]).toEqual(['trusted', 'unregistered', 'rejected']);
    });
  }

  it('rejects a key that is revoked, expired or not valid yet when the exam is exported', async () => {
    const manifest = await exported(createExamBundlePackageV2);
    const patches: Partial<ExamAuthorityKey>[] = [
      { status: 'revoked', revokedAt: '2027-01-15T00:00:00Z' },
      { validUntil: '2027-01-31T00:00:00Z' },
      { validFrom: '2027-02-02T00:00:00Z' },
    ];
    const trust = await Promise.all(patches.map((patch) => examKeyTrust(manifest, [{ ...entry, ...patch }])));
    expect(trust).toEqual(['rejected', 'rejected', 'rejected']);
  });
});
