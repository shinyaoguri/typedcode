/**
 * `@typedcode/verifier/legacy-view` — 公式アプリの既存の表示が shared の結果を読む、移行期間用の入口 (#811 段階 E)。
 *
 * **公開の契約ではない**。#813 の配布物に入れない。公式の Web (`packages/verify`) と CLI (`packages/verify-cli`) の既存の
 * 表示・出力は、shared の結果の内訳 (`detail`) と legacy の形の写し (`projectSpecResult`) を読んでいるので、公開の結果に加えて
 * それを返す。段階 F・G でアプリを `verifySubmission` に切り替えたら縮める。
 *
 * 検証の経路は公開入口の `verifyProof`・`verifySubmission` と同じ 1 本 (`verify.ts` の `runVerification` と、提出物は
 * `submission.ts` の `runSubmission`。proof 1 件ずつに分けるときも、そのファイルごとの手順 `checkFile` を通る)。読み込みも
 * `readSubmission` と同じ 1 回 (`readSubmission.ts` の `readSubmissionDetail`) で、表示だけのファイルも同じ予算で読む。
 */

import {
  verifyDeclaredEventArrayStructure,
  type ScreenshotArtifacts,
  type SpecVerificationResult,
  type StoredEvent,
  type SubmissionPair,
  type SubmissionReport,
} from '@typedcode/shared';
import { assertLimits, assertVerifyOptions } from './context.js';
import {
  SubmissionContainer,
  readSubmissionDetail,
  type SubmissionReadDetail,
  type SubmissionReadError,
} from './readSubmission.js';
import {
  checkFile,
  runSubmission,
  submissionChecks,
  type CheckedProof,
  type CheckedScreenshots,
  type ProofFailure,
  type SubmissionChecks,
  type SubmissionHooks,
} from './submission.js';
import type {
  ProofResult,
  ReadableFileResult,
  ReadableSubmissionResult,
  SubmissionFileResult,
  SubmissionInput,
  SubmissionReadOptions,
  SubmissionVerifyOptions,
  UnreadableSubmissionResult,
  VerifyOptions,
} from './types.js';
import { runVerification } from './verify.js';

export type { SubmissionChecks, SubmissionReadDetail };

export interface ProofWithDetail {
  /** 公開の結果 (`verifyProof` の値と同じ) */
  result: ProofResult;
  /** shared の仕様別の入口の結果そのもの (`detail` 付き)。既存の表示が読む */
  spec: SpecVerificationResult;
  /** 表示・統計・分析が読んでよい events (`readableEvents(input)`) */
  events: StoredEvent[];
}

/**
 * 表示・統計・分析が読んでよい events を返す。イベントの配列として読めない形なら空。
 *
 * 対応していない版の proof も結果を出す (理由を出すため) ので、events が配列であることや要素の形を仮定できない。
 * 形だけを見て、内容の正しさは見ない。仕様の検証器に渡せた proof は構造の検査で同じ形を確かめているので、events がそのまま返る。
 * **typing-proof@2 のイベントは `posw` を持たない** (型は `StoredEvent` のまま返す)。`posw` を読む側は、あるかを確かめること。
 */
export function readableEvents(input: unknown): StoredEvent[] {
  if (!verifyDeclaredEventArrayStructure(input).valid) return [];
  return (input as { proof: { events: StoredEvent[] } }).proof.events;
}

/** `verifyProof` と同じ検証をして、公開の結果に shared の結果と表示用の events を添えて返す */
export async function verifyProofWithDetail(input: unknown, options: VerifyOptions): Promise<ProofWithDetail> {
  const { result, spec } = await runVerification(input, options);
  return { result, spec, events: readableEvents(input) };
}

