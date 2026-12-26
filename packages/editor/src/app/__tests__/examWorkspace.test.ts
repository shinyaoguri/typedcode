// @vitest-environment happy-dom
/**
 * 試験の作業スペースへ移る経路と、移った先での受け取り (#889 / ADR-0063)。
 *
 * 署名の検査は実物を通す (registry だけをテスト鍵に差し替える)。
 */

import {
  buildExamPackageV1,
  buildExamPackageV2,
  EXAM_BUNDLE_SCHEMA,
  examPackageCoreOfV1,
  examPackageCoreOfV2,
  typingProofV1,
  typingProofV2,
  type ExamAuthorityKey,
  type ExamPackageFileV1,
  type ExamPackageFileV2,
} from '@typedcode/shared';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStorageNamespace, tabsKey } from '../../core/storageKeys.js';
import { examWorkspaceFor } from '../../core/workspace.js';
import { ExamPackageStore } from '../../services/ExamPackageStore.js';
import { PendingExamPackageStore, type PickedExamPackage } from '../../services/PendingExamPackageStore.js';
import {
  examRequiresSeb,
  hasExamLeftAtEntry,
  isBoundToAnotherPackage,
  moveToExamWorkspace,
  receivedExamPackage,
  resumedInputConditions,
} from '../examWorkspace.js';

const MIDTERM = examWorkspaceFor('midterm', null)!;
let signer: { keyId: string; privateKey: CryptoKey };
let registry: ExamAuthorityKey[];
let midterm: PickedExamPackage & { file: ExamPackageFileV1 };
let revised: PickedExamPackage;
let midtermV2: PickedExamPackage & { file: ExamPackageFileV2 };
let midtermV2Seb: PickedExamPackage & { file: ExamPackageFileV2 };
let midtermV2Deny: PickedExamPackage & { file: ExamPackageFileV2 };
const DENY = { externalText: 'deny', assist: null } as const;

const inputOf = (variant: string | null) => ({
  examId: 'midterm',
  problemId: 'bundle',
  variant,
  kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
  releaseTime: '2026-12-01T00:00:00.000Z',
  deadline: '2026-12-01T02:00:00.000Z',
  allowed: { languages: ['c'] },
});
const bundleOf = (statement: string) => ({
  schema: EXAM_BUNDLE_SCHEMA,
  problems: [{ problemId: 'p1', statement }],
});

async function sealed(
  variant: string | null,
  statement: string
): Promise<PickedExamPackage & { file: ExamPackageFileV1 }> {
  const file = await buildExamPackageV1(inputOf(variant), bundleOf(statement), 'ABCD2345', signer);
  return { filename: 'midterm.tcexam', file };
}

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'author-test-1', privateKey: pair.privateKey };
  registry = [
    {
      keyId: 'author-test-1',
      algorithm: 'ECDSA-P256',
      publicKeyJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
      status: 'active',
      validFrom: '2026-01-01T00:00:00.000Z',
    },
  ];
  midterm = await sealed(null, '# P1');
  revised = await sealed(null, '# P1 (revised)');
  midtermV2 = {
    filename: 'midterm.tcexam',
    file: await buildExamPackageV2({ ...inputOf(null), seb: null, input: null }, bundleOf('# P1'), 'ABCD2345', signer),
  };
  midtermV2Seb = {
    filename: 'midterm.tcexam',
    file: await buildExamPackageV2(
      { ...inputOf(null), seb: { configKeys: ['a'.repeat(64)] }, input: null },
      bundleOf('# P1'),
      'ABCD2345',
      signer
    ),
  };
  midtermV2Deny = {
    filename: 'midterm.tcexam',
    file: await buildExamPackageV2({ ...inputOf(null), seb: null, input: DENY }, bundleOf('# P1'), 'ABCD2345', signer),
  };
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setStorageNamespace(MIDTERM.namespace);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setStorageNamespace('');
});

