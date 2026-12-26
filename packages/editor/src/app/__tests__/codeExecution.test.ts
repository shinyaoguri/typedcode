// @vitest-environment happy-dom
/**
 * コード実行の配線 (`initializeCodeExecution`)。index.html の本文の上に組み立て、実行コントローラを偽物にして、
 * ボタンから渡る run の内容と、コントローラのコールバックが届く先 (画面・始めたタブ) を見る。
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeExecutionCallbacks } from '@typedcode/code-runtime/execution';
import { capabilitiesFor, type EditorMode } from '../../core/mode.js';
import { setStorageNamespace } from '../../core/storageKeys.js';
import type { AppContext } from '../../core/AppContext.js';
import type { ClassWorkspace } from '../../core/workspace.js';
import { ClassMaterialStore } from '../../services/ClassMaterialStore.js';
import { ClassProblemStore } from '../../services/ClassProblemStore.js';
import { ProgramSourcesStore } from '../../services/ProgramSourcesStore.js';
import { RunArgsStore } from '../../services/RunArgsStore.js';
import { initializeCodeExecution } from '../codeExecution.js';

const indexHtml = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../index.html'), 'utf8');
const bodyHtml = indexHtml
  .slice(indexHtml.indexOf('<body>') + '<body>'.length, indexHtml.indexOf('</body>'))
  .replace(/<script[\s\S]*?<\/script>/g, '');

const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const notice = () => $('#block-notification').dataset.notice;
const flush = () => new Promise((r) => setTimeout(r, 0));

function makeTab(id: string, filename: string, language: string, code: string) {
  const model = {
    getValue: () => code,
    isDisposed: () => false,
    getLineCount: () => 1,
    getLineMaxColumn: () => 10,
  };
  return { id, filename, language, model, typingProof: { getInitialEventChainHash: () => null } };
}

/** document に足したリスナーを、テストごとに外す */
let listeners: AbortController;

function setup(opts: { mode?: EditorMode; classWorkspace?: ClassWorkspace } = {}) {
  const tabs = [makeTab('a', 'main', 'c', 'int main(){}'), makeTab('b', 'other', 'javascript', 'x()')];
  const state = { activeId: 'a' as string | null };
  let callbacks!: CodeExecutionCallbacks;
  let languageGate!: (language: string) => boolean;
  const codeExecution = {
    runningTarget: null,
    setTerminal: vi.fn(),
    setSketchExecutor: vi.fn(),
    setLanguageGate: (gate: typeof languageGate) => (languageGate = gate),
    setCallbacks: (next: CodeExecutionCallbacks) => (callbacks = next),
    run: vi.fn(async () => {}),
    abort: vi.fn(),
  };
  const terminal = { writeInfo: vi.fn(), fit: vi.fn() };
  const ctx = {
    editor: { focus: vi.fn(), getValue: () => 'shown code' },
    capabilities: capabilitiesFor(opts.mode ?? 'casual'),
    examMode: false,
    classWorkspace: opts.classWorkspace ?? null,
    codeExecution,
    terminal,
    terminalPanel: { show: vi.fn() },
    runtime: { setStatus: vi.fn(), updateIndicator: vi.fn() },
    eventRecorder: { recordToTabId: vi.fn() },
    proofExporter: { setClassAttachmentResolver: vi.fn() },
    logViewer: null,
    tabManager: {
      getActiveTab: () => tabs.find((tab) => tab.id === state.activeId) ?? null,
      getTab: (id: string) => tabs.find((tab) => tab.id === id) ?? null,
      getAllTabs: () => tabs,
    },
  };
  const setModelMarkers = vi.fn();
  initializeCodeExecution(ctx as unknown as AppContext, {
    monaco: { editor: { setModelMarkers }, MarkerSeverity: { Error: 8, Warning: 4, Info: 2 } } as never,
    editorContainer: $('#editor'),
  });
  return { ctx, tabs, state, codeExecution, terminal, callbacks, languageGate, setModelMarkers };
}

beforeEach(() => {
  setStorageNamespace('');
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = bodyHtml;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  listeners = new AbortController();
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation((type: string, listener: unknown) =>
    add(type, listener as EventListener, { signal: listeners.signal })
  );
});

