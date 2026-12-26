/**
 * `projectSpecResult` の写し方の規則 (#942)。新仕様の結果を legacy の `FullVerificationResult` の形へ写すときに、
 * legacy より甘くしないこと (不変条件 15): `pass` 以外を成功に数えない・問題束縛を除く `fail` を 1 つでも落とす・
 * post-hoc の照合が無い署名 cp で時刻アンカー層を上げない。
 *
 * 入力は凍結 proof (読むだけ。作り直さない) を本物の検証器に通した結果で、規則ごとに検査の状態だけを書き換えて写す。
 * verify-cli と verify (web) は同じ関数を呼ぶので、アプリ側の写しの一致は `specWebCliParity.test.ts` (verify) が固定する。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  describeCheckCode,
  projectSpecResult,
  unsupportedLayer,
  verifyProofBySpec,
  type CheckpointPublicKey,
  type SpecCheck,
  type SpecChecks,
  type SpecVerificationResult,
  type TypingProofV2Detail,
} from '../index.js';
import { frozenContext } from './fixtures/frozenProofFixtures.js';

// happy-dom の URL は file: を扱えないので、パスは node:path で組み立てる
const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'frozen-proofs', 'typing-proof-2');

function load<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), 'utf-8')) as T;
}

interface Verified {
  proof: unknown;
  events: ReadonlyArray<{ inputType?: string | null }>;
  spec: SpecVerificationResult;
}

async function verifyFrozen(name: 'casual' | 'session'): Promise<Verified> {
  const proof = load<{ proof: { events: Verified['events'] } }>(`${name}.proof.json`);
  const spec = await verifyProofBySpec(proof, {
    mode: 'fast',
    trust: {
      checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
      checkpointKeys: [load<CheckpointPublicKey>('checkpoint-key.json')],
      examAuthorityKeys: [],
    },
    evaluationTime: load<{ evaluationTime: string }>('expected.json').evaluationTime,
  });
  return { proof, events: proof.proof.events, spec };
}

/** 検査 1 つの状態 (と code) だけを書き換えた結果 */
function withCheck(
  base: Verified,
  name: keyof SpecChecks,
  status: SpecCheck['status'],
  code?: SpecCheck['code']
): Verified {
  const check: SpecCheck = code === undefined ? { status } : { status, code };
  return { ...base, spec: { ...base.spec, checks: { ...base.spec.checks, [name]: check } } };
}

const project = (input: Verified) => projectSpecResult(input);

// casual: 署名 cp も token も無い。session: 署名 cp と token が通る (post-hoc の照合あり)。どちらも fast
let casual: Verified;
let session: Verified;

beforeAll(async () => {
  casual = await verifyFrozen('casual');
  session = await verifyFrozen('session');
});

describe('projectSpecResult: success is only counted from pass', () => {
  it('projects an honest typing-proof@2 result as valid and intact', () => {
    const { result } = project(casual);
    expect({ valid: result.valid, integrityValid: result.integrityValid }).toEqual({
      valid: true,
      integrityValid: true,
    });
  });

  it.each(['structure', 'metadata', 'root', 'chain', 'finalHash', 'content'] as const)(
    'does not count a %s check left as not-checked as success',
    (name) => {
      const { result } = project(withCheck(casual, name, 'not-checked'));
      expect({ valid: result.valid, integrityValid: result.integrityValid }).toEqual({
        valid: false,
        integrityValid: false,
      });
    }
  );

  it.each(['declarations', 'checkpoints'] as const)(
    'does not count a %s check left as not-checked as success, even though not-applicable counts',
    (name) => {
      const { result } = project(withCheck(casual, name, 'not-checked'));
      expect(result.integrityValid).toBe(false);
    }
  );

  it.each(['declarations', 'checkpoints'] as const)(
    'counts a not-applicable %s check as success, as legacy does when there is nothing to check',
    (name) => {
      const { result } = project(withCheck(casual, name, 'not-applicable'));
      expect(result.integrityValid).toBe(true);
    }
  );

  it('keeps the chain valid when fast mode leaves PoSW not recomputed, and says so', () => {
    const { result } = project({ ...casual, spec: { ...casual.spec, limitations: ['posw-not-recomputed'] } });
    expect({ chainValid: result.chainValid, poswSkipped: result.poswSkipped }).toEqual({
      chainValid: true,
      poswSkipped: true,
    });
  });
});

describe('projectSpecResult: integrityValid', () => {
  it('drops integrityValid when a check outside metadata and chain fails', () => {
    const { result } = project(withCheck(session, 'signedCheckpoints', 'fail', 'signed-checkpoint-invalid'));
    expect(result.integrityValid).toBe(false);
  });

  it('does not drop integrityValid for a failed problem binding, as legacy integrityValid excludes it', () => {
    const { result } = project(withCheck(casual, 'problemBinding', 'fail', 'exam-binding-invalid'));
    expect(result.integrityValid).toBe(true);
  });

  it('drops valid for a failed problem binding', () => {
    const { result } = project(withCheck(casual, 'problemBinding', 'fail', 'exam-binding-invalid'));
    expect(result.valid).toBe(false);
  });

  it('drops valid but not integrityValid when the acceptance policy is violated', () => {
    const violated: Verified = {
      ...casual,
      spec: {
        ...casual.spec,
        acceptance: {
          ...casual.spec.acceptance,
          evaluated: true,
          violations: [{ code: 'signed-checkpoints-missing', message: 'fixed policy message' }],
        },
      },
    };
    const { result } = project(violated);
    expect({ valid: result.valid, integrityValid: result.integrityValid }).toEqual({
      valid: false,
      integrityValid: true,
    });
  });
});

