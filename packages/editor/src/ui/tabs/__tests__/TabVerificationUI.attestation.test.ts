// @vitest-environment happy-dom
/**
 * performVerificationWithUI が組み立てる #0 humanAttestation と、認証中の表示のテスト (#931)。
 *
 * タブ作成時の認証結果は Event #0 (humanAttestation) としてチェーンの根になる (不変条件 1)。
 * token の無い経路 (/api/verify-captcha) の attestation は署名しないので signature を常に 'unsigned' に
 * そろえること (#415)、失敗・例外でも失敗の attestation を返すこと、リトライ中の表示とその後始末を確かめる。
 * TurnstileService は境界ごと差し替える。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhaseCallback, RetryStatusCallback, VerificationResult } from '../../../services/TurnstileService.js';

const turnstile = vi.hoisted(() => ({
  performTurnstileVerification: vi.fn(),
  setPhaseCallback: vi.fn(),
  setRetryStatusCallback: vi.fn(),
}));

vi.mock('../../../services/TurnstileService.js', () => turnstile);

const { performVerificationWithUI } = await import('../TabVerificationUI.js');

const t = (key: string, params?: Record<string, string>): string =>
  params ? `${key}:${Object.values(params).join('/')}` : key;

const HTML = `
  <div id="verification-loading-modal" class="hidden">
    <div id="verification-dialog">
      <div id="verification-timeout-progress"></div>
      <ol>
        <li id="step-prepare"></li>
        <li id="step-challenge"></li>
        <li id="step-verify"></li>
      </ol>
      <div id="verification-retry-info" class="hidden">
        <span id="verification-retry-attempt"></span>
        <span id="verification-retry-countdown"></span>
      </div>
    </div>
  </div>`;

const el = (id: string): HTMLElement => document.getElementById(id)!;

function lastCallback<T>(mock: { mock: { calls: unknown[][] } }): T {
  const calls = mock.mock.calls.filter(([cb]) => cb !== null);
  return calls[calls.length - 1]![0] as T;
}

/** 手で決着させる認証 */
function deferred() {
  let resolve: (r: VerificationResult) => void = () => {};
  turnstile.performTurnstileVerification.mockImplementation(
    () =>
      new Promise<VerificationResult>((r) => {
        resolve = r;
      })
  );
  return { resolve: (r: VerificationResult) => resolve(r) };
}

