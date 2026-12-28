/** 構造の変化と実行の時系列 (#1022)。すべて、記録し、書き出し、検証した記録で確かめる (`records.ts`) */

import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeStructureHistory,
  loadCParser,
  type StructureChange,
  type StructureHistory,
  type StructureParser,
  type StructureResult,
} from '../index.js';
import { Recorder } from './records.js';

type Analyzed = Extract<StructureResult, { status: 'analyzed' }>;

let parser: StructureParser;
beforeAll(async () => {
  parser = await loadCParser();
});

async function historyOf(recorder: Recorder): Promise<StructureHistory> {
  return analyzeStructureHistory(await recorder.replay(), parser);
}

function analyzed(history: StructureHistory): Analyzed {
  if (history.structure.status !== 'analyzed') throw new Error(`unexpected ${history.structure.status}`);
  return history.structure;
}

const structureOf = async (recorder: Recorder): Promise<Analyzed> => analyzed(await historyOf(recorder));

/** 変化を 1 行に。例: `modified main>for condition: i <= n -> i < n` */
function lineOf(change: StructureChange): string {
  const parts = change.parts.map((part) =>
    'text' in part ? `${part.name}: ${part.text}` : `${part.name}: ${part.before} -> ${part.after}`
  );
  return [change.type, [...change.path, change.kind].join('>'), parts.join(', ')].filter(Boolean).join(' ');
}

const linesOf = (structure: Analyzed): string[] => structure.changes.map(lineOf);

const SUM = `int main(void) {
  int sum = 0;
  for (int i = 0; i < n; i++) {
    sum += i;
  }
  return sum;
}
`;

const SUM_ADDED = [
  'added function signature: int main(void)',
  'added main>declaration text: int sum = 0;',
  'added main>for initializer: int i = 0;, condition: i < n, update: i++',
  'added main>for>expression text: sum += i;',
  'added main>return text: return sum;',
];

describe('writing at once and fixing after a run', () => {
  it('reports only additions for a program typed from start to end', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM);
    await recorder.run('success', 0);

    const history = await historyOf(recorder);

    expect(history.verification).toBe('accepted');
    expect(linesOf(analyzed(history))).toEqual(SUM_ADDED);
    expect(analyzed(history).changes.every((change) => change.afterRun === null)).toBe(true);
  });

  it('reports the changed condition, its event, and the run before it for the same final code', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM.replace('i < n', 'i <= n'));
    const run = await recorder.run('failure', 1);
    await recorder.backspace('i <=| n', 1);
    await recorder.run('success', 0);
    expect(recorder.content).toBe(SUM);

    const history = await historyOf(recorder);

    expect(history.verification).toBe('accepted');
    expect(history.runs).toEqual({
      status: 'recorded',
      runs: [
        {
          startEventIndex: run,
          resultEventIndex: run + 1,
          outcome: 'failure',
          exitCode: 1,
          syntaxComplete: true,
          repairedBy: null,
        },
        {
          startEventIndex: run + 3,
          resultEventIndex: run + 4,
          outcome: 'success',
          exitCode: 0,
          syntaxComplete: true,
          repairedBy: null,
        },
      ],
    });
    expect(analyzed(history).changes.slice(SUM_ADDED.length)).toEqual([
      {
        type: 'modified',
        kind: 'for',
        path: ['main'],
        parts: [{ name: 'condition', before: 'i <= n', after: 'i < n' }],
        events: { from: run + 2, to: run + 2 },
        afterRun: 0,
      },
    ]);
  });

  it('reports a condition fixed before any run without a preceding run', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM.replace('i < n', 'i <= n'));
    await recorder.backspace('i <=| n', 1);

    const change = (await structureOf(recorder)).changes.at(-1)!;

    expect(lineOf(change)).toBe('modified main>for condition: i <= n -> i < n');
    expect(change.afterRun).toBeNull();
  });

  it('covers every edit of a part that was retyped in several keystrokes', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM);
    const first = recorder.count;
    await recorder.backspace('i < n|', 1);
    await recorder.type('10', 'i < |');

    const change = (await structureOf(recorder)).changes.at(-1)!;

    expect(lineOf(change)).toBe('modified main>for condition: i < n -> i < 10');
    expect(change.events).toEqual({ from: first, to: first + 2 });
  });
});

