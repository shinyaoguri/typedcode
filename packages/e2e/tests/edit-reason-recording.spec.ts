import { test, expect } from '@playwright/test';
import { EditorApp, readProofEvents } from './helpers/app.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * typing-proof@2 の `contentChange` に、編集の原因 `edit.kind` と番号 `edit.group` が残る (#1143、ADR-0069 の決定 2)。
 *
 * 操作ごとに Monaco が出す生の値は monaco-edit-reasons.spec.ts が、値から `kind` への対応は editor の `editReason.test.ts` が
 * 固定している。ここでは、それが実エディタから証明まで届き、verify-cli (fast) を通ることを、代表の操作で確かめる。
 * 検索・置換は find-replace-recording.spec.ts。
 */

const CLIPBOARD_MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

interface RecordedChange {
  kind: string;
  group: number;
  data: unknown;
  inputType: unknown;
}

test('打鍵・削除・取り消し・やり直し・行のコマンド・切り取り・貼り付け・複数カーソルが、それぞれの原因で残り、verify-cli を通る', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await page.goto('/casual?tcProofSpec=typing-proof@2');
  await app.waitReady();
  const monaco = await app.monacoModifier();

  // 打鍵ごとに自動の括弧やインデントが混ざらない文字だけを使う
  await app.typeCode('ab');
  await page.keyboard.press('Backspace');
  await page.keyboard.press(`${monaco}+Z`);
  await page.keyboard.press(`${monaco}+Y`);
  await page.keyboard.press('Shift+Alt+ArrowDown');
  await expect.poll(async () => (await app.editorValue()).trim()).toBe('a\na');
  // 2 行の同じ桁に置いた複数カーソルの 1 打鍵
  await page.keyboard.press(`${monaco}+Alt+ArrowUp`);
  await page.keyboard.type('z');
  await expect.poll(async () => (await app.editorValue()).match(/z/g)?.length).toBe(2);
  await page.keyboard.press('Escape');
  // 選択が空の切り取りは行ごと。そのまま貼り戻す
  await page.keyboard.press(`${CLIPBOARD_MOD}+X`);
  await expect.poll(async () => (await app.editorValue()).match(/z/g)?.length).toBe(1);
  await page.keyboard.press(`${CLIPBOARD_MOD}+V`);
  await expect.poll(async () => (await app.editorValue()).match(/z/g)?.length).toBe(2);
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const changes = (await readProofEvents(zipPath))
    .filter((event) => event.type === 'contentChange')
    .map((event): RecordedChange => {
      const edit = event.edit as { kind: string; group: number };
      return { kind: edit.kind, group: edit.group, data: event.data, inputType: event.inputType };
    });

  // 内部の貼り付けは、Monaco の変更イベントを通らない通知 (`insertFromInternalPaste`) がもう 1 件残る。その原因は `unknown`
  const byMonaco = changes.filter((change) => change.inputType !== 'insertFromInternalPaste');
  expect(byMonaco.map((change) => change.kind)).toEqual([
    'type',
    'type',
    'delete',
    'undo',
    'redo',
    'command',
    'type',
    'type',
    'cut',
    'paste',
  ]);
  const [left, right] = byMonaco.filter((change) => change.data === 'z');
  expect(left!.group, 'two cursors, one change event').toBe(right!.group);
  const groups = byMonaco.filter((change) => change !== right).map((change) => change.group);
  expect(new Set(groups).size, 'a number of its own for every change event').toBe(groups.length);

  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.verdicts[0]!.spec).toBe('typing-proof@2');
});
