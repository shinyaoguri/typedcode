import { describe, expect, it } from 'vitest';
import {
  inputConditionNotes,
  parseVariant,
  toClassAssist,
  toPackageInput,
  type InputConditionChoice,
} from '../inputConditions.js';

const ALL_ON = { completion: true, brackets: true, indent: true };

describe('toPackageInput', () => {
  it.each<[string, InputConditionChoice, unknown]>([
    ['null when nothing is specified', { externalText: 'unspecified', assist: 'unspecified' }, null],
    [
      'only the paste condition',
      { externalText: 'deny', assist: 'unspecified' },
      { externalText: 'deny', assist: null },
    ],
    [
      'only the typing aids, even when all of them stay on',
      { externalText: 'unspecified', assist: ALL_ON },
      { externalText: null, assist: ALL_ON },
    ],
    [
      'both conditions',
      { externalText: 'allow', assist: { ...ALL_ON, brackets: false } },
      { externalText: 'allow', assist: { completion: true, brackets: false, indent: true } },
    ],
  ])('writes %s', (_name, choice, expected) => {
    expect(toPackageInput(choice)).toEqual(expected);
  });
});

describe('toClassAssist (#1315)', () => {
  it('writes the choice only when it turns something off, so that other packages stay readable by older editors', () => {
    const { completion: _completion, ...rest } = ALL_ON;
    expect([
      toClassAssist({ assist: 'unspecified' }),
      toClassAssist({ assist: ALL_ON }),
      toClassAssist({ assist: { ...rest, completion: false } }),
    ]).toEqual([undefined, undefined, { completion: false, brackets: true, indent: true }]);
  });
});

describe('inputConditionNotes', () => {
  it.each([
    ['nothing is specified', null, false],
    ['pasting is allowed', { externalText: 'allow', assist: null } as const, false],
    ['every typing aid stays on', { externalText: null, assist: ALL_ON }, false],
    ['pasting is denied', { externalText: 'deny', assist: null } as const, true],
    ['completion is off', { externalText: null, assist: { ...ALL_ON, completion: false } }, true],
    ['brackets are off', { externalText: null, assist: { ...ALL_ON, brackets: false } }, true],
    ['indent is off', { externalText: null, assist: { ...ALL_ON, indent: false } }, true],
  ])('decides the accommodation note when %s', (_name, input, shown) => {
    expect(inputConditionNotes(input, false).accommodation).toBe(shown);
  });

  it.each([
    ['SEB and no condition are specified', null, true, true],
    ['SEB and only the typing aids are specified', { externalText: null, assist: ALL_ON }, true, true],
    ['SEB is specified and pasting is allowed', { externalText: 'allow', assist: null } as const, true, false],
    ['SEB is specified and pasting is denied', { externalText: 'deny', assist: null } as const, true, false],
    ['SEB is not specified', null, false, false],
  ])('decides the Safe Exam Browser note when %s', (_name, input, seb, shown) => {
    expect(inputConditionNotes(input, seb).sebSeparate).toBe(shown);
  });
});

describe('parseVariant', () => {
  it('reads an empty field as no variant', () => {
    expect(parseVariant('  ')).toEqual({ ok: true, variant: null });
  });

  it('trims a usable name', () => {
    expect(parseVariant(' B_2-x ')).toEqual({ ok: true, variant: 'B_2-x' });
  });

  it.each(['.', '..', 'A/B', 'A B', '配慮', 'x'.repeat(33)])('rejects %s', (raw) => {
    expect(parseVariant(raw)).toEqual({ ok: false });
  });
});
