/**
 * ターミナルのコマンド行 (#1619)。コンパイルと実行は偽物の `runCommand` で受け、渡した指定と画面に出た文字を見る。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildCommand, CommandResult, ProgramCommand } from '../../execution/CodeExecutionController.js';
import type { BuiltFile } from '../../executors/interfaces/ILanguageExecutor.js';
import {
  type ShellFolder,
  type ShellHost,
  ShellSession,
  type ShellSource,
  type ShellTerminal,
} from '../ShellSession.js';
import { Screen } from './screen.js';

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const done = (exitCode = 0, builtFiles: BuiltFile[] = []): CommandResult => ({ exitCode, builtFiles, aborted: false });

const source = (path: string, code: string): ShellSource => ({
  path,
  filename: path.replace(/\.c$/, ''),
  tabId: `tab:${path}`,
  code,
  chainRoot: `root:${path}`,
});

const MAIN = source('main.c', '#include "add.h"\nint main(void) { return add(1, 2); }');
const ADD = source('add.c', 'int add(int a, int b) { return a + b; }');
const HEADER = source('add.h', 'int add(int, int);');

/** 本物の clang の代わりに、`-c` なら `.o`、そうでなければ実行ファイルを 1 つ作る */
function fakeGcc({ args }: BuildCommand): CommandResult {
  const output = args[args.indexOf('-o') + 1];
  if (args.includes('-c')) {
    return done(
      0,
      args
        .filter((arg) => arg.endsWith('.c'))
        .map((arg) => ({ path: arg.replace(/\.c$/, '.o'), bytes: encode(`object of ${arg}`), executable: false }))
    );
  }
  const path = args.includes('-o') ? (output as string) : 'a.out';
  return done(0, [{ path, bytes: encode(`\0program from ${args.join(' ')}`), executable: true }]);
}

function setup(folder: Partial<ShellFolder> = {}) {
  const openedFor: (string | undefined)[] = [];
  const screen = new Screen();
  const states: unknown[] = [];
  const recorded: string[] = [];
  const removed: string[] = [];
  const commands: (BuildCommand | ProgramCommand)[] = [];
  const current: { folder: ShellFolder | null } = {
    folder: {
      key: 'shared',
      activeTabId: MAIN.tabId,
      sources: [MAIN, ADD, HEADER],
      files: [],
      inputFiles: [],
      ...folder,
    },
  };
  const runCommand = vi.fn(async (command: BuildCommand | ProgramCommand): Promise<CommandResult | null> => {
    commands.push(command);
    return command.kind === 'build' ? fakeGcc(command) : done();
  });
  const terminal: ShellTerminal = {
    write: (text) => screen.write(text),
    clear: () => screen.clear(),
    columns: 80,
    ensureNewLine: async () => {
      if (screen.column > 0) screen.write('\n');
    },
    scrollToBottom: vi.fn(),
    setShellInput: vi.fn(),
    setShellState: (state) => states.push(state),
  };
  const host: ShellHost = {
    openFolder: async (tabId) => {
      openedFor.push(tabId);
      return current.folder;
    },
    fileNames: () => ({
      key: current.folder!.key,
      names: [...current.folder!.sources, ...current.folder!.files].map(({ path }) => path),
    }),
    removeFile: (path) => {
      removed.push(path);
      return path !== 'material.txt';
    },
    runCommand,
    abort: vi.fn(),
    onCommandLine: (line) => recorded.push(line),
    translate: (key, params) =>
      `<${key}${params?.name ? ` ${params.name}` : ''}${params?.token ? ` ${params.token}` : ''}>`,
  };
  const shell = new ShellSession(terminal, host);
  const ready = () => until(() => expect(states.at(-1)).toBe('ready'));
  /** 1 行打って、次のプロンプトまで待ち、その行の出力を返す */
  const run = async (line: string): Promise<string[]> => {
    await ready();
    const from = screen.row + 1;
    states.push('typing');
    shell.onData(`${line}\r`);
    await ready();
    return screen.lines.slice(from, -1);
  };
  return {
    openedFor,
    screen,
    states,
    recorded,
    removed,
    commands,
    current,
    runCommand,
    host,
    shell,
    run,
    ready,
    terminal,
  };
}

/** 待ちの間隔を詰めた `vi.waitFor` */
const until = (check: () => void) => vi.waitFor(check, { interval: 1 });

let s: ReturnType<typeof setup>;
beforeEach(() => {
  s = setup();
  s.shell.show();
});

