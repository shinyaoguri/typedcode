import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import JSZip from 'jszip';
import {
  type CodeExecutionSource,
  extractSubmissionSourcesFromZip,
  isProofExportFilename,
  matchSubmissionSources,
} from '@typedcode/shared';
import type { EditorApp, ProofEvent } from './app.js';
import { replaceCode } from './cExecution.js';
import { showTerminal } from './runArgs.js';

/**
 * 一緒にコンパイルするファイル (#713) のボタン (`#program-sources-btn`) とダイアログ (`[data-dialog="program-sources"]`)
 * の操作と、名前を付けた C のタブを作る手順。状態は状態契約 (`data-program-sources-count` /
 * `data-program-sources-supported`、ダイアログの `data-entry-tab-id` と `input[type="checkbox"][data-tab-id]`) で読み、
 * 翻訳テキストに依存しない。export の ZIP の実行の start の `sources` を、各要素のチェーンの根で ZIP の中のソースに
 * 引き直す手順 (`runSourcesInZip`) も持つ。
 */

export const PROGRAM_SOURCES_BUTTON = '#program-sources-btn';
export const PROGRAM_SOURCES_DIALOG = '[data-dialog="program-sources"]:not(.hidden)';

/** ダイアログの候補 1 つ (表示順) */
export interface ProgramSourceCandidate {
  tabId: string;
  /** 候補の名前 (ファイル名は翻訳されないので文字のまま読む) */
  name: string;
  checked: boolean;
}

/** アクティブなタブの id */
export async function activeTabId(app: EditorApp): Promise<string> {
  const active = (await app.tabs()).find((tab) => tab.active);
  if (!active) throw new Error('no active tab');
  return active.id;
}

/**
 * 新しいタブ (言語は C) を作り、`name` に改名して `code` を入れる。作ったタブの id を返す。
 * 改名は `data-filename` が `name` になるまで待つ (`add.h` はヘッダとして名前のまま)
 */
export async function addNamedTab(app: EditorApp, name: string, code: string): Promise<string> {
  await app.addTab();
  const id = await activeTabId(app);
  await nameActiveTab(app, id, name, code);
  return id;
}

/** タブ `id` (アクティブなタブ) を `name` に改名して `code` を入れる */
export async function nameActiveTab(app: EditorApp, id: string, name: string, code: string): Promise<void> {
  await app.renameTab(id, name);
  await expect.poll(async () => (await app.tabs()).find((tab) => tab.id === id)?.filename).toBe(name);
  await replaceCode(app, code);
}

/** タブ `id` に切り替えて中身を `code` にする */
export async function setTabCode(app: EditorApp, id: string, code: string): Promise<void> {
  await app.switchToTab(id);
  await replaceCode(app, code);
}

/** アクティブなタブに選んであるタブのうち、今あって C のタブの数 (`data-program-sources-count`) */
export function programSourcesCount(page: Page): Promise<string | null> {
  return page.locator(PROGRAM_SOURCES_BUTTON).getAttribute('data-program-sources-count');
}

export async function openProgramSourcesDialog(page: Page): Promise<void> {
  await showTerminal(page);
  await page.locator(PROGRAM_SOURCES_BUTTON).click();
  await expect(page.locator(PROGRAM_SOURCES_DIALOG)).toBeVisible();
}

/** 開いているダイアログの候補 (表示順) */
export function programSourceCandidates(page: Page): Promise<ProgramSourceCandidate[]> {
  return page.locator(`${PROGRAM_SOURCES_DIALOG} input[type="checkbox"][data-tab-id]`).evaluateAll((els) =>
    (els as HTMLInputElement[]).map((el) => ({
      tabId: el.dataset.tabId ?? '',
      name: (el.closest('label')?.textContent ?? '').trim(),
      checked: el.checked,
    }))
  );
}

export async function closeProgramSourcesDialog(page: Page, action: 'save' | 'cancel'): Promise<void> {
  await page.locator(`${PROGRAM_SOURCES_DIALOG} [data-action="${action}"]`).click();
  await expect(page.locator(PROGRAM_SOURCES_DIALOG)).toHaveCount(0);
}

