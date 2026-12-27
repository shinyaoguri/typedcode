import { expect, type Locator, type Page } from '@playwright/test';
import { BOOT_TIMEOUT_MS } from './app.js';

/**
 * `/author` (作問画面) を E2E から操作する足場 (#796)。
 *
 * ネイティブのフォルダのピッカーは Playwright で操作できないので、OPFS (`navigator.storage.getDirectory()`) に
 * 教材フォルダを作り、dev 限定フック `window.__tcTestAuthorWorkspace.openInPage` で実際の画面に開かせる
 * (packages/author/src/workspace/devWorkspaceHook.ts)。画面の状態は状態契約の `data-*` で読み、
 * 文書のテキストはフックの `document(path)` で読む (Monaco の表示は空白・折り返しで照合しにくい)。
 * 外部での変更は、テストが OPFS のファイルに直接書いて模擬する。
 *
 * 置くもの: OPFS に教材フォルダを作って画面に開かせる操作・OPFS のファイルを読む / 外部での変更を模擬して書く操作・
 * 画面の文書の状態 (`document(path)`)・エクスプローラーの項目 / エディタ群 / タブ / ダイアログの locator・
 * 解答例の確認のビュー・その木の行・指摘の locator (#1444)・試験の設定の欄と配布のビューの locator と操作 (ADR-1445)・ケースファイルのフォームの locator と `parseCasesText` (#798)。`parseCasesText` は dev サーバが配る editor の
 * `definitions.ts` をページの中で import し、画面と同じ parser でファイルを読む (dev サーバでだけ動く)。
 */

export interface AuthorDocumentState {
  path: string;
  savedText: string;
  text: string;
  dirty: boolean;
}

interface HookWindow {
  __tcTestAuthorWorkspace?: {
    openInPage(handle: FileSystemDirectoryHandle): Promise<string>;
    document(path: string): AuthorDocumentState | null;
  };
}

/** 2 問を置いた教材フォルダ (1 問目は本文と解答例、2 問目は本文だけ) */
export const TWO_PROBLEMS: Record<string, string> = {
  'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\nsolutions: [p1-解答.c]\n',
  'p1.md': '# 最大値\n\n数列の最大値を出力する。\n',
  'p1-解答.c': 'int main(void) { return 0; }\n',
  'p2.problem.yaml': 'format: tc-problem/1\nid: p2\ntitle: 合計\nstatement: p2.md\n',
  'p2.md': '# 合計\n',
};

export async function waitForAuthorHook(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as unknown as HookWindow).__tcTestAuthorWorkspace !== undefined, null, {
    timeout: BOOT_TIMEOUT_MS,
  });
}

/**
 * 作問画面 (`packages/author`) の URL。dev 設定 (playwright.config.ts) が `E2E_AUTHOR_URL` を置く。
 * author は editor とは別の dev サーバ (別のポート = 別の origin) で動くので、baseURL (editor) では開けない。
 * (dev では editor の `/author` が author の dev サーバへ 302 を返すが、spec は直接開く)
 */
export function authorUrl(): string {
  const url = process.env.E2E_AUTHOR_URL;
  if (!url) throw new Error('E2E_AUTHOR_URL is not set (playwright.config.ts sets it for the dev config)');
  return url;
}

/** 今のページが作問画面と同じ origin か (既に開いているなら開き直さない) */
function isOnAuthor(page: Page): boolean {
  try {
    return new URL(page.url()).origin === new URL(authorUrl()).origin;
  } catch {
    return false;
  }
}

/** `/author` の root (`#author-root`) */
export function authorRoot(page: Page): Locator {
  return page.locator('#author-root');
}

/** 作業画面になり、このフォルダを開いているのを待つ */
export async function waitForOpenFolder(page: Page, folder: string): Promise<void> {
  await expect(authorRoot(page)).toHaveAttribute('data-workspace-state', 'open', { timeout: BOOT_TIMEOUT_MS });
  await expect(authorRoot(page)).toHaveAttribute('data-folder-name', folder);
}

