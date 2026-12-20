/**
 * TrustCalculator - 検証結果から信頼度を計算するサービス
 *
 * 注意: メインスレッド専用 (TabController から呼ばれる)。
 * t() を使うため Web Worker 内では使用しないこと。
 */
import { unsupportedLayer } from '@typedcode/shared';
import type { RootAnchorFailure, SpecSupport, UntrustedEnvironmentKey } from '@typedcode/shared';
import { t } from '../i18n/index';
import type {
  TrustLevel,
  TrustIssue,
  TrustResult,
  TrustIssueComponent,
  VerificationResultData,
  ScreenshotVerificationSummary,
  ContentMismatchInfo,
} from '../types';

export interface TrustCalculatorOptions {
  /** 画面共有をオプトアウトしたかどうか */
  hasScreenShareOptOut?: boolean;
}

function submissionIssueMessage(info: ContentMismatchInfo): string {
  switch (info.kind) {
    case 'mismatch':
      return t('trust.issueSubmissionMismatch', {
        filename: info.filename,
        additions: info.additions,
        deletions: info.deletions,
      });
    case 'missing-source':
      return t('trust.issueSubmissionMissing', { filename: info.filename });
    case 'ambiguous':
      return t('trust.issueSubmissionAmbiguous');
    case 'uncheckable':
      return t('trust.issueSubmissionUncheckable');
  }
}

/**
 * 検証できない token の理由 (#329)。registry が古い可能性に触れるのは未知の keyId のときだけ。
 * keyId は proof 由来だが、issue の message は ResultPanel が `escapeHtml` を通して描画する。
 */
function sessionTokenUntrustedMessage(failure: RootAnchorFailure): string {
  switch (failure.code) {
    case 'token-unknown-key':
      return t('trust.issueSessionTokenUntrusted.unknownKey', { keyId: failure.keyId ?? '?' });
    case 'token-fingerprint-mismatch':
      return t('trust.issueSessionTokenUntrusted.fingerprintMismatch');
    case 'token-invalid':
      return t('trust.issueSessionTokenUntrusted.invalid');
  }
}

/**
 * 信頼しない環境の鍵の、環境の名前と keyId (#321 / #845)。複数はカンマ区切りで並べる。registry の値だが、issue の
 * message は ResultPanel が `escapeHtml` を通して描画する。環境の無いエントリ (型を通らない JSON の registry) は
 * verify-cli と同じく `unlabeled`。
 */
function untrustedKeyParams(keys: readonly UntrustedEnvironmentKey[]): { environment: string; keyId: string } {
  return {
    environment: [...new Set(keys.map((k) => k.environment ?? 'unlabeled'))].join(', '),
    keyId: keys.map((k) => k.keyId).join(', '),
  };
}

/**
 * 検査を実施しなかった理由 (#995)。検査していないので、改ざんの有無に触れる言い方をしない。出すのは shared が正規化した
 * `declared` だけ (生の `proof.version` は DOM に入れない)。
 */
function unsupportedMessage(support: SpecSupport): string {
  switch (support.code) {
    case 'version-not-registered':
    case 'kind-not-registered': {
      const { version, kind, specVersion } = support.declared ?? {};
      return t('trust.issueVersionUnsupported', { declared: version ?? `${kind ?? '?'}@${specVersion ?? '?'}` });
    }
    case 'structure-invalid':
      return t('trust.issueStructureInvalid');
    default:
      return t('trust.issueVersionMalformed');
  }
}

