/**
 * App モジュール
 * アプリケーション初期化関連の機能を提供
 */

export { buildTermsAcceptedEvent, hasAcceptedTerms, markTermsAccepted, showTermsModal } from './TermsHandler.js';
export { showNotification, initializeLogViewer, updateProofStatus, handleTemplateImport } from './AppHelpers.js';
export { isTemplateFile, importTemplateContent, handleTemplateDrop } from './TemplateHandler.js';
export { recordTerminalInput, showLanguageDescriptionInTerminal } from './TerminalHandler.js';
export { handleTabChange, documentTitleFor } from './TabChangeHandler.js';
export { setupStaticEventListeners } from './StaticEventListeners.js';
export { showWelcomeScreen, hideWelcomeScreen } from './WelcomeScreenHandler.js';
