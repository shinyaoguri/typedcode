/**
 * 同じ提出物を、検証 SDK (`@typedcode/verifier` の公開入口)・verify-cli・検証 Web の 3 者に渡し、結果を同じ意味の 4 つに写す
 * テスト用の部品 (#1265)。比べるのは `submissionWorkerParity.test.ts`。
 *
 * - SDK: `verifySubmission` の公開の結果だけを読む
 * - verify-cli: `cli.ts` が入力ごとに呼ぶ `verifyInput` を呼び、`--result-json` の要素と、表示する関数 (`formatResult`) に渡った値を
 *   読む (検査の項目は `--result-json` に全部は載らない。`cli.ts` は import しただけで process を操作するので呼ばない)
 * - Web: 本番と同じ組み立て (`submissionWorkerStack.ts`) で開き、proof の行 (タブの状態) を読む。Worker だけを同じスレッドで動かす
 *
 * 写し方は、3 者が同じ意味で持つ値だけを対象にし、欄の過不足は見ない (結果の JSON に欄が増えても、ここは変わらない)。表示用の文は
 * 比べない。例外は、読めなかったファイルの理由だけで、Web はコードを持たないので、出した文言をコードに戻す。
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import type { CheckpointPublicKey, ExamAuthorityKey, SpecSupport } from '@typedcode/shared';
import {
  officialTrustSnapshot,
  verifySubmission,
  type AcceptancePolicy,
  type CheckName,
  type ProofResult,
  type ReadableFileResult,
  type ReadableSubmissionResult,
  type SubmissionReadLimits,
  type SubmissionResult,
} from '@typedcode/verifier';
import { createDirNamer } from '../../../../verify-cli/src/extractSources.js';
import type { VerificationOutput } from '../../../../verify-cli/src/output.js';
import type { ResultJsonEntry } from '../../../../verify-cli/src/resultJson.js';
import type { CLIVerificationResult } from '../../../../verify-cli/src/verify.js';
import { createInputRecords, verifyInput, type InputRecords } from '../../../../verify-cli/src/verifyInput.js';
import { t } from '../../i18n/index.js';
import { readableEvents } from '../../services/proofEvents.js';
import { summarizeTabScreenshots } from '../../services/screenshotSummary.js';
import { summarizeVerification, type VerificationSummary } from '../../services/verificationSummary.js';
import type { VerificationResultData, VerifyTabState } from '../../types.js';
import { openSubmission } from './submissionWorkerStack.js';

/** verify-cli が proof 1 件の表示に渡した値 (表示の順 = `--result-json` の順) */
type CliOutput = CLIVerificationResult & Pick<VerificationOutput, 'submission'>;
const cliOutputs = vi.hoisted((): unknown[] => []);
vi.mock('../../../../verify-cli/src/output.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../verify-cli/src/output.js')>();
  return {
    ...original,
    formatResult: (output: CliOutput) => {
      cliOutputs.push(output);
      return original.formatResult(output);
    },
  };
});

/** 3 者に同じ値を渡す検証の条件 */
export interface Conditions {
  mode: 'full' | 'fast';
  evaluationTime: string;
  /** 信頼する鍵。省略は公式の registry (3 者とも、staging と beta の鍵は数えない) */
  keys?: { checkpoint: CheckpointPublicKey[]; examAuthority: ExamAuthorityKey[] };
  /** 問題パッケージを JSON.parse した値 (試験) */
  examPackage?: unknown;
  limits?: SubmissionReadLimits;
  /** 受理の要件。Web には渡す口が無い */
  policy?: AcceptancePolicy;
}

/** 渡す提出物。`name` の拡張子が形式を決める (CLI と Web) */
export interface Submission {
  name: 'export.zip' | 'proof.json';
  bytes: Uint8Array;
}

