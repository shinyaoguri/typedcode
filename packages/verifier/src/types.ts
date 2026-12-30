/**
 * `@typedcode/verifier` の公開型 (#811 段階 E / ADR-0054 §2)。
 *
 * shared の仕様別の入口 (`verifyProofBySpec`) の結果と同じ軸を、このパッケージの中で名前を付けて定義する。shared の内部型名
 * (`Spec*`) は公開しない (shared の型は内部用で、名前も形も変わりうる)。shared の型からここの型へ写すのは `project.ts` で、
 * 欄やコードがずれたら typecheck が落ちる (`project.ts` の代入と `__tests__/publicTypes.test.ts`)。
 *
 * 公開の結果には仕様ごとの内訳 (shared の `detail`) を入れない。内訳は仕様ごとに形が違い、契約にできない。
 * 公式アプリの既存の表示が読む内訳は `@typedcode/verifier/legacy-view` が別に返す (公開の契約ではない)。
 */

import {
  REGISTERED_SPEC_IDS,
  type CheckpointKeyEnvironment,
  type CheckpointPublicKey,
  type ExamAuthorityKey,
} from '@typedcode/shared';

/** 信頼の入力の要素 (shared の鍵の registry と同じ形。型だけを再 export する) */
export type { CheckpointKeyEnvironment, CheckpointPublicKey, ExamAuthorityKey };

/**
 * 公開の結果の形の版。結果の形を変えたら上げる (shared の結果の版・仕様の版・アプリの版とは別。ADR-0053 §1)
 */
export const VERIFIER_RESULT_SCHEMA = 1 as const;

/** 登録済みの仕様の識別子 (ADR-0053 §2) */
export type SpecId = 'legacy-typing-proof@1.2.0' | 'typing-proof@2';

/** 登録済みの仕様の一覧 (shared の registry の写し)。`policy.acceptedSpecs` の省略は、これをすべて受理する */
export const REGISTERED_SPECS: readonly SpecId[] = Object.freeze([...REGISTERED_SPEC_IDS]);

// ============================================================================
// 入力
// ============================================================================

/**
 * 信頼の入力。既定の registry に黙って落とさないよう、呼び出し側が必ず渡す (空配列は「何も信頼しない」)。
 * 公式の registry を使うなら `officialTrustSnapshot()` の値を渡す。
 */
export interface TrustSnapshot {
  /** snapshot の名前 (結果の `trust.snapshot.label` に写すだけで、判定に使わない) */
  label?: string;
  /**
   * 署名 cp と session token の鍵の一覧。信頼しない環境の鍵も除かずに渡す (除くと「registry に無い鍵」の失敗になる)。
   * 信頼する環境の範囲は `checkpointKeyEnvironments` で渡す
   */
  checkpointKeys: readonly CheckpointPublicKey[];
  /** 時刻の証拠に数える鍵の環境。範囲の外の鍵の証拠は、検査を通っても「証拠が無い」として扱う */
  checkpointKeyEnvironments: readonly CheckpointKeyEnvironment[];
  /** 出題者鍵 (試験の問題パッケージの署名) の一覧 */
  examAuthorityKeys: readonly ExamAuthorityKey[];
}

/** `officialTrustSnapshot` の選択 */
export interface OfficialTrustOptions {
  /** staging の Worker の鍵も時刻の証拠に数えるか。既定 false (production と development だけ) */
  allowStagingKeys?: boolean;
  /** beta 環境の Worker の鍵も時刻の証拠に数えるか (#845)。既定 false。`allowStagingKeys` とは独立 */
  allowBetaKeys?: boolean;
  /** 結果に写す snapshot の名前。既定は `typedcode-official` */
  label?: string;
}

/** 検証の作業量の上限。どれも既定は無い (渡さなければ制限しない) */
export interface VerificationLimits {
  /**
   * 検証するイベントの数の上限 (0 以上の整数)。超えたら検証を始めず、`decision: 'not-evaluated'` を返す。
   * 識別と構造の検査は先に済ませるので、入力の大きさの上限の代わりにはならない
   */
  maxEvents?: number;
}

