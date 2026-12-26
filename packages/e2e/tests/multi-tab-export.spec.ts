import { test, expect, type Page } from '@playwright/test';
import { compareProofVerdicts } from '../scripts/proof-verdicts.mjs';
import {
  EditorApp,
  listProofEntries,
  listZipEntries,
  readZipEntryText,
  tamperFirstContentChange,
  writeZipVariant,
} from './helpers/app.js';
import { runVerifyCliWithResult, runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp, expectWebCliParity } from './helpers/verifyWeb.js';

/**
 * シナリオ9: 複数タブで打鍵 → 全タブ ZIP export → verify-cli が ZIP 内の
 * 全 proof を検証。マルチタブのエクスポート結線と CLI の ZIP 一括検証を担保する。
 *
 * 「全 proof」は ZIP 内の proof のパスと `--result-json` の filename を多重集合で突き合わせて確かめる (#1076)。
 * `allPassed` は返った判定しか見ないので、CLI が 1 件しか判定しなくても、同じ proof の判定を重ねても通ってしまう。
 */
test('casual: 複数タブを ZIP export → CLI が全 proof を検証', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();

  await app.typeCode('let first = 1;\n');
  await app.addTab();
  await app.typeCode('let second = 2;\n');

  const zipPath = await app.exportAllTabs();

  // ZIP に 2 つの proof が入っている。
  const entries = await listProofEntries(zipPath);
  expect(entries.length).toBe(2);

  expectEveryProofVerified(zipPath, entries);
});

/**
 * 同名のタブ 2 つ (#1091): 2 つ目の proof は番号付きの `<name>_proof_1.json` になる (shared の `planExportFilenames`)。
 * `listProofEntries` がそれも proof として数え、CLI が 2 つとも 1 つずつ判定したことを照合する。名前が
 * `_proof.json` で終わるエントリだけを数えていたころは、番号付きの proof が照合から外れ、CLI がその判定を
 * 落としても気づけなかった。
 */
test('casual: 同名の 2 タブを ZIP export → 番号付きの proof も CLI が検証する', async ({ page }) => {
  const zipPath = await exportSameNameTabs(new EditorApp(page));

  // 番号の付いた 2 つ目の proof も数える。
  const entries = await listProofEntries(zipPath);
  expect([...entries].sort()).toEqual(['main_proof.json', 'main_proof_1.json']);

  expectEveryProofVerified(zipPath, entries);
});

/**
 * 同名のタブ 2 つの ZIP の書き換え (#1108): `writeZipVariant` の `renameProof` は番号を保って改名し
 * (`main_proof_1.json` → `renamed_proof_1.json`)、`mutateProof` は番号付きの proof も書き換える。2 つの proof を
 * verify-cli が両方とも拒否することで、両方に改ざんが入ったことを見る。以前の `writeZipVariant` は名前が
 * `_proof.json` で終わるエントリだけを書き換え、番号付きの proof は改名も改ざんもせずにそのまま残していた。
 */
test('casual: 同名の 2 タブの ZIP を writeZipVariant で改名・改ざんすると、番号を保って改名され CLI が 2 件とも拒否する', async ({
  page,
}) => {
  const zipPath = await exportSameNameTabs(new EditorApp(page));

  const variant = await writeZipVariant(zipPath, { renameProof: 'renamed', mutateProof: tamperFirstContentChange });
  const entries = await listProofEntries(variant);
  expect([...entries].sort()).toEqual(['renamed_proof.json', 'renamed_proof_1.json']);

  // 改ざんした proof は exit 1 で拒否する (負のオラクル)。
  const result = runVerifyCliWithResult(variant, ['--mode', 'fast']);
  const output = result.stdout + result.stderr;
  expect(result.exitCode, `tampered proofs must be rejected\n${output}`).toBe(1);
  // 2 つとも判定が返り、2 つとも無効 (片方だけを書き換えていれば failed は 1 件になる)。
  expect(
    compareProofVerdicts(entries, result.results),
    `both renamed proofs are judged and rejected\n${output}`
  ).toEqual({
    missing: [],
    unexpected: [],
    failed: ['renamed_proof.json', 'renamed_proof_1.json'],
  });
  // どちらも改ざんで落ちる (改名で読めなくなったのではない)。落ちる層は verify-cli の `failedCheck`。
  expect(result.results.map((r) => [r.filename, r.failedCheck]).sort(), output).toEqual([
    ['renamed_proof.json', 'metadata'],
    ['renamed_proof_1.json', 'metadata'],
  ]);
});

