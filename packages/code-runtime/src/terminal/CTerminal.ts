/**
 * Terminal module using xterm.js
 * Provides interactive terminal for C program I/O
 */

import type { CodeExecutionOutcome } from '@typedcode/shared';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { InteractiveStdin } from '../executors/interfaces/ILanguageExecutor.js';
import type { ShellInput, ShellState } from '../shell/ShellSession.js';
import { StdinLineDiscipline } from './stdinLineDiscipline.js';
import { currentTerminalTheme, watchTerminalTheme } from './terminalThemes.js';

/** Callback type for terminal input events */
export type TerminalInputCallback = (input: string) => void;

/**
 * ターミナルの stdin の状態 (#707)。`open` = 入力をプログラムへ渡す、`closed` = EOF を送った後
 * (入力は捨て、Ctrl+C の停止だけ効く)、null = 実行中のプログラムにつながっていない。
 * コンテナの `data-stdin-state` にも出す (状態契約。null のときは属性なし)
 */
export type StdinState = 'open' | 'closed' | null;

export interface ConnectStdinOptions {
  /** 選択の無い Ctrl+C で呼ぶ (実行を止める。#707) */
  onInterrupt?: () => void;
}

export class CTerminal {
  private terminal: Terminal;
  private readonly container: HTMLElement;
  private fitAddon: FitAddon;
  private disposed: boolean = false;
  private readonly stopWatchingTheme: () => void;

  // 対話の実行の stdin (#707)。行の編集はここ (line discipline) で行い、確定した行だけをプログラムに渡す
  private stdin: InteractiveStdin | null = null;
  private stdinClosed = false;
  private onInterrupt: (() => void) | null = null;
  private stdinStateListener: ((state: StdinState) => void) | null = null;

  // 打った・貼った入力を 1 文字ずつ行に区切る。確定した行を、プログラムの stdin と inputCallback
  // (terminalInput の記録) の両方に同じ文字列で渡す (Python と共有の line discipline)
  private lineDiscipline = new StdinLineDiscipline();

  /** プログラムにつながっていない間の入力の受け手 (コマンド行。#1619)。無ければ入力を捨てる */
  private shellInput: ShellInput | null = null;