/**
 * 受理方針 (ADR-0043)。整合性とは別に、採点者が opt-in で足す要件。どれも既定は false。
 * 違反は `acceptance.violations` に出て、`decision` を `rejected` にする (整合性は落とさない)。
 */
export interface AcceptancePolicy {
  /** root がサーバアンカーされていること。exam の proof は、問題パッケージで束縛を確かめたときだけ免除する */
  requireRootAnchor?: boolean;
  /** 署名 cp が主張したイベント数・時間に対して疎でないこと */
  requireAnchorDensity?: boolean;
  /** 署名 cp が 1 件以上あること */
  requireSignedCheckpoints?: boolean;
  /** 最後の署名 cp が最終イベントを指していること */
  requireTerminalAnchor?: boolean;
  /** 受理する仕様。省略は登録済みの仕様をすべて受理する (`REGISTERED_SPECS`) */
  acceptedSpecs?: readonly SpecId[];
}

export interface VerifyOptions {
  /** 信頼の入力 (必須)。欠けていれば TypeError */
  trust: TrustSnapshot;
  /** 評価時刻 (ISO 8601。必須)。結果の `evaluation.time` に写す。いまの規則は判定に使わない */
  evaluationTime: string;
  /**
   * 既定は `full`。`fast` は PoSW を再計算しない (`integrity` は `proven` にならない)。PoSW の無い typing-proof@2 では、
   * どちらでも同じ検査をする
   */
  mode?: 'full' | 'fast';
  policy?: AcceptancePolicy;
  /**
   * 試験の問題パッケージを JSON.parse した値 (legacy の proof には `.tcexam`、typing-proof@2 には
   * exam-package@2)。
   * 署名・復号・束縛はこのパッケージが検証する。「束縛は検証済み」と申告する口は無い (ADR-0054 §1)
   */
  examPackage?: unknown;
  /** 提出時刻 (epoch ms)。試験の時間窓 (advisory) に渡すだけ */
  submissionTimeMs?: number;
  limits?: VerificationLimits;
  /** 中断。中断されたら結果を返さず `signal.reason` で reject する (中断は失敗でも未対応でもない) */
  signal?: AbortSignal;
  /** チェーンの検査の進捗 (処理したイベント数, 全体のイベント数) */
  onProgress?: (current: number, total: number) => void;
}

// ============================================================================
// 結果
// ============================================================================

/** 対応状況 */
export type SupportStatus = 'supported' | 'unsupported' | 'malformed';

/** `support.code`。`supported` のときは付かない */
export type SupportCode =
  /** 入力が object でない */
  | 'not-an-object'
  /** legacy の識別子 `version` が無い */
  | 'version-missing'
  /** `version` が `MAJOR.MINOR.PATCH` の文字列でない */
  | 'version-malformed'
  /** `version` は正しい形だが検証規則が無い */
  | 'version-not-registered'
  /** 新形式の識別子 (`kind` / `specVersion`) の形が不正 */
  | 'kind-malformed'
  /** 新形式の識別子は正しい形だが検証規則が無い */
  | 'kind-not-registered'
  /** 版は登録済みだが、その仕様の構造をしていない */
  | 'structure-invalid';

/** 入力が名乗った識別子のうち、正規化して結果に載せてよいもの (生の文字列は載せない) */
export interface DeclaredIdentifier {
  version?: string;
  kind?: string;
  specVersion?: number;
}

export interface ProofSupport {
  status: SupportStatus;
  /** `supported` のときだけ付く */
  spec?: SpecId;
  declared?: DeclaredIdentifier;
  code?: SupportCode;
}

/** 対応している proof なのに、検証を始めなかった理由 */
export interface NotEvaluated {
  /** イベントの数が `limits.maxEvents` を超えた */
  code: 'max-events-exceeded';
}

/**
 * 整合性 (`checks` だけから導く)。どれかが `fail` なら `failed`、`fail` が無くどれかが `not-checked` なら `partial`、
 * すべて `pass` か `not-applicable` なら `proven`。未対応・構造不正・上限超過は `not-evaluated`
 */
export type IntegrityLevel = 'proven' | 'partial' | 'failed' | 'not-evaluated';

