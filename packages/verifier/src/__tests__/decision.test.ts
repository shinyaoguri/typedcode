/**
 * `decide` の規則 (#811 段階 E)。公式アプリの総合判定 (verify-cli の `valid`・verify の `isOverallValid`) と同じ結論になる
 * ように選んだ規則を、検査の組み合わせで直接固定する。アプリとの一致そのものは verify の一致テストが見る。
 */

import { describe, expect, it } from 'vitest';
import { decide, type DecisionInput } from '../decision.js';
import type { AcceptanceViolation, CheckName, Checks, CheckStatus } from '../types.js';

const PASS = { status: 'pass' } as const;
const NOT_APPLICABLE = { status: 'not-applicable' } as const;

/** 正直な proof の検査 (署名 cp も token も無く、試験でもない typing-proof@1 の形) */
function honestChecks(): Checks {
  return {
    structure: PASS,
    metadata: PASS,
    root: PASS,
    chain: PASS,
    posw: PASS,
    finalHash: PASS,
    content: PASS,
    checkpoints: PASS,
    signedCheckpoints: NOT_APPLICABLE,
    sessionAnchor: NOT_APPLICABLE,
    problemBinding: NOT_APPLICABLE,
    declarations: PASS,
  };
}

function input(overrides: Partial<Checks> = {}, violations: AcceptanceViolation[] = []): DecisionInput {
  return {
    support: { status: 'supported', spec: 'typing-proof@1' },
    checks: { ...honestChecks(), ...overrides },
    acceptance: {
      applied: {
        requireRootAnchor: false,
        requireAnchorDensity: false,
        requireSignedCheckpoints: false,
        requireTerminalAnchor: false,
        acceptedSpecs: ['legacy-typing-proof@1.2.0', 'typing-proof@1'],
      },
      evaluated: true,
      violations,
    },
  };
}

const NO_PACKAGE = { examPackageProvided: false };
const WITH_PACKAGE = { examPackageProvided: true };