describe('compiling and running', () => {
  it('compiles with the typed arguments and runs what gcc made', async () => {
    expect(await s.run('gcc main.c add.c -o main')).toEqual([]);
    await s.run('./main hello "two words"');

    const [build, program] = s.commands as [BuildCommand, ProgramCommand];
    expect(build).toMatchObject({
      kind: 'build',
      args: ['main.c', 'add.c', '-o', 'main'],
      filename: 'main',
      ownerTabId: MAIN.tabId,
    });
    expect(build.files.map(({ path }) => path)).toEqual(['main.c', 'add.c', 'add.h']);
    // 失敗した gcc の記録からも、使ったソースが分かる
    expect(build.programSources).toEqual(program.programSources);
    expect(build.tabs.get('add.c')).toBe(ADD.tabId);
    expect(program).toMatchObject({
      kind: 'program',
      name: 'main',
      args: ['hello', 'two words'],
      filename: 'main',
      ownerTabId: MAIN.tabId,
      code: MAIN.code,
      inputFiles: [],
      programSources: [
        { path: 'main.c', chainRoot: 'root:main.c' },
        { path: 'add.c', chainRoot: 'root:add.c' },
        { path: 'add.h', chainRoot: 'root:add.h' },
      ],
    });
    expect(decode(program.bytes)).toContain('main.c add.c');
    expect(s.recorded).toEqual(['gcc main.c add.c -o main', './main hello "two words"']);
  });

  it('keeps running the old program until gcc is run again', async () => {
    await s.run('gcc main.c add.c');
    s.current.folder = {
      ...s.current.folder!,
      sources: [{ ...MAIN, code: 'int main(void) { return 9; }' }, ADD, HEADER],
    };
    await s.run('./a.out');
    const program = s.commands.at(-1) as ProgramCommand;
    expect(program.code).toBe(MAIN.code);
    expect(decode(program.bytes)).toContain('program from main.c add.c');
  });

  it('links object files, and credits the tab that has main', async () => {
    await s.run('gcc -c add.c; gcc -c main.c');
    await s.run('gcc add.o main.o -o app && ./app');
    const [, , link, program] = s.commands as [BuildCommand, BuildCommand, BuildCommand, ProgramCommand];
    expect(link.files.map(({ path }) => path)).toEqual(['add.o', 'main.o', 'main.c', 'add.c', 'add.h']);
    expect(program.ownerTabId).toBe(MAIN.tabId);
    expect(program.programSources?.map(({ path }) => path)).toEqual(['main.c', 'add.c', 'add.h']);
  });

  it('records the run of a program made from one file in the tab of that file, without a list of sources', async () => {
    await s.run('gcc add.c && ./a.out');
    expect(s.commands.at(-1)).toMatchObject({ ownerTabId: ADD.tabId, filename: 'add' });
    expect(s.commands.at(-1)).not.toHaveProperty('programSources');
  });

  it('records the run in the open tab when the tab it was built from is gone', async () => {
    await s.run('gcc add.c');
    s.current.folder = { ...s.current.folder!, sources: [MAIN] };
    await s.run('./a.out');
    expect(s.commands.at(-1)).toMatchObject({ ownerTabId: MAIN.tabId, filename: 'main' });
  });

  it('stops at a failed command after &&, goes on after ;, and tells the exit code', async () => {
    s.runCommand.mockResolvedValueOnce(done(1));
    expect(await s.run('gcc main.c && ./a.out; echo $?')).toEqual(['1']);
    expect(s.commands).toEqual([]);
  });

  it('never overwrites a tab', async () => {
    expect(await s.run('gcc add.c -o main.c')).toEqual(['<sourceProtected main.c>']);
    await s.run('gcc main.c -o main');
    expect(await s.run('./main > ./add.c')).toEqual(['<sourceProtected add.c>']);
    expect(s.commands).toHaveLength(1);
  });

  it('says how to run a program whose name was typed without ./', async () => {
    await s.run('gcc main.c -o main');
    expect(await s.run('main')).toEqual(['main: command not found', '<needsDotSlash main>']);
  });

  it.each([
    ['./main.c', './main.c: Permission denied', 126],
    ['./nothing', './nothing: No such file or directory', 127],
    ['./add.o', './add.o: cannot execute binary file', 126],
    ['foo', 'foo: command not found', 127],
    ['vim main.c', '<unsupportedCommand vim>', 127],
    ['g++ a.cpp', '<cplusplusUnsupported>', 127],
    ['ls | cat', '<unsupportedSyntax |>', 2],
    ['ls > files.txt', '<redirectOnlyPrograms>', 2],
    ['echo "a', 'unexpected EOF while looking for matching `"\'', 2],
    ['ls &&', "syntax error near unexpected token `newline'", 2],
  ])('answers %s', async (line, answer, exitCode) => {
    await s.run('gcc -c add.c');
    expect(await s.run(line)).toEqual([answer]);
    expect(await s.run('echo $?')).toEqual([String(exitCode)]);
  });
});

