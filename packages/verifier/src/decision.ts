/**
 * 総合の結論 (`decision`) とその理由 (`reasons`) を、公開の結果の軸から導く純関数 (#811 段階 E)。
 *
 * 規則は、公式アプリの総合判定と同じ結論になるように選んだ (スクリーンショット・同梱ソース・監視の要件は proof 1 件の外なので
 * 含まない):
 * - verify-cli の `valid` = shared の `projectSpecResult(...).result.valid` かつ (問題パッケージを渡したなら) 束縛の `valid`
 *   (`packages/shared/src/specs/projectSpecResult.ts` の `valid` の合成と `projectExamBinding`。legacy 1.2.0 の `valid` は
 *   `packages/shared/src/verification.ts` の `verifyProofFile` の合成)
 * - verify (web) の `isOverallValid` (`packages/verify/src/services/proofVerification.ts`)
 *
 * 一致は `packages/verify/src/services/__tests__/webCliParity.test.ts` と `specWebCliParity.test.ts` が固定する。
 */

import type {
  AcceptanceResult,
  CheckName,
  Checks,
  NotEvaluated,
  ProofDecision,
  ProofReason,
  ProofSupport,
} from './types.js';

/**
 * 失敗の理由を並べる順 (shared の `projectSpecResult.ts` の `FAILURE_ORDER` と同じ。`verifyProofFile` が `errorMessage` に
 * 採る順に沿う)。`Record<CheckName, true>` なので、検査を足すとここが欠けを指す (どの検査の `fail` も見落とさない)
 */
const FAILURE_ORDER = Object.keys({
  structure: true,
  root: true,
  metadata: true,
  chain: true,
  posw: true,
  finalHash: true,
  content: true,
  checkpoints: true,
  declarations: true,
  signedCheckpoints: true,
  sessionAnchor: true,
  problemBinding: true,
} satisfies Record<CheckName, true>) as CheckName[];

/** 失敗が無くても `pass` でなければ通さない検査。legacy も成功に数えない所 (構造・メタデータ・root・チェーン・最終ハッシュ・内容) */
const REQUIRED_PASS: ReadonlySet<CheckName> = new Set<CheckName>([
  'structure',
  'metadata',
  'root',
  'chain',
  'finalHash',
  'content',
]);

/** 対象が無ければ通してよいが、確かめていない (`not-checked`) なら通さない検査 (未署名 cp の照合値・申告) */
const REQUIRED_UNLESS_NOT_APPLICABLE: ReadonlySet<CheckName> = new Set<CheckName>(['checkpoints', 'declarations']);

/** `decide` が読む結果の軸 */
export interface DecisionInput {
  support: ProofSupport;
  notEvaluated?: NotEvaluated;
  checks: Checks;
  acceptance: AcceptanceResult;
}

export interface DecisionContext {
  /** 呼び出し側が問題パッケージを渡したか (`options.examPackage !== undefined`) */
  examPackageProvided: boolean;
}

export interface Decision {
  decision: ProofDecision;
  reasons: ProofReason[];
}

/** 検査の理由 1 件 (`code` は検査に付いているときだけ) */
function checkReason(check: CheckName, status: 'fail' | 'not-checked', checks: Checks): ProofReason {
  const code = checks[check].code;
  return code === undefined ? { source: 'check', check, status } : { source: 'check', check, status, code };
}

/** 失敗が無いときに通さない検査 (必須なのに `pass` でない、確かめていない) */
function unverifiedRequiredChecks(checks: Checks): ProofReason[] {
  return FAILURE_ORDER.flatMap((name) => {
    const status = checks[name].status;
    const unverified =
      (REQUIRED_PASS.has(name) && status !== 'pass') ||
      (REQUIRED_UNLESS_NOT_APPLICABLE.has(name) && status === 'not-checked');
    return unverified ? [checkReason(name, 'not-checked', checks)] : [];
  });
}

/**
 * 問題パッケージを渡したのに束縛を確かめられなかった理由。束縛の `fail` は検査の理由に入るので、ここは `pass` でも `fail` でも
 * ないときだけ: exam ブロックの無い proof (#218。渡したパッケージを黙って無視しない) と、束縛の検査まで進めなかった proof
 */
function examPackageReasons(checks: Checks, context: DecisionContext): ProofReason[] {
  if (!context.examPackageProvided) return [];
  const status = checks.problemBinding.status;
  if (status === 'not-applicable') return [{ source: 'exam-package', code: 'proof-has-no-exam' }];
  if (status === 'not-checked') return [{ source: 'exam-package', code: 'binding-not-verified' }];
  return [];
}

/**
 * `decision` と `reasons` を導く。
 *
 * 1. `support.status` が `supported` でない → `unsupported` (理由は対応状況のコード。無ければ fail-closed に `structure-invalid`)
 * 2. `notEvaluated` がある → `not-evaluated`
 * 3. それ以外は次の理由を集め、1 つでもあれば `rejected`、無ければ `accepted`:
 *    (a) `fail` の検査すべて
 *    (b) (a) が無いときだけ: 必須なのに `pass` でない検査と、`not-checked` の未署名 cp・申告 (`status: 'not-checked'` で載せる)
 *    (c) 受理方針の違反すべて
 *    (d) 問題パッケージを渡したのに、束縛が `pass` でも `fail` でもない
 */
export function decide(input: DecisionInput, context: DecisionContext): Decision {
  if (input.support.status !== 'supported') {
    return {
      decision: 'unsupported',
      reasons: [{ source: 'support', code: input.support.code ?? 'structure-invalid' }],
    };
  }
  if (input.notEvaluated) {
    return { decision: 'not-evaluated', reasons: [{ source: 'not-evaluated', code: input.notEvaluated.code }] };
  }

  const { checks } = input;
  const failures = FAILURE_ORDER.filter((name) => checks[name].status === 'fail').map((name) =>
    checkReason(name, 'fail', checks)
  );
  const reasons: ProofReason[] = [
    ...failures,
    ...(failures.length === 0 ? unverifiedRequiredChecks(checks) : []),
    ...input.acceptance.violations.map((violation): ProofReason => ({ source: 'acceptance', code: violation.code })),
    ...examPackageReasons(checks, context),
  ];
  return { decision: reasons.length === 0 ? 'accepted' : 'rejected', reasons };
}
