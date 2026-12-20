/**
 * typing-proof@2 で形を決めたイベントの `data` (#1140、system-spec §4.12、ADR-0069 決定 3・5・6・9)。
 *
 * event の hash (`computeEventHashV2`) の入口で確かめる: 形の合わない `data` を持つイベントは hash を計算できない。
 */

import { describe, expect, it } from 'vitest';
import { computeEventHashV2, truncateRecordedTextV2 } from '../specs/typingProofV2/index.js';
import {
  EVENT_DATA,
  HEX_B,
  SEB_PAYLOAD,
  envelopeOf,
  expectedHash,
  plainEvent,
  rejectionOf,
  withField,
  withoutKey,
} from './specV2Samples.js';

const TYPES = Object.keys(EVENT_DATA);
const rejection = (type: string, data: unknown) => rejectionOf(() => computeEventHashV2(plainEvent(type, data)));
const fieldInvalid = (path: string) => ({ code: 'field-invalid', path });

// ============================================================================
// 全部の型に共通の規則
// ============================================================================

describe('events whose data shape is fixed by typing-proof@2', () => {
  it.each(TYPES)('hashes a well-formed %s', (type) => {
    const event = plainEvent(type, EVENT_DATA[type]);
    expect(computeEventHashV2(event)).toBe(expectedHash('typedcode:typing-proof@2:event', event));
  });

  it.each(TYPES)('rejects %s with an extra data key', (type) => {
    expect(rejection(type, { ...EVENT_DATA[type], note: 'x' })).toEqual({ code: 'key-set-mismatch', path: 'data' });
  });

  it.each(TYPES.flatMap((type) => Object.keys(EVENT_DATA[type]!).map((key) => [type, key] as const)))(
    'rejects %s without data.%s',
    (type, key) => {
      expect(rejection(type, withoutKey(EVENT_DATA[type]!, key))).toEqual({ code: 'key-set-mismatch', path: 'data' });
    }
  );

  it.each(TYPES)('rejects %s without data', (type) => {
    expect(rejection(type, null)).toEqual({ code: 'not-an-object', path: 'data' });
  });

  it.each(
    TYPES.filter((type) => type !== 'environmentProbe').flatMap((type) =>
      [
        ['inputType', 'insertText'],
        ['rangeOffset', 0],
        ['rangeLength', 0],
        ['range', {}],
      ].map(([key, value]) => [type, key as string, value] as const)
    )
  )('rejects %s with a non-null %s', (type, key, value) => {
    const event = { ...plainEvent(type, EVENT_DATA[type]), [key]: value };
    expect(rejectionOf(() => computeEventHashV2(event))).toEqual(fieldInvalid(key));
  });

  it('leaves the data of other event types to their readers', () => {
    expect(rejection('focusChange', { anything: 1 })).toBe('accepted');
  });
});

// ============================================================================
// 検索と置換
// ============================================================================

describe('searchPerformed and replacePerformed data', () => {
  const replace = EVENT_DATA.replacePerformed!;

  it.each(
    ['searchPerformed', 'replacePerformed'].flatMap((type) =>
      ['regex', 'matchCase', 'wholeWord'].map((key) => [type, key] as const)
    )
  )('rejects %s whose %s is not a boolean', (type, key) => {
    expect(rejection(type, { ...EVENT_DATA[type], [key]: 'true' })).toEqual(fieldInvalid(`data.${key}`));
  });

  it.each(['typed', 'pasted', 'internal', 'mixed', 'unknown'])('accepts the query source %s', (querySource) => {
    expect(rejection('searchPerformed', { ...EVENT_DATA.searchPerformed, querySource })).toBe('accepted');
  });

  it.each([
    ['searchPerformed', 'querySource'],
    ['replacePerformed', 'querySource'],
    ['replacePerformed', 'replacementSource'],
  ])('rejects %s whose %s is null', (type, key) => {
    expect(rejection(type, { ...EVENT_DATA[type], [key]: null })).toEqual(fieldInvalid(`data.${key}`));
  });

  it('rejects an unknown query source', () => {
    expect(rejection('searchPerformed', { ...EVENT_DATA.searchPerformed, querySource: 'clipboard' })).toEqual(
      fieldInvalid('data.querySource')
    );
  });

  it('rejects a preserveCase that is not a boolean', () => {
    expect(rejection('replacePerformed', { ...replace, preserveCase: 1 })).toEqual(fieldInvalid('data.preserveCase'));
  });

  it.each([-1, 0.5, null])('rejects the group %s', (group) => {
    expect(rejection('replacePerformed', { ...replace, group })).toEqual(fieldInvalid('data.group'));
  });

  it('accepts an empty replacement (a replacement that deletes)', () => {
    expect(rejection('replacePerformed', { ...replace, replacement: { text: '', length: 0 } })).toBe('accepted');
  });

  it.each([1, 1000, null])('accepts the match count %s', (matchCount) => {
    expect(rejection('replacePerformed', { ...replace, matchCount })).toBe('accepted');
  });

  it.each([0, -1, 1.5, '2'])('rejects the match count %s', (matchCount) => {
    expect(rejection('replacePerformed', { ...replace, matchCount })).toEqual(fieldInvalid('data.matchCount'));
  });
});

