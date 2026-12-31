/**
 * `--result-json` (#588): 検証の結論を機械可読に書き出すための純関数。
 *
 * 「落ちたか」だけでなく「どの検査で落ちたか」を e2e などが assert できるようにする。
 * exit code の体系は変えない (advisory)。shared の検証ロジックには触れず、
 * `FullVerificationResult` が返す各フィールドから導くだけ。
 */

import {
  unsupportedLayer,
  type AcceptancePolicyViolationCode,
  type ClassAttachmentCheck,
  type MonitoringEvidence,
  type SebEvidence,
  type InputConditionsEvidence,
  type CheckpointReceiptSummary,
  type RecordedOperations,
  type SpecId,
  type SignedCheckpointsVerificationResult,
  type SpecSupport,
  type TemporalLevel,
} from '@typedcode/shared';
import type { LanguageHistoryEntry } from './specResult.js';
import type { CLIVerificationResult } from './verify.js';

/**
 * 落ちた理由の代表 1 つ (`deriveFailedCheck` の優先順位で選ぶ)。valid なら null。
 * 検査の実行順で最初に落ちたものとは限らない。
 */
export type FailedCheck =
  | 'unreadable'
  | 'version'
  | 'metadata'
  | 'root'
  | 'chain'
  | 'content'
  | 'finalHash'
  | 'checkpoint'
  | 'rootAnchor'
  | 'sessionToken'
  | 'policy'
  // 上のどれにも当たらないのに valid=false のとき (exam 束縛の失敗・スクリーンショット改ざん・提出物の不一致)。
  | 'other';

/** `deriveFailedCheck` の入力。`FullVerificationResult` のフィールド + CLI が足す総合 valid。 */
export interface FailedCheckInput {
  /** CLI の総合 valid (exam 束縛・スクリーンショット・提出物の gate も含む) */
  valid: boolean;
  /** 仕様への対応の判定。`supported` 以外は検査を実施していないので、以下の false を読まない */
  support: SpecSupport;
  metadataValid: boolean;
  rootValid?: boolean;
  chainValid: boolean;
  finalHashValid?: boolean;
  contentValid?: boolean;
  checkpointValid?: boolean;
  /** chain / checkpoint が落ちた index。chain の失敗では必ず付き、finalHash 単独の失敗では付かない */
  errorAt?: number;
  rootAnchorFailure?: unknown;
  sessionTokenMismatch?: boolean;
  signedCheckpoints?: Pick<SignedCheckpointsVerificationResult, 'anchored' | 'valid'>;
  policyViolationCodes: readonly string[];
}

/**
 * 落ちた理由の代表 1 つを、下の優先順位で選んで返す。複数の検査が同時に落ちたときは、番号の小さい
 * (同じ番号の中では上の) ものを返し、ほかの失敗は返さない。
 *
 * これは診断の優先順位であって、検査の実行順ではない (`verifyProofFile` は root・token の検証を
 * チェーンより先に実行するが、token の失敗 = rootAnchor はチェーン・内容の失敗より後に選ぶ)。
 * 優先順位は `verifyProofFile` が `errorMessage` に採る順 (shared/src/verification.ts の
 * `verificationError`) に沿わせてあるが、同じではない: root は metadata より先に選ぶので、
 * `errorMessage` がハッシュ不一致の文言でも 'root' を返すことがある。下の「既知の限界」も参照。
 * `errorMessage` の文言から `failedCheck` を推さないこと。
 *
 *  1. version        検査を実施していない (`support` が `supported` でない)。対応していない版・仕様、識別子が無い・読めない
 *     metadata       同じく実施していないが、版は対応していて構造だけが仕様を満たさない legacy 1.2.0 (shared の `unsupportedLayer`)
 *  2. root           root の不一致 (fingerprint / nonce / deviceId / 初期ハッシュ)。metadata の一部だが、より具体的。
 *                    nonce の書き換えは typingProofHash も壊すため `errorMessage` は先にハッシュ不一致の文言を出すが、
 *                    落ちた層としてはより具体的な root を返す
 *     metadata       typingProofHash・イベント由来のメタデータ (totalEvents など)・欠落。root が通っているときだけ。
 *                    イベントの複製・削除は totalEvents の不一致でここで落ちる (chain / finalHash より前に評価される)
 *  3. chain          ハッシュチェーン (previousHash / hash / sequence / PoSW)。`errorAt` が付く
 *     finalHash      最終ハッシュの不一致 (チェーンは通る。末尾の切り詰めなど)
 *     checkpoint     ハッシュチェーン上の checkpoint の不一致
 *     content        イベントを再生した内容と proof.content の不一致
 *  4. rootAnchor     token を検証できない (#329。改ざんではなく時刻アンカー層の失敗)
 *  5. sessionToken   token と署名 cp の sessionId の不一致
 *     checkpoint     署名 cp の検証失敗 (anchored なのに invalid)
 *  6. policy         受理ポリシー (`--require-*`) の違反。整合性が通ったときだけ評価される
 *  7. other          上のどれでもないのに valid=false (exam 束縛・スクリーンショット・提出物)
 *
 * 既知の限界 (shared を変えずに導くための割り切り):
 * - chain と finalHash: `finalHashValid` はチェーンが落ちたときも false になる。`errorAt` の有無で分け、
 *   finalHash 単独の失敗と checkpoint の失敗が同時に起きて `errorAt` が付いたときは 'chain' と読む。
 * - 'root' と metadata 欠落: メタデータが丸ごと無い proof も `rootValid` が false で 'root' になる。
 */
