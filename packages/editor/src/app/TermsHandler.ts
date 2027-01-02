/**
 * TermsHandler - 利用規約ハンドラ
 * 利用規約の確認と同意処理を担当
 */

import type { RecordEventInput } from '@typedcode/shared';
import { showStaticDialog } from '@typedcode/app-ui/dialog-a11y';

// 利用規約関連の定数
const TERMS_ACCEPTED_KEY = 'typedcode-terms-accepted';
/** 規約の版。上げると、前の版に同意済みの利用者にもう一度同意を求める (1.1 = typing-proof@2 で記録が増えた。#1386。
 * 1.2 = SEB の記録で、証明に残るものとサーバへ送るものが増えた。#1602。1.3 = 授業・課題でも SEB の記録を残す。#1051。
 * 1.4 = アクセス解析と接続元の IP アドレスのことを書いた。#1674) */
export const TERMS_VERSION = '1.4';

/**
 * 利用規約が承諾済みかチェック
 */
export function hasAcceptedTerms(): boolean {
  const accepted = localStorage.getItem(TERMS_ACCEPTED_KEY);
  if (!accepted) return false;
  try {
    const data = JSON.parse(accepted);
    return data.version === TERMS_VERSION;
  } catch {
    return false;
  }
}

/**
 * localStorage の利用規約同意から termsAccepted イベントを組み立てる (同意が無い・壊れていれば null)。
 * 起動時の記録と、後から作ったタブへの流し直し (#405) で共用する。
 *
 * **前の版への同意からは作らない** (#1386)。版を上げた後、同意し直す前に作ったタブに前の版の同意が載ると、
 * 証明では新しい版に同意していないように見える。
 */
export function buildTermsAcceptedEvent(): RecordEventInput | null {
  if (!hasAcceptedTerms()) return null;
  const parsed = JSON.parse(localStorage.getItem(TERMS_ACCEPTED_KEY)!);
  return {
    type: 'termsAccepted',
    data: {
      version: parsed.version,
      timestamp: parsed.timestamp,
      agreedAt: parsed.agreedAt,
    },
    description: `Terms v${parsed.version} accepted`,
  };
}

/**
 * 利用規約への同意フラグを localStorage に記録する (ADR-0015)。
 * ランディングでカードを選んだ時の暗黙同意でも使う (モーダルの handleAgree と同じ形)。
 */
export function markTermsAccepted(): void {
  const timestamp = Date.now();
  try {
    localStorage.setItem(
      TERMS_ACCEPTED_KEY,
      JSON.stringify({
        version: TERMS_VERSION,
        timestamp,
        agreedAt: new Date(timestamp).toISOString(),
      })
    );
  } catch {
    /* 保存不可環境では諦める (同意フラグなしでも続行できる) */
  }
}

/**
 * 利用規約モーダルを表示
 *
 * a11y (#305): `index.html` の静的 overlay を `showStaticDialog` で開く (名前付きの modal dialog、
 * Tab の閉じ込め、最初のアコーディオンへの初期フォーカス)。同意が必須なので Escape では閉じない。
 * 練習の規約通知から開いた場合、起点のボタンは disabled で通知ごと消えるので、閉じた後は body に落ちる。
 */
export async function showTermsModal(): Promise<void> {
  const termsModal = document.getElementById('terms-modal');
  const termsAgreeCheckbox = document.getElementById('terms-agree-checkbox') as HTMLInputElement | null;
  const termsAgreeBtn = document.getElementById('terms-agree-btn') as HTMLButtonElement | null;

  if (!termsModal || !termsAgreeCheckbox || !termsAgreeBtn) {
    console.error('[TypedCode] Terms modal elements not found');
    return;
  }

  return new Promise((resolve) => {
    const dialog = showStaticDialog(termsModal, { closeOnEscape: false });

    const handleCheckboxChange = (): void => {
      termsAgreeBtn.disabled = !termsAgreeCheckbox.checked;
    };

    const handleAgree = (): void => {
      const timestamp = Date.now();
      localStorage.setItem(
        TERMS_ACCEPTED_KEY,
        JSON.stringify({
          version: TERMS_VERSION,
          timestamp,
          agreedAt: new Date(timestamp).toISOString(),
        })
      );
      termsAgreeCheckbox.removeEventListener('change', handleCheckboxChange);
      termsAgreeBtn.removeEventListener('click', handleAgree);
      dialog.close();
      console.log('[TypedCode] Terms accepted at', new Date(timestamp).toISOString());
      resolve();
    };

    termsAgreeCheckbox.addEventListener('change', handleCheckboxChange);
    termsAgreeBtn.addEventListener('click', handleAgree);
  });
}