beforeEach(() => {
  document.body.innerHTML = HTML;
  turnstile.performTurnstileVerification.mockReset();
  turnstile.setPhaseCallback.mockReset();
  turnstile.setRetryStatusCallback.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('performVerificationWithUI attestation (#0 humanAttestation)', () => {
  it('records a verified attestation from /api/verify-captcha and always marks it unsigned', async () => {
    turnstile.performTurnstileVerification.mockResolvedValue({
      success: true,
      score: 1,
      attestation: {
        verified: true,
        score: 0.9,
        action: 'create_tab',
        timestamp: '2026-05-01T00:00:00.000Z',
        hostname: 'typedcode.example',
        signature: 'legacy-hmac-value',
      },
    } satisfies VerificationResult);

    const ui = await performVerificationWithUI('create_tab', t);

    expect(ui.verificationState).toBe('verified');
    expect(ui.attestationData).toEqual({
      verified: true,
      score: 0.9,
      action: 'create_tab',
      timestamp: '2026-05-01T00:00:00.000Z',
      hostname: 'typedcode.example',
      signature: 'unsigned',
      success: true,
      failureReason: undefined,
    });
    expect(ui.sessionToken).toBeNull();
    await expect(ui.lateSessionToken).resolves.toBeNull();
  });

  it('records a failed attestation with the failure reason and local defaults when the server sent none', async () => {
    turnstile.performTurnstileVerification.mockResolvedValue({
      success: false,
      error: 'HTTP 403',
      failureReason: 'challenge_failed',
    } satisfies VerificationResult);

    const ui = await performVerificationWithUI('export_proof', t);

    expect(ui.verificationState).toBe('failed');
    expect(ui.verificationDetails.failureReason).toBe('challenge_failed');
    expect(ui.attestationData).toMatchObject({
      verified: false,
      score: 0,
      action: 'export_proof',
      hostname: window.location.hostname,
      signature: 'unsigned',
      success: false,
      failureReason: 'challenge_failed',
    });
    expect(Number.isNaN(Date.parse(ui.attestationData.timestamp))).toBe(false);
  });

  it.each([
    [new Error('socket hang up'), 'socket hang up'],
    ['not an error', 'Unknown error'],
  ])('turns a thrown verification (%s) into a network_error failure instead of rejecting', async (thrown, message) => {
    turnstile.performTurnstileVerification.mockRejectedValue(thrown);

    const ui = await performVerificationWithUI('create_tab', t);

    expect(ui.result).toEqual({ success: false, error: message, failureReason: 'network_error' });
    expect(ui.attestationData).toMatchObject({ success: false, failureReason: 'network_error' });
  });

  it('passes the session/start request through to Turnstile', async () => {
    turnstile.performTurnstileVerification.mockResolvedValue({ success: false, failureReason: 'timeout' });
    const sessionStart = { sessionId: 's-1', fingerprintHash: 'f'.repeat(64), proofSpec: 'typing-proof@1' as const };

    await performVerificationWithUI('create_tab', t, sessionStart);

    expect(turnstile.performTurnstileVerification).toHaveBeenCalledWith('create_tab', { sessionStart });
  });
});

describe('performVerificationWithUI progress display', () => {
  it('shows the modal with every step pending, follows the phase callbacks, and hides the modal when done', async () => {
    el('step-verify').dataset.status = 'done';
    const { resolve } = deferred();

    const pending = performVerificationWithUI('create_tab', t);

    expect(el('verification-loading-modal').classList.contains('hidden')).toBe(false);
    expect(['step-prepare', 'step-challenge', 'step-verify'].map((id) => el(id).dataset.status)).toEqual([
      'pending',
      'pending',
      'pending',
    ]);
    lastCallback<PhaseCallback>(turnstile.setPhaseCallback)('prepare', 'done');
    lastCallback<PhaseCallback>(turnstile.setPhaseCallback)('challenge', 'error');
    expect(el('step-prepare').dataset.status).toBe('done');
    expect(el('step-challenge').dataset.status).toBe('error');

    resolve({ success: true });
    await pending;

    expect(el('verification-loading-modal').classList.contains('hidden')).toBe(true);
    expect(el('verification-timeout-progress').style.width).toBe('0%');
    expect(turnstile.setPhaseCallback).toHaveBeenLastCalledWith(null);
    expect(turnstile.setRetryStatusCallback).toHaveBeenLastCalledWith(null);
  });

  it('shows the retry attempt and a countdown that ends in "retrying", then hides it when retrying stops', async () => {
    vi.useFakeTimers();
    const { resolve } = deferred();
    const pending = performVerificationWithUI('create_tab', t);
    const onRetry = lastCallback<RetryStatusCallback>(turnstile.setRetryStatusCallback);

    onRetry({ attempt: 1, maxRetries: 3, nextDelayMs: 2000, isRetrying: true });

    expect(el('verification-dialog').classList.contains('verification-warning')).toBe(true);
    expect(el('verification-retry-info').classList.contains('hidden')).toBe(false);
    expect(el('verification-retry-attempt').textContent).toBe('verification.retryAttempt:1/3');
    expect(el('verification-retry-countdown').textContent).toBe('verification.retryCountdown:2');
    vi.advanceTimersByTime(1100);
    expect(el('verification-retry-countdown').textContent).toBe('verification.retryCountdown:1');
    vi.advanceTimersByTime(1000);
    expect(el('verification-retry-countdown').textContent).toBe('common.retrying');

    onRetry({ attempt: 1, maxRetries: 3, nextDelayMs: 0, isRetrying: false });

    expect(el('verification-retry-info').classList.contains('hidden')).toBe(true);
    expect(el('verification-dialog').classList.contains('verification-warning')).toBe(false);

    resolve({ success: true });
    await pending;
  });

  it('restarts the countdown for a new retry instead of running two countdowns', async () => {
    vi.useFakeTimers();
    const { resolve } = deferred();
    const pending = performVerificationWithUI('create_tab', t);
    const onRetry = lastCallback<RetryStatusCallback>(turnstile.setRetryStatusCallback);

    onRetry({ attempt: 1, maxRetries: 3, nextDelayMs: 500, isRetrying: true });
    vi.advanceTimersByTime(200);
    onRetry({ attempt: 2, maxRetries: 3, nextDelayMs: 4000, isRetrying: true });
    vi.advanceTimersByTime(400);

    // 前の 500ms のカウントダウンが生きていれば、ここで「再試行中」に書き換わる
    expect(el('verification-retry-countdown').textContent).toBe('verification.retryCountdown:4');

    resolve({ success: true });
    await pending;
  });

  it('stops updating the shared modal after the verification returned', async () => {
    turnstile.performTurnstileVerification.mockResolvedValue({ success: true });
    await performVerificationWithUI('create_tab', t);
    const onPhase = lastCallback<PhaseCallback>(turnstile.setPhaseCallback);
    const onRetry = lastCallback<RetryStatusCallback>(turnstile.setRetryStatusCallback);

    el('step-prepare').dataset.status = 'pending';
    onPhase('prepare', 'error');
    onRetry({ attempt: 1, maxRetries: 3, nextDelayMs: 1000, isRetrying: true });

    expect(el('step-prepare').dataset.status).toBe('pending');
    expect(el('verification-retry-info').classList.contains('hidden')).toBe(true);
  });

  it('completes without the modal markup present', async () => {
    document.body.innerHTML = '';
    turnstile.performTurnstileVerification.mockResolvedValue({ success: true });

    const ui = await performVerificationWithUI('create_tab', t);

    expect(ui.verificationState).toBe('verified');
  });
});