/**
 * 自動で付ける番号が別のタブの実名と重なる 3 タブ (#1180): `main.c` が 2 つと `main_1.c`。以前は 2 つ目の `main.c` も
 * `main_1.c` という名前で書かれ、どちらかのソースが ZIP から消えて、CLI と検証 Web は 2 件を照合できなかった。
 * 3 タブのソースが内容ごと残り、CLI も Web も 3 件とも自分のソースと照合できることを、`main_1.c` の位置を変えた 2 順序で見る。
 */
const COLLIDING_TABS = [
  {
    order: 'main_1.c が最後',
    names: ['main', 'main', 'main_1'],
    sources: { 'main.c': 'a', 'main_2.c': 'b', 'main_1.c': 'c' },
  },
  {
    order: 'main_1.c が先頭',
    names: ['main_1', 'main', 'main'],
    sources: { 'main_1.c': 'a', 'main.c': 'b', 'main_2.c': 'c' },
  },
] as const;

for (const { order, names, sources } of COLLIDING_TABS) {
  test(`casual: 番号が別のタブの名前と重なる 3 タブ (${order}) でも、全ソースが ZIP に残り CLI と検証 Web が照合できる`, async ({
    page,
  }) => {
    await expectEverySourcePaired(page, names, sources, ['main_1_proof.json', 'main_proof.json', 'main_proof_1.json']);
  });
}

/**
 * 区切り文字を含む名前・`..` で始まる名前の 4 タブ (#1220)。以前は `a/main.c` や `../main.c` という項目名で書かれ、CLI と
 * 検証 Web は「ソースが無い」「どの証明にも対応しないソースがある」と言った。`a/main`・`a\\main`・`a_main` は
 * 直した後の名前が重なるので、番号が付いて全部残ることも同じ ZIP で見る。
 */
test('casual: a/main・../main・a\\main・a_main の 4 タブを、パスにならない名前で ZIP に残し CLI と検証 Web が照合できる', async ({
  page,
}) => {
  await expectEverySourcePaired(
    page,
    ['a/main', '../main', 'a\\main', 'a_main'],
    { 'a_main.c': 'a', '__main.c': 'b', 'a_main_1.c': 'c', 'a_main_2.c': 'd' },
    ['__main_proof.json', 'a_main_proof.json', 'a_main_proof_1.json', 'a_main_proof_2.json']
  );
});

/** ZIP に答案と一緒に入る付属ファイル (検証 Web は平文の行として出す) */
const BUNDLED = /^(README(\.ja)?\.md|tab-switches\.json)$/;

/**
 * 名前が先頭ドットのタブ (#1182)。以前は、検証 Web が `.draft.c` の答案を隠しファイルとして一覧に出さず、CLI は ZIP に
 * あるソースを欠落と言った。書き出したままの ZIP と、`.draft.c` だけを差し替えて管理ファイルを足した ZIP の両方で、
 * Web と CLI が同じ 2 件を挙げ、同じ照合の結果を出すことを見る。
 */
test('casual: main.c と .draft.c の 2 タブを、CLI も検証 Web も 2 件とも挙げて自分のソースと照合する', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int a;');
  await app.addTab();
  await app.typeCode('int b;');
  for (const [i, tab] of (await app.tabs()).entries()) await app.renameTab(tab.id, ['main.c', '.draft.c'][i]!);

  const zipPath = await app.exportAllTabs();
  const proofs = ['.draft_proof.json', 'main_proof.json'];
  expect([...(await listProofEntries(zipPath))].sort()).toEqual(proofs);
  expect(await readZipEntryText(zipPath, '.draft.c')).toBe('int b;');
  const replaced = await writeZipVariant(zipPath, {
    extraEntries: {
      '.draft.c': 'int x;',
      '.DS_Store': 'Bud1',
      '__MACOSX/._main_proof.json': '\u0000\u0005\u0016\u0007',
    },
    outName: 'replaced.zip',
  });

  const web = new VerifyWebApp(page);
  for (const { zip, exitCode, draft } of [
    { zip: zipPath, exitCode: 0, draft: { source: 'MATCH', status: 'success' } },
    { zip: replaced, exitCode: 1, draft: { source: 'MISMATCH', status: 'error' } },
  ]) {
    const cli = runVerifyCliWithVerdicts(zip, ['--mode', 'fast']);
    expect(cli.exitCode, cli.stdout + cli.stderr).toBe(exitCode);
    expect(cli.verdicts.map((v) => v.filename).sort()).toEqual(proofs);
    // stdout のまま残す理由: 同梱ソースとの照合の結果は、人向け出力の `Source:` 行にしか無い (上の #1180 と同じ)。
    expect([...cli.stdout.matchAll(/^Source:\s+(\S+)\s+(\S+)/gm)].map((m) => `${m[1]} ${m[2]}`).sort()).toEqual([
      `.draft.c ${draft.source}`,
      'main.c MATCH',
    ]);

    await web.open('fast');
    const states = await web.load([zip]);
    expect(
      Object.fromEntries(states.filter((s) => !BUNDLED.test(s.filename)).map((s) => [s.filename, s.status])),
      JSON.stringify(states)
    ).toEqual({
      '.draft_proof.json': draft.status === 'error' ? 'error' : expect.stringMatching(/^(success|noted|warning)$/),
      '.draft.c': draft.status,
      'main_proof.json': expect.stringMatching(/^(success|noted|warning)$/),
      'main.c': 'success',
    });
    expectWebCliParity(await web.readVerdicts(proofs), cli);
  }
});