export type CheckStatus = 'pass' | 'fail' | 'not-checked' | 'not-applicable';

export type CheckCode =
  | 'typing-proof-hash-mismatch'
  | 'fingerprint-mismatch'
  | 'event-metadata-mismatch'
  | 'root-mismatch'
  | 'sequence-mismatch'
  | 'timestamp-regression'
  | 'previous-hash-mismatch'
  | 'posw-iterations-mismatch'
  | 'posw-mismatch'
  | 'hash-mismatch'
  | 'final-hash-mismatch'
  | 'content-mismatch'
  | 'checkpoint-mismatch'
  | 'signed-checkpoint-invalid'
  | 'signed-checkpoint-key-untrusted'
  | 'token-unknown-key'
  | 'token-invalid'
  | 'token-fingerprint-mismatch'
  | 'token-session-mismatch'
  | 'exam-package-malformed'
  | 'exam-authority-key-untrusted'
  | 'exam-binding-invalid'
  | 'mode-mismatch'
  | 'language-mismatch'
  | 'language-history-invalid'
  | 'exam-language-not-allowed'
  /** 署名 cp の受領の記録が、その cp の指すイベントより前にある (`chain`。以下はどれも typing-proof@2 だけ) */
  | 'checkpoint-receipt-order'
  /** 署名 cp の受領の記録が、proof の署名 cp と合わない (`chain`) */
  | 'checkpoint-receipt-mismatch'
  /** SEB の記録の鍵を信頼できない (`chain`) */
  | 'seb-attestation-key-untrusted'
  /** SEB の記録の署名が合わない (`chain`) */
  | 'seb-attestation-invalid'
  /** SEB の記録の申告の環境が、署名した鍵の環境と違う (`chain`) */
  | 'seb-attestation-environment-mismatch'
  /** SEB の記録が、この proof のチェーンの、記録より前の時点のものでない (`chain`) */
  | 'seb-attestation-chain-mismatch';

export interface Check {
  status: CheckStatus;
  code?: CheckCode;
}

export interface Checks {
  /** 仕様の検証器に渡せる構造か */
  structure: Check;
  /** `typingProofHash` と内容のハッシュ、メタデータの再カウント */
  metadata: Check;
  /** チェーンの root の再計算 */
  root: Check;
  /** イベントの連結と、チェーンの中の記録 (typing-proof@2 の署名 cp の受領・SEB の記録) の突き合わせ */
  chain: Check;
  /** PoSW の再計算 (PoSW の無い typing-proof@2 では常に `not-applicable`) */
  posw: Check;
  finalHash: Check;
  /** 内容の再生と `content` の一致 */
  content: Check;
  /** 未署名 cp の照合値 */
  checkpoints: Check;
  /** 署名 cp */
  signedCheckpoints: Check;
  /** session token による root のサーバアンカー */
  sessionAnchor: Check;
  /** 試験の問題パッケージへの束縛 */
  problemBinding: Check;
  /** 申告 (`mode`・`language`) が証拠と合うか (legacy 1.2.0 は `not-applicable`) */
  declarations: Check;
}

export type CheckName = keyof Checks;

export type LimitationCode =
  /** legacy 1.2.0 の `version` は証拠に束縛されていない */
  | 'legacy-spec-version-unbound'
  /** fast で PoSW を再計算していない */
  | 'posw-not-recomputed'
  /** exam の proof だが問題パッケージを渡されず、問題束縛を確かめていない */
  | 'problem-package-not-provided'
  /** 出題者鍵の有効期間を出題者の自己申告 (`releaseTime`) で判定している */
  | 'exam-key-anchor-self-declared'
  /** 監督コードなしの試験なので、開始の合図の後に始めたことを示さない (`startToken` だけで決まり、問題パッケージが無くても付く) */
  | 'exam-start-not-bound';

export type KeyRole = 'checkpoint' | 'session-token' | 'exam-authority' | 'seb-attestation';

/** 鍵の登録と有効期間の状態 (環境を信頼するかは含まない) */
export type KeyTrustStatus =
  'trusted' | 'trusted-revoked-after-anchor' | 'unknown' | 'revoked' | 'expired' | 'not-yet-valid' | 'malformed-entry';

