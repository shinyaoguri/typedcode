/**
 * TypedCode Verify - New VSCode-like UI Entry Point
 */

import { AppController } from './ui/AppController';
import { renderBetaNotice } from './ui/BetaNotice';
import { initDOMi18n } from './i18n/index';

// Initialize the application when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
  // Initialize i18n first
  initDOMi18n();

  // beta のビルドなら、その印と安定版へのリンクを画面の最上部に出す (#1103)
  renderBetaNotice();

  new AppController();
});
