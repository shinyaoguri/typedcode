import { beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeStructureHistory,
  formatStructureHistory,
  loadCParser,
  type StructureParser,
  type StructureResult,
} from '../index.js';
import { Recorder } from './records.js';

let parser: StructureParser;
beforeAll(async () => {
  parser = await loadCParser();
});

const textOf = async (recorder: Recorder): Promise<string[]> =>
  formatStructureHistory(analyzeStructureHistory(await recorder.replay(), parser)).split('\n');

describe('formatStructureHistory', () => {
  it('says where a moved statement was removed from', async () => {
    const recorder = await Recorder.start();
    await recorder.type('int a;\nint b;\n');
    const cut = await recorder.cut('int a;\n');
    await recorder.edit(recorder.content.length, 0, 'int a;\n', 'insertFromInternalPaste');

    expect((await textOf(recorder)).at(-1)).toBe(`  #${cut + 1} 宣言 — #${cut} で消したものを移した: int a;`);
  });

  it('names a repair outside the tracked parts without an empty before and after', async () => {
    const recorder = await Recorder.start();
    await recorder.type('int main(void) {\n  do {\n  } while (x)\n}\n');
    await recorder.run('failure', 1);
    await recorder.type(';', '(x)|');

    expect((await textOf(recorder)).at(-1)).toMatch(/ main > do-while — 構文の誤りを直した$/);
  });

  it('lists the changes under the run they followed', async () => {
    const recorder = await Recorder.start();
    await recorder.template('int main(void) {\n  return 0;\n}\n');
    await recorder.type('  while (i <= n) { i++ }\n', '|  return');
    await recorder.run('failure', 1);
    await recorder.type(';', 'i++|');
    await recorder.run('timeout');
    await recorder.backspace('<=| n', 1);
    await recorder.cut('i++;');
    await recorder.edit(recorder.at('  return'), 0, 'i++;', 'historyUndo');
    await recorder.run(null);

    expect(await textOf(recorder)).toEqual([
      '検証の結論: accepted',
      '  #1 関数 — 雛形: 宣言部 int main(void)',
      '  #1 main > return 文 — 雛形: return 0;',
      '  #4–16 main > while — 書いた: 条件 i <= n',
      '1 回目の実行 #27 (failure、終了コード 1、構文の誤りあり、#29 で解消)',
      '  #21–29 main > while > 式の文 — 書き終えた: i++;',
      '2 回目の実行 #30 (timeout)',
      '  #32 main > while — 変えた: 条件 i <= n → i < n',
      '  #33 main > while > 式の文 — 消した: i++;',
      '  #34 main > 式の文 — #33 で消したものを戻した: i++;',
      '3 回目の実行 #35 (結果の記録なし)',
    ]);
  });

  it.each<[StructureResult, string]>([
    [{ status: 'unsupported-language', language: 'python' }, '対応していない言語 (python)'],
    [{ status: 'language-not-recorded' }, '言語の記録なし'],
    [{ status: 'replay-incomplete', fromEventIndex: 5 }, '記録の一部を再生できない (#5 から)'],
    [{ status: 'analysis-failed', message: 'out of memory' }, '解析に失敗 (out of memory)'],
  ])('gives the reason when there is no structure to list: $status', (structure, reason) => {
    const text = formatStructureHistory({ verification: 'accepted', runs: { status: 'not-recorded' }, structure });

    expect(text.split('\n')).toEqual(['検証の結論: accepted', '実行の記録なし', `構造: ${reason}`]);
  });

  it('says that an unfinished program is listed only in part', async () => {
    const recorder = await Recorder.start();
    await recorder.type('int a = 1;\nint b = ');

    expect(await textOf(recorder)).toContain('最後の本文に構文の誤りあり (読めた構造だけを示す)');
  });

  it('shows characters that could control the terminal as text', async () => {
    const recorder = await Recorder.start();
    await recorder.edit(0, 0, 'char *s = "\u001b[2J\u202e";');

    expect((await textOf(recorder)).at(-1)).toContain('"\\u{1b}[2J\\u{202e}"');
  });
});