export interface CliRun {
  /** `results` が `--result-json` の中身、`summary` の全件 valid が終了コード 0 */
  records: InputRecords;
  /** 検証した proof ごとの、表示に渡した値 (`results` のうち読めたものと同じ順) */
  outputs: CliOutput[];
  /** 入力のパス。JSON 単体と、読めなかった入力の表示名になる */
  input: string;
}

export interface WebRow {
  /** 提出物の中のパス。JSON 単体には無い */
  path?: string;
  tab: VerifyTabState;
}

export interface WebRun {
  /** proof の行 */
  rows: WebRow[];
  /** ステータスバーに出す集約 (`N/M passed`) */
  summary: VerificationSummary;
  /** ステータスバーに出したエラー */
  errors: string[];
}

export async function runSdk({ bytes }: Submission, conditions: Conditions): Promise<SubmissionResult> {
  const { keys, ...options } = conditions;
  const official = officialTrustSnapshot();
  return verifySubmission(bytes, {
    ...options,
    trust: keys ? { ...official, checkpointKeys: keys.checkpoint, examAuthorityKeys: keys.examAuthority } : official,
  });
}

export async function runCli({ name, bytes }: Submission, conditions: Conditions): Promise<CliRun> {
  const input = join(mkdtempSync(join(tmpdir(), 'tc-parity-')), name);
  writeFileSync(input, bytes);
  const { mode, evaluationTime, keys, examPackage, limits, policy } = conditions;
  const records = createInputRecords();
  cliOutputs.length = 0;
  await verifyInput(
    input,
    {
      multiInput: false,
      verify: {
        mode,
        evaluationTime,
        examPackage,
        ...(keys ? { signedCheckpointKeyRegistry: keys.checkpoint, examAuthorityKeyRegistry: keys.examAuthority } : {}),
        ...policy,
      },
      limits,
      dirNamer: createDirNamer(),
      analysisBundle: false,
      aggregateBundle: false,
    },
    records
  );
  return { records, outputs: [...cliOutputs] as CliOutput[], input };
}

/** 「問題パッケージを読み込む」で開くファイル選択に、`examPackage` のファイルを渡す */
function choosePackage(examPackage: unknown): void {
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    const transfer = new DataTransfer();
    transfer.items.add(new File([JSON.stringify(examPackage)], 'exam.tcexam'));
    this.files = transfer.files;
    this.dispatchEvent(new Event('change'));
  });
}

export async function runWeb({ name, bytes }: Submission, conditions: Conditions): Promise<WebRun> {
  const { mode, evaluationTime, keys, examPackage, limits } = conditions;
  const web = await openSubmission(
    new File([bytes as BlobPart], name),
    {
      evaluationTime,
      trustStagingKeys: false,
      trustBetaKeys: false,
      limits,
      ...(keys ? { signedCheckpointKeyRegistry: keys.checkpoint, examAuthorityRegistry: keys.examAuthority } : {}),
    },
    mode
  );
  // Web は開いた後で、タブごとに問題パッケージを読み込んで検証し直す
  if (examPackage !== undefined) {
    choosePackage(examPackage);
    for (const { id } of web.proofTabs()) await web.files.loadExamManifestForTab(id);
    await web.settled();
  }
  return {
    rows: web.proofTabs().map((tab) => ({ path: web.pathOf(tab.id), tab: { ...tab } })),
    summary: summarizeVerification(web.tabManager.getAllTabs()),
    errors: web.statusBar.setError.mock.calls.map(([message]) => String(message)),
  };
}

/** JSON 単体の proof の見出し (3 者とも提出物の中のパスを持たない) */
export const SINGLE_PROOF = '(single proof)';

/** ファイルの結論。読めなかったファイルは理由のコードまで */
type Conclusion = 'accepted' | 'rejected' | 'unsupported' | `unreadable: ${string}`;

/**
 * 検査の項目ごとの結果。3 者が同じ意味で持つものだけ。確かめていない項目は、理由も値に含める
 * (`not-checked: <理由>`)
 */