export interface TrustedKey {
  role: KeyRole;
  /** registry にある鍵は registry の値。未登録の鍵は決めた文字種に合うときだけ載せる */
  keyId?: string;
  status: KeyTrustStatus;
  /** 鍵の環境が信頼の範囲の外のときだけ付く。この鍵の証拠は時刻アンカーに数えない */
  untrustedEnvironment?: CheckpointKeyEnvironment | 'unlabeled';
  /** 判定に使った証拠側の時刻 (ISO 8601) */
  anchor?: string;
}

export interface TrustResult {
  snapshot: {
    label?: string;
    /** 信頼の入力 (鍵の一覧と環境の範囲) の SHA-256 (16 進)。入力が 1 つでも違えば変わる */
    digest: string;
  };
  keys: TrustedKey[];
}

/** 適用した受理方針 (立てなかった要件も false、`acceptedSpecs` は省略なら登録済みのすべて) */
export interface AppliedAcceptancePolicy {
  requireRootAnchor: boolean;
  requireAnchorDensity: boolean;
  requireSignedCheckpoints: boolean;
  requireTerminalAnchor: boolean;
  acceptedSpecs: SpecId[];
}

export type AcceptanceViolationCode =
  | 'root-anchor-missing'
  | 'anchor-density-sparse'
  | 'signed-checkpoints-missing'
  | 'terminal-anchor-missing'
  /** proof の仕様が `acceptedSpecs` に無い */
  | 'spec-not-accepted';

export interface AcceptanceViolation {
  code: AcceptanceViolationCode;
  /** 固定の英文 (proof 由来の値を含まない) */
  message: string;
  /** `terminal-anchor-missing` のときだけ: 最後の署名 cp より後のイベント数 */
  unsignedTailEvents?: number;
}

/** 受理方針の評価。整合性が `failed` / `not-evaluated` なら評価せず `evaluated: false`、`violations` は空 */
export interface AcceptanceResult {
  applied: AppliedAcceptancePolicy;
  evaluated: boolean;
  violations: AcceptanceViolation[];
}

export interface Evaluation {
  /** 入力の `evaluationTime` */
  time: string;
  mode: 'full' | 'fast';
}

/**
 * 総合の結論。
 * - `accepted`: 検査と受理方針をすべて通った
 * - `rejected`: 検査の失敗・必須の検査の未実施・受理方針の違反・問題束縛を確かめられなかった (`reasons` に理由)
 * - `unsupported`: 仕様・版に対応していない、または構造が不正で、検査していない
 * - `not-evaluated`: 対応している proof だが、上限 (`limits`) を超えたので検査していない
 */
export type ProofDecision = 'accepted' | 'rejected' | 'unsupported' | 'not-evaluated';

/** `decision` の理由 (機械用のコード。文は呼び出し側が持つ) */
export type ProofReason =
  | { source: 'support'; code: SupportCode }
  | { source: 'not-evaluated'; code: NotEvaluated['code'] }
  | { source: 'check'; check: CheckName; status: 'fail' | 'not-checked'; code?: CheckCode }
  | { source: 'acceptance'; code: AcceptanceViolationCode }
  | { source: 'exam-package'; code: 'proof-has-no-exam' | 'binding-not-verified' };

export interface ProofResult {
  resultSchema: typeof VERIFIER_RESULT_SCHEMA;
  decision: ProofDecision;
  /** `accepted` なら空。それ以外は 1 つ以上 */
  reasons: ProofReason[];
  support: ProofSupport;
  /** `supported` の proof の検証を始めなかったときだけ付く。検査はすべて `not-checked` */
  notEvaluated?: NotEvaluated;
  integrity: IntegrityLevel;
  checks: Checks;
  limitations: LimitationCode[];
  trust: TrustResult;
  acceptance: AcceptanceResult;
  evaluation: Evaluation;
}

// ============================================================================
// 提出物 (#1254)
// ============================================================================

