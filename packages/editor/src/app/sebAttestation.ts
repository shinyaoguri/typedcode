/**
 * SEB の中で開いたことの記録 (#1052) の、ページ・SEB の JS API・タブへの配線。手順は
 * `services/SebAttestationRecorder.ts`。
 */

import type { EventRecorder } from '../core/EventRecorder.js';
import { t } from '../i18n/index.js';
import { SebAttestationClient } from '../services/SebAttestationClient.js';
import { SebAttestationRecorder } from '../services/SebAttestationRecorder.js';
import { callUpdateKeys, readSebJsApi } from '../services/sebJsApi.js';
import { withoutSebNonce } from '../services/sebNonceUrl.js';
import { isSessionTokenV2 } from '../services/sessionToken.js';
import type { TabManager } from '../ui/tabs/TabManager.js';

const sebApi = (): unknown => (window as { SafeExamBrowser?: unknown }).SafeExamBrowser;

/** 計算し直しを頼む。callback は来ない (macOS の SEB) ので、結果を待たず、時間切れの時計も回さない */
function requestKeyUpdate(): void {
  void callUpdateKeys(sebApi(), 0, () => {});
}

/**
 * 前のページが nonce を URL に残したまま終わっていたら (署名を待つ間の再読み込み)、起動のはじめに外す。使い終えた nonce
 * を次の記録の URL に混ぜないため。SEB の中かどうかによらない (残った URL は SEB の外でも開ける)。
 *
 * @returns 外したときは、外す前の URL の Config Key のハッシュ (`SebAttestationRecorder` の `staleConfigKey`)。
 *   外していない・SEB の値が無いなら null
 */
export function removeStaleSebNonce(): string | null {
  const url = withoutSebNonce(window.location.href);
  if (url === window.location.href) return null;
  const { configKey } = readSebJsApi(sebApi());
  window.history.replaceState(window.history.state, '', url);
  requestKeyUpdate();
  return configKey;
}

/**
 * SEB の中で開いたことの記録を付けるもの。ページに 1 つだけ作り、記録するタブは `start` に渡す (起動時にあるタブと、
 * 授業・課題 (#1051) で後から作った・開き直したタブ)。署名を頼む先が無い構成 (VITE_API_URL 未設定) では null
 */
export function createSebAttestation(
  tabManager: TabManager,
  eventRecorder: EventRecorder,
  staleConfigKey: string | null
): SebAttestationRecorder | null {
  const apiUrl = import.meta.env?.VITE_API_URL;
  if (!apiUrl) return null;

  const recorder = new SebAttestationRecorder(
    {
      client: new SebAttestationClient({ apiUrl }),
      page: {
        href: () => window.location.href,
        push: (url) => window.history.pushState(window.history.state, '', url),
        replace: (url) => window.history.replaceState(window.history.state, '', url),
      },
      seb: { readKeys: () => readSebJsApi(sebApi()), requestKeyUpdate },
      target: (tabId) => {
        const tab = tabManager.getTab(tabId);
        if (!tab) return null;
        const token = tabManager.signingTokenForTab(tabId);
        const proof = tab.typingProof;
        return {
          token: isSessionTokenV2(token) ? token : null,
          chainHash: proof.events.at(-1)?.hash ?? proof.getInitialEventChainHash(),
        };
      },
      isRecording: () => eventRecorder.isRecording,
      onTokenExpired: (token) => tabManager.handleSigningTokenExpired(token),
      record: (tabId, attestation) =>
        eventRecorder.recordToTabId(tabId, {
          type: 'sebAttestation',
          data: attestation,
          description: t('events.sebAttestation'),
        }),
    },
    staleConfigKey
  );
  tabManager.setOnSigningTokenAdopted(() => recorder.resume());
  window.addEventListener('online', () => recorder.notifyOnline());
  return recorder;
}
