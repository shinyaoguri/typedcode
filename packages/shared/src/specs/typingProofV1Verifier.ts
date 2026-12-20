/**
 * typing-proof@1 の検証器 (#914、system-spec §4.11 / §5.3 / §6.5)。
 *
 * 式は段階 A の純関数 (`specs/typingProofV1/`) を、手順は typing-proof@2 と共有する `typingProofChecks.ts` を使い、ここでは
 * どちらも再実装しない。ここに置くのは、検査を並べる順序と PoSW (typing-proof@1 だけが持つ)。順序は
 * 構造 (識別で済み) → root → chain → PoSW (full のみ) → 最終 hash → metadata の再カウント → content →
 * 未署名 cp → 署名 cp → session token → post-hoc の照合 (署名 cp の時刻) → 申告 (mode・言語) → 問題束縛 (exam のとき)。
 *
 * 整合性は `deriveIntegrity` (checks だけ) で導き、legacy より甘くしない。legacy と違うのは、反復数が仕様の定数 1,000 で
 * あること、root・最終 hash に mode と anchor が束縛されること、言語の履歴を申告と許可言語の両方に照合すること。
 * post-hoc (事後の一括署名。#320) の照合は legacy と同じ `computeTemporal` で計量し、`detail.signedCheckpoints.temporal` に
 * 返す (結論は三層保証の時刻アンカー層が読む。#939)。
 */

import {
  decryptExamPackageV1,
  examPackageCoreOfV1,
  parseExamPackageV1,
  verifyExamPackageFileSignatureV1,
  type ExamPackageFileV1,
} from '../exam/examPackageV1.js';
import type { ExportedProofV1 } from '../types/typingProofV1.js';
import type { StoredEvent } from '../types/proof.js';
import { poswCost, runSteps, type AbortGate } from '../utils/abortGate.js';
import { verifyEventArrayStructure } from '../verification.js';
import { NOT_CHECKED, PASS, deriveIntegrity, fail } from './checkResults.js';
import {
  chainSteps,
  checkDeclarations,
  checkRoot,
  checkSessionAnchor,
  checkSignedCheckpoints,
  checkpointsSteps,
  contentCheck,
  evaluateAcceptance,
  finalHashCheck,
  metadataCheck,
  rootInputOf,
  withTemporal,
  type ChainEventRule,
  type ChainOutcome,
  type MetadataRules,
  type SignedCheckpointRules,
  type TypingProofOutcome,
} from './typingProofChecks.js';
import { verifyProblemBinding, type ExamPackageRules } from './typingProofProblemBinding.js';
import { EXAM_PACKAGE_SPEC_V1, POSW_ITERATIONS_V1 } from './typingProofV1/constants.js';
import { computeExamPackageHashV1 } from './typingProofV1/examPackage.js';
import { computeEventHashV1, computeFinalHashV1, computeRootV1, verifyPoswV1 } from './typingProofV1/formulas.js';
import {
  computeCheckpointLinkHashV1,
  validateSignedCheckpointPayloadV1,
  verifySessionTokenV1,
  verifySignedCheckpointV1,
  type SignedCheckpointPayloadV1,
} from './typingProofV1/payloads.js';
import type {
  SpecCheck,
  SpecChecks,
  SpecLimitationCode,
  SpecVerificationContext,
  TypingProofV1Detail,
} from './types.js';

/** typing-proof@1 の検証の結果のうち、入口が共通の結果に組み込む部分 */
export type TypingProofV1Outcome = TypingProofOutcome<TypingProofV1Detail>;

const SIGNED_CHECKPOINT_RULES: SignedCheckpointRules<SignedCheckpointPayloadV1> = {
  validatePayload: validateSignedCheckpointPayloadV1,
  verify: verifySignedCheckpointV1,
  computeLinkHash: computeCheckpointLinkHashV1,
  // 最初の署名より前の幅は見ない (#1164。typing-proof@1 の判定は変えない)
  density: {},
};

const METADATA_RULES: MetadataRules = {
  computeFinalHash: computeFinalHashV1,
  checkStructure: verifyEventArrayStructure,
};

const EXAM_PACKAGE_RULES: ExamPackageRules<ExamPackageFileV1> = {
  parse: parseExamPackageV1,
  computePackageHash: (file) => computeExamPackageHashV1(examPackageCoreOfV1(file)),
  verifySignature: verifyExamPackageFileSignatureV1,
  decrypt: decryptExamPackageV1,
};

