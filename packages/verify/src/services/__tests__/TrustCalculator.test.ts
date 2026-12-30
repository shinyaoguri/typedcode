/**
 * TrustCalculator (#135) のテスト。
 *
 * 信頼バッジは verify (web) の security boundary の要 — 「タブは緑なのにバッジは failed」
 * 型の回帰 (#146) が着地する場所なので、issue ごとの重さ (error / warning / note) を仕様として固定する。
 * サイドバー・タブの status もここの level から決まる (`tabTrust.ts`)。
 */

import { describe, expect, it } from 'vitest';
import type { SpecSupport } from '@typedcode/shared';
import { TrustCalculator, type TrustCalculatorOptions } from '../TrustCalculator.js';
import type { ContentMismatchInfo, ScreenshotVerificationSummary, VerificationResultData } from '../../types.js';
import { t } from '../../i18n/index.js';
import { en } from '../../i18n/translations/en.js';
import { ja } from '../../i18n/translations/ja.js';

/** 健全な anchored proof の検証結果 (テストごとに上書きして崩す)。 */
function healthyResult(): VerificationResultData {
  return {
    valid: true,
    support: { status: 'supported', spec: 'legacy-typing-proof@1.2.0', declared: { version: '1.2.0' } },
    metadataValid: true,
    chainValid: true,
    isPureTyping: true,
    rootAnchored: true,
    signedCheckpointAnchored: true,
    signedCheckpointValid: true,
  } as unknown as VerificationResultData;
}

function noScreenshots(): ScreenshotVerificationSummary {
  return { total: 0, verified: 0, missing: 0, tampered: 0, chainOnly: 0 };
}

function calc(
  result: VerificationResultData | null,
  screenshots: ScreenshotVerificationSummary | undefined = noScreenshots(),
  options?: TrustCalculatorOptions
) {
  return TrustCalculator.calculate(result, screenshots, undefined, options);
}

