/**
 * export ZIP の名前付けの性質テスト (#1180)
 *
 * 自動で付けた番号が別のタブの実名と重なると、ZIP の中でソースが上書きされて答案が消える。どのタブの組でも
 * 起きないことと、書く側 (`planExportFilenames`) と読む側 (`matchSubmissionSources`) が同じ対を作ることを、
 * 手で選んだ例ではなく fast-check で作った名前と言語の組で縛る。
 *
 * - 生成器: 重なりやすい名前だけを並べた表から引く (`main.c` と `main_1.c`、拡張子を補うと同じになる
 *   `main.c` の Python と `main.c.py` など)。大文字小文字だけが違う名前は含めない
 * - 先頭がドットの名前は別の表 (`dottedTabs`) から引き、読む側が管理ファイルと取り違えずに拾うことを見る (#1182)
 * - 内容はタブごとに違うので、対が 1 つでもずれれば `mismatch` になる
 * - 以前の付け方 (元の名前ごとに数えるだけ) は、旧い ZIP を作るためにここへ写してある
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type ExportTabName,
  planExportFilenames,
  proofBaseName,
  withLanguageExtension,
} from '../fileProcessing/exportNaming.js';
import {
  isSubmissionSourceEntry,
  matchSubmissionSources,
  submissionEntryFilter,
  type SubmissionReport,
} from '../fileProcessing/submissionSources.js';

/** 失敗したら fast-check が出すシードと path で再現できる。値を変えると生成列が変わる */
const FC_PARAMS = { seed: 1180, numRuns: 2000 } as const;

const ENCODER = new TextEncoder();

const tabsArb = (filenames: readonly string[], languages: readonly string[]): fc.Arbitrary<ExportTabName[]> =>
  fc.array(fc.record({ filename: fc.constantFrom(...filenames), language: fc.constantFrom(...languages) }), {
    minLength: 1,
    maxLength: 9,
  });

const anyTabs = tabsArb(
  [
    'main',
    'main.c',
    'main.h',
    'main.py',
    'main.c.py',
    'main_1',
    'main_1.c',
    'main_1.h',
    'main_1.c.py',
    'main_2.c',
    'main_1_1.c',
    'main.c_1.py',
    'main.c_1',
  ],
  // 番号と実名が重なるのは言語が同じときなので、c に寄せる
  ['c', 'c', 'c', 'python', 'cobol']
);

/** 拡張子を補った名前が同じなら base も同じになる組。以前の付け方でも、番号はタブの順に決まる */
const singleBaseTabs = tabsArb(['main', 'main.c', 'main_1.c', 'main_2.c', 'main_1_1.c', 'add.c', 'add_1'], ['c']);

/** 先頭がドットの名前。拡張子だけ (`.c`)・拡張子なし (`.draft`)・ドットで終わる・macOS の付属ファイルに似た名前を含む */
const dottedTabs = tabsArb(
  ['.draft', '.draft.c', '.draft.h', '.draft_1.c', '.draft.c.py', '.draft.', '.c', '.h', '..', '._main.c', 'main.c'],
  ['c', 'c', 'python', 'cobol']
);

/** 以前の付け方のソース名 (#1180 より前の editor)。拡張子を補った名前ごとに、渡された順に数えるだけ */
function sourceNamesBefore1180(tabs: readonly ExportTabName[]): string[] {
  const used = new Map<string, number>();
  return tabs.map((tab) => {
    const name = withLanguageExtension(tab.filename, tab.language);
    const n = used.get(name) ?? 0;
    used.set(name, n + 1);
    return n === 0 ? name : name.replace(/(\.[^.]+)$/, `_${n}$1`);
  });
}

/** タブの並びの添字を、並べ替えた順 (検証側が proof を受け取る順) で返す */
const shuffled = (length: number): fc.Arbitrary<number[]> =>
  fc.shuffledSubarray(
    Array.from({ length }, (_, i) => i),
    { minLength: length, maxLength: length }
  );

const withProofOrder = (tabs: fc.Arbitrary<ExportTabName[]>): fc.Arbitrary<[ExportTabName[], number[]]> =>
  tabs.chain((list) => fc.tuple(fc.constant(list), shuffled(list.length)));

