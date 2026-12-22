/**
 * 提出物 (ZIP) の対応規則と照合 (#293)
 *
 * 規則の境界を固定する。editor の実出力の形 (同名タブ・拡張子だけが違うタブ) はどちらも全件 match、
 * 偽物を期待名に置く攻撃は mismatch、名前の推測で多対一にしない、を押さえる。
 * ファイル名の付け方そのもの (`exportNaming.ts`) もここで editor の出力形と突き合わせる。
 */

import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  fileExtensionForLanguage,
  isCHeaderFilename,
  planExportFilenames,
  withLanguageExtension,
} from '../fileProcessing/exportNaming.js';
import { extractSubmissionSourcesFromZip } from '../fileProcessing/parser.js';
import {
  isAppleDoubleFile,
  isSubmissionSourceEntry,
  matchSubmissionSources,
  submissionEntryFilter,
  submissionSeverity,
  type SubmissionProofInput,
  type SubmissionSourceInput,
} from '../fileProcessing/submissionSources.js';

const enc = new TextEncoder();

function proof(path: string, filename: string, language: string, content: string): SubmissionProofInput {
  return { path, filename, language, content };
}

function source(path: string, text: string): SubmissionSourceInput {
  return { path, bytes: enc.encode(text) };
}

/** 状態を 1 つずつ見るために、結果を `path -> status` に潰す。 */
function statuses(report: ReturnType<typeof matchSubmissionSources>): Record<string, string> {
  return Object.fromEntries(report.pairs.map((p) => [p.proofPath, p.status]));
}

/** `main.c` の 2 タブと `main_1.c` のタブ (#1180)。内容は順に a・b・c */
const COLLIDING_PROOFS: readonly SubmissionProofInput[] = [
  proof('main_proof.json', 'main.c', 'c', 'a'),
  proof('main_proof_1.json', 'main.c', 'c', 'b'),
  proof('main_1_proof.json', 'main_1.c', 'c', 'c'),
];

