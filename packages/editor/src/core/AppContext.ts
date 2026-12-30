/**
 * AppContext - アプリケーションの状態を集約するコンテキスト
 *
 * main.ts のグローバル変数を1つのオブジェクトに集約し、
 * 各コンポーネント間の依存関係を明確にする。
 */

import type * as monaco from 'monaco-editor';
import type { TabManager } from '../ui/tabs/TabManager.js';
import type { ExplorerPanel } from '../ui/explorer/ExplorerPanel.js';
import type { TabUIController } from '../ui/tabs/TabUIController.js';
import type { LogViewer } from '../ui/components/LogViewer.js';
import type { ThemeManager } from '../editor/ThemeManager.js';
import type { TypingAssist } from '../editor/typingAssist.js';
import type { ShellSession } from '@typedcode/code-runtime/shell';
import type { CTerminal } from '@typedcode/code-runtime/terminal';
import type { EventRecorder } from './EventRecorder.js';
import type { InputConditions } from './inputConditions.js';
import type { ExamConsultation } from '../app/examConsultation.js';
import type { EditorMode, ModeCapabilities } from './mode.js';
import type { LanguageId } from '../config/SupportedLanguages.js';
import type { ClassWorkspace, ExamWorkspace } from './workspace.js';
import type { SessionContentRegistry } from './SessionContentRegistry.js';

// Trackers
import type { WindowTracker } from '../tracking/WindowTracker.js';
import type { VisibilityTracker } from '../tracking/VisibilityTracker.js';
import type { KeystrokeTracker } from '../tracking/KeystrokeTracker.js';
import type { MouseTracker } from '../tracking/MouseTracker.js';
import type { NetworkTracker } from '../tracking/NetworkTracker.js';
import type { EnvironmentTracker } from '../tracking/EnvironmentTracker.js';
import type { CursorTracker } from '../editor/CursorTracker.js';
import type { FindReplaceTracker } from '../tracking/FindReplaceTracker.js';
import type { OperationDetector } from '../tracking/OperationDetector.js';
import type { EditorController } from '../editor/EditorController.js';
import type { ScreenshotTracker } from '../tracking/ScreenshotTracker.js';
import type { IdleTimeoutManager } from '../tracking/IdleTimeoutManager.js';

// UI Components
import type { ProcessingDialog } from '../ui/components/ProcessingDialog.js';
import type { ProofStatusDisplay } from '../ui/components/ProofStatusDisplay.js';
import type { DropdownMenu } from '@typedcode/app-ui/dropdown-menu';
import type { TerminalPanel } from '../ui/components/TerminalPanel.js';
import type { ClassRunFiles } from '../execution/ClassRunFiles.js';
import type { ProgramSourcesButton } from '../ui/components/ProgramSourcesButton.js';
import type { RunArgsButton } from '../ui/components/RunArgsButton.js';
import type { ProblemPanel } from '../ui/components/ProblemPanel.js';
import type { FullscreenTracker } from '../tracking/FullscreenTracker.js';
import type { WelcomeScreen } from '../ui/components/WelcomeScreen.js';
import type { StatusBarClock } from '../ui/components/StatusBarClock.js';

// Execution
import type { CodeExecutionController } from '@typedcode/code-runtime/execution';
import type { RuntimeManager } from '../execution/RuntimeManager.js';

// Export
import type { ProofExporter } from '../export/ProofExporter.js';

/**
 * トラッカー群の型定義
 */
export interface Trackers {
  window: WindowTracker;
  visibility: VisibilityTracker;
  keystroke: KeystrokeTracker;
  mouse: MouseTracker;
  network: NetworkTracker;
  environment: EnvironmentTracker;
  cursor: CursorTracker;
  operation: OperationDetector;
  findReplace: FindReplaceTracker;
  screenshot: ScreenshotTracker | null; // 許可が得られない場合はnull
}

/**
 * アプリケーションコンテキストの型定義
 */
export interface AppContext {
  // Monaco Editor
  editor: monaco.editor.IStandaloneCodeEditor;
  themeManager: ThemeManager;

  // Tab Management
  tabManager: TabManager | null;
  tabUIController: TabUIController | null;
  /** 左のファイルの一覧 (#1394)。TabManager と一緒に作る */
  explorer: ExplorerPanel | null;