/** 提出物のファイル 1 つ。`path` は提出物の中の相対パス (区切りは `/`) */
export interface SubmissionFile {
  path: string;
  bytes: Uint8Array;
}

/**
 * 提出物の入力。ZIP か proof の JSON 単体のバイト列 (中身の先頭で見分ける)、またはフォルダの全ファイルの列
 * (`path` は重複させない)。
 */
export type SubmissionInput = Uint8Array | readonly SubmissionFile[];

/** 提出物を読むときの上限。どちらも 0 以上の整数 */
export interface SubmissionReadLimits {
  /** ファイル (ZIP のエントリ) の数。既定は 5,000 */
  maxEntries?: number;
  /**
   * 展開後のバイト数の合計。既定は 256 MiB。ZIP は proof・ソース・画像を合わせた実際の展開量と、全エントリの申告サイズの
   * 合計の両方に、フォルダは全ファイルの合計に、JSON 単体はその大きさに掛ける
   */
  maxTotalBytes?: number;
}

export interface SubmissionReadOptions {
  limits?: SubmissionReadLimits;
  /** 中断。中断されたら `signal.reason` で reject する */
  signal?: AbortSignal;
}

/** 提出物を読めなかった理由 */
export type SubmissionReadErrorCode =
  /** ZIP として壊れている */
  | 'invalid-zip'
  /** ファイルの数が `limits.maxEntries` を超えた */
  | 'max-entries-exceeded'
  /** 展開後のバイト数が `limits.maxTotalBytes` を超えた */
  | 'max-total-bytes-exceeded'
  /** (JSON 単体) JSON として壊れている */
  | 'invalid-json'
  /** (JSON 単体) JSON だが、証明の形 (`proof` と `typingProofHash`) でない */
  | 'not-a-proof'
  /** (ZIP・フォルダ) 証明が 1 件も無い。証明の名前なのに読めないファイルがあれば、これではなくファイルごとの結果になる */
  | 'no-proof';

/** 証明の名前 (`*_proof.json`) なのに、証明として読めなかった理由 */
export type UnreadableFileCode = 'invalid-json' | 'not-a-proof';

/** `verifySubmission` の上限。proof 1 件の検証の上限 (`maxEvents`) は proof ごとに掛ける */
export interface SubmissionLimits extends VerificationLimits, SubmissionReadLimits {}

/** proof 1 件の進捗 */
export interface SubmissionFileProgress {
  /** 何件目の proof か (0 始まり) */
  index: number;
  /** 検証する proof の数 (読めなかったファイルは含まない) */
  count: number;
  /** 提出物の中のパス (未信頼)。JSON 単体には付かない */
  path?: string;
  /** 検査したイベントの数 */
  current: number;
  /** その proof のイベントの数 */
  total: number;
}

/** `verifyProof` と同じ options を、提出物の全 proof に共通で使う */
export interface SubmissionVerifyOptions extends VerifyOptions {
  /** 読むときの上限は、`readSubmission` で読み済みの `SubmissionContainer` には掛けない */
  limits?: SubmissionLimits;
  /** proof の検証を始めるとき (`current: 0`) と、チェーンの検査が進むたびに呼ぶ */
  onFileProgress?: (progress: SubmissionFileProgress) => void;
  /**
   * ファイル 1 件の結果が決まるたびに呼ぶ (#1260)。証明として読めたファイルは検証が終わるたびに検証の順 (パスの昇順) で、
   * 読めなかったファイルはその後にパスの昇順で渡す (結果の `files` は両方を合わせたパスの昇順なので、順が違う)。
   * Promise を返したら、解決するまで次のファイルへ進まない (結果を検証の順に出すため)。throw・reject したら検証をやめ、
   * そのエラーで reject する
   */
  onFileResult?: (file: SubmissionFileResult) => void | Promise<void>;
}

/** 同梱ソースと proof の `content` の照合 */
export type SourceMatchStatus =
  /** 期待する名前のソースが、proof の `content` とバイト単位で一致する */
  | 'match'
  /** 期待する名前のソースが、proof の `content` と異なる */
  | 'mismatch'
  /** 期待する名前のソースが提出物に無い */
  | 'missing-source'
  /** どのソースと対になるかを 1 つに決められない */
  | 'ambiguous'
  /** proof に、名前か比べる本文が無い */
  | 'uncheckable';

