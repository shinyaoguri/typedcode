/**
 * 提出物を丸ごと検証し、ファイル単位の結果を返す (#1254 / ADR-0054 §1・§2)。
 *
 * 読み込み (`readSubmission.ts`) → 同梱ソースの照合 (shared の `matchSubmissionSources`) → 画像の照合 (shared の
 * `checkScreenshotArtifacts`) → proof ごとの検証 (`verify.ts` の `runVerification`。proof 1 件の入口と同じ 1 本の経路) を
 * 組み立てるだけで、照合も検証もここに書き起こさない。公開入口の `verifySubmission` と、公式アプリの表示用の `legacy-view` の
 * `verifySubmissionWithDetail` は、どちらもここの `runSubmission` を呼ぶ。
 */

import {
  checkScreenshotArtifacts,
  collectChainImageHashes,
  matchSubmissionSources,
  submissionSeverity,
  summarizeScreenshotChecks,
  type ScreenshotEntryCheck,
  type ScreenshotVerificationSummary,
  type StoredEvent,
  type SubmissionPair,
  type SubmissionReport,
} from '@typedcode/shared';
import { assertLimits, assertVerifyOptions } from './context.js';
import { SubmissionContainer, SubmissionReadError, readSubmission, type SubmissionProof } from './readSubmission.js';
import {
  VERIFIER_RESULT_SCHEMA,
  type ProofDecision,
  type ReadableFileResult,
  type ReadableSubmissionResult,
  type ScreenshotSummary,
  type SourceCheck,
  type SubmissionFileResult,
  type SubmissionInput,
  type SubmissionResult,
  type SubmissionVerifyOptions,
  type UnreadableSubmissionResult,
} from './types.js';
import { runVerification, type VerifiedProof } from './verify.js';

/** 検証した proof 1 件の内訳 (公開しない。`legacy-view` だけが返す) */
export interface CheckedProof extends VerifiedProof, SubmissionProof {
  /** 同梱ソースとの対 (期待した名前と理由を含む)。JSON 単体には付かない */
  pair?: SubmissionPair;
}

/** 画像の照合の内訳。JSON 単体には付かない */
export interface CheckedScreenshots {
  checks: ScreenshotEntryCheck[];
  summary: ScreenshotVerificationSummary;
}

/** 提出物の単位の照合。どのファイルの知らせにも同じ値を添える */
export interface SubmissionChecks {
  /** 同梱ソースの照合の全体。JSON 単体には付かない */
  report?: SubmissionReport;
  /** 画像の照合。JSON 単体には付かない */
  screenshots?: CheckedScreenshots;
}

/** 検証が終わった proof 1 件の内訳 (`onFileResult` の 2 つ目の引数。公開しない) */
export interface CheckedFile extends SubmissionChecks {
  /** `container.proofs` の何件目か */
  index: number;
  proof: CheckedProof;
}

/** 検証が例外で止まった proof 1 件 (公開しない) */
export interface ProofFailure extends SubmissionChecks, SubmissionProof {
  /** `container.proofs` の何件目か */
  index: number;
  /** 同梱ソースとの対。JSON 単体には付かない */
  pair?: SubmissionPair;
  error: unknown;
}

/**
 * 提出物の検証の途中の知らせ (#1260)。options から読まず、公開入口と `legacy-view` がそれぞれ名前を挙げて組む (公開の知らせに
 * 内訳を渡さないため。不変条件 3)
 */
export interface SubmissionHooks {
  /** ファイル 1 件の結果が決まるたび。証明として読めたファイルには内訳を添える */
  onFileResult?: (file: SubmissionFileResult, checked?: CheckedFile) => void | Promise<void>;
  /**
   * proof 1 件の検証が例外で止まったとき (中断は除く)。渡すと、そのファイルを飛ばして次の proof へ進み、全ファイルの後で
   * 最初の例外で reject する (結果は返さない)。渡さなければ、その例外ですぐ reject する
   */
  onProofError?: (failure: ProofFailure) => void | Promise<void>;
}

export type SubmissionRun =
  | { status: 'unreadable'; result: UnreadableSubmissionResult; error: SubmissionReadError }
  | {
      status: 'readable';
      result: ReadableSubmissionResult;
      container: SubmissionContainer;
      /** 証明として読めたファイルごとの内訳 (`container.proofs` と同じ順) */
      proofs: CheckedProof[];
      report?: SubmissionReport;
      screenshots?: CheckedScreenshots;
    };

/** proof の `proof.events`。JSON 単体は `proof` が object とは限らず、配列でなければ空として扱う */
function declaredEvents(proof: unknown): StoredEvent[] {
  const events = (proof as { proof: { events?: unknown } }).proof.events;
  return Array.isArray(events) ? (events as StoredEvent[]) : [];
}

