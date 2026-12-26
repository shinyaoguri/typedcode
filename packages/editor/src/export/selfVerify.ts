/**
 * export 直後の自己検証 (#586 / #935)。ZIP に入れたのと同じ proof.json を、shared の仕様別の入口
 * `verifyProofBySpec` にかけて「整合しているか」だけを返す (受理ポリシー・時刻アンカーの強さは見ない。
 * 結論は verify-cli の既定が証明 1 件に出すものと同じ)。ZIP に一緒に入れたソースや画像とは照合しない。
 *
 * 仕様 (legacy 1.2.0 / typing-proof@2) で分岐しない: 版の識別と検証器の選択は入口の registry が行う
 * (#1034。公式の verify / verify-cli と同じ入口を通す)。
 */

import {
  ALL_CHECKPOINT_KEY_ENVIRONMENTS,
  CHECKPOINT_PUBLIC_KEYS,
  EXAM_AUTHORITY_KEYS,
  verifyProofBySpec,
  type SpecVerificationResult,
} from '@typedcode/shared';

export interface SelfVerification {
  valid: boolean;
  /** 仕様別の入口の結果 */
  spec: SpecVerificationResult;
}

/**
 * 仕様別の結果が「整合している」か。構造・チェーン・署名などの検査に `fail` が無いこと
 * (`integrity` が `failed` / `not-evaluated` でないこと)。`partial` (署名 cp が無い・試験の問題パッケージを
 * 持っていないなど「確かめていない」検査がある) は、legacy の `valid` と同じく成功として扱う
 */
export function isSpecResultConsistent(result: SpecVerificationResult): boolean {
  return result.support.status === 'supported' && result.integrity !== 'failed' && result.integrity !== 'not-evaluated';
}

/**
 * proof を検証する。信頼する鍵は registry の全体で、環境も区別しない (staging と beta を含む): これは利用者自身の proof の
 * 整合の自己点検で、受理の判断ではない (時刻の証拠に数える環境を決めるのは検証器 = verify / verify-cli の役目)。
 * `evaluationTime` は呼び出し側が渡す (隠れた時計に頼らない)。
 */
export async function verifyExportedProof(proof: unknown, evaluationTime: string): Promise<SelfVerification> {
  const spec = await verifyProofBySpec(proof, {
    mode: 'fast',
    evaluationTime,
    trust: {
      label: 'editor-self-check',
      checkpointKeys: CHECKPOINT_PUBLIC_KEYS,
      checkpointKeyEnvironments: ALL_CHECKPOINT_KEY_ENVIRONMENTS,
      examAuthorityKeys: EXAM_AUTHORITY_KEYS,
    },
  });
  return { valid: isSpecResultConsistent(spec), spec };
}
