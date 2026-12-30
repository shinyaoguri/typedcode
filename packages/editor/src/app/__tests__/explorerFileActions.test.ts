// @vitest-environment happy-dom
/**
 * エクスプローラーの見出しの、新規ファイルのボタンと「…」のメニュー (#1513)。
 * タブを固定するモード (試験) では「…」ごと無い。ファイルが 1 つも無い画面からは、その画面を閉じる経路を通る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../core/AppContext.js';

vi.mock('../../i18n/index.js', () => ({ t: (key: string) => key }));
vi.mock('../../services/TurnstileService.js', () => ({ isTurnstileConfigured: () => false }));
const handleTemplateImport = vi.fn(async () => {});
vi.mock('../AppHelpers.js', () => ({ handleTemplateImport, showNotification: vi.fn() }));
const handleWelcomeNewFile = vi.fn(async () => {});
const handleWelcomeImportTemplate = vi.fn(async () => {});
vi.mock('../WelcomeScreenHandler.js', () => ({
  handleWelcomeNewFile,
  handleWelcomeImportTemplate,
  hideWelcomeScreen: vi.fn(),
}));

const { setupExplorerFileActions } = await import('../explorerFileActions.js');

const createTab = vi.fn(async () => ({ id: 'new' }));
const switchTab = vi.fn(async () => {});

function setup(mode: AppContext['mode'], welcomeScreen: object | null = null) {
  const ctx = {
    mode,
    capabilities: { tabLock: mode === 'exam' },
    defaultLanguage: 'python',
    tabManager: { createTab, switchTab },
    tabUIController: { getNextUntitledNumber: () => 3 },
    welcomeScreen,
  } as unknown as AppContext;
  const notify = vi.fn();
  setupExplorerFileActions(ctx, { notify, afterReopen: vi.fn() });
  return { notify };
}
const click = (id: string) => document.getElementById(id)!.click();

describe('setupExplorerFileActions (#1513)', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <button id="new-file-btn"></button>
      <div>
        <button id="explorer-more-btn" aria-controls="explorer-more-menu"></button>
        <div id="explorer-more-menu">
          <button id="import-template-btn"></button>
          <button id="closed-tabs-btn"></button>
        </div>
      </div>`;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  it('removes every button in exam mode, where files cannot be added or removed', () => {
    setup('exam');
    expect(document.querySelectorAll('button, #explorer-more-menu')).toHaveLength(0);
  });

  it('creates the next untitled file and shows it', async () => {
    setup('casual');
    click('new-file-btn');
    await vi.waitFor(() => expect(switchTab).toHaveBeenCalledWith('new'));
    expect(createTab).toHaveBeenCalledWith('Untitled-3', 'python', '');
    expect(handleWelcomeNewFile).not.toHaveBeenCalled();
  });

  it('closes the menu once an item is chosen', () => {
    setup('casual');
    const more = document.getElementById('explorer-more-btn')!;
    more.click();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    click('import-template-btn');
    expect(more.getAttribute('aria-expanded')).toBe('false');
  });

  it('imports a template, and reports an unexpected failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { notify } = setup('class');
    click('import-template-btn');
    expect(handleTemplateImport).toHaveBeenCalledTimes(1);
    expect(handleWelcomeImportTemplate).not.toHaveBeenCalled();

    handleTemplateImport.mockRejectedValueOnce(new Error('broken'));
    click('import-template-btn');
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith('template.error'));
  });

  it('leaves the no-files screen through its own handlers', () => {
    setup('casual', {});
    click('new-file-btn');
    click('import-template-btn');
    expect(handleWelcomeNewFile).toHaveBeenCalledTimes(1);
    expect(handleWelcomeImportTemplate).toHaveBeenCalledTimes(1);
    expect(createTab).not.toHaveBeenCalled();
    expect(handleTemplateImport).not.toHaveBeenCalled();
  });
});
