// @vitest-environment happy-dom
/**
 * PoSW カードが、検証器の返した検査の結果を超えることを言わない (#1185)。
 *
 * 凍結 proof とその書き換えを、タブを開くときと同じ順 (検証 → `buildResultData` → `ResultPanel`) で通して DOM を見る。
 * 同じ proof の verify-cli の行は `verify-cli/src/__tests__/cliSpecV1.test.ts`、両者の一致は `specWebCliParity.test.ts`。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { t } from '../../i18n/index.js';
import { runProofVerification } from '../../services/proofVerification.js';
import { buildResultData } from '../../services/ResultDataService.js';
import { TrustCalculator } from '../../services/TrustCalculator.js';
import type { ProofFile, VerificationMode, VerifyTabState } from '../../types.js';
import { ResultPanel } from '../ResultPanel.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const FROZEN_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../shared/src/__tests__/fixtures/frozen-proofs'
);
const V1 = 'typing-proof-1/casual.proof.json';
const V2 = 'typing-proof-2/casual.proof.json';
const LEGACY = 'casual-anchored.proof.json';

type Posw = { iterations: number; intermediateHash: string };

const load = (name: string): ProofFile => JSON.parse(readFileSync(join(FROZEN_DIR, name), 'utf-8')) as ProofFile;

/** typing-proof@1 の凍結 proof の、最初のイベントの PoSW だけを書き換えたコピー */
function withFirstPosw(overrides: Partial<Posw>): ProofFile {
  const proof = load(V1);
  Object.assign(proof.proof.events[0]!.posw as Posw, overrides);
  return proof;
}

let panel: ResultPanel;

beforeEach(() => {
  mountVerifyIndexHtml();
  panel = new ResultPanel();
});

afterEach(() => {
  panel.stopProgressTimer();
});

async function open(proof: ProofFile, mode: VerificationMode): Promise<void> {
  const verificationResult = await runProofVerification(proof, { mode, evaluationTime: '2026-12-21T00:00:00.000Z' });
  const tab = { filename: 'main_proof.json', language: 'python', proofData: proof, verificationResult };
  const data = buildResultData(tab as unknown as VerifyTabState)!;
  panel.render({ ...data, trustResult: TrustCalculator.calculate(verificationResult, undefined) });
}

const el = (id: string): HTMLElement => document.getElementById(id)!;
/** アイコンとバッジの色 (どちらも同じ状態のクラス) */
const colours = (): string[] =>
  [el('posw-icon'), el('posw-badge')].map(
    (node) => ['success', 'warning', 'error', 'pending'].find((state) => node.classList.contains(state)) ?? 'none'
  );
const iterations = (): string => el('posw-iterations').textContent!;

describe('the PoSW card of a verified typing proof (#1185)', () => {
  it('is a success only after every PoSW was recomputed and matched', async () => {
    await open(load(V1), 'full');

    expect(colours()).toEqual(['success', 'success']);
    expect(el('posw-badge').textContent).toBe(t('result.poswFull'));
    expect(el('card-posw').dataset.poswCheck).toBe('pass');
  }, 60_000);

  it('is neither a success nor a failure when verification stopped before the recomputation', async () => {
    await open(withFirstPosw({ iterations: 999 }), 'full');

    expect(colours()).toEqual(['pending', 'pending']);
    expect(el('posw-badge').textContent).toBe(t('result.poswNotReached'));
    expect(el('card-posw').dataset.poswCheck).toBe('not-reached');
  });

  it('is a failure when a recomputed PoSW does not match', async () => {
    await open(withFirstPosw({ intermediateHash: '0'.repeat(64) }), 'full');

    expect(colours()).toEqual(['error', 'error']);
    expect(el('posw-badge').textContent).toBe(t('result.poswFailed'));
    expect(el('card-posw').dataset.poswCheck).toBe('fail');
  });

  it.each([
    ['an untouched proof', () => load(V1)],
    ['a proof whose chain is rejected', () => withFirstPosw({ iterations: 999 })],
  ])('is skipped in fast mode for %s', async (_label, proof) => {
    await open(proof(), 'fast');

    expect(colours()).toEqual(['warning', 'warning']);
    expect(el('posw-badge').textContent).toBe(t('result.poswSkipped'));
    expect(el('card-posw').dataset.poswCheck).toBe('skipped');
  });

  it.each<VerificationMode>(['full', 'fast'])(
    'is neither a success nor a failure in %s mode when the spec has no PoSW',
    async (mode) => {
      await open(load(V2), mode);

      expect(colours()).toEqual(['pending', 'pending']);
      expect(el('posw-badge').textContent).toBe(t('result.poswNone'));
      expect(el('card-posw').dataset.poswCheck).toBe('not-applicable');
      expect(iterations()).toBe('-');
    }
  );

  it('stays not evaluated when no check was run', async () => {
    const proof = load(V1) as ProofFile & { specVersion: number };
    proof.specVersion = 3;
    await open(proof, 'full');

    expect(colours()).toEqual(['pending', 'pending']);
    expect(el('posw-badge').textContent).toBe(t('assurance.notEvaluated'));
    expect(el('card-posw').hasAttribute('data-posw-check')).toBe(false);
    expect(iterations()).toBe('-');
  });

  it.each([
    ['typing-proof@1', V1, '1,000'],
    ['legacy 1.2.0', LEGACY, '10,000'],
  ])('shows the iteration count that %s defines', async (_spec, name, expected) => {
    await open(load(name), 'fast');

    expect(iterations()).toBe(expected);
  });

  it('never shows the iteration count an event declares when it differs from the spec', async () => {
    await open(withFirstPosw({ iterations: 999 }), 'full');

    expect(iterations()).toBe('1,000');
    expect(el('card-posw').textContent).not.toContain('999');
  });

  it('leaves no PoSW state behind while the next file is being verified', async () => {
    await open(load(V1), 'fast');
    panel.startProgress('next_proof.json');

    expect(el('card-posw').hasAttribute('data-posw-check')).toBe(false);
  });
});

describe('the verification method of the hash chain card (#1185)', () => {
  it.each<VerificationMode>(['full', 'fast', 'audit'])('names the %s mode the proof was verified in', async (mode) => {
    await open(load(V2), mode);

    expect(el('chain-method').textContent).toBe(mode);
  });

  it('names no mode when no check was run', async () => {
    const proof = load(V1) as ProofFile & { specVersion: number };
    proof.specVersion = 3;
    await open(proof, 'full');

    expect(el('chain-method').textContent).toBe('-');
  });
});
