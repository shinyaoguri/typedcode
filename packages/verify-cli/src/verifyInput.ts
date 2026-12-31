/**
 * 入力 1 つ (ZIP・proof の JSON 単体) の読み込み・検証・表示 (#1260)。
 *
 * 読み込みと照合は `@typedcode/verifier` の 1 本 (`readSubmission` → `legacy-view` の `verifySubmissionWithDetail`) を通す。
 * 1 つの入力につき、ZIP を読むのも展開の予算も 1 回だけ (verifier の不変条件 7)。CLI が持つのは、proof ごとの CLI の結論
 * (`verify.ts` の `interpretVerifiedProof`)・表示・`--result-json` などの記録・`--extract-sources` と、切り替え前の振る舞いを
 * 保つための入力の扱い (拡張子・読めない入力の文言・`events` を回せない proof・検証中の例外・1 件ずつの表示) だけ。
 *
 * `cli.ts` は import しただけで process を操作するので、テストはここを呼ぶ。
 */

import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import {
  MAX_ZIP_TOTAL_UNCOMPRESSED,
  buildAnalysisBundle,
  checkClassAttachments,
  collectChainImageHashes,
  loadZipWithinLimits,
  toAggregateBundle,
  toMonitoringScreenshotInput,
  withClassSebEvidence,
  type AggregateBundle,
  type AnalysisBundle,
  type ClassAttachmentCheck,
  type AnyClassPackage,
  type SubmissionPair,
  type SubmissionReport,
} from '@typedcode/shared';
import {
  SubmissionReadError,
  readSubmission,
  type SubmissionContainer,
  type SubmissionFileProgress,
  type SubmissionFileResult,
  type SubmissionReadLimits,
} from '@typedcode/verifier';
import {
  verifySubmissionWithDetail,
  type SubmissionFileDetail,
  type SubmissionProofFailure,
} from '@typedcode/verifier/legacy-view';
import { extractProofSources, type ExtractVerification } from './extractSources.js';
import {
  formatClassMaterials,
  formatExtractedSources,
  formatOrphanSources,
  formatProofHeader,
  formatResult,
  formatUnreadableProof,
  printError,
  safe,
} from './output.js';
import { Spinner, type ProgressBar } from './progress.js';
import { buildResultEntry, unreadableResultEntry, type ResultJsonEntry } from './resultJson.js';
import {
  interpretVerifiedProof,
  startProofProgress,
  toBundleIntegrityValid,
  verifierOptions,
  type CLIVerificationResult,
  type ProofFile,
  type VerifyProofOptions,
} from './verify.js';

/** 全入力の記録。`cli.ts` が 1 つ作り、入力ごとに `verifyInput` が積む */
export interface InputRecords {
  /** 表示名ごとの合否 (終了コードと `=== Summary ===` の元)。順序は入力順・表示順 */
  summary: Array<{ filename: string; valid: boolean; reason?: string }>;
  /** `--result-json` の要素。読めなかった入力・proof も載る */
  results: ResultJsonEntry[];
  /** `--analysis-json` の要素。読めなかったものは分析が無いので載らない */
  analyses: Array<{
    filename: string;
    valid: boolean;
    policy: unknown;
    analysis: unknown;
    coverageIntervals?: unknown;
  }>;
  /** `--analysis-bundle` (Tier A) の要素 */
  bundles: Array<{ filename: string } & AnalysisBundle>;
  /** `--aggregate-bundle` (Tier S) の要素。filename を持たない (#304) */
  aggregates: AggregateBundle[];
  /** `--extract-sources` の書き出しに失敗した proof の数 (検証の合否とは別に exit 1 へ倒す) */
  extractFailures: number;
}

export function createInputRecords(): InputRecords {
  return { summary: [], results: [], analyses: [], bundles: [], aggregates: [], extractFailures: 0 };
}

export interface InputOptions {
  /** 位置引数が 2 つ以上か。ZIP の proof の表示名に入力名を前置する (#294) */
  multiInput: boolean;
  /** 全入力・全 proof に共通の検証の options (スクリーンショットの照合は入力ごとにここで足す) */
  verify: VerifyProofOptions;
  /** `--extract-sources` の書き出し先 */
  extractSourcesDir?: string;
  /** `--extract-sources` のディレクトリ名 (1 回の実行で 1 つ) */
  dirNamer: (base: string) => string;
  /**
   * `--class-package` の原本 (ADR-0715 / #1258)。渡したときだけ、提出物の教材の一覧と、証明に残った入力の補助 (#1315)・SEB の
   * 記録 (#1639) を proof ごとに照合して表示し、`--result-json` の `classMaterials` に載せる。照合は参考で、合否・終了コードには効かない
   */
  classPackage?: AnyClassPackage;
  /** Tier A (`--analysis-bundle`) / Tier S (`--aggregate-bundle`) のバンドルを組むか */
  analysisBundle: boolean;
  aggregateBundle: boolean;
  /**
   * 提出物を読む上限 (既定は shared の `MAX_ZIP_ENTRIES` / `MAX_ZIP_TOTAL_UNCOMPRESSED`)。**CLI のフラグには出さない** —
   * テストが小さい上限で確かめるための継ぎ目
   */
  limits?: SubmissionReadLimits;
}