/** 同梱ソースの照合。JSON 単体には比べるソースが無い */
function matchSources(container: SubmissionContainer): SubmissionReport | undefined {
  if (container.kind === 'json') return undefined;
  return matchSubmissionSources({
    // 自己申告の欄は検証前の値なので、型を確かめずに渡す (shared が確かめる)
    proofs: container.proofs.map(({ path, proof }) => {
      const claim = proof as { filename?: unknown; language?: unknown; content?: unknown };
      return { path: path!, filename: claim.filename, language: claim.language, content: claim.content };
    }),
    unreadableProofPaths: container.unreadable.map((file) => file.path),
    sources: container.sources,
  });
}

/** 画像の照合。真正な記録は、提出物の全 proof のチェーンにある撮影のハッシュ */
async function checkScreenshots(container: SubmissionContainer): Promise<CheckedScreenshots | undefined> {
  if (container.kind === 'json') return undefined;
  const artifacts = SubmissionContainer.screenshotsOf(container);
  const chainImageHashes = collectChainImageHashes(container.proofs.map(({ proof }) => declaredEvents(proof)));
  const checks = await checkScreenshotArtifacts({
    entries: artifacts?.entries ?? [],
    getImageBytes: async (filename) => artifacts?.images.get(filename) ?? null,
    chainImageHashes,
  });
  return { checks, summary: summarizeScreenshotChecks(checks, chainImageHashes) };
}

function screenshotSummary(screenshots: CheckedScreenshots | undefined): ScreenshotSummary {
  if (!screenshots) return { status: 'not-checked', reason: 'single-proof' };
  const { total, verified, missing, tampered, chainOnly } = screenshots.summary;
  if (total === 0 && chainOnly === 0) return { status: 'not-checked', reason: 'no-screenshots' };
  return { status: 'checked', total, verified, missing, tampered, chainOnly };
}

function sourceCheck(report: SubmissionReport | undefined, pair: SubmissionPair | undefined): SourceCheck {
  if (!report || !pair) return { status: 'not-checked' };
  const check = { status: pair.status, severity: submissionSeverity(report, pair) };
  // 期待した名前は proof の自己申告から作るので、提出物に実在するとき (= 対にできたとき) だけ出す
  return pair.status === 'match' || pair.status === 'mismatch' ? { ...check, path: pair.expectedSource! } : check;
}

/**
 * 改ざんされた画像があるか。画像は提出物の単位の記録なので、提出物の全 proof に効く (verify-cli の `screenshotsValid`・
 * 検証 Web の error と同じ軸。#147)。欠けた画像 (`missing`) と記録だけの画像 (`chainOnly`) は警告で、結論に入れない
 */
function hasTamperedScreenshots(screenshots: CheckedScreenshots | undefined): boolean {
  return (screenshots?.summary.tampered ?? 0) > 0;
}

/**
 * ファイルの結論。同梱ソースの照合の失敗と、画像の改ざんを合流させる。どちらも proof の改ざんではないので、`proof` の結果
 * (integrity) は変えない (#293 / #147)
 */
function fileDecision(proof: ProofDecision, source: SourceCheck, screenshotsTampered: boolean): ProofDecision {
  const sourceFailed = source.status !== 'not-checked' && source.severity === 'failure';
  return proof === 'accepted' && (sourceFailed || screenshotsTampered) ? 'rejected' : proof;
}

/** proof 1 件を検証する。options は名前を挙げた値だけを写す (`context.ts`) */
async function checkProof(
  container: SubmissionContainer,
  index: number,
  options: SubmissionVerifyOptions
): Promise<VerifiedProof> {
  const { onProgress, onFileProgress, limits } = options;
  const { path, proof } = container.proofs[index]!;
  const file = { index, count: container.proofs.length, ...(path === undefined ? {} : { path }) };
  onFileProgress?.({ ...file, current: 0, total: declaredEvents(proof).length });
  return runVerification(proof, {
    trust: options.trust,
    evaluationTime: options.evaluationTime,
    mode: options.mode,
    policy: options.policy,
    examPackage: options.examPackage,
    submissionTimeMs: options.submissionTimeMs,
    signal: options.signal,
    limits: limits?.maxEvents === undefined ? undefined : { maxEvents: limits.maxEvents },
    onProgress: (current, total) => {
      onProgress?.(current, total);
      onFileProgress?.({ ...file, current, total });
    },
  });
}

function byPath(a: SubmissionFileResult, b: SubmissionFileResult): number {
  return a.path! < b.path! ? -1 : 1;
}

/** `index` 件目の proof の照合の組 (JSON 単体には無い)。結果に載せる形 (無ければキーごと出さない) で返す */
function pairOf(report: SubmissionReport | undefined, index: number): { pair?: SubmissionPair } {
  const pair = report?.pairs[index];
  return pair ? { pair } : {};
}

/** 提出物の単位の照合 (同梱ソースと画像)。proof の検証とは独立で、どの proof の結論にも同じ値を合流させる */
export async function submissionChecks(container: SubmissionContainer): Promise<SubmissionChecks> {
  const report = matchSources(container);
  const screenshots = await checkScreenshots(container);
  return { ...(report ? { report } : {}), ...(screenshots ? { screenshots } : {}) };
}