describe('fixing a syntax error after a run', () => {
  it('reports the statement that was broken when the program ran as repaired', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM.replace('int sum = 0;', 'int sum = 0'));
    await recorder.run('failure', 1);
    const fix = recorder.count;
    await recorder.type(';', 'sum = 0|');

    const history = await historyOf(recorder);
    const change = analyzed(history).changes.at(-1)!;

    expect(history.runs).toMatchObject({ runs: [{ syntaxComplete: false, repairedBy: { from: fix, to: fix } }] });
    expect(change).toEqual({
      type: 'repaired',
      kind: 'declaration',
      path: ['main'],
      parts: [{ name: 'text', before: 'int sum = 0', after: 'int sum = 0;' }],
      brokenAtRun: 0,
      events: { from: fix, to: fix },
      afterRun: 0,
    });
  });

  it('reports the repair even when the missing character is outside the tracked part', async () => {
    const recorder = await Recorder.start();
    await recorder.type('int main(void) {\n  do {\n    f();\n  } while (x)\n}\n');
    await recorder.run('failure', 1);
    const fix = recorder.count;
    await recorder.type(';', '(x)|');

    const change = (await structureOf(recorder)).changes.at(-1)!;

    expect(change).toMatchObject({ type: 'repaired', kind: 'do', parts: [], events: { from: fix, to: fix } });
  });

  it.each([
    { name: 'a missing closing brace', right: '  }\n  return', wrong: '  return', at: '|  return', typed: '  }\n' },
    { name: 'commas between the parts of a for', right: '0; i < n;', wrong: '0, i < n;', at: '0|, i', typed: ';' },
  ])('gives the edits that repaired $name for the run', async ({ right, wrong, at, typed }) => {
    const recorder = await Recorder.start();
    await recorder.type(SUM.replace(right, wrong));
    await recorder.run('failure', 1);
    const fix = recorder.count;
    if (wrong.includes(',')) await recorder.edit(recorder.at(at), 1, typed);
    else await recorder.type(typed, at);
    await recorder.run('success', 0);
    expect(recorder.content).toBe(SUM);

    expect((await historyOf(recorder)).runs).toMatchObject({
      runs: [
        { syntaxComplete: false, repairedBy: { from: fix, to: fix + typed.length - 1 } },
        { syntaxComplete: true, repairedBy: null },
      ],
    });
  });

  it('gives no repair for a run whose syntax error was left in place', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM.replace('sum = 0;', 'sum = 0'));
    await recorder.run('failure', 1);
    await recorder.type(' ', 'return| sum');
    await recorder.run('failure', 1);

    expect((await historyOf(recorder)).runs).toMatchObject({ runs: [{ repairedBy: null }, { repairedBy: null }] });
  });

  it('stays silent about a broken statement that was deleted before it could be read', async () => {
    const recorder = await Recorder.start();
    await recorder.type(`${SUM}int x = 0`);
    await recorder.run('failure', 1);
    await recorder.cut('int x = 0');

    expect(linesOf(await structureOf(recorder))).toEqual(SUM_ADDED);
  });

  it('does not report constructs as removed while a syntax error hides them', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM);
    await recorder.cut(') {\n    sum');
    await recorder.run('failure', 1);
    await recorder.edit(recorder.at('i++|'), 0, ') {\n    sum', 'historyUndo');

    const structure = await structureOf(recorder);

    // 消した文字に先頭が入っていた文だけが、消えて戻る。`for` は読めない間も消えたことにしない
    expect(linesOf(structure).slice(SUM_ADDED.length)).toEqual([
      'removed main>for>expression text: sum += i;',
      'added main>for>expression text: sum += i;',
    ]);
    expect(structure.finalSyntax).toBe('complete');
    expect(structure.constructs).toHaveLength(SUM_ADDED.length);
  });
});