/** ZIP の印 (verifier の `readSubmission` が ZIP と見分けるのと同じ、先頭の `PK`) */
function startsLikeZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

/**
 * 拡張子は `.zip` なのに ZIP の印で始まらない入力の理由。verifier は中身で見分けるのでこれを JSON として読むが、切り替え前の CLI は
 * 拡張子で ZIP として読み、JSZip の失敗の文言をそのまま出していた。同じ読み込みで同じ文言を作る (#1260)
 */
async function notZipError(bytes: Uint8Array, limits: SubmissionReadLimits | undefined): Promise<Error> {
  try {
    await loadZipWithinLimits(bytes, limits);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  // 先頭にデータを足した ZIP (自己解凍形式など) は JSZip なら読めるが、verifier は ZIP と見なさない
  return new Error('Unsupported ZIP: the file does not start with a ZIP entry');
}

/** 拡張子は `.json` なのに ZIP の印で始まる入力の理由。切り替え前の CLI は JSON として読み、その失敗の文言を出していた */
function notJsonError(bytes: Buffer): Error {
  try {
    JSON.parse(bytes.toString('utf-8'));
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  // `PK` で始まる文字列は JSON ではないので、ここへは来ない
  return new Error('Invalid proof file structure');
}

/**
 * 読めなかった提出物の文言。切り替え前の CLI と同じものを出す: 元のエラー (JSZip・`JSON.parse`・shared の上限) があればその文言、
 * 無ければ固定の文言
 */
function readErrorMessage(error: SubmissionReadError, ext: string, limits: SubmissionReadLimits | undefined): string {
  switch (error.code) {
    case 'no-proof':
      return 'No proof file found in ZIP';
    case 'not-a-proof':
      return 'Invalid proof file structure';
    default:
      if (error.cause instanceof Error) return error.cause.message;
      if (error.code === 'max-total-bytes-exceeded') {
        const limit = limits?.maxTotalBytes ?? MAX_ZIP_TOTAL_UNCOMPRESSED;
        return ext === '.zip'
          ? `ZIP extraction exceeds budget (${limit} bytes)`
          : `Proof file size exceeds limit (${limit} bytes)`;
      }
      return error.message;
  }
}

/**
 * 入力を読む。形式は拡張子で決め (切り替え前と同じ)、中身の形式が拡張子と違えば、切り替え前の CLI と同じ文言で読めない扱いにする。
 * 読めなければ、その文言の Error を投げる
 */
async function readInput(input: string, limits: SubmissionReadLimits | undefined): Promise<SubmissionContainer> {
  const filePath = resolve(input);
  const ext = extname(filePath).toLowerCase();
  if (ext !== '.zip' && ext !== '.json') throw new Error(`Unsupported file type: ${ext}. Use .json or .zip`);

  const bytes = await readFile(filePath);
  // verifier は中身の先頭で ZIP か JSON かを見分けるので、拡張子と食い違う入力はここで止める (`.zip` という名前の JSON を通さない)
  if (ext === '.zip' && !startsLikeZip(bytes)) throw await notZipError(bytes, limits);
  if (ext === '.json' && startsLikeZip(bytes)) throw notJsonError(bytes);

  let container: SubmissionContainer;
  try {
    container = await readSubmission(bytes, { limits });
  } catch (error) {
    if (error instanceof SubmissionReadError) throw new Error(readErrorMessage(error, ext, limits));
    throw error;
  }
  if (container.kind === 'zip') {
    // 切り替え前の CLI は、画像の照合の前に全 proof のチェーンから撮影の記録を集め、`proof.events` をイベントの列として回せない
    // proof があると、その例外 (`events is not iterable`) で入力ごと読めない扱いにしていた。verifier はその proof だけを
    // `unsupported` にするが、CLI は入力ごと落とす振る舞いを保つ (#1260)
    collectChainImageHashes(container.proofs.map(({ proof }) => (proof as ProofFile).proof.events));
  }
  return container;
}

/**
 * 入力 1 つを読み、全 proof を検証して、1 件ずつ表示し `records` に積む。
 *
 * 入力ごとの読込・パース・拡張子の失敗は全体を落とさず、`records.summary` に失敗として積む (#294)。proof 1 件の検証が例外で止まって
 * も、失敗として数えて次の proof へ進む。終了コードは呼び出し側が `records` から決める。
 */
export async function verifyInput(input: string, options: InputOptions, records: InputRecords): Promise<void> {
  const { multiInput, extractSourcesDir } = options;
  const spinner = new Spinner('Loading proof file...');
  spinner.start();

  let container: SubmissionContainer;
  try {
    container = await readInput(input, options.limits);
    if (container.kind === 'json' && extractSourcesDir !== undefined) {
      console.warn(`Warning: --extract-sources only applies to ZIP inputs; nothing was extracted from ${safe(input)}.`);
    }
  } catch (error) {
    spinner.stop();
    const reason = error instanceof Error ? error.message : String(error);
    // 複数入力のときは、どの入力の失敗か分かるよう入力名を前置する。
    printError(multiInput ? `${input}: ${reason}` : reason);
    records.summary.push({ filename: input, valid: false, reason });
    records.results.push(unreadableResultEntry(input, reason));
    return;
  }
  spinner.stop();

  // 表示名: JSON 単体は入力名。ZIP の proof は ZIP 内のパスで、入力が複数のときは別々の ZIP の同名の entry が衝突しないよう
  // 入力名を前置する (summary / --analysis-* の filename も同じ)
  const displayName = (path: string | undefined): string =>
    path === undefined ? input : multiInput ? `${input}:${path}` : path;
  // 全 proof を検証する。1 件でも fail なら exit 1 (CI が部分合格を成功と読まないように)
  const multi = multiInput || container.proofs.length + container.unreadable.length > 1;

  // 授業の教材の一覧の照合 (#1258)。proof の検証とは独立の参考で、提出物の中のパスで引く (JSON 単体は proof 1 件でパスが無い)
  const classMaterials = new Map<string | undefined, ClassAttachmentCheck>();
  if (options.classPackage !== undefined) {
    const checks = checkClassAttachments({
      proofs: container.proofs,
      attachments: container.classAttachments,
      classPackage: options.classPackage,
    });
    for (const check of checks) classMaterials.set(check.proofPath, check);
  }

  // 提出物の書き出し (#409)。検証の成否にかかわらず (検証が例外で止まっても) 書く。失敗は検証の判定とは独立に数える。
  const extract = async (
    filename: string,
    entry: { path?: string; proof: unknown; pair?: SubmissionPair },
    verification: ExtractVerification
  ): Promise<void> => {
    if (extractSourcesDir === undefined || entry.path === undefined) return;
    const claim = entry.proof as { filename?: unknown; language?: unknown; content?: unknown };
    const expected = entry.pair?.expectedSource;
    try {
      const written = await extractProofSources({
        outDir: extractSourcesDir,
        namer: options.dirNamer,
        input,
        proofEntry: entry.path,
        proofFilename: claim.filename,
        language: claim.language,
        content: claim.content,
        pair: entry.pair,
        sourceBytes: expected !== undefined ? container.sources.find((s) => s.path === expected)?.bytes : undefined,
        verification,
      });
      console.log(formatExtractedSources(written.dir, written.files));
    } catch (error) {
      records.extractFailures++;
      printError(`${filename}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  // 1 件の検証中の例外で残りの proof を未検証のまま落とさない。失敗として数えて続ける。
  const recordFailure = async (
    filename: string,
    entry: { path?: string; proof: unknown; pair?: SubmissionPair },
    error: unknown
  ): Promise<void> => {
    const reason = error instanceof Error ? error.message : String(error);
    printError(`${filename}: ${reason}`);
    records.summary.push({ filename, valid: false, reason });
    records.results.push(unreadableResultEntry(filename, reason));
    await extract(filename, entry, { kind: 'error', reason });
  };

  // proof 1 件の表示 (ヘッダ・空行・進捗) は、verifier がその proof の検証を始めたときに出す
  let started: { index: number; progressBar: ProgressBar; startTime: number } | undefined;
  const onFileProgress = ({ index, current, total }: SubmissionFileProgress): void => {
    if (started?.index === index) {
      started.progressBar.update(current);
      return;
    }
    if (multi) console.log(formatProofHeader(displayName(container.proofs[index]?.path)));
    started = { index, progressBar: startProofProgress(total), startTime: performance.now() };
  };

  // 同梱ソースの照合の全体 (孤立ソースの表示に使う)。proof ごとの知らせに添えて届く
  let report: SubmissionReport | undefined;
  const onFileResult = async (file: SubmissionFileResult, detail?: SubmissionFileDetail): Promise<void> => {
    // 読めなかったファイルは、全 proof の後にまとめて出す (切り替え前と同じ順)
    if (detail === undefined || file.status !== 'readable') return;
    report = detail.report;
    const { proof: entry, screenshots } = detail;
    const filename = displayName(entry.path);
    const proof = entry.proof as ProofFile;

    let result: CLIVerificationResult;
    try {
      result = await interpretVerifiedProof(
        proof,
        { detail: entry, progressBar: started!.progressBar, startTime: started!.startTime },
        {
          ...options.verify,
          // スクリーンショットは提出物の単位の照合を全 proof に渡す (#147)。JSON 単体は照合していない (undefined)
          screenshotSummary: screenshots?.summary,
          monitoringScreenshots: screenshots ? toMonitoringScreenshotInput(screenshots.checks) : undefined,
        }
      );
    } catch (error) {
      await recordFailure(filename, entry, error);
      return;
    }
    // 提出物の不整合は proof 自体の改ざんではないので integrity (assurance) は落とさず、総合 valid だけを落とす (#293)。
    const submission =
      entry.pair && file.source.status !== 'not-checked'
        ? { pair: entry.pair, severity: file.source.severity }
        : undefined;
    const valid = result.valid && submission?.severity !== 'failure';
    console.log(formatResult({ ...result, valid, submission }));
    // 配布物との照合 (#1258) は合否の後に出し、valid には入れない。SEB の記録 (#1639) は、検証を通ったものだけを照合する
    const materialsCheck = classMaterials.get(entry.path);
    const classCheck =
      materialsCheck &&
      options.classPackage &&
      withClassSebEvidence(materialsCheck, result.sebRecords ?? null, options.classPackage);
    if (classCheck) console.log(formatClassMaterials(classCheck));
    await extract(filename, entry, {
      kind: 'completed',
      valid,
      chainValid: result.chainValid,
      metadataValid: result.metadataValid,
      integrity: result.assurance.integrity,
      ...(result.errorMessage !== undefined ? { errorMessage: result.errorMessage } : {}),
    });
    records.summary.push({
      filename,
      valid,
      ...(result.valid && !valid ? { reason: 'Submission: bundled source does not match the verified proof' } : {}),
    });
    records.results.push(buildResultEntry(filename, valid, result, classCheck));
    // policy (#296) と区間ごとの集計 (#1019。サーバの時刻を含む) は追加のみ。--analysis-bundle (ADR-0024 の content-free 派生物) には載せない。
    records.analyses.push({
      filename,
      valid,
      policy: result.policy,
      analysis: result.analysis,
      ...(result.coverageIntervals ? { coverageIntervals: result.coverageIntervals } : {}),
    });
    // Tier A バンドル (ADR-0024): content-free な派生ビュー。Tier S は Tier A から shared の allowlist (toAggregateBundle) で作る。
    if (options.analysisBundle || options.aggregateBundle) {
      const bundle = buildAnalysisBundle({
        // #219: gate 込みの result.valid ではなく整合性そのものを渡す (理由は関数の doc)。
        integrityValid: toBundleIntegrityValid(result.assurance),
        processSummary: result.processSummary,
        analysis: result.analysis,
        assurance: result.assurance,
      });
      if (options.analysisBundle) records.bundles.push({ filename, ...bundle });
      if (options.aggregateBundle) records.aggregates.push(toAggregateBundle(bundle));
    }
  };

  // verifier の中で proof 1 件の検証が例外で止まったとき。verifier は残りの proof を続け、最後にその例外で reject する
  const proofErrors = new Set<unknown>();
  const onProofError = async (failure: SubmissionProofFailure): Promise<void> => {
    report = failure.report;
    proofErrors.add(failure.error);
    await recordFailure(displayName(failure.path), failure, failure.error);
  };

  try {
    const run = await verifySubmissionWithDetail(container, {
      ...verifierOptions(options.verify),
      onFileProgress,
      onFileResult,
      onProofError,
    });
    if (run.status === 'readable') report = run.report;
  } catch (error) {
    // proof ごとに失敗として数えた例外だけを飲む。それ以外 (表示や書き出しの不具合) は隠さない
    if (!proofErrors.has(error)) throw error;
  }

  // 孤立ソース (どの proof の期待名にも当たらない同梱ファイル) は警告だけ。exit code には影響しない (#293)。
  if (report && report.orphanSources.length > 0) {
    console.log(formatOrphanSources(report.orphanSources));
  }

  // 読めなかった proof も他の proof の検証を止めず、失敗として数える (#292)。単独でもファイル名が出るよう、ヘッダは常に出す。
  for (const { path, code } of container.unreadable) {
    const filename = displayName(path);
    console.log(formatProofHeader(filename));
    console.log(formatUnreadableProof(code));
    records.summary.push({ filename, valid: false, reason: code });
    records.results.push(unreadableResultEntry(filename, code));
  }
}