describe('TrustCalculator.calculate — level determination', () => {
  it('reports verified when no issue is raised', () => {
    expect(calc(healthyResult()).level).toBe('verified');
  });

  it('fails when metadata verification failed', () => {
    const r = calc({ ...healthyResult(), metadataValid: false });
    expect(r.level).toBe('failed');
    expect(r.issues.some((i) => i.component === 'metadata' && i.severity === 'error')).toBe(true);
  });

  it('fails when the hash chain is broken', () => {
    expect(calc({ ...healthyResult(), chainValid: false }).level).toBe('failed');
  });

  it('shows a localized chain issue, never the raw English worker message', () => {
    const r = calc({ ...healthyResult(), chainValid: false, message: 'Previous hash mismatch at event 42' });
    const chainIssue = r.issues.find((i) => i.component === 'chain');

    expect(chainIssue?.message).toBe(t('trust.issueChainInvalid'));
    expect(chainIssue?.message).not.toContain('Previous hash');
  });

  it('fails when any screenshot is tampered', () => {
    const r = calc(healthyResult(), { total: 3, verified: 2, missing: 0, tampered: 1, chainOnly: 0 });
    expect(r.level).toBe('failed');
    expect(r.issues.some((i) => i.component === 'screenshots' && i.severity === 'error')).toBe(true);
  });

  it('downgrades to partial (not failed) when screenshots are only missing', () => {
    const r = calc(healthyResult(), { total: 3, verified: 2, missing: 1, tampered: 0, chainOnly: 0 });
    expect(r.level).toBe('partial');
  });

  it('warns when the chain records screenshots that the manifest does not list (stripped)', () => {
    const r = calc(healthyResult(), { total: 0, verified: 0, missing: 0, tampered: 0, chainOnly: 2 });
    expect(r.level).toBe('partial');
    expect(r.issues.some((i) => i.component === 'screenshots' && i.severity === 'warning')).toBe(true);
  });

  it('raises no screenshot issue when screenshots were never checked (proof.json only)', () => {
    const r = calc(healthyResult(), undefined);
    expect(r.level).toBe('verified');
    expect(r.issues.some((i) => i.component === 'screenshots')).toBe(false);
  });

  // #214: fast モードは PoSW の反復再計算をスキップする。issue を積まないと 0 件 = 緑になり、
  // 採点者が「10,000 回の逐次作業まで検証済み」と読み違える (spec §8.2 との overclaim)。
  it('notes, so that it never turns green, when PoSW was not recomputed (fast mode)', () => {
    const r = calc({ ...healthyResult(), verificationMode: 'fast', poswMode: 'skipped' });
    expect(r.level).toBe('noted');
    expect(r.issues.some((i) => i.component === 'posw' && i.severity === 'note')).toBe(true);
  });

  it('raises no PoSW issue when the PoSW was actually recomputed (full mode)', () => {
    const r = calc({ ...healthyResult(), verificationMode: 'full', poswMode: 'full' });
    expect(r.level).toBe('verified');
    expect(r.issues.some((i) => i.component === 'posw')).toBe(false);
  });

  it('fails when signed checkpoints exist but are invalid', () => {
    const r = calc({
      ...healthyResult(),
      signedCheckpointAnchored: true,
      signedCheckpointValid: false,
    });
    expect(r.level).toBe('failed');
    expect(r.issues.some((i) => i.component === 'anchoring' && i.severity === 'error')).toBe(true);
  });

  it('attributes an invalid signed checkpoint to anchoring, never to the hash chain (#211)', () => {
    // 委譲前は worker が chainValid に署名 cp を畳み込んでいたため「ハッシュチェーン: <anchoring の理由>」
    // という誤帰属が出ていた。整合性 (chain) と時刻アンカーは別層 (ADR-0020)。
    const r = calc({
      ...healthyResult(),
      valid: false,
      chainValid: true,
      signedCheckpointAnchored: true,
      signedCheckpointValid: false,
    });
    expect(r.issues.some((i) => i.component === 'chain')).toBe(false);
    expect(r.issues.some((i) => i.component === 'anchoring' && i.severity === 'error')).toBe(true);
  });

  it('fails when the session start token does not match the signed checkpoint session (#211)', () => {
    // 別セッションのトークン流用 (spec §6.3)。CLI は invalid とするので web も緑にしない。
    const r = calc({ ...healthyResult(), valid: false, sessionTokenMismatch: true });
    expect(r.level).toBe('failed');
    expect(r.issues.some((i) => i.component === 'anchoring' && i.severity === 'error')).toBe(true);
    // 暗号的な改ざんではないので整合性 (chain) の error にはしない。
    expect(r.issues.some((i) => i.component === 'chain')).toBe(false);
  });

  it('only notes the missing signed checkpoints of a practice record, which is written without them by design', () => {
    const r = calc({ ...healthyResult(), signedCheckpointAnchored: false }, noScreenshots(), { mode: 'casual' });
    expect(r.issues).toEqual([{ component: 'anchoring', severity: 'note', message: t('trust.issueAnchoringMissing') }]);
  });

  it.each(['class', 'assignment', 'exam', undefined] as const)(
    'warns about missing signed checkpoints when the mode is %s',
    (mode) => {
      const r = calc({ ...healthyResult(), signedCheckpointAnchored: false }, noScreenshots(), { mode });
      expect(r.level).toBe('partial');
    }
  );

  it('keeps an invalid signed checkpoint an error in a practice record', () => {
    const r = calc({ ...healthyResult(), valid: false, signedCheckpointValid: false }, noScreenshots(), {
      mode: 'casual',
    });
    expect(r.level).toBe('failed');
  });

  it.each([
    ['the times of the signatures are too close together', { signedCheckpointTemporal: { postHocSuspected: true } }],
    ['the signatures are sparse', { signedCheckpointDensity: { sparse: true } }],
  ])('warns even in a practice record when %s', (_label, overrides) => {
    const r = calc({ ...healthyResult(), ...overrides } as VerificationResultData, noScreenshots(), {
      mode: 'casual',
    });
    expect(r.level).toBe('partial');
  });

  it('notes when the chain root is not server-anchored for a non-exam proof', () => {
    const r = calc({ ...healthyResult(), rootAnchored: false });
    expect(r.level).toBe('noted');
    expect(r.issues.some((i) => i.component === 'anchoring' && i.severity === 'note')).toBe(true);
  });

  describe('a session start token that cannot be verified (#329)', () => {
    /** 古い registry の検証器で新しい鍵の token を見た proof (root は自己整合、shared が valid:false に畳み済み)。 */
    const untrusted = (code: 'token-unknown-key' | 'token-invalid' | 'token-fingerprint-mismatch') =>
      ({
        ...healthyResult(),
        valid: false,
        rootAnchored: false,
        rootAnchorFailure: { code, reason: 'reason from shared', keyId: 'tcp-209901-future' },
      }) as VerificationResultData;

    it('fails with an anchoring error rather than a metadata error', () => {
      const r = calc(untrusted('token-unknown-key'));
      expect(r.level).toBe('failed');
      expect(r.issues.some((i) => i.component === 'anchoring' && i.severity === 'error')).toBe(true);
      expect(r.issues.some((i) => i.component === 'metadata')).toBe(false);
      expect(r.issues.some((i) => i.message === t('trust.issueMetadataInvalid'))).toBe(false);
    });

    it('does not also raise the root-not-anchored note (the token exists; it is just untrusted)', () => {
      const r = calc(untrusted('token-unknown-key'));
      expect(r.issues.some((i) => i.message === t('trust.issueRootNotAnchored'))).toBe(false);
    });

    it('names the keyId and the outdated-registry hint only for an unknown key', () => {
      const unknownKey = calc(untrusted('token-unknown-key')).issues.find((i) => i.component === 'anchoring');
      const invalid = calc(untrusted('token-invalid')).issues.find((i) => i.component === 'anchoring');

      expect(unknownKey?.message).toBe(
        t('trust.issueSessionTokenUntrusted.unknownKey', { keyId: 'tcp-209901-future' })
      );
      expect(unknownKey?.message).toContain('tcp-209901-future');
      expect(invalid?.message).toBe(t('trust.issueSessionTokenUntrusted.invalid'));
    });

    it('uses a distinct message for a token issued for another device', () => {
      const r = calc(untrusted('token-fingerprint-mismatch'));
      const issue = r.issues.find((i) => i.component === 'anchoring' && i.severity === 'error');
      expect(issue?.message).toBe(t('trust.issueSessionTokenUntrusted.fingerprintMismatch'));
    });
  });

  describe('evidence signed by a staging key in a build that does not trust staging (#321)', () => {
    /** staging の Worker と正直にやり取りした proof を、本番のビルドで見た結果 (shared が証拠を数えなかった) */
    const stagingSigned = () =>
      ({
        ...healthyResult(),
        rootAnchored: false,
        rootAnchorUntrustedKey: { keyId: 'tcp-202606-0e46c9', environment: 'staging' },
        signedCheckpointAnchored: false,
        signedCheckpointValid: undefined,
        signedCheckpointUntrustedKeys: [{ keyId: 'tcp-202606-0e46c9', environment: 'staging' }],
      }) as VerificationResultData;

    it('only notes it, because staging evidence is absent evidence and not a mismatch', () => {
      const r = calc(stagingSigned());

      expect(r.issues.map((i) => i.severity)).toEqual(['note', 'note']);
      expect(r.level).toBe('noted');
    });

    it('names the staging key as the reason the root is unanchored instead of a missing token', () => {
      const messages = calc(stagingSigned()).issues.map((i) => i.message);

      expect(messages).toContain(
        t('trust.issueRootUntrustedKeyEnvironment', { environment: 'staging', keyId: 'tcp-202606-0e46c9' })
      );
      expect(messages).not.toContain(t('trust.issueRootNotAnchored'));
    });

    it('names the staging key as the reason the checkpoints do not anchor instead of missing checkpoints', () => {
      const messages = calc(stagingSigned()).issues.map((i) => i.message);

      expect(messages).toContain(
        t('trust.issueAnchoringUntrustedKeyEnvironment', { environment: 'staging', keyId: 'tcp-202606-0e46c9' })
      );
      expect(messages).not.toContain(t('trust.issueAnchoringMissing'));
    });
  });

  describe('evidence signed by a beta key in a build that does not trust beta (#845)', () => {
    /** beta 環境の Worker と正直にやり取りした proof を、本番のビルドで見た結果 */
    const betaSigned = () =>
      ({
        ...healthyResult(),
        rootAnchored: false,
        rootAnchorUntrustedKey: { keyId: 'tcp-202612-beta01', environment: 'beta' },
        signedCheckpointAnchored: false,
        signedCheckpointValid: undefined,
        signedCheckpointUntrustedKeys: [{ keyId: 'tcp-202612-beta01', environment: 'beta' }],
      }) as VerificationResultData;

    it('names beta, not staging, as the environment of the key in both notes', () => {
      const anchoring = calc(betaSigned()).issues.filter((i) => i.component === 'anchoring');

      expect(anchoring.map((i) => i.severity)).toEqual(['note', 'note']);
      for (const { message } of anchoring) {
        expect(message).toContain('beta');
        expect(message).toContain('tcp-202612-beta01');
        expect(message).not.toContain('staging');
      }
    });
  });

  it('raises no root anchoring issue for an exam proof (own T0 binding)', () => {
    const r = calc({
      ...healthyResult(),
      rootAnchored: false,
      exam: { present: true, packageProvided: true, withoutProctorCode: false, binding: { valid: true } },
    } as unknown as VerificationResultData);
    expect(r.issues.filter((i) => i.component === 'anchoring')).toHaveLength(0);
  });

  it('notes non-pure typing', () => {
    const r = calc({ ...healthyResult(), isPureTyping: false });
    expect(r.level).toBe('noted');
    expect(r.issues.some((i) => i.component === 'typing')).toBe(true);
  });

  it('notes a screen-share opt-out', () => {
    const r = calc(healthyResult(), noScreenshots(), { hasScreenShareOptOut: true });
    expect(r.level).toBe('noted');
  });

  it('fails when a provided exam package fails binding verification', () => {
    const r = calc({
      ...healthyResult(),
      exam: { present: true, packageProvided: true, withoutProctorCode: false, binding: { valid: false } },
    } as unknown as VerificationResultData);
    expect(r.level).toBe('failed');
    expect(r.issues.some((i) => i.component === 'exam' && i.severity === 'error')).toBe(true);
  });

  it('notes (never verified) for an exam proof without the package', () => {
    const r = calc({
      ...healthyResult(),
      exam: { present: true, packageProvided: false, withoutProctorCode: false },
    } as unknown as VerificationResultData);
    expect(r.level).toBe('noted');
    expect(r.issues.some((i) => i.component === 'exam' && i.severity === 'note')).toBe(true);
  });

  it('fails when a package was provided for a proof that has no exam block (#218)', () => {
    // ゲートの誤用。総合判定は invalid になるので、バッジ側も理由付きで failed に落ちる必要がある
    // (issue ゼロのまま level だけ落ちると、採点者は理由を辿れない)。
    const r = calc({
      ...healthyResult(),
      exam: {
        present: false,
        rootValid: false,
        packageProvided: true,
        withoutProctorCode: false,
        binding: { valid: false },
      },
    } as unknown as VerificationResultData);
    expect(r.level).toBe('failed');
    expect(r.issues.some((i) => i.component === 'exam' && i.severity === 'error')).toBe(true);
  });

  // #995: 検証規則を持たない版・仕様と構造不正は検査していない。理由を 1 件だけ error で出し、検査ごとの issue は積まない。
  describe('a proof that was not evaluated', () => {
    /** 検査を実施していない結果 (どの検査の欄も成功していない) */
    const unevaluated = (support: SpecSupport): VerificationResultData => ({
      ...healthyResult(),
      valid: false,
      support,
      metadataValid: false,
      chainValid: false,
      isPureTyping: false,
      rootAnchored: false,
      signedCheckpointAnchored: false,
      signedCheckpointValid: false,
    });
    const unsupported = (version: string): SpecSupport => ({
      status: 'unsupported',
      declared: { version },
      code: 'version-not-registered',
    });

    it.each(['1.0.0', '1.1.0', '2.0.0', '0.1.0'])(
      'fails version %s with a single version error that names the version',
      (version) => {
        const r = calc(unevaluated(unsupported(version)));
        expect(r.level).toBe('failed');
        expect(r.issues).toEqual([
          { component: 'version', severity: 'error', message: expect.stringContaining(version) },
        ]);
      }
    );

    it.each([
      ['a missing version', { status: 'malformed', code: 'version-missing' }, 'version'],
      ['a malformed version', { status: 'malformed', code: 'version-malformed' }, 'version'],
      [
        'an unregistered spec version',
        { status: 'unsupported', declared: { kind: 'typing-proof', specVersion: 3 }, code: 'kind-not-registered' },
        'version',
      ],
      [
        'a supported legacy version with a broken structure',
        { status: 'malformed', declared: { version: '1.2.0' }, code: 'structure-invalid' },
        'metadata',
      ],
    ] as const)('reports %s as one error on the layer that is at fault', (_label, support, component) => {
      const { issues } = calc(unevaluated(support));
      expect(issues.map((i) => [i.component, i.severity])).toEqual([[component, 'error']]);
    });

    it('never words an unevaluated proof as tampered, in either language', () => {
      const keys = ['issueVersionUnsupported', 'issueVersionMalformed', 'issueStructureInvalid'] as const;
      const texts = [ja, en].flatMap((locale) => [
        ...keys.map((key) => locale.trust[key]),
        locale.assurance.notEvaluated,
        locale.assurance.notEvaluatedHint,
      ]);
      for (const text of texts) expect(text).not.toMatch(/改ざん|改竄|tamper/i);
    });
  });

  // 総合判定 (verify-cli の valid と同じ合成) が不合格なのに、理由の分岐がどれも拾わないときの安全網
  it('fails with an error of its own when the proof is invalid for a reason no other issue names', () => {
    const r = calc({ ...healthyResult(), valid: false });
    expect(r.level).toBe('failed');
    expect(r.issues.map((i) => [i.severity, i.message])).toEqual([['error', t('trust.issueUnspecified')]]);
  });

  it('lists the issues from the heaviest to the lightest, whatever order the checks run in', () => {
    const r = calc(
      { ...healthyResult(), valid: false, poswMode: 'skipped', isPureTyping: false, sessionTokenMismatch: true },
      { total: 1, verified: 0, missing: 1, tampered: 0, chainOnly: 0 }
    );
    expect(r.issues.map((i) => i.severity)).toEqual(['error', 'warning', 'note', 'note']);
  });

  it('error always dominates warnings in the final level', () => {
    const r = calc(
      { ...healthyResult(), chainValid: false, isPureTyping: false, rootAnchored: false },
      { total: 1, verified: 0, missing: 1, tampered: 0, chainOnly: 0 }
    );
    expect(r.level).toBe('failed');
  });
});