afterEach(() => {
  listeners.abort();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('initializeCodeExecution', () => {
  it('runs the active tab with its own code and arguments when the run button is pressed', async () => {
    RunArgsStore.set('a', ['x', 'y']);
    const { codeExecution } = setup();
    $('#run-code-btn').click();
    await flush();

    expect(codeExecution.run).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        language: 'c',
        filename: 'main',
        code: 'int main(){}',
        ownerTabId: 'a',
        args: ['x', 'y'],
      })
    );
  });

  it('runs the active tab with Ctrl+Enter, and not with Enter alone', async () => {
    const { codeExecution } = setup();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    expect(codeExecution.run).not.toHaveBeenCalled();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }));
    await flush();
    expect(codeExecution.run).toHaveBeenCalledOnce();
  });

  it('starts no run and notifies when there is no active tab', async () => {
    const { codeExecution, state } = setup();
    state.activeId = null;
    $('#run-code-btn').click();
    await flush();

    expect(codeExecution.run).not.toHaveBeenCalled();
    expect($('#block-notification').classList.contains('hidden')).toBe(false);
  });

  it('aborts the run when the stop button is pressed', () => {
    const { codeExecution } = setup();
    $('#stop-code-btn').click();

    expect(codeExecution.abort).toHaveBeenCalledOnce();
  });

  it('shows the stop button and the terminal only while a run is going', () => {
    const { ctx, callbacks } = setup();
    callbacks.onRunStart?.('a');
    expect($('#run-code-btn').classList.contains('running')).toBe(true);
    expect($('#stop-code-btn').classList.contains('hidden')).toBe(false);
    expect(ctx.terminalPanel.show).toHaveBeenCalledOnce();

    callbacks.onRunEnd?.();
    expect($('#run-code-btn').classList.contains('running')).toBe(false);
    expect($('#stop-code-btn').classList.contains('hidden')).toBe(true);
  });

  it('records the run and marks its errors in the tab that started it, even if another tab is shown', () => {
    const { ctx, tabs, state, callbacks, setModelMarkers } = setup();
    state.activeId = 'b';
    const data = { phase: 'start' };
    callbacks.onRecordEvent?.({ type: 'codeExecution', data, description: 'run' } as never, 'a');
    const error = (severity: string) => ({ line: 1, column: 1, message: severity, severity });
    callbacks.onShowErrors?.([error('error'), error('warning'), error('note')] as never, 'a');

    expect(ctx.eventRecorder.recordToTabId).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({ data }));
    const [model, , markers] = setModelMarkers.mock.calls[0]!;
    expect(model).toBe(tabs[0]!.model);
    expect(markers.map((marker: { severity: number }) => marker.severity)).toEqual([8, 4, 2]);

    callbacks.onClearErrors?.('a');
    expect(setModelMarkers.mock.lastCall).toEqual([tabs[0]!.model, expect.any(String), []]);
  });

  it('retries a failed compiler download with the tab that started the run', async () => {
    const { codeExecution, state, callbacks } = setup();
    callbacks.onShowClangLoading?.();
    callbacks.onClangFetchFailed?.({ kind: 'network' } as never, 'a');
    state.activeId = 'b';
    $('#clang-loading-overlay [data-action="retry"]').click();
    await flush();

    expect(codeExecution.run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ownerTabId: 'a' }));
  });

  it('refuses every language when there is no active tab', () => {
    const { languageGate, state } = setup();
    expect(languageGate('c')).toBe(true);
    state.activeId = null;
    expect(languageGate('c')).toBe(false);
  });

  it('starts no run when a file to compile together cannot be used', async () => {
    const { codeExecution, tabs } = setup();
    tabs.push(makeTab('dup', 'main', 'c', 'int dup;'));
    ProgramSourcesStore.set('a', ['dup']);
    $('#run-code-btn').click();
    await flush();

    expect(codeExecution.run).not.toHaveBeenCalled();
    expect(notice()).toBe('program-sources-rejected');
  });

  it('gives the sketch executor only to the modes that can draw', () => {
    expect(setup().codeExecution.setSketchExecutor).toHaveBeenCalledOnce();
    document.body.innerHTML = bodyHtml;
    expect(setup({ mode: 'exam' }).codeExecution.setSketchExecutor).not.toHaveBeenCalled();
  });

  it('shows the generated files message in the terminal', () => {
    const { terminal, callbacks } = setup();
    callbacks.onOutputFiles?.(
      { files: [{ path: 'output/a.txt', bytes: new Uint8Array(1) }], issues: [], removedInputs: [] } as never,
      'a'
    );

    expect(terminal.writeInfo).toHaveBeenCalledOnce();
  });

  it('updates the runtime indicator for the C runtime while C++ is selected, and not for other languages', () => {
    const { ctx, callbacks } = setup();
    $<HTMLSelectElement>('#language-selector').value = 'cpp';
    callbacks.onRuntimeStatusChange?.('python', 'ready');
    expect(ctx.runtime.updateIndicator).not.toHaveBeenCalled();

    callbacks.onRuntimeStatusChange?.('c', 'ready');
    expect(ctx.runtime.updateIndicator).toHaveBeenCalledExactlyOnceWith('cpp');
  });

  it('copies the shown code to the clipboard', async () => {
    const writeText = vi.fn(async () => {});
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard);
    setup();
    $('#copy-code-btn').click();
    await flush();

    expect(writeText).toHaveBeenCalledExactlyOnceWith('shown code');
  });

  describe('in a class workspace', () => {
    const classWorkspace = { classId: 'course' } as ClassWorkspace;
    const material = { path: 'input.txt', size: 1, sha256: 'f'.repeat(64) };

    it('starts no run and notifies when a material of the problem cannot be read', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(ClassProblemStore, 'materialsOfTab').mockReturnValue([material] as never);
      vi.spyOn(ClassMaterialStore, 'get').mockResolvedValue(null);
      const { codeExecution } = setup({ mode: 'class', classWorkspace });
      $('#run-code-btn').click();
      await vi.waitFor(() => expect(notice()).toBe('class-materials-unavailable'));

      expect(codeExecution.run).not.toHaveBeenCalled();
    });

    it('hands the problem, its materials and the last run of the tab to the export', () => {
      vi.spyOn(ClassProblemStore, 'problemOfTab').mockImplementation((tab) => (tab.id === 'a' ? 'p1' : null));
      vi.spyOn(ClassProblemStore, 'materialsOf').mockReturnValue([material] as never);
      const { ctx, tabs } = setup({ mode: 'class', classWorkspace });
      const attachmentOf = ctx.proofExporter.setClassAttachmentResolver.mock.calls[0]![0];

      expect(attachmentOf(tabs[0])).toEqual({ classId: 'course', problemId: 'p1', materials: [material], run: null });
      expect(attachmentOf(tabs[1])).toBeNull();
    });
  });
});
