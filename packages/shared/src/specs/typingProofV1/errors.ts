/**
 * `typing-proof@1` の式が入力を拒否するときの例外 (#913)。
 *
 * 呼び出し側 (#914 の検証器) は文言ではなく `code` で分岐する (不変条件 15: 自由文を読まない)。
 */

/** 正準化 C (`canonicalizeV1`) が拒否する理由 */
export type CanonicalizationErrorCode =
  | 'undefined-value'
  | 'to-json'
  | 'non-finite-number'
  | 'lone-surrogate'
  | 'non-plain-object'
  | 'unsupported-type'
  | 'array-hole'
  | 'symbol-key'
  | 'cyclic';

/** 式の入力検査が拒否する理由 */
export type SpecV1InputErrorCode =
  | 'not-an-object'
  | 'key-set-mismatch'
  | 'kind-mismatch'
  | 'spec-version-mismatch'
  | 'proof-spec-mismatch'
  | 'posw-iterations-mismatch'
  | 'mode-invalid'
  | 'mode-anchor-mismatch'
  | 'anchor-invalid'
  | 'field-invalid';

export type SpecV1ErrorCode = CanonicalizationErrorCode | SpecV1InputErrorCode;

export class SpecV1Error extends Error {
  readonly code: SpecV1ErrorCode;
  /** 拒否した値の場所 (例: `anchor.packageHash`・`[1].a`)。分かるときだけ */
  readonly path: string | undefined;

  constructor(code: SpecV1ErrorCode, path?: string) {
    super(path === undefined ? `typing-proof@1: ${code}` : `typing-proof@1: ${code} at ${path}`);
    this.name = 'SpecV1Error';
    this.code = code;
    this.path = path;
  }
}