/**
 * アクティブなタブ (入口) と一緒にコンパイルするタブを `tabIds` だけにして保存する (ほかの候補は外す)。
 * 保存の後、ボタンの数が選んだ数になるまで待つ
 */
export async function saveProgramSources(page: Page, tabIds: readonly string[]): Promise<void> {
  await openProgramSourcesDialog(page);
  const boxes = page.locator(`${PROGRAM_SOURCES_DIALOG} input[type="checkbox"][data-tab-id]`);
  for (const box of await boxes.all()) {
    const id = await box.getAttribute('data-tab-id');
    await box.setChecked(id !== null && tabIds.includes(id));
  }
  await closeProgramSourcesDialog(page, 'save');
  await expect(page.locator(PROGRAM_SOURCES_BUTTON)).toHaveAttribute(
    'data-program-sources-count',
    String(tabIds.length)
  );
}

/** export の ZIP の実行 1 つ (`codeExecution` の start) の `sources` (#713) を、ZIP の中で引き直したもの */
export interface ZipRunSources {
  /** 記録された名前 (sandbox に置いた名前。入口が先頭)。同じ名前の集合が 2 つあれば、どちらの実行も同じ名前になる */
  paths: string[];
  /**
   * 各要素の `chainRoot` と `typingProofData.initialEventChainHash` が一致する ZIP の中の proof の、対のソースの名前
   * (提出物の照合 #293 = shared の `matchSubmissionSources` で `match` のもの)。根が無い・当たる proof が無い・
   * 対のソースが一致しない要素は null
   */
  zipSources: (string | null)[];
}

/** export した proof のうち、ここで読む部分 (自己申告の欄は照合に unknown のまま渡す) */
interface ExportedProofJson {
  filename?: unknown;
  language?: unknown;
  content?: unknown;
  typingProofData?: { initialEventChainHash?: unknown };
  proof?: { events?: ProofEvent[] };
}

/**
 * export の ZIP の各 proof に記録された C の複数ソースの実行 (#713) の start の `sources` を、ZIP のソースに引き直す。
 * 返り値は、start を持つ proof の対のソースの名前 (照合で一致しなければ proof のパス) → その proof の start ごとの結果
 * (記録順)。`sources` の無い start (単一ファイルの実行) は数えない
 */
export async function runSourcesInZip(zipPath: string): Promise<Record<string, ZipRunSources[]>> {
  const file = await readFile(zipPath);
  const bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
  const zip = await JSZip.loadAsync(bytes);
  const proofs = await Promise.all(
    Object.keys(zip.files)
      .filter(isProofExportFilename)
      .map(async (path) => ({ path, json: JSON.parse(await zip.files[path]!.async('string')) as ExportedProofJson }))
  );
  const report = matchSubmissionSources({
    proofs: proofs.map(({ path, json }) => ({
      path,
      filename: json.filename,
      language: json.language,
      content: json.content,
    })),
    sources: await extractSubmissionSourcesFromZip(bytes),
  });
  const sourceOfProof = new Map(
    report.pairs.flatMap((pair) =>
      pair.status === 'match' && pair.expectedSource ? [[pair.proofPath, pair.expectedSource] as const] : []
    )
  );
  const sourceOfRoot = new Map<unknown, string | null>(
    proofs.map(({ path, json }) => [json.typingProofData?.initialEventChainHash, sourceOfProof.get(path) ?? null])
  );

  const result: Record<string, ZipRunSources[]> = {};
  for (const { path, json } of proofs) {
    const runs = (json.proof?.events ?? []).flatMap((event) => {
      const data = event.data as { phase?: string; sources?: CodeExecutionSource[] } | null | undefined;
      if (event.type !== 'codeExecution' || data?.phase !== 'start' || !Array.isArray(data.sources)) return [];
      return [
        {
          paths: data.sources.map((source) => source.path),
          zipSources: data.sources.map((source) =>
            source.chainRoot === undefined ? null : (sourceOfRoot.get(source.chainRoot) ?? null)
          ),
        },
      ];
    });
    if (runs.length > 0) result[sourceOfProof.get(path) ?? path] = runs;
  }
  return result;
}
