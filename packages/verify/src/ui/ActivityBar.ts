/**
 * Activity Bar - Left icon bar with the settings menu (エクスプローラーの開閉は、タイトルバーのボタンとも兼ねる。#1636)
 */

import { DropdownMenu } from '@typedcode/app-ui/dropdown-menu';
import { getI18n } from '../i18n/index.js';
import type { VerificationMode } from '../types';

const VERIFY_MODE_CYCLE: VerificationMode[] = ['fast', 'audit', 'full'];

export class ActivityBar {
  private readonly settings = new DropdownMenu('ActivityBar');
  private themeToggleBtn: HTMLElement;
  private languageToggleBtn: HTMLElement | null;
  private aboutBtn: HTMLElement | null;
  private explorerToggleBtn: HTMLElement;
  private titlebarToggleBtn: HTMLElement;
  private verifyModeBtn: HTMLElement | null;
  private verifyModeLabel: HTMLElement | null;

  private onThemeToggle: () => void;
  private onExplorerToggle: () => void;
  private onLanguageToggle: () => void;
  private onAbout: () => void;
  private onVerifyModeChange: (mode: VerificationMode) => void;

  private explorerVisible = true;
  private verifyMode: VerificationMode = 'full';

  constructor(callbacks: {
    onThemeToggle: () => void;
    onExplorerToggle?: () => void;
    onLanguageToggle?: () => void;
    onAbout?: () => void;
    onVerifyModeChange?: (mode: VerificationMode) => void;
    initialVerifyMode?: VerificationMode;
  }) {
    this.onThemeToggle = callbacks.onThemeToggle;
    this.onExplorerToggle = callbacks.onExplorerToggle ?? (() => {});
    this.onLanguageToggle = callbacks.onLanguageToggle ?? (() => {});
    this.onAbout = callbacks.onAbout ?? (() => {});
    this.onVerifyModeChange = callbacks.onVerifyModeChange ?? (() => {});
    this.verifyMode = callbacks.initialVerifyMode ?? 'full';

    this.themeToggleBtn = document.getElementById('theme-toggle-btn')!;
    this.languageToggleBtn = document.getElementById('language-toggle-btn');
    this.aboutBtn = document.getElementById('about-btn');
    this.explorerToggleBtn = document.getElementById('explorer-toggle-btn')!;
    this.titlebarToggleBtn = document.getElementById('sidebar-toggle')!;
    this.verifyModeBtn = document.getElementById('verify-mode-btn');
    this.verifyModeLabel = document.getElementById('current-verify-mode-label');
    this.updateVerifyModeLabel();

    // 現在の言語ラベルを更新
    this.updateLanguageLabel();

    this.updateExplorerState();
    this.setupEventListeners();
  }

  private setupEventListeners(): void {
    this.settings.initialize({ buttonId: 'settings-btn', dropdownId: 'settings-dropdown' });

    // Theme toggle button
    this.themeToggleBtn.addEventListener('click', () => {
      this.settings.close();
      this.onThemeToggle();
    });

    // Language toggle button
    if (this.languageToggleBtn) {
      this.languageToggleBtn.addEventListener('click', () => {
        this.settings.close();
        this.onLanguageToggle();
      });
    }

    // About button
    if (this.aboutBtn) {
      this.aboutBtn.addEventListener('click', () => {
        this.settings.close();
        this.onAbout();
      });
    }

    // Explorer toggle buttons
    for (const button of [this.explorerToggleBtn, this.titlebarToggleBtn]) {
      button.addEventListener('click', () => this.toggleExplorer());
    }

    // Verify mode toggle (rotate fast → audit → full → fast)
    if (this.verifyModeBtn) {
      this.verifyModeBtn.addEventListener('click', () => {
        const currentIdx = VERIFY_MODE_CYCLE.indexOf(this.verifyMode);
        const nextIdx = (currentIdx + 1) % VERIFY_MODE_CYCLE.length;
        this.verifyMode = VERIFY_MODE_CYCLE[nextIdx]!;
        this.updateVerifyModeLabel();
        this.onVerifyModeChange(this.verifyMode);
      });
    }
  }

  /**
   * エクスプローラーの表示/非表示を切り替え
   */
  private toggleExplorer(): void {
    this.explorerVisible = !this.explorerVisible;
    this.updateExplorerState();
    this.onExplorerToggle();
  }

  /**
   * エクスプローラーの状態を更新
   */
  private updateExplorerState(): void {
    this.explorerToggleBtn.classList.toggle('active', this.explorerVisible);
    this.explorerToggleBtn.setAttribute('aria-expanded', String(this.explorerVisible));
    this.titlebarToggleBtn.setAttribute('aria-pressed', String(this.explorerVisible));
  }

  /**
   * 現在の言語ラベルを更新
   */
  private updateLanguageLabel(): void {
    const label = document.getElementById('current-language-label');
    if (label) {
      const i18n = getI18n();
      label.textContent = i18n.getLocaleDisplayName(i18n.getLocale());
    }
  }

  /**
   * 現在の検証モードラベルを更新
   */
  private updateVerifyModeLabel(): void {
    if (this.verifyModeLabel) {
      this.verifyModeLabel.textContent = this.verifyMode;
    }
    // 状態契約 (docs/state-contract.md): 次に検証する proof に使うモード。E2E はラベルの本文ではなくこれを読む (#1074)
    this.verifyModeBtn?.setAttribute('data-verify-mode', this.verifyMode);
  }
}
