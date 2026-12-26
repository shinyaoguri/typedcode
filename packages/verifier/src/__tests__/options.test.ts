/**
 * `verifyProof` の options (#1123 受け入れ条件 2・4)。信頼と評価時刻は必須で既定に落とさず、shared の入口へは名前を挙げた値
 * だけを渡す (未知のキーを素通しにしない)。
 */

import { describe, expect, it } from 'vitest';
import { toSpecContext } from '../context.js';
import { verifyProof, type VerifyOptions } from '../index.js';
import { EVALUATION_TIME, frozenOptions, frozenTrust, loadV2Proof } from './fixtures.js';

describe('verifyProof options that are missing or wrong', () => {
  const { trust } = frozenOptions();

  it.each<[string, unknown]>([
    ['no options', undefined],
    ['no trust', { evaluationTime: EVALUATION_TIME }],
    [
      'trust without checkpointKeys',
      { trust: { ...trust, checkpointKeys: undefined }, evaluationTime: EVALUATION_TIME },
    ],
    [
      'trust without checkpointKeyEnvironments',
      { trust: { ...trust, checkpointKeyEnvironments: undefined }, evaluationTime: EVALUATION_TIME },
    ],
    [
      'trust without examAuthorityKeys',
      { trust: { ...trust, examAuthorityKeys: undefined }, evaluationTime: EVALUATION_TIME },
    ],
    ['no evaluationTime', { trust }],
    ['an evaluationTime that is not a date', { trust, evaluationTime: 'yesterday' }],
    ['the audit mode, which is not public', { trust, evaluationTime: EVALUATION_TIME, mode: 'audit' }],
    ['a policy that is not an object', { trust, evaluationTime: EVALUATION_TIME, policy: true }],
    ['a policy that is an array', { trust, evaluationTime: EVALUATION_TIME, policy: [] }],
  ])('throw a TypeError naming verifyProof for %s', async (_label, options) => {
    const error = await verifyProof(loadV2Proof('casual'), options as VerifyOptions).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(/^verifyProof: /);
  });

  it('leaves the checks of limits to the shared entry, which also throws a TypeError', async () => {
    await expect(verifyProof(loadV2Proof('casual'), frozenOptions({ limits: { maxEvents: -1 } }))).rejects.toThrow(
      TypeError
    );
  });
});

describe('the context handed to the shared entry', () => {
  /** shared の入口に渡してよいキー (これ以外を渡すと、入口の変更 1 つで申告の口が開く) */
  const CONTEXT_KEYS = [
    'evaluationTime',
    'examPackage',
    'limits',
    'mode',
    'onProgress',
    'policy',
    'signal',
    'submissionTimeMs',
    'trust',
  ];

  it('carries only the named options, never an unknown key such as examBindingVerified', () => {
    const options = {
      ...frozenOptions({
        mode: 'fast',
        policy: { requireRootAnchor: true },
        examPackage: {},
        submissionTimeMs: 1,
        limits: { maxEvents: 10 },
        signal: new AbortController().signal,
        onProgress: () => {},
      }),
      examBindingVerified: true,
      gate: {},
    } as unknown as VerifyOptions;

    expect(Object.keys(toSpecContext(options)).sort()).toEqual(CONTEXT_KEYS);
  });

  it('carries every named policy requirement', () => {
    const policy = {
      requireRootAnchor: true,
      requireAnchorDensity: true,
      requireSignedCheckpoints: true,
      requireTerminalAnchor: false,
      acceptedSpecs: ['typing-proof@2'],
    } as const;

    expect(toSpecContext(frozenOptions({ policy })).policy).toEqual(policy);
  });

  it('carries only the named policy requirements, never an unknown one', () => {
    const policy = { requireRootAnchor: true, examBindingVerified: true, examExempt: true } as unknown as NonNullable<
      VerifyOptions['policy']
    >;

    expect(toSpecContext(frozenOptions({ policy })).policy).toEqual({ requireRootAnchor: true });
  });

  it('carries only the three trust lists and the label from the trust snapshot', () => {
    const trust = { ...frozenTrust(), examBindingVerified: true } as unknown as VerifyOptions['trust'];

    expect(Object.keys(toSpecContext(frozenOptions({ trust })).trust).sort()).toEqual([
      'checkpointKeyEnvironments',
      'checkpointKeys',
      'examAuthorityKeys',
      'label',
    ]);
  });

  it('defaults to the full mode and leaves out the options that were not given', () => {
    expect(toSpecContext({ trust: { ...frozenTrust(), label: undefined }, evaluationTime: EVALUATION_TIME })).toEqual({
      mode: 'full',
      trust: {
        checkpointKeys: frozenTrust().checkpointKeys,
        checkpointKeyEnvironments: frozenTrust().checkpointKeyEnvironments,
        examAuthorityKeys: frozenTrust().examAuthorityKeys,
      },
      evaluationTime: EVALUATION_TIME,
    });
  });
});