/** OPFS に教材フォルダを作り直して (サブフォルダも作る) 画面に開かせる */
export async function openAuthorFolder(page: Page, folder: string, files: Record<string, string>): Promise<void> {
  if (!isOnAuthor(page)) await page.goto(authorUrl());
  await waitForAuthorHook(page);
  await page.evaluate(
    async ({ folder, files }) => {
      const hook = (window as unknown as HookWindow).__tcTestAuthorWorkspace;
      if (!hook) throw new Error('hook missing');
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(folder, { recursive: true }).catch(() => undefined);
      const dir = await root.getDirectoryHandle(folder, { create: true });
      for (const [path, text] of Object.entries(files)) {
        const segments = path.split('/');
        let parent = dir;
        for (const segment of segments.slice(0, -1))
          parent = await parent.getDirectoryHandle(segment, { create: true });
        const file = await parent.getFileHandle(segments[segments.length - 1]!, { create: true });
        const writable = await file.createWritable();
        await writable.write(text);
        await writable.close();
      }
      await hook.openInPage(dir);
    },
    { folder, files }
  );
  await waitForOpenFolder(page, folder);
}

/** OPFS の教材フォルダのファイルを読む (無ければ null) */
export function readFolderFile(page: Page, folder: string, path: string): Promise<string | null> {
  return page.evaluate(
    async ({ folder, path }) => {
      try {
        let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder);
        const segments = path.split('/');
        for (const segment of segments.slice(0, -1)) dir = await dir.getDirectoryHandle(segment);
        const file = await (await dir.getFileHandle(segments[segments.length - 1]!)).getFile();
        return await file.text();
      } catch {
        return null;
      }
    },
    { folder, path }
  );
}

/** 画面の外 (別のエディタ・同期ソフト) での書き込みの代役 */
export async function writeFolderFileExternally(page: Page, folder: string, path: string, text: string): Promise<void> {
  await page.evaluate(
    async ({ folder, path, text }) => {
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder);
      const segments = path.split('/');
      for (const segment of segments.slice(0, -1)) dir = await dir.getDirectoryHandle(segment);
      const handle = await dir.getFileHandle(segments[segments.length - 1]!);
      const before = (await handle.getFile()).lastModified;
      // 読んだときと同じ lastModified にならないよう、時計が進むのを待ってから書く
      while (Date.now() <= before) await new Promise((resolve) => setTimeout(resolve, 5));
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
    },
    { folder, path, text }
  );
}

/** 画面が開いている文書の状態 */
export function documentState(page: Page, path: string): Promise<AuthorDocumentState | null> {
  return page.evaluate(
    (path) => (window as unknown as HookWindow).__tcTestAuthorWorkspace?.document(path) ?? null,
    path
  );
}

/** エクスプローラーの項目 */
export function explorerItem(page: Page, path: string, role?: string): Locator {
  const roleSelector = role ? `[data-role="${role}"]` : '';
  return page.locator(`#author-explorer [data-explorer-path="${path}"]${roleSelector}`);
}

/** エクスプローラーの問題の行のボタンを押す。ボタンは、行にポインタかフォーカスがある間だけ出る */
export async function clickProblemAction(page: Page, problemPath: string, action: string): Promise<void> {
  await explorerItem(page, problemPath, 'problem').hover();
  await page.locator(`#author-explorer [data-action="${action}"][data-problem-path="${problemPath}"]`).click();
}

/** エディタ群 */
export function editorGroup(page: Page, index: 0 | 1 = 0): Locator {
  return page.locator(`#author-groups [data-editor-group="${index}"]`);
}

/** タブ */
export function tab(page: Page, path: string, group: 0 | 1 = 0): Locator {
  return page.locator(`#author-groups .editor-tab[data-path="${path}"][data-group="${group}"]`);
}

/** エクスプローラーから文書を開き、群 0 のアクティブな文書になるのを待つ */
export async function openFromExplorer(page: Page, path: string, role?: string): Promise<void> {
  await explorerItem(page, path, role).click();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', path);
  await expect(editorGroup(page).locator('.view-lines')).toBeVisible();
}