describe('planExportFilenames (editor export naming)', () => {
  it('numbers same-name tabs for both the source and the proof (main.c x 2)', () => {
    const names = planExportFilenames([
      { filename: 'main.c', language: 'c' },
      { filename: 'main.c', language: 'c' },
    ]);
    expect(names).toEqual([
      { source: 'main.c', proof: 'main_proof.json', problem: 'main_problem.md' },
      { source: 'main_1.c', proof: 'main_proof_1.json', problem: 'main_problem_1.md' },
    ]);
  });

  it('counts sources by full name but proofs by base name (main.c + main.py)', () => {
    const names = planExportFilenames([
      { filename: 'main.c', language: 'c' },
      { filename: 'main.py', language: 'python' },
    ]);
    expect(names).toEqual([
      { source: 'main.c', proof: 'main_proof.json', problem: 'main_problem.md' },
      { source: 'main.py', proof: 'main_proof_1.json', problem: 'main_problem_1.md' },
    ]);
  });

  it('names the problem statement <base>_problem.md without a number for the first tab of a base (#778)', () => {
    expect(planExportFilenames([{ filename: 'p1.c', language: 'c' }])[0]?.problem).toBe('p1_problem.md');
  });

  it('gives the problem statement the same number as the proof in a mixed order (main.c / main.py / main.c)', () => {
    const names = planExportFilenames([
      { filename: 'main.c', language: 'c' },
      { filename: 'main.py', language: 'python' },
      { filename: 'main.c', language: 'c' },
    ]);
    expect(names.map((n) => [n.proof, n.problem])).toEqual([
      ['main_proof.json', 'main_problem.md'],
      ['main_proof_1.json', 'main_problem_1.md'],
      ['main_proof_2.json', 'main_problem_2.md'],
    ]);
  });

  it.each([
    ['after', ['main.c', 'main.c', 'main_1.c'], ['main.c', 'main_2.c', 'main_1.c']],
    ['before', ['main_1.c', 'main.c', 'main.c'], ['main_1.c', 'main.c', 'main_2.c']],
    ['twice after', ['main.c', 'main.c', 'main_1.c', 'main_2.c'], ['main.c', 'main_3.c', 'main_1.c', 'main_2.c']],
  ])(
    'skips a number that another tab already uses as its real name, listed %s the duplicates (#1180)',
    (_label, tabs, expected) => {
      const names = planExportFilenames(tabs.map((filename) => ({ filename, language: 'c' })));
      expect(names.map((n) => n.source)).toEqual(expected);
    }
  );

  it('does not skip proof numbers when a source number is skipped (#1180)', () => {
    const names = planExportFilenames(
      ['main.c', 'main.c', 'main_1.c'].map((filename) => ({ filename, language: 'c' }))
    );
    expect(names.map((n) => n.proof)).toEqual(['main_proof.json', 'main_proof_1.json', 'main_1_proof.json']);
  });

  it('numbers equal source names of different proof bases in proof-name order, not in tab order (#1180)', () => {
    // 元の名前は違うが、拡張子を補うとどちらも main.c.py。検証側はタブの順を知らず、proof の名前の順しか使えない
    const names = planExportFilenames([
      { filename: 'main.c.py', language: 'python' },
      { filename: 'main.c', language: 'python' },
    ]);
    expect(names.map((n) => [n.proof, n.source])).toEqual([
      ['main.c_proof.json', 'main.c_1.py'],
      ['main_proof.json', 'main.c.py'],
    ]);
  });

  it.each([
    ['a/main', 'a_main.c', 'a_main_proof.json'],
    ['a\\main.c', 'a_main.c', 'a_main_proof.json'],
    ['../main', '__main.c', '__main_proof.json'],
    ['..\\main.c', '__main.c', '__main_proof.json'],
    ['/main', '_main.c', '_main_proof.json'],
    ['..main', '_main.c', '_main_proof.json'],
    ['..', '_.c', '__proof.json'],
  ])('names the files of the tab %s without a path: %s and %s (#1220)', (filename, source, proof) => {
    expect(planExportFilenames([{ filename, language: 'c' }])).toEqual([
      { source, proof, problem: proof.replace('_proof.json', '_problem.md') },
    ]);
  });

  it('numbers tabs whose names become equal once the separators are replaced (a/main + a_main + a\\main) (#1220)', () => {
    const names = planExportFilenames(['a/main', 'a_main', 'a\\main'].map((filename) => ({ filename, language: 'c' })));
    expect(names.map((n) => [n.source, n.proof])).toEqual([
      ['a_main.c', 'a_main_proof.json'],
      ['a_main_1.c', 'a_main_proof_1.json'],
      ['a_main_2.c', 'a_main_proof_2.json'],
    ]);
  });

  it.each(['.draft.c', '.', '.c', '._main', 'a..b', 'main..', 'a b:c*?'])(
    'keeps a tab name without separators and without a leading ".." as it is (%s) (#1220)',
    (filename) => {
      expect(planExportFilenames([{ filename, language: 'python' }])[0]?.source).toBe(`${filename}.py`);
    }
  );

  it('appends the language extension when the tab name lacks it', () => {
    expect(planExportFilenames([{ filename: 'Untitled-1', language: 'typescript' }])[0]?.source).toBe('Untitled-1.ts');
  });

  it('falls back to txt for a language that is not in the table, including prototype keys', () => {
    expect(fileExtensionForLanguage('cobol')).toBe('txt');
    expect(fileExtensionForLanguage('__proto__')).toBe('txt');
    expect(fileExtensionForLanguage('constructor')).toBe('txt');
  });
});