export class TrustCalculator {
  /**
   * 検証結果から信頼度を計算
   * @param result - 検証結果
   * @param screenshots - スクリーンショット検証サマリー（`undefined` = 未検査。CLI の
   *                      `Screenshots: not checked` と同じで、issue は上げない）
   * @param contentMismatches - ソースファイル不一致情報（オプション）
   * @param options - 追加オプション
   */
  static calculate(
    result: VerificationResultData | null,
    screenshots: ScreenshotVerificationSummary | undefined,
    contentMismatches?: ContentMismatchInfo[],
    options?: TrustCalculatorOptions
  ): TrustResult {
    const issues: TrustIssue[] = [];

    // 0. 検査を実施していない proof (#995): 対応していない版・仕様と、構造不正。理由を 1 件だけ error で出す。
    //    検査結果の欄はどれも false だが「検査が落ちた」ではないので、下の検査ごとの issue は積まない
    //    (verify-cli の `failedCheck` と同じ層に数える)。proof の検査ではないスクショ・提出物の issue はそのまま積む。
    const evaluated = result?.support.status === 'supported';
    if (result && !evaluated) {
      issues.push({
        component: unsupportedLayer(result.support),
        severity: 'error',
        message: unsupportedMessage(result.support),
      });
    }
    const verificationResult = evaluated ? result : null;

    // 1. メタデータ検証
    if (verificationResult && !verificationResult.metadataValid) {
      issues.push({
        component: 'metadata',
        severity: 'error',
        message: t('trust.issueMetadataInvalid'),
      });
    }

    // 2. ハッシュチェーン検証
    if (verificationResult && !verificationResult.chainValid) {
      issues.push({
        component: 'chain',
        severity: 'error',
        message: t('trust.issueChainInvalid'),
      });
    }

    // 2.5 PoSW 再計算 (#214)。fast モードは反復再計算をスキップする (spec §8.2)。issue を積まないと
    //     0 件 = 「検証成功」になり、「10,000 回の逐次作業まで検証済み」という overclaim になる。
    //     改ざん検出自体は fast でも成立するので error ではなく warning。
    if (verificationResult?.poswMode === 'skipped') {
      issues.push({
        component: 'posw',
        severity: 'warning',
        message: t('trust.issuePoswSkipped'),
      });
    }

    // 3. スクリーンショット検証 (未検査 = undefined のときは何も主張しない)
    if (screenshots) {
      if (screenshots.tampered > 0) {
        issues.push({
          component: 'screenshots',
          severity: 'error',
          message: t('trust.issueScreenshotsTampered', { count: screenshots.tampered }),
        });
      }
      if (screenshots.missing > 0) {
        issues.push({
          component: 'screenshots',
          severity: 'warning',
          message: t('trust.issueScreenshotsMissing', { count: screenshots.missing }),
        });
      }
      // チェーンに記録があるのに manifest に entry が無い = 剥ぎ取り疑い (#213)。
      // verify-cli の `screenshots may have been stripped` warning と同じ軸・同じ重み。
      if (screenshots.chainOnly > 0) {
        issues.push({
          component: 'screenshots',
          severity: 'warning',
          message: t('trust.issueScreenshotsChainOnly', { count: screenshots.chainOnly }),
        });
      }
    }

    // 5. 提出物 (同梱ソースと proof.content) の照合 (#293)。重さは shared の `submissionSeverity` の結論
    //    (verify-cli の exit code と同じ): 内容の不一致・対応の曖昧さは error、ソース欠落は warning。
    //    proof 自体は改ざんされていないので、integrity (`deriveAssurance`) には影響させない。
    if (contentMismatches && contentMismatches.length > 0) {
      for (const mismatch of contentMismatches) {
        issues.push({
          component: 'source',
          severity: mismatch.severity,
          message: submissionIssueMessage(mismatch),
        });
      }
    }

    // 6. 画面共有オプトアウト検証
    if (options?.hasScreenShareOptOut) {
      issues.push({
        component: 'screenshots',
        severity: 'warning',
        message: t('trust.screenShareOptOut'),
      });
    }

    // 7. 時刻アンカー（署名チェックポイント）— サーバ署名による唯一の偽造不能要素。
    //    無ければ proof は完全オフライン捏造が可能なので警告として明示する。
    if (verificationResult) {
      if (verificationResult.signedCheckpointAnchored && verificationResult.signedCheckpointValid === false) {
        issues.push({
          component: 'anchoring',
          severity: 'error',
          message: t('trust.issueAnchoringInvalid'),
        });
      } else if (verificationResult.signedCheckpointUntrustedKeys?.length) {
        // #321: 署名 cp は検査を通ったが、このビルドが信頼しない環境 (staging / beta) の鍵。証拠が無いのと同じ扱いの
        // warning (改ざんではない)。「署名 cp が無い」と読める文言は出さない。
        issues.push({
          component: 'anchoring',
          severity: 'warning',
          message: t(
            'trust.issueAnchoringUntrustedKeyEnvironment',
            untrustedKeyParams(verificationResult.signedCheckpointUntrustedKeys)
          ),
        });
      } else if (!verificationResult.signedCheckpointAnchored) {
        issues.push({
          component: 'anchoring',
          severity: 'warning',
          message: t('trust.issueAnchoringMissing'),
        });
      } else {
        // anchored かつ valid。補助的な疑い指標（post-hoc / 密度）は併存しうるので個別に積む。
        if (verificationResult.signedCheckpointTemporal?.postHocSuspected) {
          issues.push({
            component: 'anchoring',
            severity: 'warning',
            message: t('trust.issueAnchoringPostHoc'),
          });
        }
        // ADR-0016: 署名 cp が主張イベント数/時間に対して疎（末尾 1 個で長い鎖をアンカー等）。
        if (verificationResult.signedCheckpointDensity?.sparse) {
          issues.push({
            component: 'anchoring',
            severity: 'warning',
            message: t('trust.issueAnchoringSparse'),
          });
        }
      }
    }

    // 7.2 セッション開始トークンと署名 cp の sessionId 突合（spec §6.3 / ADR-0017）。
    //     別セッションのトークンを流用した proof。暗号的な改ざんではないので整合性（chain）ではなく
    //     時刻アンカー層の error として上げる（chain に混ぜると「改ざんされた」と誤って告発する）。
    if (verificationResult?.sessionTokenMismatch) {
      issues.push({
        component: 'anchoring',
        severity: 'error',
        message: t('trust.issueSessionTokenMismatch'),
      });
    }

    // 7.5 root のサーバアンカー（ADR-0017）。serverNonce 付きトークンで root がアンカーされていない
    //     (= 完全オフライン捏造の余地) なら警告。exam は独自の T0 束縛を持つため対象外。
    //     token はあるが検証できない (#329) ときは、root は自己整合している (改ざんではない) が開始時刻の
    //     根拠が無い。CLI と同じく総合は不合格なので、時刻アンカー層の error として理由つきで上げ、
    //     「token が無い」と読める未アンカーの警告は重ねない。metadata が別の理由で落ちているときは
    //     「改ざんではない」と読める文言を出さない (metadata の error が先に立つ)。
    if (verificationResult?.metadataValid && verificationResult.rootAnchorFailure) {
      issues.push({
        component: 'anchoring',
        severity: 'error',
        message: sessionTokenUntrustedMessage(verificationResult.rootAnchorFailure),
      });
    } else if (
      verificationResult?.metadataValid &&
      !verificationResult.rootAnchored &&
      !verificationResult.exam?.present
    ) {
      // #321: token は正しく署名されているが、このビルドが信頼しない環境 (staging / beta) の鍵。root 未アンカーの
      // warning と同じ重さで、「token が無い」と読める文言の代わりに理由を出す。
      issues.push({
        component: 'anchoring',
        severity: 'warning',
        message: verificationResult.rootAnchorUntrustedKey
          ? t('trust.issueRootUntrustedKeyEnvironment', untrustedKeyParams([verificationResult.rootAnchorUntrustedKey]))
          : t('trust.issueRootNotAnchored'),
      });
    }

    // 8. ピュアタイピング（ペースト/バルク挿入の有無）
    if (verificationResult && !verificationResult.isPureTyping) {
      issues.push({
        component: 'typing',
        severity: 'warning',
        message: t('trust.issueNotPureTyping'),
      });
    }

    // 9. 試験束縛（ADR-0006）。package 提供下で失敗なら error、未提供なら真正性未確認の警告。
    if (verificationResult?.exam?.present) {
      if (verificationResult.exam.packageProvided && verificationResult.exam.binding?.valid === false) {
        issues.push({
          component: 'exam',
          severity: 'error',
          message: t('trust.issueExamBindingFailed'),
        });
      } else if (!verificationResult.exam.packageProvided) {
        issues.push({
          component: 'exam',
          severity: 'warning',
          message: t('trust.issueExamUnverified'),
        });
      }
    } else if (verificationResult?.exam && verificationResult.exam.binding?.valid === false) {
      // #218: exam ブロックの無い proof に問題パッケージを渡した = ゲートの誤用。総合判定は
      // invalid になるので、issue がゼロで level だけ落ちる不整合を作らないようここで理由を出す。
      issues.push({
        component: 'exam',
        severity: 'error',
        message: t('trust.issueExamPackageNotApplicable'),
      });
    }

    // レベル判定
    const level = this.determineLevel(issues);
    const summary = this.generateSummary(level, issues);

    return { level, summary, issues };
  }