/** `sourceNames` の名前で書いた ZIP (同じ名前は後から書いた方が残る) を、proof を `order` の順に渡して照合する */
function readZip(tabs: readonly ExportTabName[], sourceNames: readonly string[], order: readonly number[]) {
  const zip = new Map(sourceNames.map((name, i) => [name, `content of tab ${i}`]));
  const names = planExportFilenames(tabs);
  return matchSubmissionSources({
    proofs: order.map((i) => ({
      path: names[i]!.proof,
      filename: tabs[i]!.filename,
      language: tabs[i]!.language,
      content: `content of tab ${i}`,
    })),
    sources: [...zip].map(([path, text]) => ({ path, bytes: ENCODER.encode(text) })),
  });
}

const statusSet = (report: SubmissionReport): string[] => [...new Set(report.pairs.map((p) => p.status))];

describe('export names for any set of tabs (#1180)', () => {
  it('never gives two files of one export the same name', () => {
    fc.assert(
      fc.property(anyTabs, (tabs) => {
        const names = planExportFilenames(tabs).flatMap((n) => [n.source, n.proof, n.problem]);
        expect(new Set(names).size).toBe(names.length);
      }),
      FC_PARAMS
    );
  });

  it('lets the verifier pair every proof with its own source, whatever order the proofs are listed in', () => {
    fc.assert(
      fc.property(withProofOrder(anyTabs), ([tabs, order]) => {
        const report = readZip(
          tabs,
          planExportFilenames(tabs).map((n) => n.source),
          order
        );
        expect([statusSet(report), report.orphanSources]).toEqual([['match'], []]);
      }),
      FC_PARAMS
    );
  });

  it('lets the verifier select every proof and source, even when tab names start with a dot (#1182)', () => {
    fc.assert(
      fc.property(dottedTabs, (tabs) => {
        const names = planExportFilenames(tabs);
        const sources = [...names.map((n) => n.source), ...sourceNamesBefore1180(tabs)];
        const paths = [...names.map((n) => n.proof), ...sources].map((name) => `sub/${name}`);
        const isSubmissionEntry = submissionEntryFilter([...paths, 'sub/.DS_Store']);
        expect(paths.filter((path) => !isSubmissionEntry(path))).toEqual([]);
        expect(sources.filter((name) => !isSubmissionSourceEntry(name))).toEqual([]);
        expect(isSubmissionEntry('sub/.DS_Store')).toBe(false);
      }),
      FC_PARAMS
    );
  });

  it('keeps the source names used before #1180 whenever those did not overlap', () => {
    fc.assert(
      fc.property(singleBaseTabs, (tabs) => {
        const before = sourceNamesBefore1180(tabs);
        fc.pre(new Set(before).size === before.length);
        expect(planExportFilenames(tabs).map((n) => n.source)).toEqual(before);
      }),
      FC_PARAMS
    );
  });

  it('marks exactly the proofs whose sources overwrote each other as ambiguous in a ZIP written before #1180', () => {
    fc.assert(
      fc.property(withProofOrder(singleBaseTabs), ([tabs, order]) => {
        const before = sourceNamesBefore1180(tabs);
        const report = readZip(tabs, before, order);
        const overlapped = order.map((i) => before.filter((name) => name === before[i]).length > 1);
        expect(report.pairs.map((p) => p.status)).toEqual(overlapped.map((o) => (o ? 'ambiguous' : 'match')));
      }),
      FC_PARAMS
    );
  });

  it('derives the proof number from the tab order within one base name', () => {
    fc.assert(
      fc.property(anyTabs, (tabs) => {
        const bases = tabs.map((t) => proofBaseName(t.filename));
        const expected = bases.map((base, i) => {
          const n = bases.slice(0, i).filter((b) => b === base).length;
          return `${base}_proof${n === 0 ? '' : `_${n}`}.json`;
        });
        expect(planExportFilenames(tabs).map((n) => n.proof)).toEqual(expected);
      }),
      FC_PARAMS
    );
  });
});