describe('matchSubmissionSources', () => {
  it('reports a mismatch when the bundled source differs from proof.content', () => {
    const report = matchSubmissionSources({
      proofs: [proof('valid_proof.json', 'valid.js', 'javascript', 'x')],
      sources: [source('valid.js', 'THIS IS NOT THE VERIFIED CONTENT')],
    });
    expect(report.pairs[0]).toMatchObject({
      proofPath: 'valid_proof.json',
      status: 'mismatch',
      expectedSource: 'valid.js',
      mismatch: { proofContentBytes: 1, sourceBytes: 32, firstDifferenceOffset: 0 },
    });
    expect(submissionSeverity(report, report.pairs[0]!)).toBe('failure');
  });

  it('matches a source that is byte-identical to proof.content', () => {
    const report = matchSubmissionSources({
      proofs: [proof('a_proof.json', 'a.c', 'c', 'int main() {}\n')],
      sources: [source('a.c', 'int main() {}\n')],
    });
    expect(statuses(report)).toEqual({ 'a_proof.json': 'match' });
    expect(report.orphanSources).toEqual([]);
  });

  it('pairs same-name tabs in proof-number order (main.c x 2 -> main.c, main_1.c)', () => {
    const report = matchSubmissionSources({
      proofs: [proof('main_proof_1.json', 'main.c', 'c', 'second'), proof('main_proof.json', 'main.c', 'c', 'first')],
      sources: [source('main.c', 'first'), source('main_1.c', 'second')],
    });
    expect(statuses(report)).toEqual({ 'main_proof.json': 'match', 'main_proof_1.json': 'match' });
  });

  it('matches tabs that differ only by extension (main.c + main.py -> main_proof.json / main_proof_1.json)', () => {
    const report = matchSubmissionSources({
      proofs: [
        proof('main_proof.json', 'main.c', 'c', 'int x;'),
        proof('main_proof_1.json', 'main.py', 'python', 'x = 1'),
      ],
      sources: [source('main.c', 'int x;'), source('main.py', 'x = 1')],
    });
    expect(statuses(report)).toEqual({ 'main_proof.json': 'match', 'main_proof_1.json': 'match' });
    expect(report.orphanSources).toEqual([]);
  });

  it('handles a mixed order (main.c / main.py / main.c) the way the editor numbers it', () => {
    const report = matchSubmissionSources({
      proofs: [
        proof('main_proof.json', 'main.c', 'c', 'c0'),
        proof('main_proof_1.json', 'main.py', 'python', 'py'),
        proof('main_proof_2.json', 'main.c', 'c', 'c1'),
      ],
      sources: [source('main.c', 'c0'), source('main.py', 'py'), source('main_1.c', 'c1')],
    });
    expect(Object.values(statuses(report))).toEqual(['match', 'match', 'match']);
  });

  it('does not accept the genuine source under another name when the expected name holds a fake', () => {
    // 本物を valid_1.js、偽物を期待名 valid.js に置く。内容で探して対にすると偽物が孤立 (警告) になるだけで通る。
    const report = matchSubmissionSources({
      proofs: [proof('valid_proof.json', 'valid.js', 'javascript', 'real')],
      sources: [source('valid.js', 'FAKE'), source('valid_1.js', 'real')],
    });
    expect(report.pairs[0]?.status).toBe('mismatch');
    expect(report.orphanSources).toEqual(['valid_1.js']);
  });

  it('reports missing-source as a warning when the expected name is absent', () => {
    const report = matchSubmissionSources({
      proofs: [proof('a_proof.json', 'a.c', 'c', 'x')],
      sources: [source('b.c', 'x')],
    });
    expect(report.pairs[0]).toMatchObject({ status: 'missing-source', expectedSource: 'a.c' });
    expect(submissionSeverity(report, report.pairs[0]!)).toBe('warning');
  });

  it('reports a source that no proof expects as an orphan', () => {
    const report = matchSubmissionSources({
      proofs: [proof('a_proof.json', 'a.c', 'c', 'x')],
      sources: [source('a.c', 'x'), source('extra.py', 'print()')],
    });
    expect(report.orphanSources).toEqual(['extra.py']);
    expect(statuses(report)).toEqual({ 'a_proof.json': 'match' });
  });

  it.each([
    ['CRLF line endings', 'a\r\nb', 'a\nb'],
    ['a UTF-8 BOM', '﻿a', 'a'],
    ['trailing content', 'abc\n\n', 'abc\n'],
    ['a different Unicode normalization form', 'é', 'é'],
  ])('treats %s as a mismatch (no normalization)', (_label, sourceText, proofContent) => {
    const bytes = sourceText.startsWith('﻿')
      ? new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode(sourceText.slice(1))])
      : enc.encode(sourceText);
    const report = matchSubmissionSources({
      proofs: [proof('a_proof.json', 'a.c', 'c', proofContent)],
      sources: [{ path: 'a.c', bytes }],
    });
    expect(report.pairs[0]?.status).toBe('mismatch');
  });

  it('reports where a longer bundled source starts to differ', () => {
    const report = matchSubmissionSources({
      proofs: [proof('a_proof.json', 'a.c', 'c', 'abc')],
      sources: [source('a.c', 'abcdef')],
    });
    expect(report.pairs[0]?.mismatch).toEqual({ proofContentBytes: 3, sourceBytes: 6, firstDifferenceOffset: 3 });
  });

  it('keeps both proofs ambiguous in an older ZIP where one source overwrote the other (main.c x 2 plus a tab named main_1.c)', () => {
    // #1180 より前の editor は main_1.c を 2 つ書いて片方を上書きした。どちらの proof の対か決められないので推測しない。
    const report = matchSubmissionSources({
      proofs: [
        proof('main_proof.json', 'main.c', 'c', 'a'),
        proof('main_proof_1.json', 'main.c', 'c', 'b'),
        proof('main_1_proof.json', 'main_1.c', 'c', 'c'),
      ],
      sources: [source('main.c', 'a'), source('main_1.c', 'c')],
    });
    expect(statuses(report)).toEqual({
      'main_proof.json': 'match',
      'main_proof_1.json': 'ambiguous',
      'main_1_proof.json': 'ambiguous',
    });
  });

  it('judges the rest of an older overwritten ZIP by the names it was written with (main.c x 3 plus main_1.c) (#1180)', () => {
    // 旧い ZIP の main_2.c は 3 つ目の main.c。新しい付け方の 2 つ目の名前と偶然同じでも、2 つ目の対として比べない
    const report = matchSubmissionSources({
      proofs: [
        proof('main_proof.json', 'main.c', 'c', 'a'),
        proof('main_proof_1.json', 'main.c', 'c', 'b'),
        proof('main_proof_2.json', 'main.c', 'c', 'c'),
        proof('main_1_proof.json', 'main_1.c', 'c', 'd'),
      ],
      sources: [source('main.c', 'a'), source('main_1.c', 'd'), source('main_2.c', 'c')],
    });
    expect(statuses(report)).toEqual({
      'main_proof.json': 'match',
      'main_proof_1.json': 'ambiguous',
      'main_proof_2.json': 'match',
      'main_1_proof.json': 'ambiguous',
    });
  });

  it.each([
    ['main_2.c', [source('main.c', 'a'), source('main_1.c', 'c')]],
    ['main_1.c', [source('main.c', 'a'), source('main_2.c', 'b')]],
  ])('marks the colliding proofs ambiguous when %s of the renumbered names is missing (#1180)', (_missing, sources) => {
    const report = matchSubmissionSources({ proofs: COLLIDING_PROOFS, sources });
    expect(statuses(report)).toEqual({
      'main_proof.json': 'match',
      'main_proof_1.json': 'ambiguous',
      'main_1_proof.json': 'ambiguous',
    });
  });

  it('does not let one overwritten name group make another complete group ambiguous (#1180)', () => {
    const report = matchSubmissionSources({
      proofs: [
        ...COLLIDING_PROOFS,
        proof('x_proof.json', 'x.c', 'c', 'x0'),
        proof('x_proof_1.json', 'x.c', 'c', 'x1'),
        proof('x_1_proof.json', 'x_1.c', 'c', 'x2'),
      ],
      sources: [
        source('main.c', 'a'),
        source('main_1.c', 'c'),
        source('x.c', 'x0'),
        source('x_2.c', 'x1'),
        source('x_1.c', 'x2'),
      ],
    });
    expect(report.pairs.filter((p) => p.proofPath.startsWith('x')).map((p) => p.status)).toEqual([
      'match',
      'match',
      'match',
    ]);
  });

  it('matches every tab whose automatic number would have hit another tab name, whatever the proof order (#1180)', () => {
    const [first, second, named] = COLLIDING_PROOFS as [
      SubmissionProofInput,
      SubmissionProofInput,
      SubmissionProofInput,
    ];
    const orders = [
      [first, second, named],
      [named, first, second],
      [second, named, first],
    ];
    const reports = orders.map((proofs) =>
      matchSubmissionSources({
        proofs,
        sources: [source('main.c', 'a'), source('main_2.c', 'b'), source('main_1.c', 'c')],
      })
    );
    expect(reports.map((r) => [r.pairs.map((p) => p.status), r.orphanSources])).toEqual(
      orders.map(() => [['match', 'match', 'match'], []])
    );
  });

  it('still skips a number used by a tab whose own pairing is undecidable (#1180)', () => {
    // main_1 の 1 つ目の proof が読めないので 2 つ目 (main_1.c) は ambiguous。それでも main_1.c という名前が
    // 使われていることは分かるので、2 つ目の main.c の期待名は main_2.c になる
    const report = matchSubmissionSources({
      proofs: [
        proof('main_proof.json', 'main.c', 'c', 'a'),
        proof('main_proof_1.json', 'main.c', 'c', 'b'),
        proof('main_1_proof_1.json', 'main_1.c', 'c', 'c'),
      ],
      unreadableProofPaths: ['main_1_proof.json'],
      sources: [source('main.c', 'a'), source('main_2.c', 'b'), source('main_1.h', 'h'), source('main_1.c', 'c')],
    });
    expect(statuses(report)).toEqual({
      'main_proof.json': 'match',
      'main_proof_1.json': 'match',
      'main_1_proof_1.json': 'ambiguous',
    });
  });

  it('pairs the source of a tab whose name had a separator, and does not accept the genuine source under the old name (#1220)', () => {
    const proofs = [proof('a_main_proof.json', 'a\\main', 'c', 'a')];
    expect(statuses(matchSubmissionSources({ proofs, sources: [source('a_main.c', 'a')] }))).toEqual({
      'a_main_proof.json': 'match',
    });
    // proof の名前がいまの付け方なので、以前の付け方の名前 (a\main.c) に本物を置いても、期待名の偽物から目を逸らせない
    const report = matchSubmissionSources({ proofs, sources: [source('a_main.c', 'FAKE'), source('a\\main.c', 'a')] });
    expect(statuses(report)).toEqual({ 'a_main_proof.json': 'mismatch' });
  });

  it.each([
    [
      'two names that now become equal (a\\main + a_main)',
      [
        ['a\\main_proof.json', 'a\\main', 'a\\main.c'],
        ['a_main_proof.json', 'a_main', 'a_main.c'],
      ],
    ],
    [
      'a name that now equals the automatic number of another tab (x x 2 + x\\1)',
      [
        ['x_proof.json', 'x', 'x.c'],
        ['x_proof_1.json', 'x', 'x_1.c'],
        ['x\\1_proof.json', 'x\\1', 'x\\1.c'],
      ],
    ],
    ['a separator that only the source name shows (main.a\\b)', [['main_proof.json', 'main.a\\b', 'main.a\\b.c']]],
    ['a separator that only the source name shows (main.a/b)', [['main_proof.json', 'main.a/b', 'main.a/b.c']]],
    ['a proof that was renamed by hand', [['answer.json', 'a\\main', 'a\\main.c']]],
    ['a name starting with ".." (..draft.c)', [['..draft_proof.json', '..draft.c', '..draft.c']]],
  ])('still matches every source of an older ZIP with separators in its names: %s (#1220)', (_label, files) => {
    const report = matchSubmissionSources({
      proofs: files.map(([path, filename, src]) => proof(path!, filename!, 'c', `content of ${src}`)),
      sources: files.map(([, , src]) => source(src!, `content of ${src}`)),
    });
    expect([report.pairs.map((p) => [p.status, p.expectedSource]), report.orphanSources]).toEqual([
      files.map(([, , src]) => ['match', src]),
      [],
    ]);
  });

  it('judges an older ZIP whose tab names were paths as before, even if a new name would exist in it (#1220)', () => {
    // いまの付け方で読むと、a/main は a/a_main のソースを、../main.c は __main.c のソースを自分のものとして比べてしまう。
    // ../ は ZIP を読むときに落ちている
    const report = matchSubmissionSources({
      proofs: [
        proof('a/main_proof.json', 'a/main', 'c', 'a'),
        proof('a/a_main_proof.json', 'a/a_main', 'c', 'b'),
        proof('main_proof.json', '../main.c', 'c', 'c'),
        proof('__main_proof.json', '__main.c', 'c', 'd'),
      ],
      sources: [source('a/main.c', 'a'), source('a/a_main.c', 'b'), source('main.c', 'c'), source('__main.c', 'd')],
    });
    expect(report.pairs.map((p) => p.status)).toEqual(['missing-source', 'missing-source', 'missing-source', 'match']);
  });

  it('marks later proofs ambiguous when an earlier proof of the same name group is unreadable', () => {
    const report = matchSubmissionSources({
      proofs: [proof('main_proof_1.json', 'main.c', 'c', 'x')],
      unreadableProofPaths: ['main_proof.json'],
      sources: [source('main.c', 'x'), source('main_1.c', 'x')],
    });
    expect(report.pairs[0]?.status).toBe('ambiguous');
    expect(submissionSeverity(report, report.pairs[0]!)).toBe('failure');
  });

  it('marks a proof ambiguous when the number sequence has a gap (a proof was removed)', () => {
    const report = matchSubmissionSources({
      proofs: [proof('main_proof_2.json', 'main.c', 'c', 'x')],
      sources: [source('main_2.c', 'x')],
    });
    expect(report.pairs[0]?.status).toBe('ambiguous');
  });

  it('keeps the groups independent: a broken proof of one name does not affect another name', () => {
    const report = matchSubmissionSources({
      proofs: [proof('b_proof.json', 'b.c', 'c', 'x')],
      unreadableProofPaths: ['a_proof.json'],
      sources: [source('b.c', 'x')],
    });
    expect(report.pairs[0]?.status).toBe('match');
  });

  it('resolves names per folder so sub/main_proof.json pairs with sub/main.c', () => {
    const report = matchSubmissionSources({
      proofs: [proof('sub/main_proof.json', 'main.c', 'c', 'x')],
      sources: [source('sub/main.c', 'x'), source('main.c', 'other')],
    });
    expect(statuses(report)).toEqual({ 'sub/main_proof.json': 'match' });
    expect(report.orphanSources).toEqual(['main.c']);
  });

  it('treats a proof without a string filename or content as uncheckable, failing only when sources exist', () => {
    const noSources = matchSubmissionSources({
      proofs: [{ path: 'a_proof.json', filename: undefined, language: 'c', content: undefined }],
      sources: [],
    });
    expect(noSources.pairs[0]?.status).toBe('uncheckable');
    expect(submissionSeverity(noSources, noSources.pairs[0]!)).toBe('warning');

    const withSource = matchSubmissionSources({
      proofs: [{ path: 'a_proof.json', filename: undefined, language: 'c', content: undefined }],
      sources: [source('a.c', 'THIS IS NOT THE VERIFIED CONTENT')],
    });
    expect(submissionSeverity(withSource, withSource.pairs[0]!)).toBe('failure');
  });

  it('uses the txt extension for a self-reported language outside the table', () => {
    const report = matchSubmissionSources({
      proofs: [proof('a_proof.json', 'a', 'cobol', 'x')],
      sources: [source('a.txt', 'x')],
    });
    expect(report.pairs[0]?.status).toBe('match');
  });
});