/**
 * casual で `names` の名前のタブに 1 文字ずつ (`a` から順に) 打って書き出し、ZIP のソース (`sources`。名前 → 内容) と proof
 * (`proofs`。昇順) がちょうどその名前で入り、CLI と検証 Web が全部を自分の proof と照合できることを確かめる。
 */
async function expectEverySourcePaired(
  page: Page,
  names: readonly string[],
  sources: Readonly<Record<string, string>>,
  proofs: readonly string[]
): Promise<void> {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  for (const i of names.keys()) {
    if (i > 0) await app.addTab();
    await app.typeCode('abcdef'[i]!);
  }
  for (const [i, tab] of (await app.tabs()).entries()) await app.renameTab(tab.id, names[i]!);
  expect((await app.tabs()).map((t) => t.filename)).toEqual(names.map((name) => `${name}.c`));

  const zipPath = await app.exportAllTabs();

  const sourceNames = (await listZipEntries(zipPath)).filter((name) => name.endsWith('.c'));
  const contents = await Promise.all(
    sourceNames.map(async (name) => [name, await readZipEntryText(zipPath, name)] as const)
  );
  expect(Object.fromEntries(contents)).toEqual(sources);
  expect([...(await listProofEntries(zipPath))].sort()).toEqual(proofs);

  const cli = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  // stdout のまま残す理由: 同梱ソースとの照合の結果は、人向け出力の `Source:` 行にしか無い (verify-web-submission.spec.ts と同じ)。
  const matched = [...cli.stdout.matchAll(/^Source:\s+(\S+)\s+MATCH/gm)].map((m) => m[1]);
  expect(matched.sort(), cli.stdout).toEqual(Object.keys(sources).sort());
  expect(cli.stdout).not.toContain('not matched to any proof');

  const web = new VerifyWebApp(page);
  await web.open('fast');
  const states = await web.load([zipPath]);
  // ソースの行は、照合できなければ error (不一致) か warning (どの proof の対でもない) になる。
  expect(
    Object.fromEntries(states.filter((s) => s.filename in sources).map((s) => [s.filename, s.status])),
    JSON.stringify(states)
  ).toEqual(Object.fromEntries(Object.keys(sources).map((name) => [name, 'success'])));
  const verdicts = [];
  for (const proof of proofs) {
    verdicts.push(...(await web.readVerdicts([proof])));
    // 提出物の照合が通らなかった proof には `source` の issue が付く。
    expect((await web.trustIssues()).filter((issue) => issue.component === 'source')).toEqual([]);
  }
  expectWebCliParity(verdicts, cli);
}

/** casual で 2 タブに打鍵し、両方を `main` (`main.c`) に改名して全タブ ZIP を export する。保存パスを返す。 */
async function exportSameNameTabs(app: EditorApp): Promise<string> {
  await app.openCasualFresh();

  await app.typeCode('let first = 1;\n');
  await app.addTab();
  await app.typeCode('let second = 2;\n');

  // 2 つのタブを同じ名前にする (エディタは同名を拒まない)。
  const [first, second] = await app.tabs();
  await app.renameTab(second!.id, 'main');
  await app.renameTab(first!.id, 'main');
  expect((await app.tabs()).map((t) => t.filename)).toEqual(['main.c', 'main.c']);

  return app.exportAllTabs();
}

/** CLI (fast) が ZIP を exit 0 で通し、`entries` の各 proof にちょうど 1 つずつ有効な判定を返したことを確かめる。 */
function expectEveryProofVerified(zipPath: string, entries: readonly string[]): void {
  // CLI は ZIP を直接受け取り、全 proof を検証して exit 0。
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  const output = result.stdout + result.stderr;
  expect(result.passed, output).toBe(true);
  // ZIP 内の各 proof にちょうど 1 つずつ判定が返り、どれも有効 (欠落・重複・ZIP に無い名前・無効の判定が無い)。
  expect(
    compareProofVerdicts(entries, result.results),
    `every proof in the ZIP gets exactly one passing verdict\n${output}`
  ).toEqual({ missing: [], unexpected: [], failed: [] });
}