export interface Items {
  /** 検証に使った仕様と、対応していなければその理由のコード */
  spec: string;
  metadata: string;
  root: string;
  chain: string;
  posw: string;
  signedCheckpoints: string;
  sessionAnchor: string;
  problemBinding: string;
  /** 同梱ソースの照合 */
  source: string;
  /** 画像の一覧の照合の件数。一覧が無ければ `none`、JSON 単体は `not-checked` */
  images: string;
}

/** 比べる 4 つ */
export interface View {
  /** 1. ファイル一覧 (証明として読めなかったファイルを含む) */
  files: string[];
  /** 2. ファイルごとの結論 */
  conclusions: Record<string, Conclusion>;
  /** 3. 項目ごとの結果と、確かめていない理由 (証明として読めたファイルだけ) */
  items: Record<string, Items>;
  /**
   * チェーンに記録があるのに一覧に無い画像の数 (抜き取りの疑い)。Web はタブごとに数えるので、提出物の合計で比べる。照合して
   * いなければ無い
   */
  imagesOnlyInChain?: number;
  /** 4. 受理結果。提出物全体を通したか (verify-cli は終了コード 0、Web は集約の全件が passed) */
  accepted: boolean;
}

const verdict = (passed: boolean | undefined): string => (passed ? 'pass' : 'fail');

function describeSpec(support: SpecSupport | ProofResult['support']): string {
  return support.status === 'supported' ? String(support.spec) : `${support.status}: ${support.code}`;
}

function describeSource(source: { status: string; severity?: string } | undefined): string {
  if (!source || source.status === 'not-checked') return 'not-checked';
  return source.status === 'match' ? 'match' : `${source.status} (${source.severity})`;
}

function describeImages(
  images: { total: number; verified: number; missing: number; tampered: number } | undefined
): string {
  if (!images) return 'not-checked';
  if (images.total === 0) return 'none';
  return `${images.verified}/${images.total} verified, ${images.missing} missing, ${images.tampered} tampered`;
}

/** 確かめていない proof の項目 */
const UNEVALUATED = {
  metadata: 'not-checked',
  root: 'not-checked',
  chain: 'not-checked',
  posw: 'not-checked',
  signedCheckpoints: 'not-checked',
  sessionAnchor: 'not-checked',
  problemBinding: 'not-checked',
} satisfies Partial<Items>;

function viewOf<T>(
  entries: ReadonlyArray<readonly [path: string, entry: T]>,
  { accepted, imagesOnlyInChain }: Pick<View, 'accepted' | 'imagesOnlyInChain'>,
  conclusionOf: (entry: T) => Conclusion,
  itemsOf: (entry: T) => Items | undefined
): View {
  const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    files: sorted.map(([path]) => path),
    conclusions: Object.fromEntries(sorted.map(([path, entry]) => [path, conclusionOf(entry)])),
    items: Object.fromEntries(
      sorted.flatMap(([path, entry]) => {
        const items = itemsOf(entry);
        return items ? [[path, items]] : [];
      })
    ),
    imagesOnlyInChain,
    accepted,
  };
}

// ---------------------------------------------------------------------------
// SDK
// ---------------------------------------------------------------------------