describe('submissionEntryFilter (#1182)', () => {
  /** `paths` のうち、提出物として読むもの */
  const selected = (paths: readonly string[]): string[] => paths.filter(submissionEntryFilter(paths));

  it('keeps every name that does not start with a dot, wherever it is', () => {
    const paths = [
      'main.c',
      'notes.md',
      'x.json',
      'logo.png',
      'screenshots/manifest.json',
      '__MACOSX/a.c',
      '.git/HEAD',
    ];
    expect(selected(paths)).toEqual(paths);
  });

  it('keeps a name starting with a dot only for a proof and for a source that a proof in the same folder can name', () => {
    expect(
      selected([
        '.draft_proof.json',
        '.draft_proof_1.json',
        '.draft.c',
        '.draft_1.c',
        '.draft.h',
        '.draft.tar.py',
        // 対の proof が無い名前・ソースでも proof でもない名前
        '.other.c',
        '.drafts.c',
        '.draft.tar.gz.py',
        'sub/.draft.c',
        '.draft.json',
        '.draft.zip',
        '.DS_Store',
        '.gitignore',
      ])
    ).toEqual(['.draft_proof.json', '.draft_proof_1.json', '.draft.c', '.draft_1.c', '.draft.h', '.draft.tar.py']);
  });

  it('drops names starting with a dot under __MACOSX/ and screenshots/ even when they look like a proof and its source', () => {
    expect(
      selected([
        '__MACOSX/._a_proof.json',
        '__MACOSX/._a.c',
        'sub/__MACOSX/._a_proof.json',
        'screenshots/.a_proof.json',
      ])
    ).toEqual([]);
  });
});

