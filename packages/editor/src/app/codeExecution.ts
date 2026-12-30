/**
 * コード実行の配線 (実行・停止のボタン、実行コントローラのコールバック、実行に渡すファイル、ログパネルとコードのコピー)。
 *
 * 起動の Phase 7 で `initializeApp` が呼ぶ。Monaco と DOM の置き場は引数で受け取り、`main.ts` を import しない。
 */

import type * as Monaco from 'monaco-editor';
import type { ExecutionProgram } from '@typedcode/code-runtime/execution';
import { CLANG_TRANSFER_SIZE } from '@typedcode/code-runtime/origins';
import { P5Executor } from '@typedcode/code-runtime/p5';
import { ShellSession } from '@typedcode/code-runtime/shell';
import type { AppContext } from '../core/AppContext.js';
import { ClassRunFiles, type ClassRunTab, prepareClassRun } from '../execution/ClassRunFiles.js';
import { classMaterialsUnavailableMessage } from '../execution/classMaterialsMessage.js';
import { recordToOwnerTab } from '../execution/codeExecutionRecording.js';
import { clearErrorsInOwnerTab, showErrorsInOwnerTab, type ExecutionMarker } from '../execution/compilerMarkers.js';
import { isProgramSourceEntry, resolveProgramSources, selectedProgramSourceTabs } from '../execution/programSources.js';
import { programSourcesIssueMessage } from '../execution/programSourcesMessage.js';
import { RunFiles, runOutputMessage } from '../execution/RunFiles.js';
import { ShellWorkspace } from '../execution/shellWorkspace.js';
import { saveSketchImage } from '../execution/saveSketchImage.js';
import { stopSketch } from '../execution/stopSketch.js';
import { downloadBlobAsFile } from '../export/RescueExporter.js';
import { t } from '../i18n/index.js';
import { ClassMaterialStore } from '../services/ClassMaterialStore.js';
import { ClassProblemStore } from '../services/ClassProblemStore.js';
import { ProgramSourcesStore } from '../services/ProgramSourcesStore.js';
import { RunArgsStore } from '../services/RunArgsStore.js';
import { ClangLoadingOverlay } from '../ui/components/ClangLoadingOverlay.js';
import { DrawingPanel } from '../ui/components/DrawingPanel.js';
import { LogViewerPanel } from '../ui/components/LogViewerPanel.js';
import { ProgramSourcesButton } from '../ui/components/ProgramSourcesButton.js';
import type { TabState } from '../ui/tabs/TabManager.js';
import { tabDisplayParts, tabFullFilename } from '../ui/tabs/TabUIController.js';
import { showNotification } from './AppHelpers.js';
import { languagePolicyFor } from './examLanguageGuard.js';
import { recordTerminalInput, showLanguageDescriptionInTerminal } from './TerminalHandler.js';

export interface CodeExecutionDeps {
  /** マーカーを付けるのに使う Monaco (エディタの束はエントリが 1 つだけ読み込む) */
  monaco: {
    editor: Pick<typeof Monaco.editor, 'setModelMarkers'>;
    MarkerSeverity: Pick<typeof Monaco.MarkerSeverity, 'Error' | 'Warning' | 'Info'>;
  };
  /** Monaco を置いた要素 (ログパネルの幅の調整で一緒に動かす) */
  editorContainer: HTMLElement;
}

/**
 * 授業・課題の教材を実行に渡すもの (ADR-0715 / #1257)。タブの ID から問題を引き (結び付けの無い前からのタブは
 * ファイル名から)、その問題の教材の中身をこの作業スペースの IndexedDB から読む
 */
function createClassRunFiles(ctx: AppContext): ClassRunFiles {
  const classTabOf = ({ id, filename, language }: TabState): ClassRunTab => ({ id, filename, language });
  return new ClassRunFiles({
    problemOfTab: (tab) => ClassProblemStore.problemOfTab(tab),
    materialsOfTab: (tab) => ClassProblemStore.materialsOfTab(tab),
    readMaterial: (sha256) => ClassMaterialStore.get(sha256),
    getTab: (tabId) => {
      const tab = ctx.tabManager?.getTab(tabId);
      return tab ? classTabOf(tab) : null;
    },
    getTabs: () => (ctx.tabManager?.getAllTabs() ?? []).map(classTabOf),
  });
}

/**
 * 実行ボタン・Ctrl+Enter・停止・読み込みの表示・入力ファイル・描画の場所を、実行コントローラにつなぐ。
 * ターミナル (`ctx.terminal`) を組み立てた後に 1 回だけ呼ぶ
 */
