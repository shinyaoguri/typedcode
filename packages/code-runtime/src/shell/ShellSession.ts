/**
 * ターミナルのコマンド行 (#1619)。C の入門に出てくる `gcc`・`./main`・`ls` などを、手元の端末と同じ見え方で動かす。
 *
 * 本物のシェルは動かさない。プログラムのコンパイルと実行は `CodeExecutionController.runCommand` に任せ、ここは
 * コマンド行の編集・解釈・ファイルの一覧だけを持つ。作業フォルダの中身 (タブのソース・入力ファイル・教材) は
 * `ShellHost` から毎回受け取り、`gcc` が作ったファイル (`a.out`・`main.o`) だけをここのメモリに持つ
 * (再読み込みで消える。proof にも保存にも入れない)。
 *
 * **コマンドはタブのソースを書き換えない・消さない**: 書いた過程の記録に、打った文字ではない変更を入れないため。
 * `gcc -o main.c`・`> main.c`・`rm main.c` は断る。
 */

import type { CodeExecutionSource } from '@typedcode/shared';
import type { BuildCommand, CommandResult, ProgramCommand } from '../execution/CodeExecutionController.js';
import { readGccArguments, withoutDotSlash } from '../executors/c/buildCommand.js';
import { WORKSPACE_DIR } from '../executors/c/workspaceLayout.js';
import type { ExecutionFile } from '../executors/files/executionFiles.js';
import { expandWord, parseCommandLine, type ShellCommand } from './commandLine.js';
import { charWidth, LineEditor } from './LineEditor.js';

/** 作業フォルダに見せるタブ 1 つ */
export interface ShellSource {
  /** 拡張子込みの名前 */
  path: string;
  /** 記録に載せる名前 (実行ボタンの run と同じ) */
  filename: string;
  tabId: string;
  code: string;
  /** そのタブの proof のチェーンの根 (#713 と同じ) */
  chainRoot?: string;
}

/** コマンド 1 つが見る作業フォルダ */
export interface ShellFolder {
  /** `gcc` が作ったファイルを分けて持つ単位 */
  key: string;
  /** 表示中のタブ */
  activeTabId: string;
  sources: readonly ShellSource[];
  /** タブではないファイル (入力ファイル・教材・前の実行が書いたファイル) */
  files: readonly ExecutionFile[];
  /** プログラムの実行に渡す入力ファイル。undefined なら渡さず、生成物も受け取らない (`ExecutionTarget.inputFiles`) */
  inputFiles: readonly ExecutionFile[] | undefined;
}

export interface ShellHost {
  /**
   * 作業フォルダの今の中身。読めないときは null (理由は呼ばれた側が知らせる)。`tabId` はその行を打ったときの
   * 表示中のタブで、同じ行の 2 つ目から渡す (コンパイルの間にタブを替えても、続きを同じフォルダで動かす)
   */
  openFolder(tabId?: string): Promise<ShellFolder | null>;
  /** 補完に使う、今あるファイルの名前 */
  fileNames(): { key: string; names: readonly string[] };
  /** `files` の 1 つを消す。消せないファイル (教材) なら false */
  removeFile(path: string): boolean;
  /** `CodeExecutionController.runCommand` */
  runCommand(command: BuildCommand | ProgramCommand): Promise<CommandResult | null>;
  abort(): void;
  /** 打ったコマンド行を記録する */
  onCommandLine(line: string): void;
  translate(key: ShellMessageKey, params?: Record<string, string>): string;
}

export type ShellMessageKey =
  | 'help'
  | 'unsupportedCommand'
  | 'unsupportedSyntax'
  | 'redirectOnlyPrograms'
  | 'cplusplusUnsupported'
  | 'singleFolder'
  | 'sourceProtected'
  | 'materialProtected'
  | 'needsDotSlash';