describe('projectSpecResult: inputs the spec verifier could not take', () => {
  it('fails an input the spec verifier could not take, naming the verifier given by the app', () => {
    const unsupported: Verified = {
      ...casual,
      spec: { ...casual.spec, support: { status: 'unsupported', code: 'kind-not-registered' } },
    };
    const { result, support } = projectSpecResult(unsupported, { verifierName: 'verify-cli' });
    expect({
      support,
      valid: result.valid,
      errorMessage: result.errorMessage,
    }).toEqual({
      support: { status: 'unsupported', code: 'kind-not-registered' },
      valid: false,
      errorMessage:
        'Unsupported proof spec (kind / specVersion is not registered in this verifier; use an up-to-date verify-cli)',
    });
  });

  it.each([
    ['an unregistered version', '2.0.0', 'Unsupported proof version 2.0.0 (this verify-cli has no verification rules'],
    ['a malformed version', 'x\n✓ Verification PASSED', 'Proof version is missing or not in MAJOR.MINOR.PATCH form'],
    ['no version', undefined, 'Proof version is missing or not in MAJOR.MINOR.PATCH form'],
  ])('names the version problem of a proof with %s without quoting the raw value', async (_label, version, message) => {
    const proof = { version, proof: { events: [] } };
    const spec = await verifyProofBySpec(proof, frozenContext());
    const { result } = projectSpecResult({ proof, events: [], spec }, { verifierName: 'verify-cli' });
    expect(result.errorMessage).toContain(message);
    expect(result.errorMessage).not.toContain('PASSED');
  });

  it('never echoes an ill-formed self-declared version into the error message', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const proof = { version: hostile, proof: { events: [] } };
    const spec = await verifyProofBySpec(proof, frozenContext());
    const { result } = projectSpecResult({ proof, events: [], spec }, { verifierName: 'verify-cli' });
    expect(result.errorMessage).toContain('Proof version is missing or not in MAJOR.MINOR.PATCH form');
    expect(result.errorMessage).not.toContain('<img');
  });

  it('leaves every check of an input that was not evaluated unsuccessful, and claims no signed checkpoint', async () => {
    const proof = { version: '1.0.0', proof: { events: [] } };
    const spec = await verifyProofBySpec(proof, frozenContext());
    const { result } = projectSpecResult({ proof, events: [], spec });
    expect({
      valid: result.valid,
      integrityValid: result.integrityValid,
      metadataValid: result.metadataValid,
      rootValid: result.rootValid,
      chainValid: result.chainValid,
      finalHashValid: result.finalHashValid,
      contentValid: result.contentValid,
      checkpointValid: result.checkpointValid,
      rootAnchored: result.rootAnchored,
      signedAnchored: result.signedCheckpoints?.anchored,
      policyEvaluated: result.policy.evaluated,
    }).toEqual({
      valid: false,
      integrityValid: false,
      metadataValid: false,
      rootValid: false,
      chainValid: false,
      finalHashValid: false,
      contentValid: false,
      checkpointValid: false,
      rootAnchored: false,
      signedAnchored: false,
      policyEvaluated: false,
    });
  });
});

describe('unsupportedLayer', () => {
  it('counts only a legacy proof of a supported version with a broken structure as metadata', () => {
    expect([
      unsupportedLayer({ status: 'unsupported', declared: { version: '1.0.0' }, code: 'version-not-registered' }),
      unsupportedLayer({ status: 'malformed', code: 'version-missing' }),
      unsupportedLayer({
        status: 'malformed',
        declared: { kind: 'typing-proof', specVersion: 2 },
        code: 'structure-invalid',
      }),
      unsupportedLayer({ status: 'malformed', declared: { version: '1.2.0' }, code: 'structure-invalid' }),
    ]).toEqual(['version', 'version', 'version', 'metadata']);
  });
});

describe('projectSpecResult: signed checkpoints and the timeline cap', () => {
  it('carries the post-hoc comparison of passing signed checkpoints over, so the timeline is not capped', () => {
    const projection = project(session);
    expect({
      postHocSuspected: projection.result.signedCheckpoints?.temporal?.postHocSuspected,
      postHocUnchecked: projection.postHocUnchecked,
    }).toEqual({ postHocSuspected: false, postHocUnchecked: false });
  });

  it('caps the timeline when passing signed checkpoints come without a post-hoc comparison', () => {
    const detail = session.spec.detail as TypingProofV2Detail;
    const withoutTemporal: Verified = {
      ...session,
      spec: {
        ...session.spec,
        detail: { ...detail, signedCheckpoints: { ...detail.signedCheckpoints!, temporal: null } },
      },
    };
    expect(project(withoutTemporal).postHocUnchecked).toBe(true);
  });

  it('does not cap the timeline of a proof without signed checkpoints, which cannot be anchored anyway', () => {
    expect(project(casual).postHocUnchecked).toBe(false);
  });

  it('does not cap the timeline when the signed checkpoints failed, which already leaves it unanchored', () => {
    const projection = project(withCheck(session, 'signedCheckpoints', 'fail', 'signed-checkpoint-invalid'));
    expect(projection.postHocUnchecked).toBe(false);
  });

  it('treats signed checkpoints left as not-checked as present but untrusted (fail-closed)', () => {
    const { result } = project(withCheck(session, 'signedCheckpoints', 'not-checked'));
    expect({ valid: result.signedCheckpoints?.valid, anchored: result.signedCheckpoints?.anchored }).toEqual({
      valid: false,
      anchored: true,
    });
  });
});

describe('describeCheckCode', () => {
  it('describes a known check code with its fixed sentence', () => {
    expect(describeCheckCode('final-hash-mismatch')).toBe('the final hash does not match the verified chain');
  });

  it('falls back to a fixed sentence when the check carries no code', () => {
    expect(describeCheckCode(undefined)).toBe('verification failed');
  });
});