describe('moveToExamWorkspace', () => {
  function setup() {
    const ctx = { skipUnloadConfirm: false };
    const navigate = vi.fn<(path: string) => void>();
    return { ctx, navigate };
  }

  it('delivers a package signed by a trusted author and leaves for its workspace without a confirmation', async () => {
    const { ctx, navigate } = setup();

    expect(await moveToExamWorkspace(ctx, midterm, MIDTERM, { navigate, entryPrefix: '', registry })).toBe('moved');
    expect(navigate).toHaveBeenCalledWith('/w/exam/midterm');
    expect(ctx.skipUnloadConfirm).toBe(true);
    expect(receivedExamPackage(MIDTERM)).toEqual(midterm);
  });

  it('stays below the SEB entry when the page it leaves was opened there (#1049)', async () => {
    const { ctx, navigate } = setup();
    await moveToExamWorkspace(ctx, midterm, MIDTERM, { navigate, entryPrefix: '/seb', registry });
    expect(navigate).toHaveBeenCalledWith('/seb/w/exam/midterm');
  });

  it('neither moves nor writes when the signature does not match the content', async () => {
    const { ctx, navigate } = setup();
    const tampered = { ...midterm, file: { ...midterm.file, deadline: '2026-12-02T02:00:00.000Z' } };

    expect(await moveToExamWorkspace(ctx, tampered, MIDTERM, { navigate, entryPrefix: '', registry })).toBe(
      'untrusted'
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(ctx.skipUnloadConfirm).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });

  it('delivers a signed exam-package@2, and nothing once its SEB setting was rewritten (#1144)', async () => {
    const { ctx, navigate } = setup();
    const deps = { navigate, entryPrefix: '', registry } as const;
    const rewritten = { ...midtermV2, file: { ...midtermV2.file, seb: { configKeys: ['a'.repeat(64)] } } };

    expect(await moveToExamWorkspace(ctx, rewritten, MIDTERM, deps)).toBe('untrusted');
    expect(receivedExamPackage(MIDTERM)).toBeNull();
    expect(await moveToExamWorkspace(ctx, midtermV2, MIDTERM, deps)).toBe('moved');
    expect(receivedExamPackage(MIDTERM)).toEqual(midtermV2);
  });

  it('trusts only the author keys of the app when no registry is given', async () => {
    expect(await moveToExamWorkspace(setup().ctx, midterm, MIDTERM, { navigate: vi.fn(), entryPrefix: '' })).toBe(
      'untrusted'
    );
  });

  it('stays when the package cannot be written to the storage', async () => {
    const { ctx, navigate } = setup();
    vi.stubGlobal('sessionStorage', {
      removeItem: () => undefined,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });

    expect(await moveToExamWorkspace(ctx, midterm, MIDTERM, { navigate, entryPrefix: '', registry })).toBe(
      'move-failed'
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(ctx.skipUnloadConfirm).toBe(false);
  });
});

describe('receivedExamPackage', () => {
  it('ignores a package of another variant found in this workspace', async () => {
    PendingExamPackageStore.put(MIDTERM.namespace, await sealed('B', '# P1'));
    expect(receivedExamPackage(MIDTERM)).toBeNull();
  });

  it('receives nothing at the /exam entry', () => {
    PendingExamPackageStore.put(MIDTERM.namespace, midterm);
    expect(receivedExamPackage(null)).toBeNull();
  });
});

describe('examRequiresSeb (#1054)', () => {
  const store = (picked: PickedExamPackage) =>
    ExamPackageStore.save('p1', { manifest: picked.file, plaintext: '# P1' });

  it('reads the SEB request of the package that arrived from the entry, before it is unlocked', () => {
    PendingExamPackageStore.put(MIDTERM.namespace, midtermV2Seb);
    expect(examRequiresSeb(MIDTERM)).toBe(true);
  });

  it('reads the SEB request of the package opened before when nothing arrived, as on a reload after unlocking', () => {
    store(midtermV2Seb);
    expect(examRequiresSeb(MIDTERM)).toBe(true);
  });

  it('prefers the package that arrived from the entry to the one opened before', () => {
    store(midtermV2Seb);
    PendingExamPackageStore.put(MIDTERM.namespace, midtermV2);
    expect(examRequiresSeb(MIDTERM)).toBe(false);
  });

  it('asks for no SEB for a package without the request, an exam-package@1, or no package at all', () => {
    PendingExamPackageStore.put(MIDTERM.namespace, midtermV2);
    expect(examRequiresSeb(MIDTERM)).toBe(false);
    PendingExamPackageStore.put(MIDTERM.namespace, midterm);
    expect(examRequiresSeb(MIDTERM)).toBe(false);
    PendingExamPackageStore.clear();
    expect(examRequiresSeb(MIDTERM)).toBe(false);
  });

  it('asks for no SEB where the gate would not open the package, so the editor never acts on a file it refuses', () => {
    const unreadable = { ...midtermV2Seb.file, note: 'unknown key' } as typeof midtermV2Seb.file;
    PendingExamPackageStore.put(MIDTERM.namespace, { ...midtermV2Seb, file: unreadable });
    expect(examRequiresSeb(MIDTERM)).toBe(false);
  });

  it('asks for no SEB at the /exam entry, where no exam is opened', () => {
    store(midtermV2Seb);
    expect(examRequiresSeb(null)).toBe(false);
  });
});

describe('resumedInputConditions (#1322)', () => {
  const hashOf = (file: ExamPackageFileV2) => typingProofV2.computeExamPackageHashV2(examPackageCoreOfV2(file));
  const recordingOf = (file: ExamPackageFileV2, problemId = 'p1') => ({
    spec: 'typing-proof@2' as const,
    getTypingProofV2Context: () => ({ anchor: { type: 'exam', problemId, packageHash: hashOf(file) } }),
  });
  const store = (manifest: object, problemId = 'p1') =>
    ExamPackageStore.save(problemId, { manifest: manifest as ExamPackageFileV2, plaintext: '# P1' });

  it('reads the conditions of the package the recording is bound to', () => {
    store(midtermV2Deny.file);
    expect(resumedInputConditions([recordingOf(midtermV2Deny.file)])).toEqual(DENY);
    store(midtermV2.file);
    expect(resumedInputConditions([recordingOf(midtermV2.file)])).toBeNull();
  });

  it('reads them from any problem of the exam whose package is still readable', () => {
    store(midtermV2Deny.file, 'p2');
    const recordings = [recordingOf(midtermV2Deny.file, 'p1'), recordingOf(midtermV2Deny.file, 'p2')];
    expect(resumedInputConditions(recordings)).toEqual(DENY);
  });

  it.each([
    ['is gone', () => {}],
    ['is broken', () => store({ kind: 'exam-package', specVersion: 2 })],
    ['was rewritten to drop the conditions', () => store({ ...midtermV2Deny.file, input: null })],
    ['is another package of the same exam', () => store(midtermV2.file)],
  ])('cannot tell the conditions when the stored package %s', (_label, prepare) => {
    prepare();
    expect(resumedInputConditions([recordingOf(midtermV2Deny.file)])).toBe('unknown');
  });

  it('has no conditions for a recording whose package cannot carry them, even if that package is gone', () => {
    const anchor = { type: 'exam', problemId: 'p1', packageHash: 'a'.repeat(64) };
    expect(
      resumedInputConditions([{ spec: 'typing-proof@1', getTypingProofV1Context: () => ({ anchor }) }])
    ).toBeNull();
    expect(resumedInputConditions([{ spec: 'legacy', examContext: anchor }])).toBeNull();
    expect(
      resumedInputConditions([
        { spec: 'typing-proof@2', getTypingProofV2Context: () => ({ anchor: { type: 'none' } }) },
      ])
    ).toBeNull();
    expect(resumedInputConditions([])).toBeNull();
  });
});

describe('isBoundToAnotherPackage', () => {
  const boundTo = (packageHash: string) => ({
    getTypingProofV1Context: () => ({ anchor: { type: 'exam', problemId: 'p1', packageHash } }),
  });

  it('tells a resumed recording of the same package from one of a revised package', () => {
    const proof = boundTo(typingProofV1.computeExamPackageHashV1(examPackageCoreOfV1(midterm.file)));
    expect(isBoundToAnotherPackage(proof, midterm)).toBe(false);
    expect(isBoundToAnotherPackage(proof, revised)).toBe(true);
  });

  it('compares an exam-package@2 by its own packageHash (#1144)', () => {
    const proof = boundTo(typingProofV2.computeExamPackageHashV2(examPackageCoreOfV2(midtermV2.file)));
    expect(isBoundToAnotherPackage(proof, midtermV2)).toBe(false);
    expect(isBoundToAnotherPackage(proof, midterm)).toBe(true);
  });

  it('claims no difference when the recording has no exam binding to compare', () => {
    expect(isBoundToAnotherPackage(null, midterm)).toBe(false);
    expect(isBoundToAnotherPackage({ getTypingProofV1Context: () => ({ anchor: { type: 'none' } }) }, midterm)).toBe(
      false
    );
  });
});

describe('hasExamLeftAtEntry', () => {
  const service = (hasExistingSession: boolean) => ({ hasExistingSession: async () => hasExistingSession });
  const saveTabs = (tabs: object) =>
    sessionStorage.setItem(tabsKey(), JSON.stringify({ version: 2, tabs, tabOrder: Object.keys(tabs) }));

  it('finds an exam saved in the session database', async () => {
    expect(await hasExamLeftAtEntry(service(true))).toBe(true);
  });

  it('finds an exam whose tabs reached only the sessionStorage copy', async () => {
    saveTabs({ t1: {} });
    expect(await hasExamLeftAtEntry(service(false))).toBe(true);
  });

  it('finds nothing in an empty, tabless or broken storage', async () => {
    expect(await hasExamLeftAtEntry(service(false))).toBe(false);
    saveTabs({});
    expect(await hasExamLeftAtEntry(service(false))).toBe(false);
    sessionStorage.setItem(tabsKey(), '{broken');
    expect(await hasExamLeftAtEntry(service(false))).toBe(false);
  });
});