describe('moving, removing and restoring', () => {
  const TWO = 'int main(void) {\n  a = 1;\n  b = 2;\n  return b;\n}\n';

  it('reports a statement cut and pasted elsewhere as moved', async () => {
    const recorder = await Recorder.start();
    await recorder.type(TWO);
    const cut = await recorder.cut('  a = 1;\n');
    const paste = await recorder.edit(recorder.at('  return'), 0, '  a = 1;\n', 'insertFromInternalPaste');

    const structure = await structureOf(recorder);

    expect(structure.changes.filter((change) => change.events.to >= cut).map(lineOf)).toEqual([
      'removed main>expression text: a = 1;',
      'moved main>expression text: a = 1;',
    ]);
    expect(structure.changes.at(-1)).toMatchObject({ removedAt: cut, events: { from: paste, to: paste } });
  });

  it('reports a move made in one operation with a single reading of the document', async () => {
    const recorder = await Recorder.start();
    await recorder.type(TWO);
    const group = recorder.group();
    const from = recorder.count;
    await recorder.edit(recorder.at('  a = 1;\n'), 9, '', 'deleteByCut', group);
    await recorder.edit(recorder.at('  return'), 0, '  a = 1;\n', 'insertFromInternalPaste', group);

    const structure = await structureOf(recorder);

    expect(structure.changes.filter((change) => change.events.to >= from).map(lineOf)).toEqual([
      'removed main>expression text: a = 1;',
      'moved main>expression text: a = 1;',
    ]);
    expect(structure.parsed.total).toBe(2);
  });

  it('treats the same statement typed again as new writing, not as a move', async () => {
    const recorder = await Recorder.start();
    await recorder.type(TWO);
    await recorder.cut('  a = 1;\n');
    await recorder.type('  a = 1;\n', '|  return');

    expect(linesOf(await structureOf(recorder)).at(-1)).toBe('added main>expression text: a = 1;');
  });

  it('reports a statement brought back by undo as restored', async () => {
    const recorder = await Recorder.start();
    await recorder.type(TWO);
    const at = recorder.at('  a = 1;\n');
    const cut = await recorder.cut('  a = 1;\n');
    await recorder.run('failure', 1);
    await recorder.edit(at, 0, '  a = 1;\n', 'historyUndo');

    expect((await structureOf(recorder)).changes.at(-1)).toMatchObject({
      type: 'restored',
      removedAt: cut,
      afterRun: 0,
    });
  });

  it('tells a statement commented out from a deleted one, and reports its return', async () => {
    const recorder = await Recorder.start();
    await recorder.type(TWO);
    await recorder.edit(recorder.at('a = 1'), 0, '// ');
    await recorder.run('success', 0);
    await recorder.edit(recorder.at('// '), 3, '', 'deleteContentBackward');

    const changes = (await structureOf(recorder)).changes.slice(-2);

    expect(changes.map(lineOf)).toEqual([
      'removed main>expression text: a = 1;',
      'restored main>expression text: a = 1;',
    ]);
    expect(changes[0]).toMatchObject({ textRemains: true });
  });

  it('marks a deleted statement as having no remaining text', async () => {
    const recorder = await Recorder.start();
    await recorder.type(TWO);
    const cut = await recorder.cut('  a = 1;\n');

    expect((await structureOf(recorder)).changes.at(-1)).toMatchObject({
      type: 'removed',
      textRemains: false,
      events: { from: cut, to: cut },
    });
  });

  it('keeps the inner statements when they are wrapped in a new branch', async () => {
    const recorder = await Recorder.start();
    await recorder.type(TWO);
    const from = recorder.count;
    await recorder.type('if (c) {\n', '|a = 1');
    await recorder.type('\n}', 'a = 1;|');

    const structure = await structureOf(recorder);

    expect(structure.changes.filter((change) => change.events.to >= from).map(lineOf)).toEqual([
      'added main>if condition: c',
    ]);
    expect(structure.constructs.find((construct) => construct.parts[0]?.text === 'a = 1;')?.path).toEqual([
      'main',
      'if',
    ]);
  });
});

describe('renaming', () => {
  it('reports a renamed variable and function as changes to the same constructs', async () => {
    const recorder = await Recorder.start();
    await recorder.type('int calc(int n) {\n  int s = n;\n  s++;\n  return s;\n}\n');
    const from = recorder.count;
    const group = recorder.group();
    for (const { index } of [...recorder.content.matchAll(/\bs\b/g)].reverse()) {
      await recorder.edit(index, 1, 'total', 'replaceContent', group);
    }
    await recorder.edit(recorder.at('calc'), 4, 'twice');

    const changes = (await structureOf(recorder)).changes.filter((change) => change.events.to >= from);

    expect(changes.map(lineOf).sort()).toEqual([
      'modified calc>declaration text: int s = n; -> int total = n;',
      'modified calc>expression text: s++; -> total++;',
      'modified calc>return text: return s; -> return total;',
      'modified function signature: int calc(int n) -> int twice(int n)',
    ]);
  });

  it('does not match a statement typed from scratch in the place of a deleted one', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM);
    await recorder.cut('sum += i;');
    await recorder.type('sum = sum + i;', '{\n    |\n');

    expect(linesOf(await structureOf(recorder)).slice(SUM_ADDED.length)).toEqual([
      'removed main>for>expression text: sum += i;',
      'added main>for>expression text: sum = sum + i;',
    ]);
  });
});

