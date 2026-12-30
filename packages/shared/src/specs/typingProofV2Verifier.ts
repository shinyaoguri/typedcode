/**
 * typing-proof@2 の検証器 (#1141、system-spec §4.12 / §5.3 / §6.5)。
 *
 * 式は `specs/typingProofV2/`、手順は版によらない `typingProofChecks.ts`・`typingProofProblemBinding.ts` を使い、
 * ここでは再実装しない。ここに置くのは検査を並べる順序と、この版だけの規則:
 *
 * - **PoSW が無い**: `posw` の検査は `full` でも `fast` でも `not-applicable` で、限界 `posw-not-recomputed` は付けない
 *   (確かめていないのではなく、仕様に無い。ADR-0068 決定 4)。`fast` でも整合性は `proven` になりうる
 * - **チェーンの中の記録を外の証拠と突き合わせる** (`typingProofV2Records.ts`)。食い違いは `chain` の検査の失敗にする
 *   (合わないのはチェーンに入った記録の中身なので)
 * - **最初の署名より前のイベント時刻の幅も見る** (#1164): 長い履歴の最後だけに署名したものが疎になる
 * - 組める token・署名 cp・問題パッケージが `@2` のものだけ
 *
 * 整合性は `deriveIntegrity` (checks だけ) で導き、legacy より甘くしない。post-hoc (事後の一括署名。#320) の照合は legacy と
 * 同じ `computeTemporal` で計量し、`detail.signedCheckpoints.temporal` に返す (結論は三層保証の時刻アンカー層が読む。#939)。
 */

import {
  decryptExamPackageV2,
  examPackageCoreOfV2,
  parseExamPackageV2,
  verifyExamPackageFileSignatureV2,
  type ExamPackageFileV2,
} from '../exam/examPackageV2.js';
import type { StoredEvent } from '../types/proof.js';
import type { ExportedProofV2 } from '../types/typingProofV2.js';
import { runSteps, type AbortGate } from '../utils/abortGate.js';
import { verifyEventArrayStructureWithoutPosw } from '../verification.js';
import { NOT_APPLICABLE, PASS, deriveIntegrity, examStartLimitations, fail } from './checkResults.js';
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
  type MetadataRules,
  type SignedCheckpointRules,
  type TypingProofOutcome,
  type TypingProofView,
} from './typingProofChecks.js';
import { verifyProblemBinding, type ExamPackageRules } from './typingProofProblemBinding.js';
import { EXAM_PACKAGE_SPEC_V2 } from './typingProofV2/constants.js';
import { computeExamPackageHashV2 } from './typingProofV2/examPackage.js';
import { computeEventHashV2, computeFinalHashV2, computeRootV2 } from './typingProofV2/formulas.js';
import {
  computeCheckpointLinkHashV2,
  validateSignedCheckpointPayloadV2,
  verifySessionTokenV2,
  verifySignedCheckpointV2,
  type SignedCheckpointPayloadV2,
} from './typingProofV2/payloads.js';
import { checkChainRecords, type ChainRecordsOutcome } from './typingProofV2Records.js';
import type { SpecChecks, SpecVerificationContext, TypingProofV2Detail } from './types.js';

/** typing-proof@2 の検証の結果のうち、入口が共通の結果に組み込む部分 */
export type TypingProofV2Outcome = TypingProofOutcome<TypingProofV2Detail>;

const SIGNED_CHECKPOINT_RULES: SignedCheckpointRules<SignedCheckpointPayloadV2> = {
  validatePayload: validateSignedCheckpointPayloadV2,
  verify: verifySignedCheckpointV2,
  computeLinkHash: computeCheckpointLinkHashV2,
  density: { includeLeadingSpan: true },
};

const METADATA_RULES: MetadataRules = {
  computeFinalHash: computeFinalHashV2,
  checkStructure: verifyEventArrayStructureWithoutPosw,
};

