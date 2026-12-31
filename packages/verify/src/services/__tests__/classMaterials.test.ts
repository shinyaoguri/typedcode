/**
 * 授業の教材の照合のカードを出すかの決め方 (#1258)。照合のコードは shared の `classAttachments.test.ts`、CLI との一致は
 * `classMaterialsParity.test.ts` が見る。
 */

import { describe, expect, it } from 'vitest';
import type { AnyClassPackage, ClassAttachmentCheck } from '@typedcode/shared';
import type { ProofFile } from '../../types.js';
import { classMaterialsView } from '../classMaterials.js';

const LISTED = [{ path: 'attachments.json', manifest: null }];
const CHECK: ClassAttachmentCheck = { code: 'match', listing: 'listed' };

type Tab = Parameters<typeof classMaterialsView>[0];
const tab = (mode: string | undefined, rest: Partial<Tab> = {}): Tab => ({
  proofData: { mode } as unknown as ProofFile,
  ...rest,
});

describe('classMaterialsView', () => {
  it.each<[string, Tab, string | undefined]>([
    ['a class proof without a list', tab('class', { classSubmission: { attachments: [] } }), 'not-compared'],
    ['an assignment proof without a list', tab('assignment', { classSubmission: { attachments: [] } }), 'not-compared'],
    ['any proof next to a list', tab(undefined, { classSubmission: { attachments: LISTED } }), 'not-compared'],
    ['a compared proof', tab('class', { classSubmission: { attachments: LISTED }, classMaterials: CHECK }), 'compared'],
    ['a class proof of a folder that is not fully read yet', tab('class'), 'unavailable'],
    [
      'a casual proof of a submission without a list',
      tab('casual', { classSubmission: { attachments: [] } }),
      undefined,
    ],
    ['an exam proof of a folder that is not fully read yet', tab('exam'), undefined],
    ['a proof without a mode', tab(undefined), undefined],
  ])('decides the card of %s', (_label, input, state) => {
    expect(classMaterialsView(input)?.state).toBe(state);
  });

  it('adds the SEB comparison once the proof has passed the verification, without loading the package again (#1639)', () => {
    const classPackage = {
      schema: 'tcclass/4',
      classId: 'week-5',
      allowed: { languages: ['c'] },
      bundle: { schema: 'tcexam-exam/1', problems: [] },
      seb: { configKeys: ['a'.repeat(64)] },
    } satisfies AnyClassPackage;
    const compared = tab('class', { classMaterials: CHECK, classPackage });
    const sebRecords = {
      recordedBySpec: true as const,
      attestations: [],
      absentEventIndexes: [2],
      untrustedEnvironmentEventIndexes: [],
    };

    expect(classMaterialsView({ ...compared, verificationResult: null })).toEqual({ state: 'compared', check: CHECK });
    expect(classMaterialsView({ ...compared, verificationResult: { sebRecords } })).toMatchObject({
      state: 'compared',
      check: { ...CHECK, seb: { code: 'seb-opened-outside', absentEventIndexes: [2] } },
    });
  });
});