  /**
   * 問題リストから信頼度レベルを判定
   */
  private static determineLevel(issues: TrustIssue[]): TrustLevel {
    const hasError = issues.some((i) => i.severity === 'error');
    const hasWarning = issues.some((i) => i.severity === 'warning');

    if (hasError) return 'failed';
    if (hasWarning) return 'partial';
    return 'verified';
  }

  /**
   * 信頼度レベルに応じたサマリーを生成
   */
  private static generateSummary(level: TrustLevel, issues: TrustIssue[]): string {
    switch (level) {
      case 'verified':
        return t('trust.summaryVerified');
      case 'partial': {
        const warningCount = issues.filter((i) => i.severity === 'warning').length;
        return t('trust.summaryPartial', { count: warningCount });
      }
      case 'failed': {
        const errorCount = issues.filter((i) => i.severity === 'error').length;
        return t('trust.summaryFailed', { count: errorCount });
      }
    }
  }

  /**
   * コンポーネント別に問題を取得
   */
  static getIssuesByComponent(issues: TrustIssue[], component: TrustIssueComponent): TrustIssue[] {
    return issues.filter((i) => i.component === component);
  }

  /**
   * 空のスクリーンショットサマリーを生成 (「検査したが 0 枚」。**未検査は `undefined`** で表す —
   * これを未検査の代わりに使うと「検査して問題なし」に化ける)
   */
  static emptyScreenshotSummary(): ScreenshotVerificationSummary {
    return { total: 0, verified: 0, missing: 0, tampered: 0, chainOnly: 0 };
  }
}