const EXAM_PACKAGE_RULES: ExamPackageRules<ExamPackageFileV2> = {
  parse: parseExamPackageV2,
  computePackageHash: (file) => computeExamPackageHashV2(examPackageCoreOfV2(file)),
  verifySignature: verifyExamPackageFileSignatureV2,
  decrypt: decryptExamPackageV2,
};

/** イベント自身の検査は hash だけ。`edit`・`data` の形と、`posw` を持たないことは `computeEventHashV2` が見る */
const EVENT_RULE: ChainEventRule = {
  check: (event) => (computeEventHashV2({ ...event }) === event.hash ? undefined : 'hash-mismatch'),
  cost: 1,
};

/** 連結の検査を通らなければ、記録の中身も信用できないので突き合わせない */
const RECORDS_NOT_EXAMINED: ChainRecordsOutcome = {
  failure: undefined,
  keys: [],
  detail: { replacements: null, checkpointReceipts: null, sebAttestations: null },
};

/** 共有する検査に渡す形。共有する検査は `posw` を読まないので、`posw` の無いイベントをそのまま渡せる */
function viewOf(proof: ExportedProofV2): TypingProofView {
  return { ...proof, proof: { ...proof.proof, events: proof.proof.events as unknown as StoredEvent[] } };
}

/**
 * typing-proof@2 の proof を検証する。`proof` は `identifyProofSpec` が `supported` と判定した入力
 * (構造は `isTypingProofV2Structure` で確かめ済み)。`gate` は中断 (#1060)。中断されたら結果を返さず reject する。
 */
export async function verifyTypingProofV2(
  proof: ExportedProofV2,
  context: SpecVerificationContext,
  gate?: AbortGate
): Promise<TypingProofV2Outcome> {
  const view = viewOf(proof);

  const root = checkRoot(view, () => computeRootV2(rootInputOf(view, EXAM_PACKAGE_SPEC_V2)));
  const chain = await runSteps(chainSteps(view.proof.events, EVENT_RULE, context.onProgress), gate);
  const signedCheckpoints = await checkSignedCheckpoints(view, SIGNED_CHECKPOINT_RULES, context, gate);
  const sessionAnchor = await checkSessionAnchor(view, root.check, verifySessionTokenV2, context);
  const signedCheckpointsEvidence = withTemporal(view, signedCheckpoints, sessionAnchor);
  const records =
    chain.failure === undefined
      ? await checkChainRecords(
          proof.proof.events,
          proof.typingProofData.initialEventChainHash,
          signedCheckpoints,
          context,
          gate
        )
      : RECORDS_NOT_EXAMINED;
  const chainFailure = chain.failure ?? records.failure;
  const declarations = checkDeclarations(view, root);
  const problem = await verifyProblemBinding(view, EXAM_PACKAGE_RULES, declarations.history, context);

  const checks: SpecChecks = {
    structure: PASS,
    metadata: await metadataCheck(view, METADATA_RULES, gate),
    root: root.check,
    chain: chainFailure === undefined ? PASS : fail(chainFailure),
    posw: NOT_APPLICABLE,
    finalHash: finalHashCheck(view, chain),
    content: await contentCheck(view, gate),
    checkpoints: await runSteps(checkpointsSteps(view), gate),
    signedCheckpoints: signedCheckpoints.check,
    sessionAnchor: sessionAnchor.check,
    problemBinding: problem.check,
    declarations: declarations.check,
  };

  const integrity = deriveIntegrity(checks);
  const detail: TypingProofV2Detail = {
    languageHistory: declarations.history,
    signedCheckpoints: signedCheckpointsEvidence,
    ...records.detail,
  };
  if (problem.detail) detail.examBinding = problem.detail;
  if (problem.boundPackage) {
    const { seb, input } = problem.boundPackage;
    detail.examBinding = { ...problem.detail, seb, input };
  }

  return {
    integrity,
    checks,
    limitations: [...problem.limitations, ...examStartLimitations(view.exam)],
    keys: [...sessionAnchor.keys, ...signedCheckpoints.keys, ...records.keys, ...problem.keys],
    acceptance: evaluateAcceptance(view, checks, integrity, signedCheckpointsEvidence, context),
    detail,
  };
}
