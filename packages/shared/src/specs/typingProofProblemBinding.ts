/**
 * 新仕様の問題束縛 (exam-package@2。#914 / #1141、system-spec §6.4)。
 *
 * 手順は版によらず同じで、違うのは受けるパッケージの版と、その読み取り・署名・packageHash の式だけ (`ExamPackageRules`)。
 * どの規則を使うかは proof の仕様が決め、読めなければ別の版の規則で読み直さない。SEB の指定 (exam-package@2 の `seb`) は、
 * 束縛できたファイル (`boundPackage`) から呼び出し側が取り出すだけで、SEB の記録との照合はここではしない (`sebEvidence.ts`。#1053)。
 *
 * legacy の `verifyExamBinding` (v2 = N 問バンドル) と同じ手順を新仕様の式で行う:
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
import type { ExamPackageDecryptResult } from '../exam/examPackageFile.js';
import type { ExamPackageFileV2 } from '../exam/examPackageV2.js';
import { matchExamStarter } from '../exam/examStarter.js';
import { findExamAuthorityKey } from '../examAuthorityKeys/index.js';
import { NOT_APPLICABLE, NOT_CHECKED, PASS, fail, keyEntry } from './checkResults.js';
import type { TypingProofView } from './typingProofChecks.js';
import type { LanguageHistoryEntryV1 } from './typingProofV1/languageHistory.js';
import { importVerifyKeyV1 } from './typingProofV1/signatures.js';
import type {
  SpecCheck,
  SpecLimitationCode,
  SpecTrustedKey,
  SpecVerificationContext,
  TypingProofV2ExamBindingDetail,
} from './types.js';

/** 問題パッケージのファイルのうち、束縛の手順が読む項目 (版によらず同じ) */
type ExamPackageFields = Pick<
  ExamPackageFileV2,
  'examId' | 'variant' | 'keyId' | 'releaseTime' | 'deadline' | 'allowed'
>;

/** 問題パッケージの、版で違う式 */
export interface ExamPackageRules<File extends ExamPackageFields> {
  /** untrusted な JSON をその版のファイルとして読む (別の版・壊れたファイルは `ok: false`) */
  parse: (input: unknown) => { ok: true; file: File } | { ok: false };
  computePackageHash: (file: File) => string;
  verifySignature: (file: File, publicKey: CryptoKey) => Promise<boolean>;
  decrypt: (file: File, startToken: string) => Promise<ExamPackageDecryptResult>;
}

export interface ProblemBindingOutcome<File extends ExamPackageFields> {
  check: SpecCheck;
  limitations: SpecLimitationCode[];
  keys: SpecTrustedKey[];
  /** パッケージを読めたときだけ */
  detail?: TypingProofV2ExamBindingDetail;
  /** 束縛の検査をすべて通ったパッケージ。通らなければ付かない (渡されただけの値を、呼び出し側に使わせない) */
  boundPackage?: File;
}

/** 時間窓 (advisory。legacy の `verifyExamBinding` の 6. と同じ計算) */
function timeBoxOf(file: ExamPackageFields, submissionTimeMs: number | undefined): ExamTimeBox {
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
async function signatureValid<File extends ExamPackageFields>(
  file: File,
  rules: ExamPackageRules<File>,
  publicKeyJwk: JsonWebKey
): Promise<boolean> {
  try {
    return await rules.verifySignature(file, await importVerifyKeyV1(publicKeyJwk));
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
 * exam の proof を、その仕様が組める版の問題パッケージ (`rules`) に束縛して検証する。`history` は申告の検査で導いた
 * 言語の履歴 (規則に合わなければ null)。
 */
export async function verifyProblemBinding<File extends ExamPackageFields>(
  proof: TypingProofView,
  rules: ExamPackageRules<File>,
  history: readonly LanguageHistoryEntryV1[] | null,
  context: SpecVerificationContext
): Promise<ProblemBindingOutcome<File>> {
  const exam = proof.exam;
  if (!exam) return { check: NOT_APPLICABLE, limitations: [], keys: [] };
  if (context.examPackage === undefined) {
    return { check: NOT_CHECKED, limitations: ['problem-package-not-provided'], keys: [] };
  }
  const parsed = rules.parse(context.examPackage);
  if (!parsed.ok) return { check: fail('exam-package-malformed'), limitations: [], keys: [] };
  const file = parsed.file;
  const detail: TypingProofV2ExamBindingDetail = { timeBox: timeBoxOf(file, context.submissionTimeMs) };
  // 出題者鍵の判定に進んだら、その anchor が自己申告の releaseTime であることを示す
  const limitations: SpecLimitationCode[] = ['exam-key-anchor-self-declared'];
  const invalid = (keys: SpecTrustedKey[]): ProblemBindingOutcome<File> => ({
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
  if (!(await signatureValid(file, rules, entry.publicKeyJwk))) return invalid(keys);

  // packageHash と識別子。problemId は bundle の検索と問題の hash が守る (core の problemId は固定ラベル)
  if (rules.computePackageHash(file) !== exam.packageHash) return invalid(keys);
  if (exam.examId !== file.examId || exam.variant !== file.variant) return invalid(keys);

  let decrypted: ExamPackageDecryptResult;
  try {
    decrypted = await rules.decrypt(file, exam.startToken);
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
  return { check: PASS, limitations, keys, detail, boundPackage: file };
}