/** シェルが使うターミナルの面 (`CTerminal`) */
export interface ShellTerminal {
  write(text: string): void;
  clear(): void;
  readonly columns: number;
  /** 行の途中なら改行する。プロンプトを行の先頭から出すため */
  ensureNewLine(): Promise<void>;
  /** さかのぼって読んでいても、いちばん下を見せる */
  scrollToBottom(): void;
  setShellInput(input: ShellInput | null): void;
  setShellState(state: ShellState): void;
}

/** `ready` = コマンドを打てる、`busy` = コマンドか実行が動いている、null = コマンド行を出していない */
export type ShellState = 'ready' | 'busy' | null;

/** プログラムにつながっていない間の入力の受け手 */
export interface ShellInput {
  onData(data: string): void;
  /** 次にプログラムの stdin がつながったときに渡す、先に打たれた入力 */
  takeTypeahead(): string;
}

const PROMPT = '$ ';
const GCC_NAMES: ReadonlySet<string> = new Set(['gcc', 'cc', 'clang']);

/** このターミナルに無いが、授業で名前が出るコマンド。打ち間違いと区別して答える */
const KNOWN_UNSUPPORTED: ReadonlySet<string> = new Set(
  'apt awk bash brew chmod code cp curl emacs exit find gdb git grep head kill less lldb make man mkdir more mv nano ps python python3 rmdir sed sh sort sudo tail touch valgrind vi vim wc which'.split(
    ' '
  )
);

/** `gcc` が作ったファイル */
interface Artifact {
  bytes: Uint8Array;
  executable: boolean;
  /** 作ったときのソース (入口が先頭) */
  sources: readonly ShellSource[];
}

interface CommandIo {
  args: string[];
  folder: ShellFolder;
  artifacts: Map<string, Artifact>;
}

export class ShellSession implements ShellInput {
  private readonly editor: LineEditor;
  private readonly artifacts = new Map<string, Map<string, Artifact>>();
  private visible = false;
  /** コマンド行を動かしている間 */
  private running = false;
  /** 実行ボタンの run の間 */
  private suspended = false;
  private interrupted = false;
  /** 動いている間に打たれた・貼られた入力 */
  private typeahead = '';
  private lastExitCode = 0;
  /** 直前に動かした行と、それが打たれたものか */
  private last = { line: '', typed: false };
  /** 動かしている行の作業フォルダを決めるタブ */
  private folderTabId: string | undefined;

  private readonly commands: Readonly<Record<string, (io: CommandIo) => number | Promise<number>>> = {
    ls: (io) => this.ls(io),
    cat: (io) => this.cat(io),
    rm: (io) => this.rm(io),
    cd: ({ args }) =>
      args.length === 0 || ['.', '~', WORKSPACE_DIR].includes(args[0] as string) ? 0 : this.fail('singleFolder'),
    pwd: () => this.print(WORKSPACE_DIR),
    echo: ({ args }) => (args[0] === '-n' ? this.print(args.slice(1).join(' '), '') : this.print(args.join(' '))),
    clear: () => {
      this.terminal.clear();
      return 0;
    },
    help: () => this.print(this.host.translate('help')),
  };

  constructor(
    private readonly terminal: ShellTerminal,
    private readonly host: ShellHost
  ) {
    this.editor = new LineEditor(PROMPT, () => terminal.columns);
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** コマンド行を出す (C のタブを開いたとき) */
  show(): void {
    if (this.visible) return;
    this.visible = true;
    this.terminal.setShellInput(this);
    if (this.busy) this.terminal.setShellState('busy');
    else void this.prompt();
  }

  /** コマンド行を引っ込める (C 以外のタブに移ったとき)。動いているコマンドは止めない */
  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.typeahead = '';
    this.terminal.setShellInput(null);
    this.terminal.setShellState(null);
  }

  /** 実行ボタンの run が始まった (終わるまでコマンドを受け取らない) */
  suspend(): void {
    this.suspended = true;
    if (this.visible) this.terminal.setShellState('busy');
  }

