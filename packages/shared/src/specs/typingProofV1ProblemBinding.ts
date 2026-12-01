/**
 * typing-proof@1 の問題束縛 (exam-package@1。#914、system-spec §6.4)。
 *
 * legacy の `verifyExamBinding` (v2 = N 問バンドル) と同じ手順を exam-package@1 の式で行う:
 * パッケージを読む → 出題者鍵 (`trust.examAuthorityKeys`、`releaseTime` で判定) → 署名 → packageHash →
 * 識別子 (examId・variant) → 監督コードで復号 → 該当問題の hash → 封印 starter と templateInjection →
 * 許可言語。root (packageHash・startToken・problemId・problemContentHash を束縛) は root の検査が照合する。
 *
 * legacy との違いは許可言語の照合: 申告の `language` だけでなく、チェーンから導いた**言語の履歴の全体**を
 * 許可集合に照合する (#731。途中で許可外の言語に切り替えて戻した proof も落とす)。
 * time-box は legacy と同じく advisory (ADR-0013) で、結論に合流させず内訳にだけ載せる。
 */

import { checkRegistryKeyValidityAt, registryKeyTrustStatus } from '../checkpointKeys/keyValidity.js';
import { computeBundleProblemHash } from '../exam/examBundle.js';
import { examAllowedLanguages, isExamLanguageAllowed } from '../exam/examLanguage.js';
import type { ExamTimeBox } from '../exam/examPackage.js';
import {
  decryptExamPackageV1,
  examPackageCoreOfV1,
  parseExamPackageV1,
  verifyExamPackageFileSignatureV1,
  type ExamPackageFileV1,
} from '../exam/examPackageV1.js';
import { matchExamStarter } from '../exam/examStarter.js';
import { findExamAuthorityKey } from '../examAuthorityKeys/index.js';
import type { ExportedProofV1 } from '../types/typingProofV1.js';
import { NOT_APPLICABLE, NOT_CHECKED, PASS, fail, keyEntry } from './checkResults.js';
import { computeExamPackageHashV1 } from './typingProofV1/examPackage.js';
import type { LanguageHistoryEntryV1 } from './typingProofV1/languageHistory.js';
import { importVerifyKeyV1 } from './typingProofV1/signatures.js';
import type {
  SpecCheck,
  SpecLimitationCode,
  SpecTrustedKey,
  SpecVerificationContext,
  TypingProofV1ExamBindingDetail,
} from './types.js';

export interface ProblemBindingV1Outcome {
  check: SpecCheck;
  limitations: SpecLimitationCode[];
  keys: SpecTrustedKey[];
  /** パッケージを読めたときだけ */
  detail?: TypingProofV1ExamBindingDetail;
}

/** 時間窓 (advisory。legacy の `verifyExamBinding` の 6. と同じ計算) */
function timeBoxOf(file: ExamPackageFileV1, submissionTimeMs: number | undefined): ExamTimeBox {
  const releaseMs = Date.parse(file.releaseTime);
  const deadlineMs = Date.parse(file.deadline);
  const windowCoherent = Number.isFinite(releaseMs) && Number.isFinite(deadlineMs) && releaseMs < deadlineMs;
  const withinWindow =
    submissionTimeMs !== undefined && windowCoherent
      ? submissionTimeMs >= releaseMs && submissionTimeMs <= deadlineMs
      : null;
  return { releaseTime: file.releaseTime, deadline: file.deadline, windowCoherent, withinWindow };
}

/** 署名を出題者の公開鍵で検証する。registry のエントリが壊れていて読めなければ false */
async function signatureValid(file: ExamPackageFileV1, publicKeyJwk: JsonWebKey): Promise<boolean> {
  try {
    return await verifyExamPackageFileSignatureV1(file, await importVerifyKeyV1(publicKeyJwk));
  } catch {
    return false;
  }
}