export function deriveFailedCheck(input: FailedCheckInput): Exclude<FailedCheck, 'unreadable'> | null {
  if (input.valid) return null;

  if (input.support.status !== 'supported') return unsupportedLayer(input.support);

  if (!input.metadataValid) return input.rootValid === false ? 'root' : 'metadata';

  if (!input.chainValid) {
    if (input.finalHashValid === false) return input.errorAt !== undefined ? 'chain' : 'finalHash';
    if (input.checkpointValid === false) return 'checkpoint';
    if (input.contentValid === false) return 'content';
    // chainValid が false なのにどの下位検査も false でない: chain の失敗と読む (フィールドの食い違い)
    return 'chain';
  }

  if (input.rootAnchorFailure) return 'rootAnchor';
  if (input.sessionTokenMismatch) return 'sessionToken';
  if (input.signedCheckpoints?.anchored && !input.signedCheckpoints.valid) return 'checkpoint';
  if (input.policyViolationCodes.length > 0) return 'policy';
  return 'other';
}

/** `--result-json` の 1 要素 */
export interface ResultJsonEntry {
  filename: string;
  valid: boolean;
  /** shared の `integrityValid` (受理ポリシー・CLI の gate を足す前の結論)。読めなかった入力は false */
  integrityValid: boolean;
  failedCheck: FailedCheck | null;
  errorMessage: string | null;
  rootAnchored: boolean;
  /** 三層保証 (`deriveAssurance`) の temporal。検証できなかった入力は null */
  temporal: TemporalLevel | null;
  policyViolations: AcceptancePolicyViolationCode[];
  /**
   * 検証に使った仕様 (#933。shared の `identifyProofSpec`): `legacy-typing-proof@1.2.0` / `typing-proof@2` /
   * `typing-proof@2`。
   * 仕様の検証器を選べなかった入力 (未対応の版・形式不正) は null。読めなかった入力 (`unreadable`) には付かない。
   */
  spec?: SpecId | null;
  /**
   * この検証器がその proof の仕様に対応していなかった理由 (#995)。**検査を実施しなかった proof のときだけ付く**
   * (付いていなければ対応している。読めなかった入力にも付かない)。`status` は `unsupported` (識別子は正しいが未登録) か
   * `malformed` (識別子か構造が不正)、`code` は固定の語彙。`declared` は proof が名乗った版・仕様を shared が正規化した値で、
   * 読めなかった項目は無い。
   */
  support?: SpecSupport;
  /**
   * 新仕様 (typing-proof@N) の言語の履歴 (#933。チェーンの `languageSet` から導いた切り替えの履歴)。legacy と、履歴を導けなかった
   * proof は null。読めなかった入力には付かない。
   */
  languageHistory?: LanguageHistoryEntry[] | null;
  /**
   * typing-proof@2 で増えた記録の要約 (#1145・#1146): 答案の文字の由来 (数えられなければ `characterOrigins: null`)・
   * 編集の原因・検索と置換・撮影の失敗・実行環境の確認。記録しない仕様の proof は
   * `{status: 'not-recorded-by-spec'}`、チェーンの検査を通らなかった proof は `{status: 'chain-check-failed'}` だけ。検査を
   * 実施しなかった proof と、読めなかった入力には付かない。**検索語と置換の文字列 (利用者が入れた値) をそのまま含む**。
   */
  recordedOperations?: RecordedOperations;
  /**
   * 署名 cp を受け取った記録から読める時刻の範囲 (#1147)。`intervals` は全件 (テキスト出力は、発行の間が長い数件だけ)。記録しない
   * 仕様の proof は `{status: 'not-recorded-by-spec'}`、受領が無い proof は `{status: 'no-record'}`、チェーンか署名 cp の検査を
   * 通らなかった proof は `{status: 'check-failed'}` だけ。検査を実施しなかった proof と、読めなかった入力には付かない。
   */
  checkpointReceipts?: CheckpointReceiptSummary;
  /**
   * 監視証拠の要約 (#722 / ADR-0061)。`--require-screenshots` / `--require-screen-share` を立て、整合性が通った proof の
   * ときだけ付く (要件を立てなければ要素の形を変えない)。
   */
  monitoring?: MonitoringEvidence;
  /**
   * SEB の記録と問題パッケージの Config Key の照合 (#1053 / ADR-0064)。`--require-seb` を立て、整合性が通った proof のときだけ付く
   * (要件を立てなければ要素の形を変えない)。問題束縛に落ちた proof は受理ポリシーを評価しないので `policyViolations` は空のままで、
   * 照合できなかった理由はここの `code` に出る。
   */
  seb?: SebEvidence;
  /**
   * 問題パッケージの入力条件 (貼り付けと入力の補助) と記録の照合 (#1324 / ADR-1017)。`--exam-package` と照合できた proof と、
   * `--require-input-conditions` を立てて整合性が通った proof に付く。要件を立てなければ参考で、`valid` にも終了コードにも効かない。
   */
  inputConditions?: InputConditionsEvidence;
  /**
   * 授業の教材の一覧と `.tcclass` の原本の照合 (ADR-0715 / #1258。shared の `checkClassAttachments`)。`--class-package` を
   * 渡したときだけ付く (渡さなければ要素の形を変えない)。`seb` は SEB の記録と Config Key の照合 (#1639) で、上の `seb`
   * (`--require-seb`) とは別。**参考で、`valid` にも終了コードにも効かない**。`classId`・
   * `problemId`・教材と生成物の名前は提出物の自己申告 (未信頼) をそのまま含む。
   */
  classMaterials?: Omit<ClassAttachmentCheck, 'proofPath'>;
}