export function initializeCodeExecution(ctx: AppContext, deps: CodeExecutionDeps): void {
  const { monaco, editorContainer } = deps;
  const runCodeBtn = document.getElementById('run-code-btn');
  const stopCodeBtn = document.getElementById('stop-code-btn');
  const clangLoadingRoot = document.getElementById('clang-loading-overlay');
  // C / C++ の読み込みの表示 (#1069)。取得の進み具合と、取得に失敗したときの「再試行 / 編集に戻る」
  let retryClangRun: (() => void) | null = null;
  const clangLoading = clangLoadingRoot
    ? new ClangLoadingOverlay(clangLoadingRoot, {
        translate: (key, params) => t(`clangDialog.${key}`, params),
        transferBytes: CLANG_TRANSFER_SIZE,
        onRetry: () => retryClangRun?.(),
        onBack: () => ctx.editor.focus(),
      })
    : null;

  // マーカーは表示中のタブではなく run を始めたタブのモデルに付ける・消す (#741)
  const setModelMarkers = (model: Monaco.editor.ITextModel, owner: string, markers: ExecutionMarker[]): void => {
    monaco.editor.setModelMarkers(
      model,
      owner,
      markers.map((marker) => ({
        ...marker,
        severity:
          marker.severity === 'error'
            ? monaco.MarkerSeverity.Error
            : marker.severity === 'warning'
              ? monaco.MarkerSeverity.Warning
              : monaco.MarkerSeverity.Info,
      }))
    );
  };

  // 入力ファイルと生成物 (#705)。自由利用だけで、無ければエクスプローラーに出さず、実行にも渡さない (従来の実行のまま)
  const runFiles = ctx.capabilities.runFiles ? new RunFiles() : null;

  // 授業・課題の教材 (ADR-0715 / #1257)。配布物の作業スペースだけ (教材は作業スペースの IndexedDB にしか無い)。
  // 教材の無い問題の実行は従来のまま
  const classRunFiles = ctx.classWorkspace ? createClassRunFiles(ctx) : null;
  ctx.classRunFiles = classRunFiles ?? undefined;
  // 提出 ZIP の教材の一覧と生成物 (#1258)。教材と同じ引き方でタブの問題を決め、問題の教材と最後の実行の生成物を渡す。
  // 教材のある問題のタブが無ければ export は何も足さない
  if (classRunFiles && ctx.classWorkspace) {
    const { classId } = ctx.classWorkspace;
    ctx.proofExporter.setClassAttachmentResolver((tab) => {
      const problemId = ClassProblemStore.problemOfTab(tab);
      if (!problemId) return null;
      const materials = ClassProblemStore.materialsOf(problemId);
      return { classId, problemId, materials, run: classRunFiles.exportedRunOf(tab.id) };
    });
  }
  const shownFiles = runFiles ?? classRunFiles;
  if (shownFiles) ctx.explorer?.setRunFiles(shownFiles);

  // 一緒にコンパイルするファイル (#713)。自由利用だけで、それ以外ではボタンを出さず、実行は単一ファイルのまま
  const programSourcesBtn = document.getElementById('program-sources-btn') as HTMLButtonElement | null;
  if (ctx.capabilities.programSources && programSourcesBtn) {
    ctx.programSourcesButton = new ProgramSourcesButton(programSourcesBtn, {
      getActiveTab: () => ctx.tabManager?.getActiveTab() ?? null,
      getAllTabs: () => ctx.tabManager?.getAllTabs() ?? [],
    });
  }

  ctx.codeExecution.setTerminal(ctx.terminal!);
  // p5.js の描画の場所 (#1295)。自由利用だけで、それ以外では渡さない (実行の経路ごと無い)
  const drawingPanel = ctx.capabilities.sketch
    ? DrawingPanel.fromDocument({
        onClose: () => stopSketch(ctx.codeExecution),
        onSaveImage: async () => {
          const ownerTabId = ctx.codeExecution.runningTarget?.ownerTabId;
          const owner = ownerTabId ? ctx.tabManager?.getTab(ownerTabId) : null;
          if (!sketch || !owner) return;
          await saveSketchImage(tabDisplayParts(owner).name, {
            requestImage: () => sketch.saveImage(),
            download: downloadBlobAsFile,
            notify: showNotification,
          });
        },
        // 再実行では隠して出すのが同じフレームに収まり、ターミナルの ResizeObserver が鳴らない
        onToggle: () => ctx.terminal?.fit(),
      })
    : null;
  // save() と saveCanvas() (#1297) は、保存の代わりにボタンの案内を出す
  const sketch =
    drawingPanel && new P5Executor(drawingPanel, () => ctx.terminal?.writeInfo(`${t('drawing.saveUnsupported')}\n`));
  if (sketch) ctx.codeExecution.setSketchExecutor(sketch);
  // 試験の許可言語 (#727): 実行開始の境界。復元や直接の状態変更で非許可の言語になったタブも止める
  ctx.codeExecution.setLanguageGate((language) => {
    const activeTab = ctx.tabManager?.getActiveTab();
    return activeTab ? languagePolicyFor(ctx).isAllowed(activeTab, language) : false;
  });
  /** 最後に始めたのが、ターミナルのコマンド (#1619) か */
  let startedByCommand = false;
  ctx.codeExecution.setCallbacks({
    onRunStart: (ownerTabId, { kind, code }) => {
      startedByCommand = kind !== 'button';
      if (!startedByCommand) ctx.shell?.suspend();
      runCodeBtn?.classList.add('running');
      stopCodeBtn?.classList.remove('hidden');
      ctx.terminalPanel.show();
      // ターミナルの `gcc` (#1619) はプログラムを動かさないので、前の実行の生成物を残す
      if (kind === 'build') return;
      runFiles?.beginRun();
      // 授業の生成物はタブごと。始めたタブの前の生成物だけを捨てる (ADR-0715)。`code` は動かすプログラムのソースで、
      // 提出 ZIP の一覧が、生成物を出したソースの版を示すのに使う (#1258)
      classRunFiles?.beginRun(ownerTabId, code);
    },
    onRunEnd: () => {
      runCodeBtn?.classList.remove('running');
      stopCodeBtn?.classList.add('hidden');
      ctx.shell?.resume();
    },
    onNotification: showNotification,
    onRuntimeStatusChange: (language, state) => {
      ctx.runtime.setStatus(language, state);
      const currentLanguage = (document.getElementById('language-selector') as HTMLSelectElement)?.value;
      if (currentLanguage === language || (language === 'c' && currentLanguage === 'cpp')) {
        ctx.runtime.updateIndicator(currentLanguage);
      }
    },
    onShowClangLoading: () => clangLoading?.show(),
    onHideClangLoading: () => clangLoading?.hide(),
    onClangProgress: (progress) => clangLoading?.update(progress),
    // 取得の失敗 (#1069): 表示を失敗の選択に切り替える。再試行は run を始めたタブの今のコードで新しい run を始める
    // (取得に失敗した run は start / result を記録して終わっている。通常の「実行」と同じ経路)
    onClangFetchFailed: (failure, ownerTabId) => {
      retryClangRun = () => {
        // ターミナルのコマンド (#1619) は、同じコマンド行をもう一度動かす
        if (startedByCommand) {
          clangLoading?.hide();
          void ctx.shell?.retry();
          return;
        }
        const owner = ownerTabId ? ctx.tabManager?.getTab(ownerTabId) : null;
        // run を始めなかった (一緒にコンパイルするファイルの名前で断った。#713) ときは、表示を残さない
        if (owner) void runTab(owner).then((started) => started || clangLoading?.hide());
        else clangLoading?.hide();
      };
      clangLoading?.showFetchFailure(failure);
    },
    // 記録先は表示中のタブではなく、run を始めたタブ (#698)
    onRecordEvent: (event, ownerTabId) => recordToOwnerTab(ctx.eventRecorder, event, ownerTabId),
    // マーカーの付け先は controller が決めたタブ: 単一ファイルの run は所有タブ、複数のソースの run (#713) は診断の
    // ファイルのタブ (開始時に固定した「ファイル名 → タブ」の表)。消すのは開始時に、所有タブと選んだファイルのタブ
    onShowErrors: (errors, tabId) => showErrorsInOwnerTab(ctx.tabManager, tabId, errors, setModelMarkers),
    onClearErrors: (tabId) => clearErrorsInOwnerTab(ctx.tabManager, tabId, setModelMarkers),
    // 生成物 (#705)。proof には記録しない
    onOutputFiles: (output, ownerTabId) => {
      const owner = ownerTabId ? ctx.tabManager?.getTab(ownerTabId) : null;
      runFiles?.receiveOutput(output, { tabId: ownerTabId, tabName: owner ? tabFullFilename(owner) : null });
      classRunFiles?.receiveOutput(output, { tabId: ownerTabId, tabName: owner ? tabFullFilename(owner) : null });
      // ターミナルのコマンド (#1619) では、できたファイルを `ls` で見られる。取り出せなかったときだけ知らせる
      const message = runOutputMessage(startedByCommand ? { ...output, files: [] } : output);
      if (message) ctx.terminal?.writeInfo(`${message}\n`);
    },
  });

  // コマンド行を使わない実行 (C 以外の言語・試験・コマンド行で書けない C)。取得の失敗の再試行 (#1069) もここを通る。
  // run を始める前に断ったときだけ false
  const runTab = async (tab: TabState): Promise<boolean> => {
    let inputFiles = runFiles?.inputFilesFor(tab.language);
    // 授業の教材 (ADR-0715)。実行のたびに IndexedDB から読み、SHA-256 を確かめる。読めない・合わない教材があれば
    // 実行せずに理由を知らせる (教材なしで走らせて、プログラムの失敗に見せない)。何も記録しない
    if (classRunFiles) {
      const prepared = await prepareClassRun(classRunFiles, tab, (issues) =>
        showNotification(classMaterialsUnavailableMessage(issues), 'class-materials-unavailable')
      );
      if (!prepared) return false;
      inputFiles = prepared.inputFiles;
    }
    // 一緒にコンパイルするファイル (#713)。自由利用だけ。開始時に今あるタブを引き直して名前と内容を写す
    // (controller がさらに複製して固定する)。名前の検査に引っかかったら run を始めずに通知し、何も記録しない
    let program: ExecutionProgram | undefined;
    if (ctx.capabilities.programSources) {
      const resolution = resolveProgramSources(
        tab,
        ProgramSourcesStore.get(tab.id),
        (id) => ctx.tabManager?.getTab(id),
        inputFiles?.map(({ path }) => path)
      );
      if (resolution.kind === 'rejected') {
        showNotification(programSourcesIssueMessage(resolution.issues[0]!), 'program-sources-rejected');
        return false;
      }
      if (resolution.kind === 'program') program = resolution.program;
    }
    // 描き続けているスケッチ (#1295) は自分では終わらないので、断らずに止めてから次の run を始める
    stopSketch(ctx.codeExecution);
    await ctx.codeExecution.run({
      language: tab.language,
      filename: tab.filename,
      code: tab.model.getValue(),
      ownerTabId: tab.id,
      // プログラムの引数 (#712)。実行の入力で proof には記録しない。controller が開始時に複製して固定する
      args: RunArgsStore.get(tab.id),
      // 入力ファイル (#705)。これも proof には記録せず、controller が開始時に中身ごと複製して固定する
      inputFiles,
      // 一緒にコンパイルするファイル (#713)。記録は入口 (このタブ) の start の sources だけ
      ...(program ? { program } : {}),
    });
    return true;
  };

  /** 実行ボタンが打つコマンド行 (#1628)。コマンド行を使わない・使えないタブでは null */
  let runLineOf: (tab: TabState) => string | null = () => null;
  if (ctx.capabilities.shell && ctx.terminal) {
    const workspace = new ShellWorkspace({
      getActiveTab: () => ctx.tabManager?.getActiveTab() ?? null,
      getAllTabs: () => ctx.tabManager?.getAllTabs() ?? [],
      showsAllTabs: ctx.capabilities.programSources,
      runFiles,
      classRunFiles,
      notifyUnavailable: (issues) =>
        showNotification(classMaterialsUnavailableMessage(issues), 'class-materials-unavailable'),
    });
    ctx.shell = new ShellSession(ctx.terminal, {
      openFolder: (tabId) => workspace.open(tabId),
      fileNames: () => workspace.names(),
      removeFile: (path) => workspace.remove(path),
      runCommand: (command) => {
        stopSketch(ctx.codeExecution);
        return ctx.codeExecution.runCommand(command);
      },
      abort: () => ctx.codeExecution.abort(),
      onCommandLine: (line) => recordTerminalInput(ctx, line),
      translate: (key, params) => t(`shell.${key}`, params),
    });
    runLineOf = (tab) => {
      if (!isProgramSourceEntry(tab)) return null;
      const saved = ctx.capabilities.programSources ? ProgramSourcesStore.get(tab.id) : [];
      const selected = selectedProgramSourceTabs(tab.id, saved, (id) => ctx.tabManager?.getTab(id));
      return workspace.runLine(tab, selected, RunArgsStore.get(tab.id));
    };
    showLanguageDescriptionInTerminal(ctx, ctx.tabManager?.getActiveTab()?.language ?? 'c');
  }

  const handleRunCode = async (): Promise<void> => {
    const activeTab = ctx.tabManager?.getActiveTab();
    if (!activeTab) {
      showNotification(t('notifications.noActiveTab'), 'no-active-tab');
      return;
    }
    const line = runLineOf(activeTab);
    if (line === null || !ctx.shell?.isVisible) {
      await runTab(activeTab);
      return;
    }
    stopSketch(ctx.codeExecution);
    ctx.terminalPanel.show();
    if (!(await ctx.shell.submit(line))) showNotification(t('notifications.alreadyRunning'));
  };

  const handleStopCode = (): void => {
    ctx.codeExecution.abort();
  };

  runCodeBtn?.addEventListener('click', () => void handleRunCode());
  stopCodeBtn?.addEventListener('click', handleStopCode);

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      void handleRunCode();
    }
  });

  // LogViewerPanelの初期化
  new LogViewerPanel({
    getLogViewer: () => ctx.logViewer,
    editorContainer,
    toggleButtonId: 'toggle-log-btn',
    closeButtonId: 'close-log-btn',
    resizeHandleId: 'log-resize-handle',
    panelId: 'log-viewer',
    eventCountItemId: 'event-count-item',
  });
}