/**
 * 証明として読めたファイル 1 件 (`container.proofs[index]`) を検証し、提出物の照合 (`checks`) を合流させてファイルの結論を出す。
 * `runSubmission` のファイルごとの手順そのもので、`legacy-view` の `verifySubmissionFileWithDetail` も同じこれを通る。
 * proof の検証が投げたら、そのまま投げる
 */
export async function checkFile(
  container: SubmissionContainer,
  index: number,
  options: SubmissionVerifyOptions,
  checks: SubmissionChecks
): Promise<{ file: ReadableFileResult; checked: CheckedProof }> {
  const entry = container.proofs[index]!;
  const pair = pairOf(checks.report, index);
  const verified = await checkProof(container, index, options);
  const source = sourceCheck(checks.report, pair.pair);
  const file: ReadableFileResult = {
    status: 'readable',
    ...(entry.path === undefined ? {} : { path: entry.path }),
    decision: fileDecision(verified.result.decision, source, hasTamperedScreenshots(checks.screenshots)),
    proof: verified.result,
    source,
  };
  return { file, checked: { ...entry, ...verified, ...pair } };
}

async function checkSubmission(
  container: SubmissionContainer,
  options: SubmissionVerifyOptions,
  hooks: SubmissionHooks
): Promise<SubmissionRun & { status: 'readable' }> {
  const checks = await submissionChecks(container);
  const { report, screenshots } = checks;

  const proofs: CheckedProof[] = [];
  const files: SubmissionFileResult[] = [];
  let failure: { error: unknown } | undefined;
  for (const [index, entry] of container.proofs.entries()) {
    let checkedFile: { file: ReadableFileResult; checked: CheckedProof };
    try {
      checkedFile = await checkFile(container, index, options, checks);
    } catch (error) {
      // 中断は proof の失敗ではない。知らせを受ける呼び出し側にだけ、残りの proof へ進ませる
      if (!hooks.onProofError || options.signal?.aborted) throw error;
      failure ??= { error };
      await hooks.onProofError({ index, ...entry, ...pairOf(report, index), ...checks, error });
      continue;
    }
    const { file, checked } = checkedFile;
    files.push(file);
    proofs.push(checked);
    await hooks.onFileResult?.(file, { index, proof: checked, ...checks });
  }
  for (const { path, code } of container.unreadable) {
    const file: SubmissionFileResult = { status: 'unreadable', path, decision: 'unreadable', code };
    files.push(file);
    await hooks.onFileResult?.(file);
  }
  options.signal?.throwIfAborted();
  // 例外で止まった proof には結果が無いので、提出物の結果も返さない
  if (failure) throw failure.error;

  return {
    status: 'readable',
    result: {
      resultSchema: VERIFIER_RESULT_SCHEMA,
      status: 'readable',
      decision: files.length > 0 && files.every((file) => file.decision === 'accepted') ? 'accepted' : 'not-accepted',
      files: files.sort(byPath),
      orphanSources: report?.orphanSources ?? [],
      screenshots: screenshotSummary(screenshots),
    },
    container,
    proofs,
    ...(report ? { report } : {}),
    ...(screenshots ? { screenshots } : {}),
  };
}

/** 提出物の検証の経路そのもの。`verifySubmission` と `verifySubmissionWithDetail` が共有する */
export async function runSubmission(
  input: SubmissionInput | SubmissionContainer,
  options: SubmissionVerifyOptions,
  hooks: SubmissionHooks = {}
): Promise<SubmissionRun> {
  assertVerifyOptions(options, 'verifySubmission');
  assertLimits(options.limits, 'verifySubmission');
  if (SubmissionContainer.is(input)) return checkSubmission(input, options, hooks);
  let container: SubmissionContainer;
  try {
    container = await readSubmission(input, { limits: options.limits, signal: options.signal });
  } catch (error) {
    if (!(error instanceof SubmissionReadError)) throw error;
    const result: UnreadableSubmissionResult = {
      resultSchema: VERIFIER_RESULT_SCHEMA,
      status: 'unreadable',
      decision: 'not-accepted',
      code: error.code,
    };
    return { status: 'unreadable', result, error };
  }
  return checkSubmission(container, options, hooks);
}

/**
 * 提出物を 1 回だけ読み、proof のファイルごとに検証する。
 *
 * `input` は `readSubmission` と同じものか、`readSubmission` の返した `SubmissionContainer`。`options` は全 proof に共通。
 * 読めない提出物は reject せず、`status: 'unreadable'` とコードを返す。中断されたら `signal.reason` で reject する。
 */
export async function verifySubmission(
  input: SubmissionInput | SubmissionContainer,
  options: SubmissionVerifyOptions
): Promise<SubmissionResult> {
  const { onFileResult } = options;
  // 公開の知らせには公開の結果だけを渡す (内訳を 2 つ目の引数で漏らさない)
  const hooks: SubmissionHooks = onFileResult ? { onFileResult: (file) => onFileResult(file) } : {};
  return (await runSubmission(input, options, hooks)).result;
}