/** 提出物の proof 1 件の内訳 */
export interface SubmissionProofWithDetail extends ProofWithDetail {
  /** 提出物の中のパス (未信頼)。JSON 単体には付かない */
  path?: string;
  /** JSON.parse した proof (`--extract-sources` と分析が読む) */
  proof: unknown;
  /**
   * 同梱ソースとの対。期待した名前・不一致の要約・決められなかった理由を含む。対にしたソースの本体は、`container.sources` から
   * `pair.expectedSource` で引く。JSON 単体には付かない
   */
  pair?: SubmissionPair;
}

export type SubmissionWithDetail =
  /** 読めなかった。`error.cause` が元のエラー */
  | { status: 'unreadable'; result: UnreadableSubmissionResult; error: SubmissionReadError }
  | {
      status: 'readable';
      /** 公開の結果 (`verifySubmission` の値と同じ) */
      result: ReadableSubmissionResult;
      container: SubmissionContainer;
      /** 証明として読めたファイルの内訳 (`container.proofs` と同じ順)。読めなかったファイルは `container.unreadable` */
      proofs: SubmissionProofWithDetail[];
      /** 同梱ソースの照合の全体。JSON 単体には付かない */
      report?: SubmissionReport;
      /** 画像ごとの判定と集計。JSON 単体には付かない (照合できない。全ゼロの集計とは別) */
      screenshots?: CheckedScreenshots;
    };

/** 検証が終わった proof 1 件の内訳 (`onFileResult` の 2 つ目の引数) */
export interface SubmissionFileDetail extends SubmissionChecks {
  /** `container.proofs` の何件目か */
  index: number;
  proof: SubmissionProofWithDetail;
}

/** 検証が例外で止まった proof 1 件 (`onProofError` の引数)。`report`・`screenshots` は提出物の単位の照合 */
export type SubmissionProofFailure = ProofFailure;

export interface SubmissionWithDetailOptions extends SubmissionVerifyOptions {
  /** `verifySubmission` の `onFileResult` と同じ時に呼び、証明として読めたファイルには内訳を添える */
  onFileResult?: (file: SubmissionFileResult, detail?: SubmissionFileDetail) => void | Promise<void>;
  /**
   * proof 1 件の検証が例外で止まったとき (中断は除く) に呼ぶ。渡すと、そのファイルを飛ばして次の proof へ進み、全ファイルの後で
   * 最初の例外で reject する (結果は返さない)。渡さなければ、`verifySubmission` と同じくその例外ですぐ reject する。
   * verify-cli が「1 件の検証中の例外で残りの proof を未検証のまま落とさない」(#294) を保つための口 (#1260)
   */
  onProofError?: (failure: SubmissionProofFailure) => void | Promise<void>;
}

function withEvents(entry: CheckedProof): SubmissionProofWithDetail {
  return { ...entry, events: readableEvents(entry.proof) };
}

export interface SubmissionReadWithDetailOptions extends SubmissionReadOptions {
  /**
   * 提出物として読むファイル (shared の `submissionEntryFilter` を通ったもの) のうち、表示のために本体も返すものを選ぶ。
   * proof・同梱ソース・画像と同じ ZIP の読み込み・同じ予算で読む (verifier の不変条件 7)。選び方は呼び出し側 (表示) が持つ
   */
  include: (path: string) => boolean;
}

/**
 * `readSubmission` と同じく提出物を 1 回だけ読み、表示だけのために要るファイル (`include` が選んだもの) も同じ予算で返す
 * (公式の Web の一覧・タブ用。#1264)。
 *
 * 読めなければ reject せず `status: 'unreadable'` とエラーを返す (証明が 1 件も無い ZIP も、表示するファイルは返す)。中断されたら
 * `signal.reason` で、呼び出し側の誤りは `TypeError` で reject する。返した `container` は `readSubmission` の値と同じに扱える
 */
export async function readSubmissionWithDetail(
  input: SubmissionInput,
  options: SubmissionReadWithDetailOptions
): Promise<SubmissionReadDetail> {
  if (typeof options?.include !== 'function') {
    throw new TypeError('readSubmissionWithDetail: options.include must be a function');
  }
  return readSubmissionDetail(input, options, options.include, 'readSubmissionWithDetail');
}

