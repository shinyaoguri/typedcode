/**
 * 試験パッケージの署名鍵 (JWK) と監督コードの欄 (`#author-export-secrets`)。配布のビューが、試験を選んでいる間だけ出す。
 *
 * 値はこの入力欄の中にだけ置く。教材フォルダ・IndexedDB・localStorage・data 属性・URL・コンソールのどこにも出さない
 * (ADR-0051 D7)。監督コードは画面を開くたびに作り直す。登録簿に無い keyId が入っている間は、受験者が試験を開けないことを
 * 知らせる (#1664)
 */

import { escapeHtml } from '@typedcode/shared';
import { generateAuthorityKey } from '../authorityKey.js';
import { isRegisteredKeyId } from '../authorityKeyTrust.js';
import type { ExamSecrets } from '../distribution.js';
import { generateProctorToken } from '../examPackageAuthoring.js';
import { t } from '../i18n/index.js';
import { downloadFile } from './download.js';

export class ExportSecrets {
  readonly element: HTMLElement;

  constructor() {
    const root = document.createElement('div');
    root.id = 'author-export-secrets';
    root.className = 'author-export-secrets';
    root.hidden = true;
    root.innerHTML = `
      <div class="author-field" id="author-token-field">
        <label for="author-token">${escapeHtml(t('author.token.label'))}</label>
        <div class="author-btn-row">
          <input type="text" id="author-token" class="text-input text-input-mono" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-describedby="author-token-hint">
          <button type="button" class="btn btn-secondary" id="author-regen-token-btn"><i class="codicon codicon-refresh" aria-hidden="true"></i> ${escapeHtml(t('author.token.regenerate'))}</button>
        </div>
        <p class="author-hint" id="author-token-hint">${escapeHtml(t('author.token.hint'))}</p>
      </div>
      <p class="author-hint" data-note="no-proctor-code" hidden>${escapeHtml(t('author.token.omittedNotice'))}</p>
      <h3 class="author-exam-heading">${escapeHtml(t('author.key.heading'))}</h3>
      <div class="author-tabs">
        <button type="button" class="author-tab-btn" id="author-key-tab-existing">${escapeHtml(t('author.key.tabExisting'))}</button>
        <button type="button" class="author-tab-btn" id="author-key-tab-generate">${escapeHtml(t('author.key.tabGenerate'))}</button>
      </div>
      <div id="author-key-pane-existing">
        <div class="author-field">
          <label for="author-keyid">${escapeHtml(t('author.key.keyIdLabel'))}</label>
          <input type="text" id="author-keyid" class="text-input" placeholder="exam-202606-ab12cd" autocomplete="off" spellcheck="false">
        </div>
        <div class="author-field">
          <label for="author-jwk">${escapeHtml(t('author.key.jwkLabel'))}</label>
          <textarea id="author-jwk" class="text-input text-input-mono" rows="3" placeholder='{"kty":"EC","crv":"P-256","d":"...","x":"...","y":"..."}' autocomplete="off" spellcheck="false" aria-describedby="author-jwk-hint"></textarea>
          <p class="author-hint" id="author-jwk-hint">${escapeHtml(t('author.key.jwkHint'))}</p>
        </div>
      </div>
      <div id="author-key-pane-generate">
        <p class="author-hint">${escapeHtml(t('author.key.generateIntro'))}</p>
        <button type="button" class="btn btn-secondary" id="author-generate-key-btn"><i class="codicon codicon-key" aria-hidden="true"></i> ${escapeHtml(t('author.key.generateButton'))}</button>
        <div id="author-genkey-output" hidden></div>
      </div>
      <div role="status">
        <div class="author-note author-note-warn" data-note="key-unregistered" hidden><i class="codicon codicon-warning" aria-hidden="true"></i><span>${escapeHtml(t('author.key.unregistered'))}</span></div>
      </div>
      <label class="author-check" id="author-embed-pubkey-field">
        <input type="checkbox" id="author-embed-pubkey">
        <span>${escapeHtml(t('author.token.embedPubkey'))}</span>
      </label>`;
    this.element = root;
    this.find('author-key-tab-existing').addEventListener('click', () => this.showKeyPane('existing'));
    this.find('author-key-tab-generate').addEventListener('click', () => this.showKeyPane('generate'));
    this.find('author-generate-key-btn').addEventListener('click', () => void this.generateKey());
    this.find('author-regen-token-btn').addEventListener('click', () => this.renewToken());
    this.keyId.addEventListener('input', () => this.refreshKeyNotice());
    this.showKeyPane('existing');
    this.renewToken();
  }