/** 群 (既定は 0) のエディタの末尾に文字を足す (Monaco の自動補完を通さないよう insertText で入れる) */
export async function appendToEditor(page: Page, text: string, group: 0 | 1 = 0): Promise<void> {
  const editor = editorGroup(page, group).locator('.monaco-editor');
  await editor.locator('.view-lines').click();
  // 文書の末尾へ (Ctrl/Cmd+End は OS で割り当てが違うので、Monaco のコマンドに頼らず末尾の行をクリックしてから End)
  await editor.locator('.view-line').last().click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(text);
}

/** 開いているダイアログ (状態契約の data-dialog) */
export function dialog(page: Page, name: string): Locator {
  return page.locator(`.modal-overlay[data-dialog="${name}"]:not(.hidden)`);
}

// ============================================================================
// 検証 (#799)
// ============================================================================

/** 偽の検証の入口の対応表の 1 行 (packages/author/src/verification/fakeRunner.ts) */
export interface FakeVerificationEntry {
  filename: string;
  stdin?: string;
  outcome?: 'success' | 'runtime-error' | 'timeout' | 'unsupported';
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  hang?: boolean;
  /** 渡された入力ファイル (教材。#1256) のうち、この名前のものの中身を stdout にする。渡されていなければ runtime-error */
  stdoutFromInputFile?: string;
}

/** 偽の入口が呼ばれた 1 回。`inputFiles` は入力ファイル (教材) を渡されたときだけ持つ (名前の並び) */
export interface FakeVerificationCall {
  filename: string;
  stdin: string;
  inputFiles?: string[];
}

interface VerifyHookWindow {
  __tcTestAuthorWorkspace?: {
    setFakeVerification(entries: FakeVerificationEntry[] | null): void;
    fakeVerificationCalls(): FakeVerificationCall[];
  };
}

/** 最大値を求める解答例 2 つ (先頭要素で初期化する / 0 で初期化する誤り) とケース 2 つの問題 */
export const MAX_PROBLEM: Record<string, string> = {
  'max.problem.yaml':
    'format: tc-problem/1\nid: max\ntitle: 最大値\nstatement: max.md\nsolutions: [max-first.c, max-zero.c]\ncases: max.cases.yaml\n',
  'max.md': '# 最大値\n',
  'max-first.c': [
    '#include <stdio.h>',
    'int main(void) {',
    '  int n, x, max;',
    '  if (scanf("%d", &n) != 1 || n <= 0) return 1;',
    '  scanf("%d", &max);',
    '  for (int i = 1; i < n; i++) {',
    '    scanf("%d", &x);',
    '    if (x > max) max = x;',
    '  }',
    '  printf("%d\\n", max);',
    '  return 0;',
    '}',
    '',
  ].join('\n'),
  'max-zero.c': [
    '#include <stdio.h>',
    'int main(void) {',
    '  int n, x, max = 0;',
    '  if (scanf("%d", &n) != 1) return 1;',
    '  for (int i = 0; i < n; i++) {',
    '    scanf("%d", &x);',
    '    if (x > max) max = x;',
    '  }',
    '  printf("%d\\n", max);',
    '  return 0;',
    '}',
    '',
  ].join('\n'),
  'max.cases.yaml': [
    'format: tc-cases/1',
    'cases:',
    '  - name: 正の数',
    '    stdin: "3\\n1 8 4\\n"',
    '    stdout: "8\\n"',
    '  - name: 負の数だけ',
    '    stdin: "3\\n-5 -2 -8\\n"',
    '    stdout: "-2\\n"',
    '',
  ].join('\n'),
};

/** 偽の入口で MAX_PROBLEM を走らせたときの「実物どおり」の結果 (0 で初期化した解答だけ負の数で 0 を出す) */
export const MAX_FAKE_RESULTS: FakeVerificationEntry[] = [
  { filename: 'max-first.c', stdin: '3\n1 8 4\n', stdout: '8\n' },
  { filename: 'max-first.c', stdin: '3\n-5 -2 -8\n', stdout: '-2\n' },
  { filename: 'max-zero.c', stdin: '3\n1 8 4\n', stdout: '8\n' },
  { filename: 'max-zero.c', stdin: '3\n-5 -2 -8\n', stdout: '0\n' },
];