describe('redirects', () => {
  it('feeds a file to the program and collects its output in a file', async () => {
    s = setup({
      files: [
        { path: 'in.txt', bytes: encode('1 2') },
        { path: 'log.txt', bytes: encode('old\n') },
      ],
    });
    s.shell.show();
    await s.run('gcc main.c');
    s.runCommand.mockImplementationOnce(async (command) => {
      s.commands.push(command);
      command.onStdout?.('new\n');
      return done();
    });
    expect(await s.run('./a.out < in.txt >> log.txt')).toEqual([]);

    const program = s.commands.at(-1) as ProgramCommand;
    expect(program.stdin).toBe('1 2');
    const written = program.redirectedOutput!();
    expect([written.path, decode(written.bytes)]).toEqual(['log.txt', 'old\nnew\n']);
  });

  it('does not start the program when the input file is missing', async () => {
    await s.run('gcc main.c');
    expect(await s.run('./a.out < nothing.txt')).toEqual(['nothing.txt: No such file or directory']);
    expect(s.commands).toHaveLength(1);
  });
});

describe('files', () => {
  beforeEach(() => {
    s = setup({
      files: [
        { path: 'in.txt', bytes: encode('line 1\n\x1b[31mline 2\n') },
        { path: 'material.txt', bytes: encode('m') },
        { path: 'output/r.txt', bytes: encode('r\n') },
      ],
    });
    s.shell.show();
  });

  it('lists the folder, with what gcc made', async () => {
    await s.run('gcc main.c');
    expect(await s.run('ls')).toEqual([
      'a.out         add.h         main.c        output/',
      'add.c         in.txt        material.txt',
    ]);
    expect(await s.run('ls -1 output *.c nothing')).toEqual([
      'ls: nothing: No such file or directory',
      'add.c',
      'main.c',
      'r.txt',
    ]);
    expect(await s.run('ls -l a.out main.c')).toEqual([
      expect.stringMatching(/^-rwxr-xr-x {2}\d+ {2}a\.out$/),
      expect.stringMatching(/^-rw-r--r-- {2}\d+ {2}main\.c$/),
    ]);
    expect(await s.run('ls -R')).toEqual(["ls: invalid option -- 'R'"]);
  });

  it('shows text files without letting them control the terminal', async () => {
    expect(await s.run('cat in.txt main.c')).toEqual(['line 1', '[31mline 2', ...MAIN.code.split('\n')]);
    await s.run('gcc main.c');
    expect(await s.run('cat a.out')).toEqual(['cat: a.out: binary file']);
    expect(await s.run('cat; cat nothing')).toEqual([
      'cat: missing file operand',
      'cat: nothing: No such file or directory',
    ]);
  });

  it('deletes what gcc made and run files, but not tabs or handed-out files', async () => {
    await s.run('gcc main.c');
    expect(await s.run('rm a.out in.txt')).toEqual([]);
    expect(s.removed).toEqual(['in.txt']);
    expect(await s.run('./a.out')).toEqual(['./a.out: No such file or directory']);
    expect(await s.run('rm main.c material.txt nothing; rm; rm -f nothing')).toEqual([
      '<sourceProtected main.c>',
      '<materialProtected material.txt>',
      'rm: nothing: No such file or directory',
      'rm: missing operand',
    ]);
  });

  it('answers the small commands', async () => {
    expect(await s.run('pwd; cd .; cd ..; echo -n a; echo b; help')).toEqual([
      '/workspace',
      '<singleFolder>',
      'ab',
      '<help>',
    ]);
    await s.run('clear');
    expect(s.screen.lines).toEqual(['$']);
  });

  it('keeps what gcc made in each folder apart', async () => {
    await s.run('gcc main.c');
    s.current.folder = { ...s.current.folder!, key: 'other' };
    expect(await s.run('./a.out')).toEqual(['./a.out: No such file or directory']);
  });
});

