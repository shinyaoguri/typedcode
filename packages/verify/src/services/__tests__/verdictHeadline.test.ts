/**
 * 結果パネルの最上部の文の選び方 (#1441)。整合性の文と時刻の文は、別々の値から選ぶ。
 */

import { describe, expect, it } from 'vitest';
import type { TemporalLevel } from '@typedcode/shared';
import {
  integrityHeadline,
  integrityHeadlineText,
  temporalHeadlineText,
  type IntegrityEvidence,
  type IntegrityFinding,
} from '../verdictHeadline.js';
import { t } from '../../i18n/index.js';

/** すべての検査を通った記録 */
const PASSED: IntegrityEvidence = { metadataValid: true, rootValid: true, chainValid: true, contentValid: true };

describe('integrityHeadline', () => {
  it.each(['proven', 'partial'] as const)('says that no later change was found when the integrity is %s', (level) => {
    expect(integrityHeadline(level, PASSED)).toEqual({ finding: 'intact' });
  });

  it('claims nothing about a record that was not checked, although every check result is false', () => {
    const unchecked = { metadataValid: false, rootValid: false, chainValid: false, contentValid: false };
    expect(integrityHeadline('not-evaluated', unchecked)).toEqual({ finding: 'not-evaluated' });
  });

  it('names the event the record stops connecting at, before any other mismatch', () => {
    const broken = { metadataValid: false, rootValid: false, chainValid: false, contentValid: false, chainBrokenAt: 7 };
    expect(integrityHeadline('failed', broken)).toEqual({ finding: 'broken-chain', brokenAt: 7 });
  });

  it('names the very first event when the record is broken from the start', () => {
    expect(integrityHeadline('failed', { ...PASSED, chainValid: false, chainBrokenAt: 0 })).toEqual({
      finding: 'broken-chain',
      brokenAt: 0,
    });
  });

  it.each<[string, Partial<IntegrityEvidence>, IntegrityFinding]>([
    [
      'the submitted text is not what the record replays to',
      { chainValid: false, contentValid: false },
      'content-mismatch',
    ],
    ['the start of the record does not match', { metadataValid: false, rootValid: false }, 'root-mismatch'],
    ['only the attached information does not match', { metadataValid: false }, 'metadata-mismatch'],
    ['a connected record disagrees with itself elsewhere', { chainValid: false }, 'record-mismatch'],
    ['only the images do not match', { screenshotsTampered: 1 }, 'screenshot-mismatch'],
    ['only the binding to the problem package failed', {}, 'exam-mismatch'],
  ])('tells which check failed when %s', (_label, evidence, finding) => {
    expect(integrityHeadline('failed', { ...PASSED, ...evidence })).toEqual({ finding });
  });
});

describe('integrityHeadlineText', () => {
  it('puts the event number into the sentence of a broken record', () => {
    expect(integrityHeadlineText({ finding: 'broken-chain', brokenAt: 7 })).toContain('#7');
  });
});

describe('temporalHeadlineText', () => {
  it.each<[TemporalLevel, string]>([
    ['anchored', 'result.timeAnchored'],
    ['partial', 'result.timePartial'],
    ['unanchored', 'result.timeUnanchored'],
    ['exam-t0', 'result.timeExamT0'],
  ])('has a sentence of its own for %s', (temporal, key) => {
    expect(temporalHeadlineText(temporal, 'proven')).toBe(t(key));
    expect(t(key)).not.toBe(key);
  });

  it('says nothing about the time of a record that was not checked', () => {
    expect(temporalHeadlineText('unanchored', 'not-evaluated')).toBeNull();
  });
});