describe('decide', () => {
  it('accepts a supported proof whose checks all pass or do not apply', () => {
    expect(decide(input(), NO_PACKAGE)).toEqual({ decision: 'accepted', reasons: [] });
  });

  it('rejects with every failed check, in the failure order, with their codes', () => {
    const result = decide(
      input({
        content: { status: 'fail', code: 'content-mismatch' },
        root: { status: 'fail', code: 'root-mismatch' },
        problemBinding: { status: 'fail', code: 'exam-binding-invalid' },
      }),
      NO_PACKAGE
    );

    expect(result).toEqual({
      decision: 'rejected',
      reasons: [
        { source: 'check', check: 'root', status: 'fail', code: 'root-mismatch' },
        { source: 'check', check: 'content', status: 'fail', code: 'content-mismatch' },
        { source: 'check', check: 'problemBinding', status: 'fail', code: 'exam-binding-invalid' },
      ],
    });
  });

  it.each<CheckName>([
    'structure',
    'metadata',
    'root',
    'chain',
    'posw',
    'finalHash',
    'content',
    'checkpoints',
    'declarations',
    'signedCheckpoints',
    'sessionAnchor',
    'problemBinding',
  ])('rejects a failed %s check', (check) => {
    expect(decide(input({ [check]: { status: 'fail' } }), NO_PACKAGE)).toEqual({
      decision: 'rejected',
      reasons: [{ source: 'check', check, status: 'fail' }],
    });
  });

  it.each<[CheckName, CheckStatus]>([
    ['structure', 'not-checked'],
    ['metadata', 'not-checked'],
    ['root', 'not-checked'],
    ['chain', 'not-checked'],
    ['finalHash', 'not-checked'],
    ['content', 'not-checked'],
    ['content', 'not-applicable'],
  ])('rejects a required %s check that is %s even without a failure', (check, status) => {
    expect(decide(input({ [check]: { status } }), NO_PACKAGE)).toEqual({
      decision: 'rejected',
      reasons: [{ source: 'check', check, status: 'not-checked' }],
    });
  });

  it.each<CheckName>(['checkpoints', 'declarations'])('rejects %s that were not checked', (check) => {
    expect(decide(input({ [check]: { status: 'not-checked' } }), NO_PACKAGE)).toEqual({
      decision: 'rejected',
      reasons: [{ source: 'check', check, status: 'not-checked' }],
    });
  });

  it.each<CheckName>(['checkpoints', 'declarations'])('accepts %s that do not apply', (check) => {
    expect(decide(input({ [check]: NOT_APPLICABLE }), NO_PACKAGE).decision).toBe('accepted');
  });

  it.each<CheckName>(['posw', 'signedCheckpoints', 'sessionAnchor', 'problemBinding'])(
    'accepts a %s check that was not checked (fast mode, no evidence, no package)',
    (check) => {
      expect(decide(input({ [check]: { status: 'not-checked' } }), NO_PACKAGE).decision).toBe('accepted');
    }
  );

  it('lists only the failed checks when one failed, not the required checks left unchecked behind it', () => {
    const result = decide(
      input({ chain: { status: 'fail', code: 'hash-mismatch' }, finalHash: { status: 'not-checked' } }),
      NO_PACKAGE
    );

    expect(result.reasons).toEqual([{ source: 'check', check: 'chain', status: 'fail', code: 'hash-mismatch' }]);
  });

  it('rejects with the code of every acceptance violation', () => {
    const result = decide(
      input({}, [
        { code: 'signed-checkpoints-missing', message: 'm' },
        { code: 'terminal-anchor-missing', message: 'm', unsignedTailEvents: 3 },
      ]),
      NO_PACKAGE
    );

    expect(result).toEqual({
      decision: 'rejected',
      reasons: [
        { source: 'acceptance', code: 'signed-checkpoints-missing' },
        { source: 'acceptance', code: 'terminal-anchor-missing' },
      ],
    });
  });

  it('rejects an exam package given for a proof without an exam block', () => {
    expect(decide(input({ problemBinding: NOT_APPLICABLE }), WITH_PACKAGE)).toEqual({
      decision: 'rejected',
      reasons: [{ source: 'exam-package', code: 'proof-has-no-exam' }],
    });
  });

  it('rejects an exam package whose binding could not be checked', () => {
    expect(decide(input({ problemBinding: { status: 'not-checked' } }), WITH_PACKAGE)).toEqual({
      decision: 'rejected',
      reasons: [{ source: 'exam-package', code: 'binding-not-verified' }],
    });
  });

  it('accepts an exam package whose binding passed', () => {
    expect(decide(input({ problemBinding: PASS }), WITH_PACKAGE)).toEqual({ decision: 'accepted', reasons: [] });
  });

  it('does not repeat a failed binding as an exam-package reason', () => {
    expect(decide(input({ problemBinding: { status: 'fail' } }), WITH_PACKAGE).reasons).toEqual([
      { source: 'check', check: 'problemBinding', status: 'fail' },
    ]);
  });

  it('answers an unsupported proof with its support code, whatever its checks say', () => {
    const result = decide(
      { ...input(), support: { status: 'unsupported', code: 'version-not-registered' } },
      WITH_PACKAGE
    );

    expect(result).toEqual({
      decision: 'unsupported',
      reasons: [{ source: 'support', code: 'version-not-registered' }],
    });
  });

  it('falls back to structure-invalid when an unsupported result carries no code', () => {
    expect(decide({ ...input(), support: { status: 'malformed' } }, NO_PACKAGE)).toEqual({
      decision: 'unsupported',
      reasons: [{ source: 'support', code: 'structure-invalid' }],
    });
  });

  it('answers a proof over the limits as not evaluated', () => {
    expect(decide({ ...input(), notEvaluated: { code: 'max-events-exceeded' } }, WITH_PACKAGE)).toEqual({
      decision: 'not-evaluated',
      reasons: [{ source: 'not-evaluated', code: 'max-events-exceeded' }],
    });
  });
});