describe('typing', () => {
  it('completes commands, programs and files', async () => {
    await s.run('gcc main.c');
    s.shell.onData('gc\tma\t');
    expect(s.screen.lines.at(-1)).toBe('$ gcc main.c');
    s.shell.onData('\x15./\t');
    expect(s.screen.lines.at(-1)).toBe('$ ./a.out');
    s.shell.onData('\x15ls add\t');
    expect(s.screen.lines.at(-1)).toBe('$ ls add.');
    s.shell.onData('\t');
    expect(s.screen.lines.slice(-2)).toEqual(['add.c  add.h', '$ ls add.']);
  });

  it('runs a pasted list of commands one by one', async () => {
    await s.ready();
    s.shell.onData('gcc main.c\r./a.out\recho end\r');
    await until(() => expect(s.recorded).toEqual(['gcc main.c', './a.out', 'echo end']));
    await s.ready();
    expect(s.screen.lines.slice(-2)).toEqual(['end', '$']);
  });

  it('gives what was typed ahead to the program when it starts reading', async () => {
    await s.run('gcc main.c');
    let taken = '';
    s.runCommand.mockImplementationOnce(async () => {
      taken = s.shell.takeTypeahead();
      return done();
    });
    s.shell.onData('./a.out\r5\r');
    await until(() => expect(taken).toBe('5\r'));
    await s.ready();
    expect(s.recorded).toEqual(['gcc main.c', './a.out']);
  });

  it('stops the command and the rest of the line on Ctrl+C', async () => {
    await s.ready();
    let abort!: () => void;
    s.runCommand.mockImplementationOnce(
      () => new Promise((resolve) => (abort = () => resolve({ exitCode: 130, builtFiles: [], aborted: true })))
    );
    vi.mocked(s.host.abort).mockImplementation(() => abort());
    s.shell.onData('gcc main.c; echo after\r');
    await until(() => expect(s.runCommand).toHaveBeenCalled());
    s.shell.onData('late\x03');
    await s.ready();
    expect(s.screen.lines).toEqual(['$ gcc main.c; echo after', '^C', '$']);
  });

  it('gives up the rest of the line when the program was stopped by the button', async () => {
    s.runCommand.mockResolvedValueOnce({ exitCode: 130, builtFiles: [], aborted: true });
    expect(await s.run('gcc main.c; echo after')).toEqual([]);
  });

  it('does not record an empty line', async () => {
    expect(await s.run('')).toEqual([]);
    expect(s.recorded).toEqual([]);
  });

  it('reports a failure and shows the prompt again', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    s.runCommand.mockRejectedValueOnce(new Error('broken'));
    expect(await s.run('gcc main.c')).toEqual(['broken']);
    consoleError.mockRestore();
  });

  it('shows nothing but the prompt when the folder cannot be read', async () => {
    s.current.folder = null;
    expect(await s.run('ls')).toEqual([]);
  });
});

describe('sharing the terminal with the run button', () => {
  it('takes no command during a run and shows the prompt with the unfinished line afterwards', async () => {
    await s.ready();
    s.shell.onData('gcc ma');
    s.shell.suspend();
    expect(s.states.at(-1)).toBe('busy');
    s.screen.clear();
    s.screen.write('output');
    s.shell.onData('in.c\r');
    expect(s.commands).toEqual([]);
    s.shell.resume();
    await until(() => expect(s.recorded).toEqual(['gcc main.c']));
    expect(s.screen.lines.slice(0, 2)).toEqual(['output', '$ gcc main.c']);
  });

  it('shows and hides the prompt, and does not show it twice', async () => {
    await s.ready();
    s.shell.show();
    s.shell.hide();
    expect(s.states.at(-1)).toBeNull();
    expect(s.terminal.setShellInput).toHaveBeenLastCalledWith(null);
    s.shell.suspend();
    s.shell.show();
    expect(s.states.at(-1)).toBe('busy');
    s.shell.resume();
    await s.ready();
  });

  it('shows the line of the run button like a typed one, without recording it, and can repeat it', async () => {
    await s.ready();
    s.shell.onData('unfinished');
    expect(await s.shell.submit('gcc main.c')).toBe(true);
    expect(await s.shell.retry()).toBe(true);
    expect(s.commands).toHaveLength(2);
    expect(s.recorded).toEqual([]);
    expect(s.screen.lines).toEqual(['$ gcc main.c', '$ gcc main.c', '$']);
    expect(s.terminal.scrollToBottom).toHaveBeenCalledTimes(2);

    // 呼び出して打ち直した行は、打ったものとして記録し、再試行でも記録する
    s.shell.onData('\x1b[A\r');
    await until(() => expect(s.commands).toHaveLength(3));
    await s.ready();
    await s.shell.retry();
    expect(s.recorded).toEqual(['gcc main.c', 'gcc main.c']);
  });

  it('refuses the line of the run button while something is running or while it is hidden', async () => {
    await s.ready();
    s.shell.suspend();
    expect(await s.shell.submit('gcc main.c')).toBe(false);
    s.shell.resume();
    await s.ready();
    const first = s.shell.submit('gcc main.c');
    expect(await s.shell.submit('gcc add.c')).toBe(false);
    await first;
    s.shell.hide();
    expect(await s.shell.submit('gcc main.c')).toBe(false);
    expect(s.commands).toHaveLength(1);
  });

  it('keeps one line in the folder it started in, even if another tab is opened meanwhile', async () => {
    await s.run('gcc main.c -o main && ./main');
    await s.run('ls');
    expect(s.openedFor).toEqual([undefined, MAIN.tabId, undefined]);
  });
});