function sdkItems(file: ReadableFileResult, submission: ReadableSubmissionResult): Items {
  const { support, checks, evaluation, trust } = file.proof;
  const { screenshots } = submission;
  const shared = {
    spec: describeSpec(support),
    source: describeSource(file.source),
    images: describeImages(
      screenshots.status === 'checked'
        ? screenshots
        : screenshots.reason === 'no-screenshots'
          ? { total: 0, verified: 0, missing: 0, tampered: 0 }
          : undefined
    ),
  };
  if (support.status !== 'supported') return { ...UNEVALUATED, ...shared };
  /** すべて通った (対象の無い検査は通ったものに数える) か */
  const allPassed = (...names: CheckName[]) =>
    verdict(names.every((name) => checks[name].status === 'pass' || checks[name].status === 'not-applicable'));
  const anchor = (name: 'signedCheckpoints' | 'sessionAnchor', role: 'checkpoint' | 'session-token'): string => {
    const { status } = checks[name];
    if (status !== 'not-applicable') return status;
    const uncounted = trust.keys.some((key) => key.role === role && key.untrustedEnvironment !== undefined);
    return uncounted ? 'not-counted: untrusted environment' : 'none';
  };
  const { posw, problemBinding } = checks;
  return {
    ...shared,
    metadata: allPassed('structure', 'metadata', 'root', 'declarations'),
    root: allPassed('root'),
    chain: allPassed('chain', 'finalHash', 'content', 'checkpoints'),
    posw:
      posw.status === 'not-checked'
        ? `not-checked: ${evaluation.mode === 'fast' ? 'skipped' : 'not-reached'}`
        : posw.status,
    signedCheckpoints: anchor('signedCheckpoints', 'checkpoint'),
    sessionAnchor: anchor('sessionAnchor', 'session-token'),
    problemBinding: problemBinding.status,
  };
}

export function sdkView(result: SubmissionResult): View {
  if (result.status !== 'readable') throw new Error(`the SDK could not read the submission: ${result.code}`);
  const { screenshots } = result;
  const none = screenshots.status === 'not-checked' && screenshots.reason === 'no-screenshots' ? 0 : undefined;
  return viewOf(
    result.files.map((file) => [file.path ?? SINGLE_PROOF, file] as const),
    {
      accepted: result.decision === 'accepted',
      imagesOnlyInChain: screenshots.status === 'checked' ? screenshots.chainOnly : none,
    },
    (file) => (file.status === 'unreadable' ? `unreadable: ${file.code}` : (file.decision as Conclusion)),
    (file) => (file.status === 'unreadable' ? undefined : sdkItems(file, result))
  );
}

// ---------------------------------------------------------------------------
// verify-cli と検証 Web
// ---------------------------------------------------------------------------

/** verify-cli と検証 Web が、検証の結果のうち同じ名前・同じ意味で持つ欄 */
type SharedAxes = Pick<
  VerificationResultData & CliOutput,
  | 'support'
  | 'metadataValid'
  | 'rootValid'
  | 'chainValid'
  | 'poswCheck'
  | 'rootAnchored'
  | 'rootAnchorFailure'
  | 'rootAnchorUntrustedKey'
  | 'sessionTokenMismatch'
>;

interface AppAxes extends Omit<SharedAxes, 'rootAnchored'> {
  rootAnchored?: boolean;
  signed: { anchored?: boolean; valid?: boolean; uncounted: boolean };
  exam?: { present: boolean; packageProvided: boolean; binding?: { valid: boolean } };
  source: Parameters<typeof describeSource>[0];
  images: Parameters<typeof describeImages>[0];
}

function appItems(axes: AppAxes): Items {
  const shared = {
    spec: describeSpec(axes.support),
    source: describeSource(axes.source),
    images: describeImages(axes.images),
  };
  if (axes.support.status !== 'supported') return { ...UNEVALUATED, ...shared };
  const { poswCheck, signed, exam } = axes;
  const stopped = poswCheck?.status === 'skipped' || poswCheck?.status === 'not-reached';
  const none = (uncounted: boolean) => (uncounted ? 'not-counted: untrusted environment' : 'none');
  return {
    ...shared,
    metadata: verdict(axes.metadataValid),
    root: verdict(axes.rootValid),
    chain: verdict(axes.chainValid),
    posw: stopped ? `not-checked: ${poswCheck.status}` : String(poswCheck?.status),
    signedCheckpoints: signed.anchored ? verdict(signed.valid) : none(signed.uncounted),
    sessionAnchor:
      axes.rootAnchorFailure || axes.sessionTokenMismatch
        ? 'fail'
        : axes.rootAnchored
          ? 'pass'
          : none(axes.rootAnchorUntrustedKey !== undefined),
    problemBinding: !exam?.present
      ? 'not-applicable'
      : exam.packageProvided
        ? verdict(exam.binding?.valid)
        : 'not-checked',
  };
}