describe('recorded search and replacement text', () => {
  const withQuery = (query: unknown) => ({ ...EVENT_DATA.searchPerformed, query });

  it.each([
    ['a string', 'count', { code: 'not-an-object', path: 'data.query' }],
    ['text without a length', { text: 'count' }, { code: 'key-set-mismatch', path: 'data.query' }],
    ['an extra key', { text: 'count', length: 5, truncated: false }, { code: 'key-set-mismatch', path: 'data.query' }],
    ['a non-string text', { text: 5, length: 5 }, fieldInvalid('data.query.text')],
    ['a negative length', { text: '', length: -1 }, fieldInvalid('data.query.length')],
    ['a length longer than a short text', { text: 'count', length: 6 }, fieldInvalid('data.query.length')],
    ['a length shorter than the text', { text: 'count', length: 4 }, fieldInvalid('data.query.length')],
    ['1,001 characters of text', { text: 'x'.repeat(1001), length: 1001 }, fieldInvalid('data.query.length')],
    ['a text cut too short', { text: 'x'.repeat(998), length: 1500 }, fieldInvalid('data.query.length')],
    ['a cut text whose original fits', { text: 'x'.repeat(999), length: 1000 }, fieldInvalid('data.query.length')],
    ['a lone surrogate', { text: 'a\ud83d', length: 2 }, { code: 'lone-surrogate', path: '$[1].data.query.text' }],
  ])('rejects a query with %s', (_name, query, expected) => {
    expect(rejection('searchPerformed', withQuery(query))).toEqual(expected);
  });

  it('applies the same rule to the replacement', () => {
    const data = { ...EVENT_DATA.replacePerformed, replacement: { text: 'x'.repeat(1001), length: 1001 } };
    expect(rejection('replacePerformed', data)).toEqual(fieldInvalid('data.replacement.length'));
  });
});