/** 照合の結果の重さ。このうち `failure` だけが、受理できる proof のファイルを `rejected` にする */
export type SourceMatchSeverity = 'ok' | 'warning' | 'failure';

export type SourceCheck =
  /** 照合していない (JSON 単体の入力には、比べるソースが無い)。合格ではない */
  | { status: 'not-checked' }
  | {
      status: SourceMatchStatus;
      severity: SourceMatchSeverity;
      /** 対にしたソースの、提出物の中のパス (未信頼)。`match` と `mismatch` のときだけ付く */
      path?: string;
    };

/** 証明として読めたファイルの結果 */
export interface ReadableFileResult {
  status: 'readable';
  /** 提出物の中のパス (未信頼。表示の前に無害化すること)。JSON 単体には付かない */
  path?: string;
  /**
   * ファイルの結論。`proof.decision` と同じだが、proof が `accepted` でも、同梱ソースの照合が失敗 (`source.severity` が
   * `failure`) か、提出物に改ざんされた画像がある (`screenshots.tampered` が 1 以上) なら `rejected`。このとき proof は
   * 改ざんされていないので、`proof.integrity` は落とさない
   */
  decision: ProofDecision;
  /** `verifyProof` の結果 */
  proof: ProofResult;
  source: SourceCheck;
}

/** 証明の名前なのに、証明として読めなかったファイルの結果 */
export interface UnreadableFileResult {
  status: 'unreadable';
  /** 提出物の中のパス (未信頼。表示の前に無害化すること) */
  path: string;
  decision: 'unreadable';
  code: UnreadableFileCode;
}

export type SubmissionFileResult = ReadableFileResult | UnreadableFileResult;

/**
 * スクリーンショットの照合の集計。`tampered` が 1 以上なら、受理できる proof の全ファイルが `rejected` になる
 * (verify-cli・検証 Web と同じ)。`missing` と `chainOnly` は警告で、結論に入れない。画像があることを受理の要件にする
 * (verify-cli の `--require-screenshots` に当たる) 口は持たないので、要件にするなら呼び出し側がこの件数を見て決める。
 */
export type ScreenshotSummary =
  /**
   * 照合していない。合格ではない。`single-proof`: JSON 単体で、画像を持てない入力。`no-screenshots`: 画像の一覧も、
   * チェーンの撮影の記録も無い
   */
  | { status: 'not-checked'; reason: 'single-proof' | 'no-screenshots' }
  | {
      status: 'checked';
      /** 画像の一覧 (`screenshots/manifest.json`) の件数 */
      total: number;
      verified: number;
      /** 一覧にあるが、画像が無い */
      missing: number;
      /** 画像のハッシュが一覧と違う、またはチェーンに記録が無い */
      tampered: number;
      /** チェーンに記録があるのに、一覧に無い (抜き取りの疑い) */
      chainOnly: number;
    };

/** 提出物の結論。`accepted` は、proof が 1 件以上あり、全ファイルが `accepted` のときだけ */
export type SubmissionDecision = 'accepted' | 'not-accepted';

/** 読めた提出物の結果 */
export interface ReadableSubmissionResult {
  resultSchema: typeof VERIFIER_RESULT_SCHEMA;
  status: 'readable';
  decision: SubmissionDecision;
  /** proof のファイルごとの結果 (パスの昇順)。1 件以上 */
  files: SubmissionFileResult[];
  /** どの proof とも対にならなかった同梱ファイルのパス (未信頼。昇順)。結論には入れない */
  orphanSources: string[];
  screenshots: ScreenshotSummary;
}

/** 読めなかった提出物の結果 (検証していない) */
export interface UnreadableSubmissionResult {
  resultSchema: typeof VERIFIER_RESULT_SCHEMA;
  status: 'unreadable';
  decision: 'not-accepted';
  code: SubmissionReadErrorCode;
}

export type SubmissionResult = ReadableSubmissionResult | UnreadableSubmissionResult;