/** 検証の実行の入口を偽物にする (null で実物に戻す) */
export async function setFakeVerification(page: Page, entries: FakeVerificationEntry[] | null): Promise<void> {
  await page.evaluate((entries) => {
    const hook = (window as unknown as VerifyHookWindow).__tcTestAuthorWorkspace;
    if (!hook) throw new Error('hook missing');
    hook.setFakeVerification(entries);
  }, entries);
}

/** 偽物の入口が呼ばれた順の記録 */
export function fakeVerificationCalls(page: Page): Promise<FakeVerificationCall[]> {
  return page.evaluate(
    () => (window as unknown as VerifyHookWindow).__tcTestAuthorWorkspace?.fakeVerificationCalls() ?? []
  );
}

/** 検証のパネル */
export function verifyPanel(page: Page): Locator {
  return page.locator('#author-verify-panel');
}

/** 結果表のセル */
export function verifyCell(page: Page, solutionIndex: number, caseIndex: number): Locator {
  return verifyPanel(page).locator(
    `[data-verify-cell][data-solution-index="${solutionIndex}"][data-case-index="${caseIndex}"]`
  );
}

/** 結果表の全セルの判定 (行 = 解答例) */
export async function verifyVerdicts(page: Page): Promise<string[][]> {
  return verifyPanel(page)
    .locator('[data-verify-cell]')
    .evaluateAll((cells) => {
      const rows: string[][] = [];
      for (const cell of cells as HTMLElement[]) {
        const s = Number(cell.dataset.solutionIndex);
        const row = rows[s] ?? [];
        rows[s] = row;
        row[Number(cell.dataset.caseIndex)] = cell.dataset.verdict ?? '';
      }
      return rows;
    });
}

/** 確認の状態がそろう教材: 不一致のある問題・ケースの無い問題・一致する問題 (#1444) */
export const CHECK_PROBLEMS: Record<string, string> = {
  ...MAX_PROBLEM,
  'sum.problem.yaml': 'format: tc-problem/1\nid: sum\ntitle: 合計\nstatement: sum.md\nsolutions: [sum.c]\n',
  'sum.md': '# 合計\n',
  'sum.c': 'int main(void) { return 0; }\n',
  'twice.problem.yaml':
    'format: tc-problem/1\nid: twice\ntitle: 2倍\nstatement: twice.md\nsolutions: [twice.c]\ncases: twice.cases.yaml\n',
  'twice.md': '# 2倍\n',
  'twice.c': 'int main(void) { return 0; }\n',
  'twice.cases.yaml': 'format: tc-cases/1\ncases:\n  - { name: 正の数, stdin: "4", stdout: "8" }\n',
};

/** 偽の入口で CHECK_PROBLEMS を走らせた結果 (max-zero.c の 1 件だけが合わない) */
export const CHECK_RESULTS: FakeVerificationEntry[] = [
  ...MAX_FAKE_RESULTS,
  { filename: 'twice.c', stdin: '4', stdout: '8\n' },
];

/** 「解答例の確認」のビュー (#1444) */
export function checksView(page: Page): Locator {
  return page.locator('#author-checks');
}

/** 左端のバーで「解答例の確認」を出す */
export async function openChecksView(page: Page): Promise<void> {
  await page.locator('.activitybar [data-action="view-checks"]').click();
  await expect(checksView(page)).toBeVisible();
}

/** 確認のビューの木の問題の行 */
export function checkedProblem(page: Page, problemPath: string): Locator {
  return checksView(page).locator(`[data-check-item="problem"][data-problem-path="${problemPath}"]`);
}

/** 確認のビューの木のケースの行 */
export function checkedCase(page: Page, problemPath: string, solutionIndex: number, caseIndex: number): Locator {
  return checksView(page).locator(
    `[data-check-item="case"][data-problem-path="${problemPath}"][data-solution-index="${solutionIndex}"][data-case-index="${caseIndex}"]`
  );
}