  // Logging
  logViewer: LogViewer | null;

  // Trackers
  trackers: Trackers;
  editorController: EditorController;

  // Terminal & Execution
  terminal: CTerminal | null;
  /** ターミナルのコマンド行 (#1619)。`capabilities.shell` のモードだけ */
  shell?: ShellSession;
  codeExecution: CodeExecutionController;
  runtime: RuntimeManager;

  // Recording
  eventRecorder: EventRecorder | null;
  proofExporter: ProofExporter;

  // UI Dialogs & Controls
  processingDialog: ProcessingDialog;
  proofStatusDisplay: ProofStatusDisplay;
  settingsDropdown: DropdownMenu;
  terminalPanel: TerminalPanel;
  /** ターミナルの見出しの「引数」ボタン (#712)。ターミナルを組み立てた後に置く。タブの切替・言語の変更で refresh する */
  runArgsButton?: RunArgsButton;
  /**
   * ターミナルの見出しの「ソース」ボタン (#713)。自由利用 (`ModeCapabilities.programSources`) でだけ置く。
   * タブの切替・タブの更新の通知 (改名・言語の変更・閉じる・並べ替え)・言語の選択・全タブを閉じたときに refresh する
   */
  programSourcesButton?: ProgramSourcesButton;
  /**
   * 授業・課題の教材を実行に渡し、生成物をタブごとに持つもの (ADR-0715 / #1257)。配布物の作業スペースでだけ置く。
   * タブの切替・タブの更新の通知・全タブを閉じたとき・問題を開いた後に refresh する
   */
  classRunFiles?: ClassRunFiles;
  /** 試験モードの問題表示パネル (ADR-0006: 復号した問題本文の表示 + ログ DL を担う) */
  problemPanel: ProblemPanel;
  /** 試験モードのフルスクリーン追跡・警告バナー (ADR-0008) */
  fullscreenTracker: FullscreenTracker;

  // Flags
  /** リセット確定用: beforeunload の確認も状態保存も飛ばす (全消去して起動し直すため)。 */
  skipBeforeUnload: boolean;
  /**
   * 作業が失われない遷移 (表示言語の切替・作業スペースへの移動) 用: beforeunload の確認 (preventDefault) だけを
   * 出さない。状態保存 (sessionStorage 同期保存・リロード検出) は通常どおり走るので、`skipBeforeUnload` では代用できない (#445)。
   */
  skipUnloadConfirm: boolean;
  /** 現在のモード (ADR-0011): URL パスで確定する (casual/class/assignment/exam。作業スペースは方針から)。 */
  mode: EditorMode;
  /** 授業・課題の配布物の作業スペース (#646)。入口 (`/` `/class` `/assignment` `/exam`) と試験では null。 */
  classWorkspace: ClassWorkspace | null;
  /** 試験の作業スペース (#889)。入口の `/exam` と試験以外では null。 */
  examWorkspace: ExamWorkspace | null;
  /** 開いている試験の入力条件 (#1322)。試験のタブを開くときに 1 回決め、後から変えない */
  inputConditions: InputConditions;
  /** 試験中に条件と合わない状態が続くときの帯 (#1326)。試験のタブを開くまでと、試験以外では null */
  examConsultation: ExamConsultation | null;
  /** 補完・括弧・字下げのうち、いま使えるもの (#1323)。`inputConditions` と一緒に決まる */
  typingAssist: TypingAssist;
  /**
   * 実効の能力 (単一の真実源)。mode の能力に、作業スペースの方針 (#645 / #646) を重ねたもの。起動時に決まり、変わらない。
   */
  capabilities: ModeCapabilities;
  /** 新しいファイルの言語 (#1620)。URL のクエリから起動時に決まり、変わらない */
  defaultLanguage: LanguageId;
  /** 試験モードか (= mode === 'exam')。既存の試験専用分岐が使う派生フラグ。 */
  examMode: boolean;

  // Welcome Screen
  welcomeScreen: WelcomeScreen | null;

  // 下のバーの時計
  statusBarClock: StatusBarClock;

  // Idle Timeout Manager
  idleTimeoutManager: IdleTimeoutManager | null;

  // Session Content Registry (for internal paste detection)
  contentRegistry: SessionContentRegistry;
}
