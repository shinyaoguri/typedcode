/**
 * 公式の信頼の入力 (#811 段階 E / ADR-0054 §2)。
 *
 * 公式の公開鍵 registry (署名 cp・session token の鍵と出題者鍵) と、時刻の証拠に数える鍵の環境を、明示的な値として返す。
 * 通信しない (鍵は shared の registry に同梱)。範囲の決め方は shared の `trustedCheckpointKeyEnvironments` (verify-cli の
 * `--allow-staging-keys` と verify の staging ビルドが同じ関数で決める) で、ここに範囲を書き起こさない。
 */

import { CHECKPOINT_PUBLIC_KEYS, EXAM_AUTHORITY_KEYS, trustedCheckpointKeyEnvironments } from '@typedcode/shared';
import type { OfficialTrustOptions, TrustSnapshot } from './types.js';

/** 既定の snapshot の名前 */
const OFFICIAL_LABEL = 'typedcode-official';

/**
 * 公式の信頼の入力を返す。staging の Worker の鍵は `allowStagingKeys: true` のときだけ時刻の証拠に数える (鍵の一覧からは
 * 除かない。除くと「registry に無い鍵」の失敗になる)。
 *
 * 呼ぶたびに新しい配列と鍵の複製を返す: 呼び出し側が書き換えても、次の呼び出しと shared の registry は変わらない。
 */
export function officialTrustSnapshot(options: OfficialTrustOptions = {}): TrustSnapshot {
  return {
    label: options.label ?? OFFICIAL_LABEL,
    checkpointKeys: CHECKPOINT_PUBLIC_KEYS.map((key) => structuredClone(key)),
    checkpointKeyEnvironments: [
      ...trustedCheckpointKeyEnvironments({ allowStaging: options.allowStagingKeys === true }),
    ],
    examAuthorityKeys: EXAM_AUTHORITY_KEYS.map((key) => structuredClone(key)),
  };
}