/**
 * CLI の gate (exam 束縛・スクリーンショット・提出物) を足した総合 valid と、検証の結果から 1 要素を組む。`classMaterials` は
 * `--class-package` の照合 (合否には使わない)
 */
export function buildResultEntry(
  filename: string,
  valid: boolean,
  result: CLIVerificationResult,
  classMaterials?: ClassAttachmentCheck
): ResultJsonEntry {
  const failedCheck = deriveFailedCheck({
    valid,
    support: result.support,
    metadataValid: result.metadataValid,
    rootValid: result.rootValid,
    chainValid: result.chainValid,
    finalHashValid: result.finalHashValid,
    contentValid: result.contentValid,
    checkpointValid: result.checkpointValid,
    errorAt: result.errorAt,
    rootAnchorFailure: result.rootAnchorFailure,
    sessionTokenMismatch: result.sessionTokenMismatch,
    signedCheckpoints: result.signedCheckpoints,
    policyViolationCodes: result.policy.violations.map((v) => v.code),
  });
  return {
    filename,
    valid,
    integrityValid: result.integrityValid,
    failedCheck,
    // 成功時の `result.errorMessage` は成功の文言 ("All hashes verified successfully") なので載せない。
    // 'other' は shared の errorMessage に理由が無い (CLI の gate で落ちた) ので、gate ごとの理由を載せる。
    errorMessage:
      failedCheck === null
        ? null
        : failedCheck !== 'other'
          ? (result.errorMessage ?? null)
          : result.valid
            ? 'Submission: bundled source does not match the verified proof'
            : result.exam?.binding?.valid === false
              ? (result.exam.binding.reason ?? 'Exam binding verification failed')
              : 'Screenshot verification failed (tampered screenshot)',
    rootAnchored: result.rootAnchored,
    temporal: result.assurance.temporal,
    policyViolations: result.policy.violations.map((v) => v.code),
    spec: result.spec ?? null,
    ...(result.support.status !== 'supported' ? { support: result.support } : {}),
    languageHistory: result.languageHistory ?? null,
    ...(result.recordedOperations ? { recordedOperations: result.recordedOperations } : {}),
    ...(result.checkpointReceipts ? { checkpointReceipts: result.checkpointReceipts } : {}),
    ...(result.monitoring ? { monitoring: result.monitoring } : {}),
    ...(result.seb ? { seb: result.seb } : {}),
    ...(result.inputConditions ? { inputConditions: result.inputConditions } : {}),
    ...(classMaterials ? { classMaterials: withoutProofPath(classMaterials) } : {}),
  };
}

/** 照合の結果から、要素の `filename` と重なる提出物の中のパスを外す */
function withoutProofPath({
  proofPath: _path,
  ...check
}: ClassAttachmentCheck): Omit<ClassAttachmentCheck, 'proofPath'> {
  return check;
}

/** 読めなかった入力 (ZIP 内の壊れた proof・拡張子違い・検証中の例外) */
export function unreadableResultEntry(filename: string, reason: string): ResultJsonEntry {
  return {
    filename,
    valid: false,
    integrityValid: false,
    failedCheck: 'unreadable',
    errorMessage: reason,
    rootAnchored: false,
    temporal: null,
    policyViolations: [],
  };
}
