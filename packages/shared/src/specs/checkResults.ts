/**
 * 仕様別の検証器 (legacy 1.2.0 と typing-proof@2) が共通の結果を組むときの部品 (#809 / #914)。
 *
 * 検査の値・鍵の信頼状態の記録・整合性の導き方は仕様に依らず同じ規則にする (system-spec §6.5.3)。
 * 仕様ごとの検証器は、ここの関数で `checks` と `trust.keys` を組み、整合性は `deriveIntegrity` だけで導く。
 */

import { isCheckpointKeyEnvironmentTrusted } from '../checkpointKeys/keyEnvironment.js';
import type { CheckpointKeyEnvironment } from '../checkpointKeys/registry.js';
import type { RegistryKeyTrustStatus } from '../checkpointKeys/keyValidity.js';
import { isNoProctorCodeStartToken } from '../exam/examWithoutProctorCode.js';
import type { SpecCheck, SpecChecks, SpecIntegrity, SpecLimitationCode, SpecTrustedKey } from './types.js';

export const PASS: SpecCheck = { status: 'pass' };
export const NOT_CHECKED: SpecCheck = { status: 'not-checked' };
export const NOT_APPLICABLE: SpecCheck = { status: 'not-applicable' };

export const fail = (code: SpecCheck['code']): SpecCheck => ({ status: 'fail', code });

/** 鍵を信頼できない状態 (署名の失敗を「証拠の不一致」ではなく「信頼」の側に数えるもの) */
export const UNTRUSTED_KEY_STATUSES: ReadonlySet<RegistryKeyTrustStatus> = new Set([
  'unknown',
  'revoked',
  'expired',
  'not-yet-valid',
  'malformed-entry',
]);

/** 未登録の鍵の keyId を結果に載せてよい文字種 (proof 由来の値。不変条件 11) */
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/** 証拠側の時刻を ISO 8601 に正規化する。parse できなければ載せない (生の文字列を写さない) */
export function normalizeAnchor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function safeKeyId(value: unknown): string | undefined {
  return typeof value === 'string' && KEY_ID_PATTERN.test(value) ? value : undefined;
}

/** `trust.keys` の 1 件。keyId と anchor は形に合うときだけ載せる */
export function keyEntry(
  role: SpecTrustedKey['role'],
  keyId: unknown,
  status: RegistryKeyTrustStatus,
  anchor: unknown
): SpecTrustedKey {
  const entry: SpecTrustedKey = { role, status };
  const id = safeKeyId(keyId);
  if (id !== undefined) entry.keyId = id;
  const at = normalizeAnchor(anchor);
  if (at !== undefined) entry.anchor = at;
  return entry;
}

/**
 * registry にある署名 cp・session token の鍵の記録に、環境が信頼の範囲の外ならその環境を足す (#987)。
 * 範囲の判定は legacy の検証器と同じ `isCheckpointKeyEnvironmentTrusted` (環境の無いエントリは信頼しない)。
 * 未登録の鍵 (`unknown`) には環境が無いので、呼び出し側は使わない。
 */
export function withKeyEnvironment(
  entry: SpecTrustedKey,
  environment: CheckpointKeyEnvironment | undefined,
  trusted: readonly CheckpointKeyEnvironment[]
): SpecTrustedKey {
  if (isCheckpointKeyEnvironmentTrusted(environment, trusted)) return entry;
  return { ...entry, untrustedEnvironment: environment ?? 'unlabeled' };
}

/**
 * 監督コードなしの試験 (#1624) の制限。`startToken` だけで決まるので、問題パッケージの有無や束縛の合否によらない。
 * アプリもこの制限だけを見て、時刻アンカーを `exam-t0` にしない (`startToken` を読み直さない)。
 */
export function examStartLimitations(exam: { startToken: string } | undefined): SpecLimitationCode[] {
  return exam && isNoProctorCodeStartToken(exam.startToken) ? ['exam-start-not-bound'] : [];
}

/**
 * 整合性 (語彙は ADR-0020 / ADR-0031 の `proven` / `partial` / `failed`) を `checks` **だけから**導く:
 * - `failed`: どれかの検査が `fail`
 * - `partial`: `fail` が無く、どれかが `not-checked` (fast の PoSW、パッケージの無い exam の問題束縛など)
 * - `proven`: すべて `pass` か `not-applicable`
 *
 * 鍵を信頼できない失敗 (署名 cp・token・出題者鍵)、token の検証失敗、token と cp の sessionId の不一致も
 * `failed` になる。legacy の `verifyProofFile` が `integrityValid: false` にする proof に、この入口が
 * `proven` / `partial` を返さないため (legacy より甘くしない)。原因は各検査の `code` と `trust.keys` で分かる。
 * `assurance.integrity` (ADR-0020。署名 cp・token の失敗を時刻アンカー層に数える) とは別の値。
 */
export function deriveIntegrity(checks: SpecChecks): SpecIntegrity {
  const statuses = Object.values(checks).map((check) => check.status);
  if (statuses.includes('fail')) return 'failed';
  return statuses.includes('not-checked') ? 'partial' : 'proven';
}