describe('isAppleDoubleFile (#1182)', () => {
  const MAGIC = [0x00, 0x05, 0x16, 0x07];

  it.each([
    ['bytes', new Uint8Array([...MAGIC, 0x00, 0x02])],
    ['decoded text', new TextDecoder().decode(new Uint8Array([...MAGIC, 0x00, 0x02]))],
  ])('recognizes a macOS companion file from its %s', (_label, content) => {
    expect(isAppleDoubleFile('sub/._main_proof.json', content)).toBe(true);
  });

  it.each([
    ['a proof whose tab name starts with ._', '._x_proof.json', '{"proof":{}}'],
    ['an empty ._ file', '._x_proof.json', new Uint8Array()],
    ['the same bytes under a name without ._', '.x_proof.json', new Uint8Array(MAGIC)],
  ])('does not recognize %s', (_label, path, content) => {
    expect(isAppleDoubleFile(path, content)).toBe(false);
  });
});

describe('isSubmissionSourceEntry', () => {
  it.each([
    'main.c',
    'main_1.c',
    'sub/main.py',
    'notes.txt',
    'notes.md',
    'problem.md',
    'main_problem.txt',
    'main_problem_x.md',
    '.draft.c',
    'sub/.draft_1.h',
  ])('treats %s as a source candidate', (name) => {
    expect(isSubmissionSourceEntry(name)).toBe(true);
  });

  it.each([
    'main_proof.json',
    'tab-switches.json',
    'README.md',
    'README.ja.md',
    'main_problem.md',
    'main_problem_1.md',
    'sub/p1_problem_12.md',
    'P1_PROBLEM.MD',
    'screenshots/manifest.json',
    'screenshots/shot.png',
    'sub/screenshots/a.png',
    'attachments.json',
    'outputs/sum.c/result.txt',
    'outputs/sum.c/sub/log.c',
    'sub/outputs/main.c/out.txt',
    'folder/',
    '.DS_Store',
    '.gitignore',
    '.draft_problem.md',
    'logo.png',
  ])('does not treat %s as a source candidate', (name) => {
    expect(isSubmissionSourceEntry(name)).toBe(false);
  });
});