function cliConclusion(entry: ResultJsonEntry): Conclusion {
  if (entry.valid) return 'accepted';
  if (entry.failedCheck === 'unreadable') return `unreadable: ${entry.errorMessage}`;
  return entry.support ? 'unsupported' : 'rejected';
}

function cliItems(output: CliOutput): Items {
  const { signedCheckpoints, submission } = output;
  return appItems({
    ...output,
    signed: {
      anchored: signedCheckpoints?.anchored,
      valid: signedCheckpoints?.valid,
      uncounted: (signedCheckpoints?.untrustedKeys?.length ?? 0) > 0,
    },
    source: submission && { status: submission.pair.status, severity: submission.severity },
    images: output.screenshots,
  });
}

export function cliView({ records, outputs, input }: CliRun): View {
  const shown = [...outputs];
  return viewOf(
    records.results.map((entry) => {
      const output = entry.failedCheck === 'unreadable' ? undefined : shown.shift();
      return [entry.filename === input ? SINGLE_PROOF : entry.filename, { entry, output }] as const;
    }),
    {
      accepted: records.summary.every(({ valid }) => valid),
      imagesOnlyInChain: outputs[0]?.screenshots?.chainOnly,
    },
    ({ entry }) => cliConclusion(entry),
    ({ output }) => output && cliItems(output)
  );
}

/** 読めなかった proof の行の文言 → 理由のコード */
function webUnreadableCode(error: string | undefined, path: string): string | undefined {
  const filename = path.split('/').pop()!;
  if (error === t('errors.jsonParseError', { filename })) return 'invalid-json';
  return error === t('errors.proofNotAProof', { filename }) ? 'not-a-proof' : undefined;
}

function webConclusion({ path, tab }: WebRow): Conclusion {
  if (tab.status !== 'error') return tab.status === 'success' || tab.status === 'warning' ? 'accepted' : 'rejected';
  if (!tab.verificationResult) return `unreadable: ${webUnreadableCode(tab.error, path ?? tab.filename) ?? tab.error}`;
  return tab.verificationResult.support.status === 'supported' ? 'rejected' : 'unsupported';
}

const webImages = ({ screenshots, proofData }: VerifyTabState) =>
  summarizeTabScreenshots({ screenshots, events: readableEvents(proofData) });

function webItems({ path, tab }: WebRow): Items | undefined {
  const { verificationResult: result, associatedSourceMismatch: mismatch } = tab;
  if (!result) return undefined;
  // 合った照合は Web の状態に残らない (不一致だけがタブに付く)。JSON 単体には比べるソースが無い
  const compared = path === undefined ? undefined : { status: 'match' };
  return appItems({
    ...result,
    signed: {
      anchored: result.signedCheckpointAnchored,
      valid: result.signedCheckpointValid,
      uncounted: (result.signedCheckpointUntrustedKeys?.length ?? 0) > 0,
    },
    source: mismatch
      ? { status: mismatch.kind, severity: mismatch.severity === 'error' ? 'failure' : mismatch.severity }
      : compared,
    images: webImages(tab),
  });
}

export function webView({ rows, summary }: WebRun): View {
  const counts = rows.flatMap(({ tab }) => webImages(tab)?.chainOnly ?? []);
  return viewOf(
    rows.map((row) => [row.path ?? SINGLE_PROOF, row] as const),
    {
      accepted: summary.total > 0 && summary.passed === summary.total,
      imagesOnlyInChain: counts.length > 0 ? counts.reduce((sum, count) => sum + count, 0) : undefined,
    },
    webConclusion,
    webItems
  );
}