describe('truncateRecordedTextV2', () => {
  const EMOJI = '😀'; // UTF-16 で 2 単位

  it.each([
    ['keeps an empty string', '', '', 0],
    ['keeps 1,000 characters whole', 'x'.repeat(1000), 'x'.repeat(1000), 1000],
    ['cuts 1,001 characters to 1,000 and keeps the original length', 'x'.repeat(1001), 'x'.repeat(1000), 1001],
    [
      'cuts one unit earlier when the 1,000th unit is the first half of a pair',
      `${'x'.repeat(999)}${EMOJI}y`,
      'x'.repeat(999),
      1002,
    ],
    [
      'keeps a pair that ends exactly at the 1,000th unit',
      `${'x'.repeat(998)}${EMOJI}y`,
      `${'x'.repeat(998)}${EMOJI}`,
      1001,
    ],
    [
      'keeps a pair that straddles the limit of a text exactly as long as the limit',
      `${'x'.repeat(998)}${EMOJI}`,
      `${'x'.repeat(998)}${EMOJI}`,
      1000,
    ],
  ])('%s', (_name, value, text, length) => {
    expect(truncateRecordedTextV2(value)).toEqual({ text, length });
  });

  it.each([
    ['first (U+10000)', '\u{10000}'],
    ['last (U+10FFFF)', '\u{10ffff}'],
  ])('keeps the %s surrogate pair together', (_name, pair) => {
    expect(truncateRecordedTextV2(`${'x'.repeat(999)}${pair}`).text).toBe('x'.repeat(999));
  });

  it.each([
    ['a lone high surrogate before a letter', '\ud83dy'],
    ['a lone high surrogate before U+E000', '\ud83d\ue000'],
    ['a letter before a lone low surrogate', 'x\ude00'],
    ['U+E000 before a lone low surrogate', '\ue000\ude00'],
  ])('cuts at 1,000 when the limit falls between %s (there is no pair to keep together)', (_name, units) => {
    expect(truncateRecordedTextV2(`${'x'.repeat(999)}${units}`).text).toHaveLength(1000);
  });

  it.each([
    ['a short string', 'count'],
    ['1,000 characters', 'x'.repeat(1000)],
    ['1,500 characters', 'x'.repeat(1500)],
    ['a pair across the limit', `${'x'.repeat(999)}${EMOJI}`],
  ])('returns a text that the event check accepts for %s', (_name, value) => {
    const data = { ...EVENT_DATA.searchPerformed, query: truncateRecordedTextV2(value) };
    expect(rejection('searchPerformed', data)).toBe('accepted');
  });
});

// ============================================================================
// 撮影・受領・環境・SEB
// ============================================================================

describe('screenshotFailed data', () => {
  const data = EVENT_DATA.screenshotFailed!;

  it.each(['frame-unavailable', 'encode-failed', 'share-ended', 'other'])('accepts the reason %s', (reason) => {
    expect(rejection('screenshotFailed', { ...data, reason })).toBe('accepted');
  });

  it('rejects a free-form reason', () => {
    expect(rejection('screenshotFailed', { ...data, reason: 'NotAllowedError: denied' })).toEqual(
      fieldInvalid('data.reason')
    );
  });

  it('accepts a capture type added after the spec was frozen', () => {
    expect(rejection('screenshotFailed', { ...data, captureType: 'somethingNew' })).toBe('accepted');
  });

  it.each([null, '', 'x'.repeat(201)])('rejects the capture type %s', (captureType) => {
    expect(rejection('screenshotFailed', { ...data, captureType })).toEqual(fieldInvalid('data.captureType'));
  });
});

describe('checkpointReceived data', () => {
  it.each([-1, 0.5, '0'])('rejects the checkpoint index %s', (checkpointIndex) => {
    expect(rejection('checkpointReceived', { checkpointIndex, envelopeHash: HEX_B })).toEqual(
      fieldInvalid('data.checkpointIndex')
    );
  });

  it.each([HEX_B.toUpperCase(), HEX_B.slice(1), null])('rejects the envelope hash %s', (envelopeHash) => {
    expect(rejection('checkpointReceived', { checkpointIndex: 0, envelopeHash })).toEqual(
      fieldInvalid('data.envelopeHash')
    );
  });
});

describe('environmentProbe data', () => {
  const data = EVENT_DATA.environmentProbe!;

  it.each(['start', 'resume', 'visible', 'periodic'])('accepts the trigger %s', (trigger) => {
    expect(rejection('environmentProbe', { ...data, trigger })).toBe('accepted');
  });

  it('accepts a failed probe whose webdriver is unknown', () => {
    expect(rejection('environmentProbe', { ...data, status: 'failed', webdriver: null })).toBe('accepted');
  });

  it('accepts the names of the automation globals it found', () => {
    expect(rejection('environmentProbe', { ...data, automationGlobals: ['__playwright', 'cdc_x'] })).toBe('accepted');
  });

  it('accepts an editor-assist declaration', () => {
    const editorAssist = { schema: 'editor-assist/1', quickSuggestions: true };
    expect(rejection('environmentProbe', { ...data, editorAssist })).toBe('accepted');
  });

  it.each([
    ['an unknown trigger', { trigger: 'focus' }, fieldInvalid('data.trigger')],
    ['an unknown status', { status: 'skipped' }, fieldInvalid('data.status')],
    ['a string webdriver', { webdriver: 'false' }, fieldInvalid('data.webdriver')],
    ['a non-array automationGlobals', { automationGlobals: 'cdc_x' }, fieldInvalid('data.automationGlobals')],
    ['a non-string automation global', { automationGlobals: ['cdc_x', 1] }, fieldInvalid('data.automationGlobals')],
    ['a string editorAssist', { editorAssist: 'on' }, { code: 'not-an-object', path: 'data.editorAssist' }],
  ])('rejects %s', (_name, changes, expected) => {
    expect(rejection('environmentProbe', { ...data, ...changes })).toEqual(expected);
  });
});