  /** 実行ボタンの run が終わった */
  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    void this.prompt();
  }

  /**
   * 実行ボタンのコマンド行を、打ったのと同じように見せて動かす。書きかけの行は捨てる。打ったものではないので記録しない
   * (`onCommandLine` を呼ばない)。ほかのコマンドか実行が動いていれば、何もせず false を返す
   */
  submit(line: string): Promise<boolean> {
    return this.runGiven(line, false);
  }

  /** 直前のコマンド行をもう一度動かす (実行系の取得に失敗したときの「再試行」) */
  retry(): Promise<boolean> {
    return this.runGiven(this.last.line, this.last.typed);
  }

  private async runGiven(line: string, typed: boolean): Promise<boolean> {
    if (!this.visible || this.busy) return false;
    this.terminal.write(`${this.editor.discard()}\r\x1b[J${PROMPT}${line}\n`);
    this.terminal.scrollToBottom();
    this.editor.remember(line);
    await this.execute(line, typed);
    return true;
  }

  onData(data: string): void {
    if (!this.busy) {
      this.feed(data);
      return;
    }
    const interrupt = data.lastIndexOf('\x03');
    if (interrupt < 0) {
      this.typeahead += data;
      return;
    }
    this.typeahead = data.slice(interrupt + 1);
    this.terminal.write('^C');
    this.interrupt();
  }

  takeTypeahead(): string {
    const taken = this.typeahead;
    this.typeahead = '';
    return taken;
  }

  /** 動いているものを止め、同じ行の残り (`&& ./main`) も動かさない */
  private interrupt(): void {
    this.interrupted = true;
    this.host.abort();
  }

  private get busy(): boolean {
    return this.running || this.suspended;
  }

  private feed(data: string): void {
    const { output, action, rest } = this.editor.feed(data);
    if (output) this.terminal.write(output);
    switch (action?.kind) {
      case undefined:
        return;
      case 'submit':
        this.typeahead = rest;
        void this.execute(action.line, true);
        return;
      case 'interrupt':
        this.lastExitCode = 130;
        this.typeahead = rest;
        void this.prompt();
        return;
      case 'clear':
        this.terminal.clear();
        this.terminal.write(this.editor.draw());
        break;
      case 'complete':
        this.complete(action.before);
    }
    if (rest) this.feed(rest);
  }

  private async prompt(): Promise<void> {
    await this.terminal.ensureNewLine();
    if (!this.visible || this.busy) return;
    this.terminal.write(this.editor.draw());
    this.terminal.setShellState('ready');
    const pending = this.takeTypeahead();
    if (pending) this.feed(pending);
  }

  private async execute(line: string, typed: boolean): Promise<void> {
    this.running = true;
    this.interrupted = false;
    this.folderTabId = undefined;
    this.terminal.setShellState('busy');
    try {
      if (line.trim() !== '') {
        this.last = { line, typed };
        if (typed) this.host.onCommandLine(line);
        await this.runLine(line);
      }
    } catch (error) {
      console.error('[ShellSession] Command failed:', error);
      this.lastExitCode = this.error(error instanceof Error ? error.message : String(error));
    } finally {
      this.running = false;
      await this.prompt();
    }
  }

  private async runLine(line: string): Promise<void> {
    const parsed = parseCommandLine(line, this.lastExitCode);
    if (!parsed.ok) {
      this.lastExitCode =
        parsed.reason === 'unsupported'
          ? this.fail('unsupportedSyntax', { token: parsed.token }, 2)
          : this.error(
              parsed.reason === 'unclosed'
                ? `unexpected EOF while looking for matching \`${parsed.token}'`
                : `syntax error near unexpected token \`${parsed.token}'`,
              2
            );
      return;
    }
    // `$?` は、その行の前のコマンドの結果で決まる。1 つ動かすたびに読み直す
    for (let i = 0; i < parsed.commands.length; i++) {
      const current = parseCommandLine(line, this.lastExitCode);
      const command = current.ok ? (current.commands[i] as ShellCommand) : null;
      if (!command || this.interrupted) return;
      if (command.onlyAfterSuccess && this.lastExitCode !== 0) continue;
      this.lastExitCode = await this.runOne(command);
    }
  }

  private async runOne(command: ShellCommand): Promise<number> {
    const folder = await this.host.openFolder(this.folderTabId);
    if (!folder) return 1;
    this.folderTabId = folder.activeTabId;
    if (this.interrupted) return 130;
    const artifacts = this.artifactsOf(folder.key);
    const names = [...folder.sources, ...folder.files].map(({ path }) => path).concat([...artifacts.keys()]);
    const [name = '', ...args] = command.words.flatMap((word) => expandWord(word, names));
    const io: CommandIo = { args, folder, artifacts };

    if (name.includes('/')) return this.runProgram(name, io, command, names);
    if (command.redirects.length > 0) return this.fail('redirectOnlyPrograms', {}, 2);
    if (GCC_NAMES.has(name)) return this.gcc(io);
    const builtin = Object.hasOwn(this.commands, name) ? this.commands[name] : undefined;
    if (builtin) return builtin(io);
    if (name === 'g++' || name === 'clang++' || name === 'c++') return this.fail('cplusplusUnsupported', {}, 127);
    if (artifacts.get(name)?.executable) {
      this.error(`${name}: command not found`);
      return this.fail('needsDotSlash', { name }, 127);
    }
    if (KNOWN_UNSUPPORTED.has(name)) return this.fail('unsupportedCommand', { name }, 127);
    return this.error(`${printable(name)}: command not found`, 127);
  }

  // ---- gcc ----

  private async gcc({ args, folder, artifacts }: CommandIo): Promise<number> {
    const { inputs, output } = readGccArguments(args);
    if (output !== null && isProtected(folder, output))
      return this.fail('sourceProtected', { name: printable(output) });

    const sourceOf = (path: string) => folder.sources.find((source) => source.path === path);
    const inputSources = inputs.flatMap((path) => sourceOf(path) ?? artifacts.get(path)?.sources ?? []);
    const used = withHeaders(inputSources, folder.sources);
    const owner = used[0]?.tabId ?? folder.activeTabId;
    const result = await this.host.runCommand({
      kind: 'build',
      filename: folder.sources.find(({ tabId }) => tabId === owner)?.filename ?? '',
      ownerTabId: owner,
      ...recordedSources(used),
      args,
      files: this.filesFor(folder, artifacts),
      tabs: new Map(folder.sources.map(({ path, tabId }) => [path, tabId])),
    });
    if (!result) return 1;
    this.interrupted ||= result.aborted;
    for (const { path, bytes, executable } of result.builtFiles) {
      if (isProtected(folder, path)) {
        this.fail('sourceProtected', { name: printable(path) });
        continue;
      }
      const own = executable ? undefined : inputs.find((input) => stem(input) === stem(path));
      const from = own === undefined ? inputSources : [sourceOf(own)].flatMap((source) => source ?? []);
      artifacts.set(path, { bytes, executable, sources: withHeaders(from, folder.sources) });
    }
    return result.exitCode;
  }

  /** `gcc` に見せる作業フォルダの全部。同じ名前なら、タブのソース・作ったファイル・ほかのファイルの順で前を選ぶ */
  private filesFor(folder: ShellFolder, artifacts: ReadonlyMap<string, Artifact>): ExecutionFile[] {
    const files = new Map<string, Uint8Array>(folder.files.map(({ path, bytes }) => [path, bytes]));
    for (const [path, { bytes }] of artifacts) files.set(path, bytes);
    for (const { path, bytes } of folder.sources.map(encodeSource)) files.set(path, bytes);
    return [...files].map(([path, bytes]) => ({ path, bytes }));
  }

  // ---- ./main ----

  private async runProgram(
    typed: string,
    { args, folder, artifacts }: CommandIo,
    { redirects }: ShellCommand,
    names: readonly string[]
  ): Promise<number> {
    const path = pathInFolder(typed);
    const artifact = artifacts.get(path);
    if (!artifact) {
      const exists = names.includes(path);
      return exists
        ? this.error(`${printable(typed)}: Permission denied`, 126)
        : this.error(`${printable(typed)}: No such file or directory`, 127);
    }
    if (!artifact.executable) return this.error(`${printable(typed)}: cannot execute binary file`, 126);

    let stdin: string | undefined;
    let output: { path: string; chunks: string[] } | undefined;
    for (const { kind, target } of redirects) {
      const [name = ''] = expandWord(target, names);
      const file = pathInFolder(name);
      const bytes = this.read(file, folder, artifacts);
      if (kind === '<') {
        if (!bytes) return this.error(`${printable(name)}: No such file or directory`);
        stdin = new TextDecoder().decode(bytes);
        continue;
      }
      if (isProtected(folder, file)) return this.fail('sourceProtected', { name: printable(file) });
      if (artifacts.has(file)) return this.fail('redirectOnlyPrograms');
      output = { path: file, chunks: kind === '>>' && bytes ? [new TextDecoder().decode(bytes)] : [] };
    }

    // 作ったときのソースから入口を選ぶ。そのタブを消していたら、表示中のタブに記録する
    const entry = artifact.sources[0];
    const owner =
      folder.sources.find(({ tabId }) => tabId === entry?.tabId) ??
      folder.sources.find(({ tabId }) => tabId === folder.activeTabId);
    const written = output;
    const result = await this.host.runCommand({
      kind: 'program',
      name: path,
      bytes: artifact.bytes,
      sources: folder.sources.map(encodeSource),
      args,
      filename: owner?.filename ?? path,
      ownerTabId: owner?.tabId ?? folder.activeTabId,
      code: entry?.code ?? '',
      ...recordedSources(artifact.sources),
      ...(folder.inputFiles ? { inputFiles: folder.inputFiles } : {}),
      ...(stdin === undefined ? {} : { stdin }),
      ...(written
        ? {
            onStdout: (text: string) => void written.chunks.push(text),
            redirectedOutput: () => ({ path: written.path, bytes: new TextEncoder().encode(written.chunks.join('')) }),
          }
        : {}),
    });
    this.interrupted ||= result?.aborted ?? false;
    return result?.exitCode ?? 1;
  }

  // ---- ファイル ----

  private ls({ args, folder, artifacts }: CommandIo): number {
    const flags = args.filter((arg) => arg.startsWith('-')).join('');
    const unknown = /[^-al1hF]/.exec(flags)?.[0];
    if (unknown) return this.error(`ls: invalid option -- '${printable(unknown)}'`, 2);
    const sizes = new Map<string, number>([
      ...folder.files.map(({ path, bytes }) => [path, bytes.byteLength] as const),
      ...[...artifacts].map(([path, { bytes }]) => [path, bytes.byteLength] as const),
      ...folder.sources.map(encodeSource).map(({ path, bytes }) => [path, bytes.byteLength] as const),
    ]);
    const targets = args.filter((arg) => !arg.startsWith('-'));
    const listed: string[] = [];
    let exitCode = 0;
    for (const target of targets.length > 0 ? targets : ['.']) {
      const path = pathInFolder(target);
      if (sizes.has(path)) {
        listed.push(path);
        continue;
      }
      const prefix = path === '' ? '' : `${path.replace(/\/+$/, '')}/`;
      const children = [...sizes.keys()].filter((name) => name.startsWith(prefix));
      if (prefix !== '' && children.length === 0) {
        exitCode = this.error(`ls: ${printable(target)}: No such file or directory`);
        continue;
      }
      listed.push(...new Set(children.map((name) => name.slice(prefix.length).replace(/\/.*$/, '/'))));
    }
    const names = listed.sort();
    if (flags.includes('l')) {
      const width = Math.max(...names.map((name) => String(sizes.get(name) ?? 0).length), 1);
      for (const name of names) {
        const mode = name.endsWith('/') ? 'drwxr-xr-x' : artifacts.get(name)?.executable ? '-rwxr-xr-x' : '-rw-r--r--';
        this.print(`${mode}  ${String(sizes.get(name) ?? 0).padStart(width)}  ${printable(name)}`);
      }
    } else if (flags.includes('1')) {
      for (const name of names) this.print(printable(name));
    } else if (names.length > 0) {
      this.print(inColumns(names.map(printable), this.terminal.columns));
    }
    return exitCode;
  }

  private cat({ args, folder, artifacts }: CommandIo): number {
    if (args.length === 0) return this.error('cat: missing file operand');
    let exitCode = 0;
    for (const arg of args) {
      const bytes = this.read(pathInFolder(arg), folder, artifacts);
      if (!bytes) exitCode = this.error(`cat: ${printable(arg)}: No such file or directory`);
      else if (bytes.includes(0)) exitCode = this.error(`cat: ${printable(arg)}: binary file`);
      else this.terminal.write(printable(new TextDecoder().decode(bytes)));
    }
    return exitCode;
  }

  private rm({ args, folder, artifacts }: CommandIo): number {
    const force = args.includes('-f');
    const targets = args.filter((arg) => arg !== '-f');
    if (targets.length === 0) return force ? 0 : this.error('rm: missing operand');
    let exitCode = 0;
    for (const target of targets) {
      const path = pathInFolder(target);
      const name = printable(target);
      if (isProtected(folder, path)) exitCode = this.fail('sourceProtected', { name });
      else if (artifacts.delete(path)) continue;
      else if (!folder.files.some((file) => file.path === path)) {
        if (!force) exitCode = this.error(`rm: ${name}: No such file or directory`);
      } else if (!this.host.removeFile(path)) exitCode = this.fail('materialProtected', { name });
    }
    return exitCode;
  }

  private read(path: string, folder: ShellFolder, artifacts: ReadonlyMap<string, Artifact>): Uint8Array | null {
    const source = folder.sources.find((candidate) => candidate.path === path);
    if (source) return encodeSource(source).bytes;
    return artifacts.get(path)?.bytes ?? folder.files.find((file) => file.path === path)?.bytes ?? null;
  }

  private artifactsOf(key: string): Map<string, Artifact> {
    let artifacts = this.artifacts.get(key);
    if (!artifacts) {
      artifacts = new Map();
      this.artifacts.set(key, artifacts);
    }
    return artifacts;
  }

  // ---- 補完 ----

  private complete(before: string): void {
    const word = /[^\s;&<>]*$/.exec(before)?.[0] ?? '';
    const isCommand = /(^|[;&])\s*$/.test(before.slice(0, before.length - word.length));
    const { key, names } = this.host.fileNames();
    const artifacts = this.artifactsOf(key);
    const candidates =
      isCommand && !word.includes('/')
        ? ['gcc', ...Object.keys(this.commands)]
        : isCommand
          ? [...artifacts].filter(([, { executable }]) => executable).map(([path]) => `./${path}`)
          : [...new Set([...names, ...artifacts.keys()])].map((name) => (word.startsWith('./') ? `./${name}` : name));
    const matched = candidates.filter((candidate) => candidate.startsWith(word)).sort();
    if (matched.length === 0) return;
    const common = matched.reduce(commonPrefix);
    const added = `${common.slice(word.length)}${matched.length === 1 ? ' ' : ''}`;
    if (added !== '') {
      this.terminal.write(this.editor.insert(added.replace(/[ '"\\*?$&;<>|()`#](?=.)/g, '\\$&')));
      return;
    }
    this.terminal.write(`\n${inColumns(matched.map(printable), this.terminal.columns)}\n${this.editor.draw()}`);
  }

  // ---- 出力 ----

  private print(text: string, end = '\n'): number {
    this.terminal.write(`${text}${end}`);
    return 0;
  }

  private error(text: string, exitCode = 1): number {
    this.print(text);
    return exitCode;
  }

  private fail(key: ShellMessageKey, params: Record<string, string> = {}, exitCode = 1): number {
    return this.error(this.host.translate(key, params), exitCode);
  }
}

/** `./main`・`main`・`/workspace/main` を、作業フォルダからの相対パスにする。フォルダ自身は空文字 */
function pathInFolder(typed: string): string {
  const path = typed.startsWith(`${WORKSPACE_DIR}/`) ? typed.slice(WORKSPACE_DIR.length + 1) : withoutDotSlash(typed);
  return path === '.' || path === './' || path === WORKSPACE_DIR ? '' : path;
}

function isProtected(folder: ShellFolder, path: string): boolean {
  return folder.sources.some((source) => source.path === pathInFolder(path));
}

function encodeSource({ path, code }: ShellSource): ExecutionFile {
  return { path, bytes: new TextEncoder().encode(code) };
}

/** 2 つ以上のソースを使うときだけ、記録に載せる一覧 */
function recordedSources(sources: readonly ShellSource[]): { programSources?: CodeExecutionSource[] } {
  return sources.length > 1 ? { programSources: sources.map(sourceRecord) } : {};
}

function sourceRecord({ path, chainRoot }: ShellSource): CodeExecutionSource {
  return { path, ...(chainRoot === undefined ? {} : { chainRoot }) };
}

function stem(path: string): string {
  return path.replace(/^.*\//, '').replace(/\.[^.]*$/, '');
}

const INCLUDE = /^[ \t]*#[ \t]*include[ \t]*"([^"\n]+)"/gm;
const DEFINES_MAIN = /\bmain\s*\(/;

/** プログラムのソースの組: `main` のあるファイルを先頭にし、`#include "…"` でたどれるタブを足す */
function withHeaders(inputs: readonly ShellSource[], all: readonly ShellSource[]): ShellSource[] {
  const found = new Map(inputs.map((source) => [source.tabId, source]));
  for (const { code } of found.values()) {
    for (const [, name] of code.matchAll(INCLUDE)) {
      const header = all.find(({ path }) => path === withoutDotSlash(name as string));
      if (header && !found.has(header.tabId)) found.set(header.tabId, header);
    }
  }
  const sources = [...found.values()];
  const entry = inputs.find(({ code }) => DEFINES_MAIN.test(code));
  return entry ? [entry, ...sources.filter(({ tabId }) => tabId !== entry.tabId)] : sources;
}

/** ファイルの中身や名前で端末の表示を操作されないよう、改行とタブ以外の制御文字を落とす */
function printable(text: string): string {
  return text.replace(/\p{Cc}/gu, (char) => (char === '\n' || char === '\t' ? char : ''));
}

function commonPrefix(a: string, b: string): string {
  let length = 0;
  while (length < a.length && a[length] === b[length]) length++;
  return a.slice(0, length);
}

/** `ls` のように、幅をそろえて縦に並べる */
function inColumns(names: readonly string[], columns: number): string {
  const widthOf = (name: string) => Array.from(name).reduce((sum, char) => sum + charWidth(char), 0);
  const width = Math.max(...names.map(widthOf)) + 2;
  const perRow = Math.max(Math.floor(columns / width), 1);
  const rows = Math.ceil(names.length / perRow);
  return Array.from({ length: rows }, (_, row) =>
    names
      .filter((_, i) => i % rows === row)
      .map((name) => name + ' '.repeat(width - widthOf(name)))
      .join('')
      .trimEnd()
  ).join('\n');
}