  /** 公開鍵を同梱できる形式だけ、その選択肢を出す */
  setCanEmbedPublicKey(can: boolean): void {
    this.find('author-embed-pubkey-field').hidden = !can;
  }

  /** 監督コードを使う試験だけ欄を出す。省く試験 (ADR-1624) では、代わりに置き場所の案内を出す */
  setProctorCodeRequired(required: boolean): void {
    this.find('author-token-field').hidden = !required;
    this.element.querySelector<HTMLElement>('[data-note="no-proctor-code"]')!.hidden = required;
  }

  /** 監督コードの欄へフォーカスを移す */
  focusToken(): void {
    this.find('author-token').focus();
  }

  /** 入力した値。鍵が揃っていなければ null */
  read(): ExamSecrets | null {
    const keyId = this.keyId.value.trim();
    const jwk = this.jwk.value.trim();
    if (!keyId || !jwk) return null;
    return {
      keyId,
      jwk,
      embedPublicKey: this.find<HTMLInputElement>('author-embed-pubkey').checked,
      proctorToken: this.find<HTMLInputElement>('author-token').value,
    };
  }

  /** 鍵の空いている欄へフォーカスを移す (新しい鍵を作る方を出していたら、欄のある方に切り替える) */
  focusMissing(): void {
    this.showKeyPane('existing');
    (this.keyId.value.trim() === '' ? this.keyId : this.jwk).focus();
  }

  private get keyId(): HTMLInputElement {
    return this.find<HTMLInputElement>('author-keyid');
  }

  private get jwk(): HTMLTextAreaElement {
    return this.find<HTMLTextAreaElement>('author-jwk');
  }

  private find<T extends HTMLElement = HTMLElement>(id: string): T {
    return this.element.querySelector<T>(`#${id}`)!;
  }

  private renewToken(): void {
    this.find<HTMLInputElement>('author-token').value = generateProctorToken();
  }

  private refreshKeyNotice(): void {
    const keyId = this.keyId.value.trim();
    this.element.querySelector<HTMLElement>('[data-note="key-unregistered"]')!.hidden =
      keyId === '' || isRegisteredKeyId(keyId);
  }

  private showKeyPane(shown: 'existing' | 'generate'): void {
    for (const name of ['existing', 'generate'] as const) {
      const tab = this.find(`author-key-tab-${name}`);
      tab.classList.toggle('active', name === shown);
      tab.setAttribute('aria-pressed', String(name === shown));
      this.find(`author-key-pane-${name}`).hidden = name !== shown;
    }
  }

  private async generateKey(): Promise<void> {
    const out = this.find('author-genkey-output');
    out.hidden = false;
    try {
      const key = await generateAuthorityKey();
      this.keyId.value = key.keyId;
      this.jwk.value = JSON.stringify(key.privateJwk);
      this.refreshKeyNotice();
      const entryJson = JSON.stringify(key.registryEntry, null, 2);
      out.innerHTML = `
        <div class="author-note author-note-warn"><i class="codicon codicon-warning" aria-hidden="true"></i><span>${escapeHtml(t('author.key.privateWarning'))}</span></div>
        <div class="author-field">
          <span class="author-field-label">${escapeHtml(t('author.key.registryEntryLabel'))}</span>
          <pre class="author-pre" tabindex="0">${escapeHtml(entryJson)}</pre>
          <div class="author-btn-row author-btn-wrap">
            <button type="button" class="btn btn-secondary" id="author-copy-entry-btn"><i class="codicon codicon-copy" aria-hidden="true"></i> ${escapeHtml(t('author.copy'))}</button>
            <button type="button" class="btn btn-primary" id="author-dl-privkey-btn"><i class="codicon codicon-desktop-download" aria-hidden="true"></i> ${escapeHtml(t('author.key.downloadPrivate'))}</button>
          </div>
          <p class="author-hint">${escapeHtml(t('author.key.registryHint'))}</p>
        </div>`;
      this.find('author-copy-entry-btn').addEventListener(
        'click',
        () => void navigator.clipboard?.writeText(entryJson)
      );
      this.find('author-dl-privkey-btn').addEventListener('click', () =>
        downloadFile(`${key.keyId}.private.jwk.json`, JSON.stringify(key.privateJwk, null, 2), 'application/json')
      );
    } catch {
      out.innerHTML = `<p class="author-error">${escapeHtml(t('author.key.generateFailed'))}</p>`;
    }
  }
}