describe('problem statements bundled next to the proofs (#778)', () => {
  it('keeps every source name the export namer produces as a source candidate, even for tabs named like a problem', () => {
    const names = planExportFilenames([
      { filename: 'main_problem.c', language: 'c' },
      { filename: 'x_problem_1.py', language: 'python' },
      { filename: 'p_problem.md', language: 'plaintext' },
      { filename: 'notes.md', language: 'markdown' },
    ]);
    expect(names.map((n) => n.source).filter((s) => !isSubmissionSourceEntry(s))).toEqual([]);
  });

  it('does not report a bundled <base>_problem.md as an orphan source', () => {
    const paths = ['p1.c', 'p1_problem.md', 'p2.c', 'p2_problem.md'];
    const report = matchSubmissionSources({
      proofs: [proof('p1_proof.json', 'p1.c', 'c', 'a'), proof('p2_proof.json', 'p2.c', 'c', 'b')],
      sources: paths.filter(isSubmissionSourceEntry).map((p) => source(p, p.startsWith('p1') ? 'a' : 'b')),
    });
    expect(report.orphanSources).toEqual([]);
  });

  it('still reports a markdown file that is not a problem statement (notes.md) as an orphan source', () => {
    const paths = ['p1.c', 'p1_problem.md', 'notes.md'];
    const report = matchSubmissionSources({
      proofs: [proof('p1_proof.json', 'p1.c', 'c', 'a')],
      sources: paths.filter(isSubmissionSourceEntry).map((p) => source(p, 'a')),
    });
    expect(report.orphanSources).toEqual(['notes.md']);
  });
});