/**
 * 言語の履歴の全体と申告の `language` が許可集合に入るか (#731)。許可言語を挙げないパッケージは制限なし
 * (legacy と同じ)。履歴を導けない proof は照合できないので、制限があれば入らない側に倒す (fail-closed)。
 */
function languagesAllowed(
  allowed: readonly string[] | null,
  history: readonly LanguageHistoryEntryV1[] | null,
  declared: string
): boolean {
  if (allowed === null) return true;
  if (history === null) return false;
  return [...history.map((entry) => entry.language), declared].every((language) =>
    isExamLanguageAllowed(allowed, language)
  );
}

/**
 * exam の proof を exam-package@1 に束縛して検証する。`history` は申告の検査で導いた言語の履歴
 * (規則に合わなければ null)。
 */
export async function verifyProblemBindingV1(
  proof: ExportedProofV1,
  history: readonly LanguageHistoryEntryV1[] | null,
  context: SpecVerificationContext
): Promise<ProblemBindingV1Outcome> {
  const exam = proof.exam;
  if (!exam) return { check: NOT_APPLICABLE, limitations: [], keys: [] };
  if (context.examPackage === undefined) {
    return { check: NOT_CHECKED, limitations: ['problem-package-not-provided'], keys: [] };
  }
  const parsed = parseExamPackageV1(context.examPackage);
  if (!parsed.ok) return { check: fail('exam-package-malformed'), limitations: [], keys: [] };
  const file = parsed.file;
  const detail: TypingProofV1ExamBindingDetail = { timeBox: timeBoxOf(file, context.submissionTimeMs) };
  // 出題者鍵の判定に進んだら、その anchor が自己申告の releaseTime であることを示す
  const limitations: SpecLimitationCode[] = ['exam-key-anchor-self-declared'];
  const invalid = (keys: SpecTrustedKey[]): ProblemBindingV1Outcome => ({
    check: fail('exam-binding-invalid'),
    limitations,
    keys,
    detail,
  });

  const entry = findExamAuthorityKey(file.keyId, context.trust.examAuthorityKeys);
  if (!entry) {
    return {
      check: fail('exam-authority-key-untrusted'),
      limitations,
      keys: [keyEntry('exam-authority', file.keyId, 'unknown', file.releaseTime)],
      detail,
    };
  }
  const verdict = checkRegistryKeyValidityAt(entry, Date.parse(file.releaseTime));
  const keys = [keyEntry('exam-authority', entry.keyId, registryKeyTrustStatus(verdict), file.releaseTime)];
  if (!verdict.ok) return { check: fail('exam-authority-key-untrusted'), limitations, keys, detail };
  if (!(await signatureValid(file, entry.publicKeyJwk))) return invalid(keys);

  // packageHash と識別子。problemId は bundle の検索と問題の hash が守る (core の problemId は固定ラベル)
  if (computeExamPackageHashV1(examPackageCoreOfV1(file)) !== exam.packageHash) return invalid(keys);
  if (exam.examId !== file.examId || exam.variant !== file.variant) return invalid(keys);

  let decrypted: Awaited<ReturnType<typeof decryptExamPackageV1>>;
  try {
    decrypted = await decryptExamPackageV1(file, exam.startToken);
  } catch {
    return invalid(keys);
  }
  if (!decrypted.ok) return invalid(keys);
  const problem = decrypted.bundle.problems.find((p) => p.problemId === exam.problemId);
  if (!problem || (await computeBundleProblemHash(problem)) !== exam.problemContentHash) return invalid(keys);

  const starter = matchExamStarter(proof.proof.events, problem.starter?.content ?? '');
  detail.starter = starter;
  if (starter.status === 'mismatch') return invalid(keys);

  const allowed = examAllowedLanguages(file.allowed.languages, problem.starter?.language);
  if (!languagesAllowed(allowed, history, proof.language)) {
    return { check: fail('exam-language-not-allowed'), limitations, keys, detail };
  }

  detail.verifiedIds = { examId: file.examId, problemId: exam.problemId, variant: file.variant };
  return { check: PASS, limitations, keys, detail };
}