function assertContainer(container: SubmissionContainer, caller: string): void {
  if (!SubmissionContainer.is(container)) {
    throw new TypeError(`${caller}: the container must be the one readSubmission returned`);
  }
}

/**
 * 提出物の画像の一覧 (verifier が照合に使う entry。`checkSubmissionWithDetail` の `screenshots.checks` と同じ順) と画像の本体。
 * 一覧が無ければ null。画像の本体は表示のために返す (書き換えない。照合は読み込みの時の値で済んでいる)
 */
export function screenshotArtifactsOf(container: SubmissionContainer): ScreenshotArtifacts | null {
  assertContainer(container, 'screenshotArtifactsOf');
  return SubmissionContainer.screenshotsOf(container);
}

/** 提出物ごとの照合 (読んだ container は書き換えられないので、1 度だけ照合する) */
const checksOfContainer = new WeakMap<SubmissionContainer, Promise<SubmissionChecks>>();

/**
 * 提出物の単位の照合 (同梱ソースの照合の全体と、画像ごとの判定と集計)。`verifySubmission` がファイルの結論に合流させるものと
 * 同じ値で、同じ container には同じ値を返す。JSON 単体には付かない
 */
export async function checkSubmissionWithDetail(container: SubmissionContainer): Promise<SubmissionChecks> {
  assertContainer(container, 'checkSubmissionWithDetail');
  let checks = checksOfContainer.get(container);
  if (!checks) {
    checks = submissionChecks(container);
    checksOfContainer.set(container, checks);
  }
  return checks;
}

export type SubmissionFileWithDetailOptions = Omit<SubmissionVerifyOptions, 'onFileResult'>;

/**
 * 提出物の proof 1 件 (`container.proofs[index]`) だけを、`verifySubmission` のファイルごとの手順 (proof の検証と、同梱ソースの照合・
 * 画像の改ざんの合流) で検証する。返す `file` は、同じ container の `verifySubmission` の結果のそのファイルと同じ。
 *
 * 公式の Web が proof ごとに分けて検証する (軽い proof を先に回す・1 件ずつ中断できる) ための口 (#1264)。
 * proof の検証が投げたら、そのまま reject する
 */
export async function verifySubmissionFileWithDetail(
  container: SubmissionContainer,
  index: number,
  options: SubmissionFileWithDetailOptions
): Promise<{ file: ReadableFileResult; detail: SubmissionFileDetail }> {
  assertContainer(container, 'verifySubmissionFileWithDetail');
  assertVerifyOptions(options, 'verifySubmissionFileWithDetail');
  assertLimits(options.limits, 'verifySubmissionFileWithDetail');
  if (!Number.isInteger(index) || index < 0 || index >= container.proofs.length) {
    throw new RangeError('verifySubmissionFileWithDetail: index must point at a proof of the container');
  }
  const checks = await checkSubmissionWithDetail(container);
  const { file, checked } = await checkFile(container, index, options, checks);
  return { file, detail: { index, proof: withEvents(checked), ...checks } };
}

/** `verifySubmission` と同じ検証をして、公開の結果に、proof ごとの shared の結果・表示用の events・照合の内訳を添えて返す */
export async function verifySubmissionWithDetail(
  input: SubmissionInput | SubmissionContainer,
  options: SubmissionWithDetailOptions
): Promise<SubmissionWithDetail> {
  const { onFileResult, onProofError } = options;
  const hooks: SubmissionHooks = {
    ...(onFileResult
      ? {
          onFileResult: (file, checked) =>
            onFileResult(file, checked && { ...checked, proof: withEvents(checked.proof) }),
        }
      : {}),
    ...(onProofError ? { onProofError } : {}),
  };
  const run = await runSubmission(input, options, hooks);
  if (run.status === 'unreadable') return run;
  return { ...run, proofs: run.proofs.map(withEvents) };
}