/** 下のパネルの「指摘」の項目 */
export function findings(page: Page): Locator {
  return page.locator('#author-issues-panel [data-finding]');
}

/** 実行系のモジュール (「検証」と「実行」が初回に dynamic import する。#1381) の取得を失敗させる。dev サーバでだけ効く */
export async function blockCodeRuntime(page: Page): Promise<void> {
  await page.route(/\/code-runtime\/src\/(executors\/nonInteractive|execution|terminal)\//, (route) =>
    route.abort('failed')
  );
}

/** エクスプローラーの問題の「検証」を押す */
export async function startVerifyFromExplorer(page: Page, problemPath: string): Promise<void> {
  await clickProblemAction(page, problemPath, 'verify');
  await expect(verifyPanel(page)).toBeVisible();
  await expect(verifyPanel(page)).toHaveAttribute('data-problem-path', problemPath);
}

/** 選んだセルの差分の行 ([data-diff, 期待, 実際]) */
export async function verifyDiffRows(page: Page): Promise<string[][]> {
  return page
    .locator('#author-verify-detail [data-diff-line]')
    .evaluateAll((rows) =>
      (rows as HTMLElement[]).map((row) => [
        row.dataset.diff ?? '',
        row.querySelector('[data-diff-side="expected"]')?.textContent ?? '',
        row.querySelector('[data-diff-side="actual"]')?.textContent ?? '',
      ])
    );
}

/** 画面の外 (別のエディタ・エクスプローラー) での削除の代役 (#797) */
export async function deleteFolderFileExternally(page: Page, folder: string, path: string): Promise<void> {
  await page.evaluate(
    async ({ folder, path }) => {
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder);
      const segments = path.split('/');
      for (const segment of segments.slice(0, -1)) dir = await dir.getDirectoryHandle(segment);
      await dir.removeEntry(segments[segments.length - 1]!);
    },
    { folder, path }
  );
}

/** 群 0 の試験定義のフォーム (#797) */
export function examForm(page: Page): Locator {
  return editorGroup(page).locator('[data-exam-form]');
}

/** 試験の設定 (試験定義のフォーム) を、エクスプローラーから開く */
export async function openExamSettings(page: Page, examPath: string): Promise<void> {
  if (await page.locator('#author-explorer').isHidden()) {
    await page.locator('.activitybar [data-action="view-explorer"]').click();
  }
  await explorerItem(page, examPath, 'exam').click();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', examPath);
  await expect(examForm(page)).toHaveAttribute('data-state', 'ok');
}

/** 試験の設定の欄 (`[data-field]`) */
export function examField(page: Page, field: string): Locator {
  return examForm(page).locator(`[data-field="${field}"]`);
}

/** 未保存の文書をすべて保存し、未保存が無くなるのを待つ */
export async function saveAllDocuments(page: Page): Promise<void> {
  await page.locator('#author-save-all-btn').click();
  await expect(authorRoot(page)).toHaveAttribute('data-dirty-count', '0');
}

/** 配布のビュー (ADR-1445) */
export function exportView(page: Page): Locator {
  return page.locator('#author-export');
}

/** 左端のバーで配布のビューを出す */
export async function openExportView(page: Page): Promise<void> {
  if (await exportView(page).isHidden()) await page.locator('.activitybar [data-action="view-export"]').click();
  await expect(exportView(page)).toBeVisible();
}

/** 配布のビューの一覧の行 */
export function exportEntry(page: Page, examPath: string): Locator {
  return exportView(page).locator(`[data-export-path="${examPath}"]`);
}

/** 配布のビューの、書き出せない理由 (`reason` を省くと全部) */
export function exportReasons(page: Page, reason?: string): Locator {
  return exportView(page).locator(reason ? `[data-export-reason="${reason}"]` : '[data-export-reason]');
}

interface PickerHookWindow {
  __tcTestAuthorWorkspace?: {
    openInPage(handle: FileSystemDirectoryHandle): Promise<string>;
    setNextPickedDirectory(handle: FileSystemDirectoryHandle | null): void;
  };
}