  // Callback for input events (called when user presses Enter)
  private inputCallback: TerminalInputCallback | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
    container.dataset.execState = 'idle';
    this.terminal = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: 13,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      disableStdin: true, // Disable input by default, enable when program is running
      theme: currentTerminalTheme(),
      // 出力の色が地に溶けるときは読める濃さに直す (VS Code の terminal.integrated.minimumContrastRatio の既定と同じ)
      minimumContrastRatio: 4.5,
      scrollback: 1000,
      convertEol: true,
    });

    this.stopWatchingTheme = watchTerminalTheme((theme) => {
      this.terminal.options.theme = theme;
    });

    this.fitAddon = new FitAddon();
    this.terminal.loadAddon(this.fitAddon);

    this.terminal.open(container);
    // xterm の CSS は行の後ろを黒く塗るので、行の高さで割り切れない下端に黒い線が残る。置いた側のパネルの地を見せる
    container.querySelector<HTMLElement>('.xterm-viewport')?.style.setProperty('background-color', 'transparent');
    this.fit();

    // Ctrl+C は選択があればコピーを優先し、xterm に `\x03` を送らせない (選択が無ければ onData の停止へ。#707)
    this.terminal.attachCustomKeyEventHandler((event) => {
      // Ctrl+Enter は画面全体の「実行」のキー。端末の Enter として、書きかけのコマンドまで動かさない (#1619)
      if (event.ctrlKey && event.key === 'Enter') return false;
      if (!isCopyShortcut(event) || !this.terminal.hasSelection()) return true;
      if (event.type === 'keydown') {
        const selection = this.terminal.getSelection();
        // コピーは記録しない (SessionContentRegistry に登録しない。問題の例のコピーと同じ扱い)
        void navigator.clipboard?.writeText(selection).catch(() => {});
        // 次の Ctrl+C が停止になるよう選択を外す (多くの端末と同じ)
        this.terminal.clearSelection();
      }
      return false;
    });

    // Handle user input
    this.terminal.onData((data) => {
      if (this.stdin) this.handleStdinData(data);
      else this.shellInput?.onData(data);
    });

    // Handle resize
    const resizeObserver = new ResizeObserver(() => {
      if (!this.disposed) {
        this.fit();
      }
    });
    resizeObserver.observe(container);
  }

  /**
   * コード実行の状態契約 (#290。packages/editor/AGENTS.md「状態契約」): 実行を始めた。
   * `data-exec-state="running"`・`data-exec-run=<run の通し番号>` を付け、前の結果 (`data-exec-outcome`) を外す
   */
  markRunStarted(runId: number): void {
    this.container.dataset.execState = 'running';
    this.container.dataset.execRun = String(runId);
    delete this.container.dataset.execOutcome;
  }

  /** コード実行の状態契約: 実行が終わった。`data-exec-state="idle"` と結果 `data-exec-outcome` を付ける */
  markRunFinished(outcome: CodeExecutionOutcome): void {
    this.container.dataset.execState = 'idle';
    this.container.dataset.execOutcome = outcome;
  }

  /**
   * Write text to terminal
   */
  write(text: string): void {
    if (this.disposed) return;
    this.terminal.write(text);
  }

  /**
   * Write a line to terminal
   */
  writeLine(text: string): void {
    if (this.disposed) return;
    this.terminal.writeln(text);
  }

  /**
   * Write error text (in red)
   */
  writeError(text: string): void {
    if (this.disposed) return;
    this.terminal.write('\x1b[31m' + text + '\x1b[0m');
  }

  /**
   * Write success text (in green)
   */
  writeSuccess(text: string): void {
    if (this.disposed) return;
    this.terminal.write('\x1b[32m' + text + '\x1b[0m');
  }

  /**
   * Write info text (in blue)
   */
  writeInfo(text: string): void {
    if (this.disposed) return;
    this.terminal.write('\x1b[34m' + text + '\x1b[0m');
  }

  /**
   * Clear the terminal
   */
  clear(): void {
    if (this.disposed) return;
    this.terminal.clear();
    this.terminal.reset();
  }

  /**
   * 実行中のプログラムの stdin につなぐ (#707)。以後の入力は line discipline で行にまとめ、
   * エコーはここでターミナルに書き、確定した行だけを stdin と inputCallback に渡す
   */
  connectStdin(stdin: InteractiveStdin, options: ConnectStdinOptions = {}): void {
    if (this.disposed) return;
    this.stdin = stdin;
    this.stdinClosed = false;
    this.onInterrupt = options.onInterrupt ?? null;
    this.lineDiscipline = new StdinLineDiscipline();
    this.terminal.options.disableStdin = false; // Enable input
    this.setStdinState('open');
    this.terminal.focus();
    // プログラムの入力を待つ前に打った・貼った分を渡す (`gcc … && ./main` に続けて値も貼ったとき。#1619)
    const typeahead = this.shellInput?.takeTypeahead();
    if (typeahead) this.handleStdinData(typeahead);
  }

  /** さかのぼって読んでいても、いちばん下を見せる。以後の出力にも付いていく */
  scrollToBottom(): void {
    if (!this.disposed) this.terminal.scrollToBottom();
  }

  /** ターミナルの桁数 */
  get columns(): number {
    return this.terminal.cols;
  }

  /**
   * 書いた文字を処理し終えてから、カーソルが行の途中なら改行する (#1619)。次のプロンプトを行の先頭から出すため。
   * xterm は `write` を後でまとめて処理するので、終わりを待たないと位置が分からない
   */
  ensureNewLine(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return new Promise((resolve) => {
      this.terminal.write('', () => {
        if (!this.disposed && this.terminal.buffer.active.cursorX > 0) this.terminal.write('\n', resolve);
        else resolve();
      });
    });
  }

  /** プログラムにつながっていない間の入力の受け手を決める (コマンド行。#1619)。null なら捨てる */
  setShellInput(input: ShellInput | null): void {
    this.shellInput = input;
    if (!this.stdin) this.terminal.options.disableStdin = input === null;
  }

  /** コマンド行の状態を `data-shell-state` に出す (状態契約。null のときは属性なし。#1619) */
  setShellState(state: ShellState): void {
    if (state) this.container.dataset.shellState = state;
    else delete this.container.dataset.shellState;
  }

  /**
   * Disconnect from the stdin stream
   */
  disconnectStdin(): void {
    this.stdin = null;
    this.stdinClosed = false;
    this.onInterrupt = null;
    this.lineDiscipline = new StdinLineDiscipline(); // Clear line buffer
    this.terminal.options.disableStdin = this.shellInput === null; // Disable input after program ends
    this.setStdinState(null);
  }

  /**
   * 「入力終了」(#707): 書きかけの行があれば LF 付きで確定して渡してから、stdin を閉じる (EOF)。
   * つながっていない・閉じた後は何もしない
   */
  endInput(): void {
    if (!this.stdin || this.stdinClosed) return;
    const pending = this.lineDiscipline.flush();
    if (pending !== null) {
      this.terminal.write('\n');
      this.commitLine(pending);
    }
    this.closeStdin();
  }

  /** stdin の状態 (#707)。null = 実行中のプログラムにつながっていない */
  getStdinState(): StdinState {
    if (!this.stdin) return null;
    return this.stdinClosed ? 'closed' : 'open';
  }

  /** stdin の状態が変わるたびに呼ぶ (「入力終了」ボタンの表示に使う。#707) */
  setStdinStateListener(listener: ((state: StdinState) => void) | null): void {
    this.stdinStateListener = listener;
  }

  /**
   * stdin につながっている間の入力 (xterm の onData 1 回分)。貼り付けは `"3\r5\r"` のような塊で
   * 1 回に届くので、line discipline が 1 文字ずつ処理する (#648)。確定した行は stdin と記録に同じ文字列で渡し、
   * 空の行の Ctrl+D で閉じ、Ctrl+C で止める (#707)。閉じた後は Ctrl+C だけを見る
   */
  private handleStdinData(data: string): void {
    if (this.stdinClosed) {
      if (data.includes('\x03')) this.onInterrupt?.();
      return;
    }
    const { echo, lines, eof, interrupt } = this.lineDiscipline.feed(data);
    if (echo) this.terminal.write(echo);
    for (const line of lines) this.commitLine(line);
    if (interrupt) {
      this.onInterrupt?.();
      return;
    }
    if (eof) this.closeStdin();
  }

  /** 確定した行 (末尾の "\n" 込み) をプログラムへ渡し、空でなければ inputCallback に記録させる */
  private commitLine(line: string): void {
    this.stdin?.writeLine(line);
    const text = line.slice(0, -1); // 確定した行の末尾の "\n" を外す
    if (this.inputCallback && text.length > 0) this.inputCallback(text);
  }

  private closeStdin(): void {
    if (!this.stdin || this.stdinClosed) return;
    this.stdinClosed = true;
    this.stdin.close();
    this.setStdinState('closed');
  }

  private setStdinState(state: StdinState): void {
    if (state) this.container.dataset.stdinState = state;
    else delete this.container.dataset.stdinState;
    this.stdinStateListener?.(state);
  }

  /**
   * Set callback for terminal input events
   * Called when user presses Enter with the complete line
   */
  setInputCallback(callback: TerminalInputCallback | null): void {
    this.inputCallback = callback;
  }

  /**
   * Fit terminal to container size
   */
  fit(): void {
    if (this.disposed) return;
    try {
      this.fitAddon.fit();
    } catch {
      // Ignore fit errors when container is not visible
    }
  }

  /**
   * Focus the terminal
   */
  focus(): void {
    if (this.disposed) return;
    this.terminal.focus();
  }

  /**
   * Dispose the terminal
   */
  dispose(): void {
    this.disposed = true;
    this.stopWatchingTheme();
    this.terminal.dispose();
  }
}

/** コピーのキー (Ctrl+C。Shift / Alt / Meta との組み合わせは除く。macOS の Cmd+C はブラウザ既定のコピー) */
function isCopyShortcut(event: KeyboardEvent): boolean {
  return event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'c';
}