describe('TrustCalculator.calculate — submission issues (#293)', () => {
  const info = (kind: ContentMismatchInfo['kind'], severity: ContentMismatchInfo['severity']): ContentMismatchInfo => ({
    filename: 'valid.js',
    additions: 1,
    deletions: 2,
    kind,
    severity,
  });

  it('fails when the bundled source differs from proof.content, as a source issue rather than a chain issue', () => {
    const r = TrustCalculator.calculate(healthyResult(), noScreenshots(), [info('mismatch', 'error')]);

    expect(r.level).toBe('failed');
    expect(r.issues.find((i) => i.component === 'source')).toMatchObject({ severity: 'error' });
    expect(r.issues.some((i) => i.component === 'chain')).toBe(false);
  });

  it('names the source file and the line counts in the mismatch message', () => {
    const r = TrustCalculator.calculate(healthyResult(), noScreenshots(), [info('mismatch', 'error')]);

    expect(r.issues.find((i) => i.component === 'source')?.message).toContain('valid.js');
  });

  it('only warns when the bundled source is missing', () => {
    const r = TrustCalculator.calculate(healthyResult(), noScreenshots(), [info('missing-source', 'warning')]);

    expect(r.level).toBe('partial');
    expect(r.issues.find((i) => i.component === 'source')).toMatchObject({ severity: 'warning' });
  });

  it('fails when the proof cannot be paired with a single source file', () => {
    const r = TrustCalculator.calculate(healthyResult(), noScreenshots(), [info('ambiguous', 'error')]);

    expect(r.level).toBe('failed');
  });
});

