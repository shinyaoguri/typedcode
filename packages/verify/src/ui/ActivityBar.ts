/**
 * Activity Bar - Left icon bar with the settings menu
 */

import { getI18n } from '../i18n/index.js';
import type { VerificationMode } from '../types';

const VERIFY_MODE_CYCLE: VerificationMode[] = ['fast', 'audit', 'full'];

export class ActivityBar {
  private settingsBtn: HTMLElement;
  private settingsDropdown: HTMLElement;
  private themeToggleBtn: HTMLElement;
  private languageToggleBtn: HTMLElement | null;
  private aboutBtn: HTMLElement | null;
  private explorerToggleBtn: HTMLElement;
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

    this.settingsBtn = document.getElementById('settings-btn')!;
    this.settingsDropdown = document.getElementById('settings-dropdown')!;
    this.themeToggleBtn = document.getElementById('theme-toggle-btn')!;
    this.languageToggleBtn = document.getElementById('language-toggle-btn');
    this.aboutBtn = document.getElementById('about-btn');
    this.explorerToggleBtn = document.getElementById('explorer-toggle-btn')!;
    this.verifyModeBtn = document.getElementById('verify-mode-btn');
    this.verifyModeLabel = document.getElementById('current-verify-mode-label');
    this.updateVerifyModeLabel();

    // 現在の言語ラベルを更新
    this.updateLanguageLabel();

    this.setupEventListeners();
  }

  private setupEventListeners(): void {
    // Settings menu toggle
    this.settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.settingsDropdown.classList.toggle('visible');
    });

    // Theme toggle button
    this.themeToggleBtn.addEventListener('click', () => {
      this.closeSettings();
      this.onThemeToggle();
    });

    // Language toggle button
    if (this.languageToggleBtn) {
      this.languageToggleBtn.addEventListener('click', () => {
        this.closeSettings();
        this.onLanguageToggle();
      });
    }

    // About button
    if (this.aboutBtn) {
      this.aboutBtn.addEventListener('click', () => {
        this.closeSettings();
        this.onAbout();
      });
    }

    // Explorer toggle button
    this.explorerToggleBtn.addEventListener('click', () => {
      this.closeSettings();
      this.toggleExplorer();
    });

    // Verify mode toggle (rotate fast → audit → full → fast)
    if (this.verifyModeBtn) {
      this.verifyModeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const currentIdx = VERIFY_MODE_CYCLE.indexOf(this.verifyMode);
        const nextIdx = (currentIdx + 1) % VERIFY_MODE_CYCLE.length;
        this.verifyMode = VERIFY_MODE_CYCLE[nextIdx]!;
        this.updateVerifyModeLabel();
        this.onVerifyModeChange(this.verifyMode);
      });
    }

    // Close the menu when clicking outside
    document.addEventListener('click', () => {
      this.closeSettings();
    });

    // Prevent clicks in the menu from closing it
    this.settingsDropdown.addEventListener('click', (e) => e.stopPropagation());
  }

  private closeSettings(): void {
    this.settingsDropdown.classList.remove('visible');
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
