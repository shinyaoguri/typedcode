import { mkdtempSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { EditorApp, tamperFirstContentChange, writeZipVariant } from './helpers/app.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import {
  VerifyWebApp,
  expectWebCliParity,
  proofNames,
  typeAndExport,
  type VerifyFileState,
  type VerifyProofSummary,
  type VerifyVerdict,
} from './helpers/verifyWeb.js';

/**
 * verify Web の投入経路 (#590): 採点者が使う drag & drop とフォルダを開く操作で入れた proof が、
 * `#file-input` で入れたときと同じ結論 (data-* の状態契約) になる。
 *
 * 入れるのは無改ざんの ZIP と改ざんした ZIP の 2 つ (proof 名を分けて行を区別する)。経路が結論を
 * 変えないことを、通る proof と拒否される proof の両方で見る。`#file-input` の結論は verify-cli と
 * 突き合わせ (不変条件 6)、値そのもの (無改ざんは error でない・改ざんは error) も見る。
 *
 * 検証はすべて fast (`?mode=fast` / `--mode fast`。不変条件 4)。兄弟の verify-web-* と同じく、
 * 1 ファイルを肥大させない (#533)。
 *
 * 経路は案内パネル `#drop-zone` とサイドバーへの drag & drop、「フォルダを開く」の 3 つで、結論 (行・判定・`#queue-status`
 * の集約) を `#file-input` のときと比べる。drop は `DataTransfer` を積んだ DragEvent (`dropFiles`)、フォルダは
 * `showDirectoryPicker` だけを OPFS に作ったディレクトリのハンドルに差し替える (`openFolder`。走査・ZIP の展開・検証は本物)。
 * 検証がフォルダを開く処理の末尾より先に終わっても集約が残ること (#683) は、verify のユニット `folderStatusSummary.test.ts`
 * が開く処理の末尾を止めて固定する (監視が開いたときの一覧を基準にするようになり、ここで遅らせていた初期スナップショットが
 * 無くなった。#734)。
 */

interface Submission {
  clean: string;
  tampered: string;
  names: string[];
}

/** editor で 1 回 export し、無改ざん / 改ざんの 2 つの ZIP を作る (proof 名を分ける)。 */
async function exportSubmission(page: Page): Promise<Submission> {
  const zipPath = await typeAndExport(new EditorApp(page));
  const clean = await writeZipVariant(zipPath, { renameProof: 'clean', outName: 'clean.zip' });
  const tampered = await writeZipVariant(zipPath, {
    renameProof: 'tampered',
    mutateProof: tamperFirstContentChange,
    outName: 'tampered.zip',
  });
  const names = [...(await proofNames(clean)), ...(await proofNames(tampered))].sort();
  return { clean, tampered, names };
}

interface WebConclusion {
  files: VerifyFileState[];
  verdicts: VerifyVerdict[];
  summary: VerifyProofSummary | null;
}

/** 全行が確定した後の結論 (行の集合・proof ごとの判定・ステータスバーの集約)。 */
async function readConclusion(web: VerifyWebApp, names: string[], minItems: number): Promise<WebConclusion> {
  const files = await web.waitSettled(minItems);
  // ステータスバーは検証完了の次のタスクで更新される (proofSummary の doc)。
  await expect.poll(() => web.proofSummary()).toMatchObject({ total: names.length });
  return {
    files: [...files].sort((a, b) => a.filename.localeCompare(b.filename)),
    verdicts: await web.readVerdicts(names),
    summary: await web.proofSummary(),
  };
}

/** `#file-input` で 2 つを一度に入れたときの結論。verify-cli と突き合わせ、値そのものも見る。 */
async function fileInputConclusion(web: VerifyWebApp, sub: Submission): Promise<WebConclusion> {
  await web.open('fast');
  await web.addFiles([sub.clean, sub.tampered]);
  const conclusion = await readConclusion(web, sub.names, sub.names.length);

  for (const zip of [sub.clean, sub.tampered]) {
    const cli = runVerifyCliWithVerdicts(zip, ['--mode', 'fast']);
    const zipNames = await proofNames(zip);
    expectWebCliParity(
      conclusion.verdicts.filter((v) => zipNames.includes(v.filename)),
      cli
    );
  }
  expect(conclusion.summary).toEqual({ total: 2, passed: 1, failed: 1 });
  for (const v of conclusion.verdicts) {
    const tampered = v.filename.startsWith('tampered');
    expect(v.status === 'error', JSON.stringify(v)).toBe(tampered);
  }
  return conclusion;
}