describe('edits that do not change the structure', () => {
  it('ignores comments and whitespace', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM);
    await recorder.type(' ', 'i |< n');
    await recorder.type(' /* total */ ', 'sum |= 0');

    expect(linesOf(await structureOf(recorder))).toEqual(SUM_ADDED);
  });

  it('keeps the identity of every construct across a snapshot of the whole document', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM.replace('i < n', 'i <= n'));
    await recorder.snapshot();
    await recorder.backspace('i <=| n', 1);

    expect(linesOf(await structureOf(recorder)).slice(SUM_ADDED.length)).toEqual([
      'modified main>for condition: i <= n -> i < n',
    ]);
  });

  it('reads the document once for a program typed over automatically closed brackets', async () => {
    const recorder = await Recorder.start();
    await recorder.type('int main(void) ');
    await recorder.edit(recorder.content.length, 0, '{}');
    await recorder.type('\n  f', '{|}');
    await recorder.edit(recorder.at('f|'), 0, '()');
    await recorder.type('1', 'f(|)');
    await recorder.type(';\n', 'f(1)|');

    const structure = await structureOf(recorder);

    expect(recorder.content).toBe('int main(void) {\n  f(1);\n}');
    expect(structure.parsed).toEqual({ total: 1, incomplete: 0 });
  });

  it('reads the document once for edits that belong to one operation', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SUM);
    await recorder.run('success', 0);
    const group = recorder.group();
    for (const at of [recorder.content.lastIndexOf('sum'), recorder.at('sum +='), recorder.at('sum = 0')]) {
      await recorder.edit(at, 3, 'total', 'replaceContent', group);
    }

    const structure = await structureOf(recorder);

    expect(structure.parsed.total).toBe(2);
    expect(structure.changes.slice(SUM_ADDED.length).map((change) => change.type)).toEqual([
      'modified',
      'modified',
      'modified',
    ]);
  });
});

describe('starter code and unfinished code', () => {
  it('separates provided code from the parts written afterwards', async () => {
    const recorder = await Recorder.start();
    await recorder.template('int main(void) {\n  return 0;\n}\n');
    await recorder.type('  f();\n', '|  return');

    const structure = await structureOf(recorder);

    expect(structure.constructs.map((construct) => [construct.parts[0]?.text, construct.provided])).toEqual([
      ['int main(void)', true],
      ['f();', false],
      ['return 0;', true],
    ]);
    expect(structure.changes.map((change) => change.type === 'added' && change.provided)).toEqual([true, true, false]);
  });

  it('returns the readable constructs of a program left unfinished and says it is incomplete', async () => {
    const recorder = await Recorder.start();
    await recorder.type('int main(void) {\n  int a = 1;\n  for (int i = 0; i <');

    const structure = await structureOf(recorder);

    expect(structure.finalSyntax).toBe('incomplete');
    expect(structure.parsed).toEqual({ total: 1, incomplete: 1 });
    expect(structure.constructs.map((construct) => construct.parts[0]?.text)).toContain('int a = 1;');
    expect(linesOf(structure).some((line) => line.startsWith('added') && line.endsWith('int a = 1;'))).toBe(true);
  });
});

describe('consistency of the changes', () => {
  it('leaves exactly the constructs of the final code after any sequence of edits', async () => {
    const snippet = fc.constantFrom(
      'if (a) {\n',
      '}\n',
      'x = 1;\n',
      'f(',
      ')',
      ';',
      '/*',
      '*/',
      '"',
      'for (;;) ',
      'int b;',
      ' '
    );
    const step = fc.record({ at: fc.nat(), remove: fc.nat(12), text: fc.option(snippet, { nil: '' }) });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 25 }), async (steps) => {
        const recorder = await Recorder.start();
        await recorder.edit(0, 0, SUM);
        for (const { at, remove, text } of steps) {
          const offset = at % (recorder.content.length + 1);
          await recorder.edit(offset, Math.min(remove, recorder.content.length - offset), text);
        }
        // 最後は読める本文へ戻す (誤りが残ると、読めない構造が最後の一覧に出ない)
        await recorder.edit(0, recorder.content.length, SUM);
        const { changes, constructs } = analyzed(analyzeStructureHistory(await recorder.unverifiedReplay(), parser));

        const balance: Record<string, number> = {};
        for (const { type, kind } of changes) {
          const delta = type === 'removed' ? -1 : type === 'modified' ? 0 : 1;
          balance[kind] = (balance[kind] ?? 0) + delta;
        }
        const final: Record<string, number> = {};
        for (const { kind } of constructs) final[kind] = (final[kind] ?? 0) + 1;
        expect(Object.fromEntries(Object.entries(balance).filter(([, count]) => count !== 0))).toEqual(final);
      }),
      { numRuns: 200 }
    );
  });
});