describe('C header tabs (#713)', () => {
  it('keeps the name of a C tab ending in .h without appending .c', () => {
    expect(withLanguageExtension('add.h', 'c')).toBe('add.h');
  });

  it('still appends the language extension to a .h tab of another language', () => {
    expect(withLanguageExtension('add.h', 'cpp')).toBe('add.h.cpp');
  });

  it('treats a C tab as a header only when at least one character precedes .h', () => {
    expect(
      [
        ['add.h', 'c'],
        ['.h', 'c'],
        ['add.H', 'c'],
        ['add.hpp', 'c'],
        ['add.h', 'cpp'],
      ].map(([filename, language]) => isCHeaderFilename(filename as string, language as string))
    ).toEqual([true, false, false, false, false]);
  });

  it('names the source of a header tab after the tab and numbers its proof after the .c tab of the same base', () => {
    expect(
      planExportFilenames([
        { filename: 'add.c', language: 'c' },
        { filename: 'add.h', language: 'c' },
      ])
    ).toEqual([
      { source: 'add.c', proof: 'add_proof.json', problem: 'add_problem.md' },
      { source: 'add.h', proof: 'add_proof_1.json', problem: 'add_problem_1.md' },
    ]);
  });

  it('pairs the proof of a C header tab with the bundled header source and leaves no orphan', () => {
    const report = matchSubmissionSources({
      proofs: [
        proof('add_proof.json', 'add.c', 'c', 'int add(int a, int b) { return a + b; }\n'),
        proof('add_proof_1.json', 'add.h', 'c', 'int add(int a, int b);\n'),
      ],
      sources: [
        source('add.c', 'int add(int a, int b) { return a + b; }\n'),
        source('add.h', 'int add(int a, int b);\n'),
      ],
    });
    expect([statuses(report), report.orphanSources]).toEqual([
      { 'add_proof.json': 'match', 'add_proof_1.json': 'match' },
      [],
    ]);
  });
});