describe('TrustCalculator.getIssuesByComponent', () => {
  const issues = [
    { component: 'chain', severity: 'error', message: 'a' },
    { component: 'posw', severity: 'warning', message: 'b' },
    { component: 'chain', severity: 'warning', message: 'c' },
  ] as const satisfies readonly { component: string; severity: string; message: string }[];

  it('returns only the issues of the requested component in their original order', () => {
    expect(TrustCalculator.getIssuesByComponent([...issues], 'chain').map((i) => i.message)).toEqual(['a', 'c']);
  });

  it('returns an empty array when no issue belongs to the requested component', () => {
    expect(TrustCalculator.getIssuesByComponent([...issues], 'screenshots')).toEqual([]);
  });
});

describe('TrustCalculator.emptyScreenshotSummary', () => {
  it('reports zero for every screenshot axis', () => {
    expect(TrustCalculator.emptyScreenshotSummary()).toEqual({
      total: 0,
      verified: 0,
      missing: 0,
      tampered: 0,
      chainOnly: 0,
    });
  });

  it('returns a fresh object on each call so a caller cannot mutate a shared summary', () => {
    const first = TrustCalculator.emptyScreenshotSummary();
    first.total = 5;
    expect(TrustCalculator.emptyScreenshotSummary()).not.toBe(first);
    expect(TrustCalculator.emptyScreenshotSummary().total).toBe(0);
  });
});