/** OPFS にフォルダを作り直してファイルを置く (画面には開かない。コピー先など。#800) */
export async function createOpfsFolder(page: Page, folder: string, files: Record<string, string>): Promise<void> {
  await page.evaluate(
    async ({ folder, files }) => {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(folder, { recursive: true }).catch(() => undefined);
      const dir = await root.getDirectoryHandle(folder, { create: true });
      for (const [path, text] of Object.entries(files)) {
        const segments = path.split('/');
        let parent = dir;
        for (const segment of segments.slice(0, -1))
          parent = await parent.getDirectoryHandle(segment, { create: true });
        const file = await parent.getFileHandle(segments[segments.length - 1]!, { create: true });
        const writable = await file.createWritable();
        await writable.write(text);
        await writable.close();
      }
    },
    { folder, files }
  );
}

/** OPFS のフォルダのファイルの一覧 (サブフォルダを含む相対パス、辞書順。#800) */
export function listFolderFiles(page: Page, folder: string): Promise<string[]> {
  return page.evaluate(async (folder) => {
    const paths: string[] = [];
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
      for await (const entry of dir.values()) {
        if (entry.kind === 'directory') await walk(entry as FileSystemDirectoryHandle, `${prefix}${entry.name}/`);
        else paths.push(`${prefix}${entry.name}`);
      }
    };
    await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle(folder), '');
    return paths.sort();
  }, folder);
}

/** 画面が次に開くフォルダのピッカーの結果を、OPFS のこのフォルダに差し替える (dev フック。#800) */
export async function setNextPickedFolder(page: Page, folder: string): Promise<void> {
  await page.evaluate(async (folder) => {
    const hook = (window as unknown as PickerHookWindow).__tcTestAuthorWorkspace;
    if (!hook) throw new Error('hook missing');
    hook.setNextPickedDirectory(await (await navigator.storage.getDirectory()).getDirectoryHandle(folder));
  }, folder);
}

/** OPFS に既にあるフォルダを、作り直さずに画面に開かせる (#800) */
export async function openExistingFolder(page: Page, folder: string): Promise<void> {
  await page.evaluate(async (folder) => {
    const hook = (window as unknown as PickerHookWindow).__tcTestAuthorWorkspace;
    if (!hook) throw new Error('hook missing');
    await hook.openInPage(await (await navigator.storage.getDirectory()).getDirectoryHandle(folder));
  }, folder);
  await waitForOpenFolder(page, folder);
}

/** 群 0 のケースファイルのフォーム (#798) */
export function casesForm(page: Page): Locator {
  return editorGroup(page).locator('[data-cases-form]');
}

/** ケースファイルのフォームの一覧の名前 (並び順) */
export function caseNames(page: Page): Promise<string[]> {
  return casesForm(page)
    .locator('[data-case-index]')
    .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.caseName ?? ''));
}

export interface ParsedCase {
  name: string;
  stdin: string;
  stdout: string;
  public: boolean;
  match: string;
}

/**
 * ケースファイルのテキストを、画面と同じ parser (`workspace/definitions.ts` (author) の `parseCasesDefinition`) で読む
 * (#798)。e2e は yaml を依存に持たないので、dev サーバが配る author のモジュールをページの中で import する。読めなければ例外
 */
export async function parseCasesText(page: Page, text: string): Promise<ParsedCase[]> {
  const result = (await page.evaluate(
    `import('/src/workspace/definitions.ts').then((m) => m.parseCasesDefinition(${JSON.stringify(text)}))`
  )) as { ok: true; value: ParsedCase[] } | { ok: false; issues: unknown };
  if (!result.ok) throw new Error(`cases file is not readable: ${JSON.stringify(result.issues)}`);
  return result.value;
}

/** フォームの採用した問題の行の、問題定義のパス (出題順) */
export function adoptedProblems(page: Page): Promise<string[]> {
  return examForm(page)
    .locator('[data-exam-problem]')
    .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.examProblem ?? ''));
}