/**
 * イベント自身の検査: `posw.iterations` は仕様の定数 1,000、PoSW は full のときだけ再計算、hash は `computeEventHashV1`。
 */
function eventRule(skipPosw: boolean): ChainEventRule {
  return {
    check: (event: StoredEvent) => {
      // 反復数はファイルから読まない。legacy の 10,000 を名乗るイベントは fast でも full でもここで落ちる (#611)
      if (event.posw.iterations !== POSW_ITERATIONS_V1) return 'posw-iterations-mismatch';
      if (!skipPosw && !verifyPoswV1({ ...event })) return 'posw-mismatch';
      return computeEventHashV1({ ...event }) === event.hash ? undefined : 'hash-mismatch';
    },
    cost: skipPosw ? 1 : poswCost(POSW_ITERATIONS_V1),
  };
}

function chainCheck(chain: ChainOutcome): SpecCheck {
  if (chain.failure === undefined) return PASS;
  // PoSW で止まったら、その先のイベントの連結は確かめていない
  return chain.failure === 'posw-mismatch' ? NOT_CHECKED : fail(chain.failure);
}

function poswCheck(chain: ChainOutcome, skipPosw: boolean): SpecCheck {
  if (skipPosw) return NOT_CHECKED;
  if (chain.failure === undefined) return PASS;
  // 連結の検査で止まったら、その先のイベントの PoSW は再計算していない
  return chain.failure === 'posw-mismatch' ? fail('posw-mismatch') : NOT_CHECKED;
}

/**
 * typing-proof@1 の proof を検証する。`proof` は `identifyProofSpec` が `supported` と判定した入力
 * (構造は `isTypingProofV1Structure` で確かめ済み)。`gate` は中断 (#1060)。中断されたら結果を返さず reject する。
 */
export async function verifyTypingProofV1(
  proof: ExportedProofV1,
  context: SpecVerificationContext,
  gate?: AbortGate
): Promise<TypingProofV1Outcome> {
  const skipPosw = context.mode === 'fast';

  const root = checkRoot(proof, () => computeRootV1(rootInputOf(proof, EXAM_PACKAGE_SPEC_V1)));
  const chain = await runSteps(chainSteps(proof.proof.events, eventRule(skipPosw), context.onProgress), gate);
  const signedCheckpoints = await checkSignedCheckpoints(proof, SIGNED_CHECKPOINT_RULES, context, gate);
  const sessionAnchor = await checkSessionAnchor(proof, root.check, verifySessionTokenV1, context);
  const signedCheckpointsEvidence = withTemporal(proof, signedCheckpoints, sessionAnchor);
  const declarations = checkDeclarations(proof, root);
  const problem = await verifyProblemBinding(proof, EXAM_PACKAGE_RULES, declarations.history, context);

  const checks: SpecChecks = {
    structure: PASS,
    metadata: await metadataCheck(proof, METADATA_RULES, gate),
    root: root.check,
    chain: chainCheck(chain),
    posw: poswCheck(chain, skipPosw),
    finalHash: finalHashCheck(proof, chain),
    content: await contentCheck(proof, gate),
    checkpoints: await runSteps(checkpointsSteps(proof), gate),
    signedCheckpoints: signedCheckpoints.check,
    sessionAnchor: sessionAnchor.check,
    problemBinding: problem.check,
    declarations: declarations.check,
  };

  // 識別子 (kind・specVersion) は root と最終 hash のドメイン分離タグに入るので、legacy の
  // `legacy-spec-version-unbound` は付かない
  const limitations: SpecLimitationCode[] = [];
  if (skipPosw) limitations.push('posw-not-recomputed');
  limitations.push(...problem.limitations);

  const integrity = deriveIntegrity(checks);
  const detail: TypingProofV1Detail = {
    languageHistory: declarations.history,
    signedCheckpoints: signedCheckpointsEvidence,
  };
  if (problem.detail) detail.examBinding = problem.detail;

  return {
    integrity,
    checks,
    limitations,
    keys: [...sessionAnchor.keys, ...signedCheckpoints.keys, ...problem.keys],
    acceptance: evaluateAcceptance(proof, checks, integrity, signedCheckpointsEvidence, context),
    detail,
  };
}