test('drag & drop (案内パネルとサイドバー) で入れた proof は #file-input で入れたときと同じ状態契約になる', async ({
  page,
}) => {
  const sub = await exportSubmission(page);
  const web = new VerifyWebApp(page);
  const expected = await fileInputConclusion(web, sub);

  // 開き直すと何も入っていない状態から始まる (verify は入れたファイルを保存しない)。
  // 1 つ目は案内パネル、入れた後に出るサイドバーへ 2 つ目を落とす (人が続けて足すときの経路)。
  await web.open('fast');
  await web.dropFiles([sub.clean], 'drop-zone');
  await web.waitSettled(1);
  await web.dropFiles([sub.tampered], 'sidebar');
  const dropped = await readConclusion(web, sub.names, sub.names.length);

  expect(dropped).toEqual(expected);
});

test('フォルダを開いて入れた proof は #file-input で入れたときと同じ状態契約になる', async ({ page }) => {
  const sub = await exportSubmission(page);
  const web = new VerifyWebApp(page);
  const expected = await fileInputConclusion(web, sub);

  await web.open('fast');
  // ステータスバーの集約 (`#queue-status[data-proof-*]`) も比べる。検証が「フォルダを開いた」の知らせより先に終わる
  // 競合 (#683) は、ユニット (verify の `folderStatusSummary.test.ts`) が開く処理の末尾を止めて固定する。以前ここで
  // 遅らせていた監視の初期スナップショットは、監視が開いたときの一覧を基準にするようになって無くなった (#734)。
  await web.openFolder('submissions', [sub.clean, sub.tampered]);
  const opened = await readConclusion(web, sub.names, sub.names.length);

  expect(opened).toEqual(expected);
});

/**
 * #702: proof の名前 (`*_proof.json` / `*_proof_N.json`) なのに読めない JSON は、ZIP 以外の経路 (`#file-input` での
 * 単体投入・フォルダを開く) でも error の行になる (verify/AGENTS.md 不変条件 11 / #292)。名前の違う普通の JSON は
 * 平文 (success) のまま。editor の export は要らないので、壊れたファイルをその場で書いて入れる。
 */
const BROKEN_JSON: Record<string, string> = {
  'broken_proof.json': '{"proof":', // JSON として壊れている
  'empty_proof_1.json': '{}', // JSON だが proof 構造が無い (重複名の形)
  'settings.json': '{"tabSize":2}', // proof の名前でない普通の JSON
};
const BROKEN_JSON_EXPECTED = [
  { filename: 'broken_proof.json', status: 'error' },
  { filename: 'empty_proof_1.json', status: 'error' },
  { filename: 'settings.json', status: 'success' },
];

async function writeBrokenJson(): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), 'tc-e2e-broken-json-'));
  return Promise.all(
    Object.entries(BROKEN_JSON).map(async ([name, content]) => {
      const path = join(dir, name);
      await writeFile(path, content);
      return path;
    })
  );
}

function sortedStates(states: VerifyFileState[]): VerifyFileState[] {
  return [...states].sort((a, b) => a.filename.localeCompare(b.filename));
}

test('#702: #file-input で単体で入れた読めない *_proof.json は error の行になり、普通の JSON は平文のまま', async ({
  page,
}) => {
  const paths = await writeBrokenJson();
  const web = new VerifyWebApp(page);

  await web.open('fast');
  await web.addFiles(paths);

  expect(sortedStates(await web.waitSettled(paths.length))).toEqual(BROKEN_JSON_EXPECTED);
});

test('#702: フォルダを開いて入れた読めない *_proof.json は error の行になり、普通の JSON は平文のまま', async ({
  page,
}) => {
  const paths = await writeBrokenJson();
  const web = new VerifyWebApp(page);

  await web.open('fast');
  await web.openFolder('broken', paths);

  expect(sortedStates(await web.waitSettled(paths.length))).toEqual(BROKEN_JSON_EXPECTED);
});
