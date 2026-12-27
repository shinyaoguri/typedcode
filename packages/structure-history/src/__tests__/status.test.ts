/** 構造を取り出せない理由の区別と、検証の結論から独立していること (#1022) */

import { readFileSync, readdirSync } from 'node:fs';
import { openReplay } from '@typedcode/verifier/replay';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeStructureHistory, loadCParser, type StructureParser } from '../index.js';
import { Recorder, openVerified } from './records.js';

const SOURCE = 'int main(void) {\n  return 0;\n}\n';

let parser: StructureParser;
beforeAll(async () => {
  parser = await loadCParser();
});

function replayOf(proof: unknown) {
  const opened = openReplay(proof);
  if (opened.status !== 'opened') throw new Error(`unexpected ${opened.status}`);
  return opened.replay;
}

const frozenLegacyProof = (): unknown =>
  JSON.parse(
    readFileSync(
      new URL('../../../shared/src/__tests__/fixtures/frozen-proofs/casual-anchored.proof.json', import.meta.url),
      'utf-8'
    )
  );

describe('reasons for a missing structure', () => {
  it('names a language it does not support and still lists the runs', async () => {
    const recorder = await Recorder.start('python');
    await recorder.type('print(1)\n');
    await recorder.run('success', 0);

    const history = analyzeStructureHistory(await recorder.replay(), parser);

    expect(history.structure).toEqual({ status: 'unsupported-language', language: 'python' });
    expect(history.runs).toMatchObject({ status: 'recorded', runs: [{ outcome: 'success', syntaxComplete: null }] });
    expect(history.verification).toBe('accepted');
  });

  it('uses the last recorded language', async () => {
    const recorder = await Recorder.start('python');
    await recorder.language('c');
    await recorder.type(SOURCE);

    expect(analyzeStructureHistory(await recorder.replay(), parser).structure.status).toBe('analyzed');
  });

  it('says that a proof without a recorded language has none, unless the caller names it', () => {
    const replay = replayOf(frozenLegacyProof());

    expect(analyzeStructureHistory(replay, parser).structure).toEqual({ status: 'language-not-recorded' });
    expect(analyzeStructureHistory(replay, parser, { language: 'c' }).structure.status).toBe('analyzed');
  });

  it('does not let the caller override the recorded language', async () => {
    const replay = await (await Recorder.start('python')).replay();

    expect(analyzeStructureHistory(replay, parser, { language: 'c' }).structure.status).toBe('unsupported-language');
  });

  it('tells a record without runs from a run without a result', async () => {
    const withoutRun = await Recorder.start();
    await withoutRun.type(SOURCE);
    const withoutResult = await Recorder.start();
    await withoutResult.type(SOURCE);
    const start = await withoutResult.run(null);

    expect(analyzeStructureHistory(await withoutRun.replay(), parser).runs).toEqual({ status: 'not-recorded' });
    expect(analyzeStructureHistory(await withoutResult.replay(), parser).runs).toEqual({
      status: 'recorded',
      runs: [
        {
          startEventIndex: start,
          resultEventIndex: null,
          outcome: null,
          exitCode: null,
          syntaxComplete: true,
          repairedBy: null,
        },
      ],
    });
  });

  it('does not guess past an event that cannot be replayed', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SOURCE);
    const proof = (await recorder.exported()) as { proof: { events: Array<{ rangeOffset: number | null }> } };
    proof.proof.events[5]!.rangeOffset = 9999;

    const history = analyzeStructureHistory(await openVerified(proof), parser);

    expect(history.structure).toEqual({ status: 'replay-incomplete', fromEventIndex: 5 });
    expect(history.verification).toBe('rejected');
  });
});

describe('independence from the verification', () => {
  it('reports a parser failure without changing the verification result', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SOURCE);
    await recorder.run('success', 0);
    const replay = await recorder.replay();
    const before = structuredClone(replay.verification);
    const failing: StructureParser = {
      parse() {
        throw new Error('out of memory');
      },
    };

    const history = analyzeStructureHistory(replay, failing);

    expect(history.structure).toEqual({ status: 'analysis-failed', message: 'out of memory' });
    expect(history.verification).toBe('accepted');
    expect(history.runs.status).toBe('recorded');
    expect(replay.verification).toEqual(before);
  });

  it('says when the record was not verified', async () => {
    const recorder = await Recorder.start();
    await recorder.type(SOURCE);

    const history = analyzeStructureHistory(replayOf(await recorder.exported()), parser);

    expect(history.verification).toBe('not-verified');
    expect(history.structure.status).toBe('analyzed');
  });

  it('reads a program with an endless loop and a shell command without running it', async () => {
    const recorder = await Recorder.start();
    await recorder.type('int main(void) {\n  system("exit 1");\n  while (1) {\n  }\n}\n');

    const history = analyzeStructureHistory(await recorder.replay(), parser);

    expect(history.structure).toMatchObject({ status: 'analyzed', finalSyntax: 'complete' });
    expect(history.runs).toEqual({ status: 'not-recorded' });
  });
});

describe('boundaries of the prototype', () => {
  const sourceDir = new URL('../', import.meta.url);

  it('imports nothing that can run a program or reach the network', () => {
    const imported = readdirSync(sourceDir)
      .filter((name) => name.endsWith('.ts'))
      .flatMap((name) => [...readFileSync(new URL(name, sourceDir), 'utf-8').matchAll(/from '([^']+)'/g)])
      .map((match) => match[1]!)
      .filter((name) => !name.startsWith('./'));

    expect([...new Set(imported)].sort()).toEqual([
      '@typedcode/verifier',
      '@typedcode/verifier/replay',
      'node:module',
      'web-tree-sitter',
    ]);
  });

  it('is not a dependency of any other package', () => {
    const packages = new URL('../../../', import.meta.url);
    const dependents = readdirSync(packages).filter((name) => {
      if (name === 'structure-history') return false;
      try {
        return readFileSync(new URL(`${name}/package.json`, packages), 'utf-8').includes('structure-history');
      } catch {
        return false;
      }
    });

    expect(dependents).toEqual([]);
  });
});