describe('sebAttestation data', () => {
  const withPayload = (changes: object) => envelopeOf({ ...SEB_PAYLOAD, ...changes });

  it('accepts a browser exam key hash', () => {
    expect(rejection('sebAttestation', withPayload({ browserExamKeyHash: HEX_B }))).toBe('accepted');
  });

  it.each(Object.keys(SEB_PAYLOAD).filter((key) => !['kind', 'specVersion', 'proofSpec'].includes(key)))(
    'rejects a payload without %s',
    (key) => {
      expect(rejection('sebAttestation', envelopeOf(withoutKey(SEB_PAYLOAD, key)))).toEqual({
        code: 'key-set-mismatch',
        path: 'payload',
      });
    }
  );

  it.each([
    ['another kind', { kind: 'session-token' }, { code: 'kind-mismatch', path: 'payload.kind' }],
    ['specVersion 2', { specVersion: 2 }, { code: 'spec-version-mismatch', path: 'payload.specVersion' }],
    ['typing-proof@1', { proofSpec: 'typing-proof@1' }, { code: 'proof-spec-mismatch', path: 'payload.proofSpec' }],
    ['an extra key', { expectedConfigKey: HEX_B }, { code: 'key-set-mismatch', path: 'payload' }],
    ['a sessionId with a colon', { sessionId: 'a:b' }, fieldInvalid('payload.sessionId')],
    ['a short chainHash', { chainHash: 'ab' }, fieldInvalid('payload.chainHash')],
    ['an empty url', { url: '' }, fieldInvalid('payload.url')],
    ['a 2,049-character url', { url: 'u'.repeat(2049) }, fieldInvalid('payload.url')],
    ['an empty nonce', { nonce: '' }, fieldInvalid('payload.nonce')],
    ['a null configKeyHash', { configKeyHash: null }, fieldInvalid('payload.configKeyHash')],
    ['a short browserExamKeyHash', { browserExamKeyHash: 'ab' }, fieldInvalid('payload.browserExamKeyHash')],
    ['an unparsable serverTimestamp', { serverTimestamp: 'now' }, fieldInvalid('payload.serverTimestamp')],
    ['an empty environment', { environment: '' }, fieldInvalid('payload.environment')],
    ['an uppercase environment', { environment: 'Production' }, fieldInvalid('payload.environment')],
    ['an environment starting with a digit', { environment: '1beta' }, fieldInvalid('payload.environment')],
    ['a 65-character environment', { environment: 'e'.repeat(65) }, fieldInvalid('payload.environment')],
    ['a null environment', { environment: null }, fieldInvalid('payload.environment')],
  ])('rejects a payload with %s', (_name, changes, expected) => {
    expect(rejection('sebAttestation', withPayload(changes))).toEqual(expected);
  });

  it.each(['production', 'staging', 'development', 'beta', 'e'.repeat(64)])(
    'accepts the environment %s without knowing the list of key environments',
    (environment) => {
      expect(rejection('sebAttestation', withPayload({ environment }))).toBe('accepted');
    }
  );

  it('rejects an envelope whose payload is not an object', () => {
    expect(rejection('sebAttestation', envelopeOf('payload'))).toEqual({ code: 'not-an-object', path: 'payload' });
  });

  it.each([
    ['signature', 'zz', fieldInvalid('data.signature')],
    ['keyId', '', fieldInvalid('data.keyId')],
    ['algorithm', 'Ed25519', fieldInvalid('data.algorithm')],
  ])('rejects an envelope with a broken %s', (key, value, expected) => {
    expect(rejection('sebAttestation', withField(EVENT_DATA.sebAttestation, key, value))).toEqual(expected);
  });
});