describe('extractSubmissionSourcesFromZip', () => {
  it('returns the raw bytes of source entries, keeping a BOM that text decoding would drop', async () => {
    const zip = new JSZip();
    zip.file('a.c', new Uint8Array([0xef, 0xbb, 0xbf, 0x78]));
    zip.file('a_proof.json', '{}');
    zip.file('README.md', 'readme');
    zip.file('screenshots/s.png', 'png');
    const buf = (await zip.generateAsync({ type: 'uint8array' })).buffer as ArrayBuffer;

    const sources = await extractSubmissionSourcesFromZip(buf);

    expect(sources.map((s) => s.path)).toEqual(['a.c']);
    expect(Array.from(sources[0]!.bytes)).toEqual([0xef, 0xbb, 0xbf, 0x78]);
  });

  it('returns a source whose name starts with a dot only when a proof in the same folder can name it, and never a macOS companion file (#1182)', async () => {
    const appleDouble = new Uint8Array([0x00, 0x05, 0x16, 0x07, 0x00, 0x02]);
    const zip = new JSZip();
    for (const name of ['main', '.draft', '._x', 'sub/.draft']) zip.file(`${name}_proof.json`, '{}');
    for (const name of ['main.c', '.draft.c', '.draft_1.c', '._x.c', 'sub/.draft.py']) zip.file(name, 'x');
    // 対の proof が無い・ソースの名前ではない
    for (const name of ['.other.c', 'other/.draft.c', '.DS_Store', '.draft', '.draft.md']) zip.file(name, 'x');
    // macOS の付属ファイル。`._main.c` は `._main_proof.json` が並ぶと、名前だけではタブ `._main.c` のソースに見える
    for (const name of ['._main_proof.json', '._main.c', '._.draft.c', '__MACOSX/._main.c'])
      zip.file(name, appleDouble);

    const sources = await extractSubmissionSourcesFromZip(await zip.generateAsync({ type: 'arraybuffer' }));

    expect(sources.map((s) => s.path)).toEqual(['._x.c', '.draft.c', '.draft_1.c', 'main.c', 'sub/.draft.py']);
  });
});
