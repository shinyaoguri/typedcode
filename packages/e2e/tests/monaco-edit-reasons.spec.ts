import { test, expect, type CDPSession, type JSHandle, type Locator, type Page } from '@playwright/test';
import {
  MONACO_EDIT_REASONS as REASON,
  type MonacoEditMetadata,
} from '../../editor/src/tracking/__tests__/fixtures/monacoEditReasons.js';
import { EditorApp, readProofEvents } from './helpers/app.js';
import { clickExplorerAction } from './helpers/explorer.js';
import { templateFile, waitDialogClosed, waitDialogOpen } from './helpers/scenario.js';
import { runVerifyCli } from './helpers/verifyCli.js';
import { invokeSuggestions } from './helpers/typingAssist.js';

/**
 * Monaco が変更イベントに載せる編集の原因 `detailedReasons` を、操作ごとに固定する (#1139 / ADR-0069 の決定 2)。
 *
 * `detailedReasons` は公開の型 (`monaco.d.ts`) に無く、版を上げると黙って変わりうる。`typing-proof@2` の `edit.kind` は
 * この値から決めるので、実エディタを本物の操作で動かして、1 回の操作で出るイベントの数・イベントごとの変更の数・
 * 原因の生の値 (`metadata`) を期待値と突き合わせる。**原因の期待値は editor の `fixtures/monacoEditReasons.ts` にあり、
 * 値から `edit.kind` を決める関数のテスト (`editReason.test.ts`) も同じ一覧を使う。** Monaco の版を上げてここが落ちたら、
 * 一覧の値を直し、続けて落ちる `editReason.ts` も同じ PR で合わせる。
 *
 * 期待値は ADR や Monaco の実装からの推定ではなく、monaco-editor 0.57.0 と Chromium で観察した値。ADR-0069 の表と違う所:
 * - IME の変換の 1 文字目 (一度に出た preedit なら全文字) は `type` で、打鍵と区別できない
 * - Tab・Backspace・Delete は `type` ではなく、コマンド (`executeCommands`)
 * - クイックフィックスと名前の変更は、`codeAction` / `rename` ではなく `unknown` (`pushEditOperation`)
 * - コマンドは `cursor` の `executeCommand(s)` と、名前の付いた `unknown` の 2 通りに分かれる
 * - undo / redo の原因は `applyEdits` で、`isUndoing` / `isRedoing` でしか分からない
 * - 「すべて置換」の変更の数は、一致の数と同じとは限らない (隣り合う一致と、1,000 件以上はまとまる)
 *
 * 読み口は dev フック `__tcTestEditor` (packages/editor/docs/state-contract.md)。生の値は証明に残さない (残すのは
 * typing-proof@2 の `edit.kind`。edit-reason-recording.spec.ts) ので、proof を見るのは、`inputType` だけでは操作を
 * 区別できないことを示す最後の 1 本だけ。
 * composition は CDP の合成で、OS の IME では確かめていない (ime-provenance.spec.ts の先頭と同じ限界)。
 */

/** Monaco のキー。`Desktop Chrome` は Windows の UA なので、mac の上でも Ctrl 系になる (docs/pitfalls.md) */
const MOD = 'Control';
/** コピー・切り取り・貼り付けの修飾キー (ブラウザが処理するので OS で決まる) */
const CLIPBOARD_MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

/** `onDidChangeModelContent` の 1 回分。`reasons` は `detailedReasons` が無ければ null */
interface ObservedEdit {
  reasons: MonacoEditMetadata[] | null;
  changes: number;
  history: 'undo' | 'redo' | null;
}

/** `[行, 列]` のカーソルか、`[開始行, 開始列, 終了行, 終了列]` の選択 */
type Caret = [number, number] | [number, number, number, number];

interface RangeLike {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

interface TextEdit {
  range: RangeLike;
  text: string;
}

/** dev フック `__tcTestEditor` (Monaco のエディタ本体) のうち、この spec が使うもの */
interface EditorHandle {
  focus(): void;
  getValue(): string;
  setValue(value: string): void;
  setSelections(selections: object[]): void;
  executeEdits(source: string, edits: TextEdit[]): void;
  trigger(source: string, handlerId: string, payload: null): void;
  getContribution(id: string): { insert(template: string): void };
  getScrolledVisiblePosition(position: object): { left: number; top: number; height: number };
  getDomNode(): HTMLElement;
  getModel(): {
    applyEdits(edits: TextEdit[]): void;
    pushEditOperations(before: [], edits: TextEdit[], computeCursor: () => null): void;
    pushEOL(eol: 0 | 1): void;
    undo(): void;
  };
  onDidChangeModelContent(
    listener: (event: {
      changes: unknown[];
      isUndoing: boolean;
      isRedoing: boolean;
      detailedReasons?: { metadata: MonacoEditMetadata }[];
    }) => void
  ): void;
}

function edit({ metadata }: { metadata: MonacoEditMetadata }, changes = 1): ObservedEdit {
  return { reasons: [metadata], changes, history: null };
}
const undo = (changes = 1): ObservedEdit => ({ ...edit(REASON.applyEdits, changes), history: 'undo' });
const redo = (changes = 1): ObservedEdit => ({ ...edit(REASON.applyEdits, changes), history: 'redo' });

/** 実エディタを動かし、操作ごとに変更イベントを切り出す */
class EditObserver {
  private constructor(
    readonly app: EditorApp,
    readonly page: Page,
    readonly editor: JSHandle<EditorHandle>,
    private readonly log: JSHandle<ObservedEdit[]>
  ) {}

  static async open(page: Page): Promise<EditObserver> {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    const editor = await page.evaluateHandle(() => {
      const hook = (window as unknown as { __tcTestEditor?: EditorHandle }).__tcTestEditor;
      if (!hook) throw new Error('__tcTestEditor not available (dev hook missing)');
      return hook;
    });
    const log = await editor.evaluateHandle((e) => {
      const edits: ObservedEdit[] = [];
      e.onDidChangeModelContent((event) => {
        edits.push({
          // undefined の項目 (`detailedSource` など) は JSON の往復で落とす
          reasons: event.detailedReasons
            ? event.detailedReasons.map((reason) => JSON.parse(JSON.stringify(reason.metadata)) as MonacoEditMetadata)
            : null,
          changes: event.changes.length,
          history: event.isUndoing ? 'undo' : event.isRedoing ? 'redo' : null,
        });
      });
      return edits;
    });
    return new EditObserver(app, page, editor, log);
  }

  /** ここまでの全イベント */
  all(): Promise<ObservedEdit[]> {
    return this.log.jsonValue();
  }

  /** 改行は LF に揃える (打鍵した改行は CRLF になる) */
  async content(): Promise<string> {
    return (await this.editor.evaluate((e) => e.getValue())).replace(/\r\n/g, '\n');
  }

  /** 操作の前の内容とカーソルを作る (setValue のイベントは、操作の分には数えない) */
  async prepare(content: string, ...carets: Caret[]): Promise<void> {
    await this.editor.evaluate(
      (e, arg) => {
        e.setValue(arg.content);
        e.setSelections(
          arg.carets.map(([line, column, endLine = line, endColumn = column]) => ({
            selectionStartLineNumber: line,
            selectionStartColumn: column,
            positionLineNumber: endLine,
            positionColumn: endColumn,
          }))
        );
        e.focus();
      },
      { content, carets }
    );
  }

  /** 操作を起こし、内容が期待どおりになるのを待って、その間のイベントを返す */
  async observe(operation: () => Promise<unknown>, expected: string | RegExp): Promise<ObservedEdit[]> {
    const before = (await this.all()).length;
    await operation();
    const contentAfter = expect.poll(() => this.content(), { message: 'content after the operation' });
    await (typeof expected === 'string' ? contentAfter.toBe(expected) : contentAfter.toMatch(expected));
    return (await this.all()).slice(before);
  }

  press(key: string, expected: string): Promise<ObservedEdit[]> {
    return this.observe(() => this.page.keyboard.press(key), expected);
  }

  type(text: string, expected: string): Promise<ObservedEdit[]> {
    return this.observe(() => this.page.keyboard.type(text), expected);
  }

  /** 補完の一覧を開き、`label` の行が選ばれるまで待つ */
  async openSuggestions(label: string): Promise<Locator> {
    await invokeSuggestions(this.page);
    const row = this.page.locator('.suggest-widget.visible .monaco-list-row.focused');
    await expect(row).toContainText(label);
    return row;
  }

  async setClipboard(text: string): Promise<void> {
    await this.page.evaluate((t) => navigator.clipboard.writeText(t), text);
  }

  /** 文字の位置の画面上の座標 */
  pointAt(line: number, column: number): Promise<{ x: number; y: number }> {
    return this.editor.evaluate(
      (e, at) => {
        const position = e.getScrolledVisiblePosition({ lineNumber: at.line, column: at.column });
        const origin = e.getDomNode().getBoundingClientRect();
        return { x: origin.left + position.left, y: origin.top + position.top + position.height / 2 };
      },
      { line, column }
    );
  }

  /** 置換の欄を開いて、検索語と置換の文字列を入れる */
  async openReplace(find: string, replacement: string, options: { regex?: boolean } = {}): Promise<void> {
    const widget = this.page.locator('.monaco-editor .find-widget');
    await this.page.keyboard.press(`${MOD}+H`);
    await expect(widget.locator('.replace-part textarea.input')).toBeVisible();
    const regex = widget.locator('.codicon-regex');
    if ((await regex.getAttribute('aria-checked')) !== String(options.regex ?? false)) await regex.click();
    await widget.locator('.find-part textarea.input').fill(find);
    await widget.locator('.replace-part textarea.input').fill(replacement);
  }

  clickReplaceAll(): Promise<void> {
    return this.clickReplaceButton('.codicon-find-replace-all');
  }

  /** 選ばれている範囲が一致そのものなら置き換える (違えば、一致を選ぶだけで編集は起きない) */
  clickReplace(): Promise<void> {
    return this.clickReplaceButton('.codicon-find-replace');
  }

  /**
   * 置換のボタンは一致を数え終わる前でも押せるが、そのときは何も起きない。一致があるときだけ有効になる「次の一致」の
   * ボタンで、数え終わったことを待つ (内容を差し替えると、Monaco は少し遅れて数え直す)
   */
  private async clickReplaceButton(selector: string): Promise<void> {
    const widget = this.page.locator('.monaco-editor .find-widget');
    await expect(widget.locator('.codicon-find-next-match')).not.toHaveClass(/disabled/);
    await widget.locator(`.replace-part ${selector}`).click();
  }
}

test('打鍵・改行・自動インデント・括弧の自動閉じと上書きは type で、Tab と削除はコマンドになる', async ({ page }) => {
  const ed = await EditObserver.open(page);

  await ed.prepare('', [1, 1]);
  expect.soft(await ed.type('a', 'a'), '1 文字').toEqual([edit(REASON.type)]);
  expect.soft(await ed.type('1;', 'a1;'), '2 文字は 2 件').toEqual([edit(REASON.type), edit(REASON.type)]);
  expect.soft(await ed.press('Enter', 'a1;\n'), '改行').toEqual([edit(REASON.type)]);

  await ed.prepare('{', [1, 2]);
  expect.soft(await ed.press('Enter', '{\n    '), '自動インデント付きの改行').toEqual([edit(REASON.type)]);
  expect
    .soft(await ed.press('Enter', '{\n\n    '), 'もう 1 回の改行は、前の行の自動の空白も同じイベントで消す')
    .toEqual([edit(REASON.type, 2)]);
  // 字下げを戻すかは Monaco の字句解析の進み具合で変わる (戻すときは行頭の空白ごと置き換える)。どちらでも 1 件
  expect
    .soft(await ed.observe(() => page.keyboard.type('}'), /^\{\n\n {0,4}\}$/), '閉じ括弧')
    .toEqual([edit(REASON.type)]);

  await ed.prepare('', [1, 1]);
  expect.soft(await ed.type('(', '()'), '括弧の自動閉じ').toEqual([edit(REASON.type)]);
  expect.soft(await ed.type(')', '()'), '閉じ括弧の上書き').toEqual([edit(REASON.type)]);
  await ed.prepare('foo', [1, 1, 1, 4]);
  expect.soft(await ed.type('(', '(foo)'), '選択を括弧で囲む').toEqual([edit(REASON.type, 2)]);
  await ed.prepare('foo', [1, 1, 1, 4]);
  expect.soft(await ed.type('x', 'x'), '選択の上書き').toEqual([edit(REASON.type)]);

  await ed.prepare('', [1, 1]);
  expect.soft(await ed.press('Tab', '    '), 'Tab').toEqual([edit(REASON.tab)]);
  expect.soft(await ed.press('Shift+Tab', ''), 'Shift+Tab').toEqual([edit(REASON.outdent)]);
  await ed.prepare('foo bar baz', [1, 6]);
  expect.soft(await ed.press('Backspace', 'foo ar baz'), 'Backspace').toEqual([edit(REASON.deleteLeft)]);
  expect.soft(await ed.press('Delete', 'foo r baz'), 'Delete').toEqual([edit(REASON.deleteRight)]);
  expect.soft(await ed.press(`${MOD}+Backspace`, 'r baz'), '単語の削除').toEqual([edit(REASON.deleteWordLeft)]);
});

test('単語と行の端までの削除は、どれも自分の名前のコマンドか、名前の付いた unknown になる', async ({ page }) => {
  const ed = await EditObserver.open(page);
  // 既定のキーが無いもの・Mac だけのものがあるので、キーではなくコマンドを起こす (原因に載るのはコマンドの名前)。
  // どこまで消えるかは Monaco の単語の区切り方の話なので見ない
  const commands = [
    'deleteWordRight',
    'deleteWordStartLeft',
    'deleteWordStartRight',
    'deleteWordEndLeft',
    'deleteWordEndRight',
    'deleteWordPartLeft',
    'deleteWordPartRight',
    'deleteInsideWord',
    'deleteAllLeft',
    'deleteAllRight',
  ] as const;
  for (const id of commands) {
    await ed.prepare('one two threeFour;', [1, 6]);
    const run = () => ed.editor.evaluate((e, command) => e.trigger('keyboard', command, null), id);
    expect.soft(await ed.observe(run, /^(?!one two threeFour;$)/), id).toEqual([edit(REASON[id])]);
  }
});

test('IME の変換は、1 文字目が打鍵と同じ type で、その後の更新・確定・取り消しが compositionType になる', async ({
  page,
}) => {
  const ed = await EditObserver.open(page);
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const preedit = (text: string) =>
    cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  const commit = (text: string) => cdp.send('Input.insertText', { text });

  await ed.prepare('', [1, 1]);
  expect.soft(await ed.observe(() => preedit('に'), 'に'), '変換の 1 文字目').toEqual([edit(REASON.type)]);
  expect.soft(await ed.observe(() => preedit('にほ'), 'にほ'), '変換中の更新').toEqual([edit(REASON.compositionType)]);
  expect.soft(await ed.observe(() => commit('二歩'), '二歩'), '確定').toEqual([edit(REASON.compositionType)]);

  await ed.prepare('', [1, 1]);
  expect
    .soft(await ed.observe(() => preedit('にほ'), 'にほ'), '一度に出た preedit は 1 文字ずつの type')
    .toEqual([edit(REASON.type), edit(REASON.type)]);
  // 取り消しは空の preedit で起こす (Input.insertText('') では composition が閉じない。docs/pitfalls.md の IME の項目)
  expect.soft(await ed.observe(() => preedit(''), ''), '取り消し').toEqual([edit(REASON.compositionType)]);

  await ed.prepare('', [1, 1]);
  expect
    .soft(
      await ed.observe(async () => {
        await preedit('(');
        await commit('(');
      }, '()'),
      'IME で確定した開き括弧の自動閉じだけが compositionEnd'
    )
    .toEqual([edit(REASON.type), edit(REASON.compositionType), edit(REASON.compositionEnd)]);
});

test('補完の確定は、キーでもマウスでも suggest で、スニペットの入力位置で確定したときだけ unknown になる', async ({
  page,
}) => {
  const ed = await EditObserver.open(page);

  for (const key of ['Enter', 'Tab']) {
    await ed.prepare('alphabet\nal', [2, 3]);
    await ed.openSuggestions('alphabet');
    expect.soft(await ed.press(key, 'alphabet\nalphabet'), `${key} で確定`).toEqual([edit(REASON.suggest)]);
  }
  await ed.prepare('alphabet\nal', [2, 3]);
  const row = await ed.openSuggestions('alphabet');
  expect
    .soft(await ed.observe(() => row.click(), 'alphabet\nalphabet'), 'マウスで確定')
    .toEqual([edit(REASON.suggest)]);
  await ed.prepare('alphabet\nal\nal', [2, 3], [3, 3]);
  await ed.openSuggestions('alphabet');
  expect
    .soft(await ed.press('Enter', 'alphabet\nalphabet\nalphabet'), '2 つのカーソルで確定')
    .toEqual([edit(REASON.suggest, 2)]);

  // スニペットの候補 (`color: $0;`) が出るのは CSS / HTML のタブで、言語の選択肢には無い (#953)。テンプレートで作る
  await importTemplate(ed, [{ filename: 'a.css', language: 'css', content: 'a {\n  colo\n}\n' }]);
  await ed.prepare('a {\n  colo\n}', [2, 7]);
  await ed.openSuggestions('color');
  expect.soft(await ed.press('Enter', 'a {\n  color: ;\n}'), 'スニペットの候補').toEqual([edit(REASON.suggest)]);

  // 入力位置のあるスニペット (`rgb($red, $green, $blue)`) の途中で確定した補完だけは suggest にならない
  await ed.prepare('.vermilion {}\na {\n  color: rg\n}', [3, 12]);
  await ed.openSuggestions('rgb');
  const inSnippet = (red: string) => `.vermilion {}\na {\n  color: rgb(${red}, green, blue)\n}`;
  expect
    .soft(await ed.press('Enter', inSnippet('red')), '入力位置のあるスニペットの候補')
    .toEqual([edit(REASON.suggest)]);
  expect.soft(await ed.type('verm', inSnippet('verm')), '入力位置への打鍵').toEqual(Array(4).fill(edit(REASON.type)));
  await ed.openSuggestions('.vermilion');
  expect
    .soft(await ed.press('Enter', inSnippet('.vermilion')), 'スニペットの途中で確定した補完')
    .toEqual([edit(REASON.snippetInSnippet)]);
});

test('スニペットの直接の挿入は snippet で、連動する入力位置への 1 打鍵は 1 件になる', async ({ page }) => {
  const ed = await EditObserver.open(page);
  // 画面から `snippet` になる操作は無い (スニペットの候補は上のとおり suggest) ので、Monaco の機能を直接呼ぶ
  const insertSnippet = (template: string) =>
    ed.editor.evaluate((e, t) => e.getContribution('snippetController2').insert(t), template);

  await ed.prepare('', [1, 1]);
  expect
    .soft(await ed.observe(() => insertSnippet('f(${1:x}, ${1:x}, ${2:y})'), 'f(x, x, y)'), 'スニペット')
    .toEqual([edit(REASON.snippet)]);
  expect
    .soft(await ed.type('a', 'f(a, a, y)'), '連動する入力位置への打鍵は、1 件で 2 か所')
    .toEqual([edit(REASON.type, 2)]);
  expect.soft(await ed.press('Tab', 'f(a, a, y)'), '次の入力位置への移動').toEqual([]);
});

test('貼り付けは paste、切り取りは cut、ドラッグでの移動はコマンド、外からのドロップは unknown になる', async ({
  page,
}) => {
  const ed = await EditObserver.open(page);

  await ed.prepare('', [1, 1]);
  await ed.setClipboard('hello');
  expect.soft(await ed.press(`${CLIPBOARD_MOD}+V`, 'hello'), '貼り付け').toEqual([edit(REASON.paste)]);
  await ed.prepare('{\n    \n}', [2, 5]);
  await ed.setClipboard('a;\nb;');
  expect
    .soft(await ed.press(`${CLIPBOARD_MOD}+V`, '{\n    a;\nb;\n}'), '複数行の貼り付けも 1 件で、字下げは直さない')
    .toEqual([edit(REASON.paste)]);
  await ed.prepare('a\nb', [1, 2], [2, 2]);
  await ed.setClipboard('X\nY');
  expect
    .soft(await ed.press(`${CLIPBOARD_MOD}+V`, 'aX\nbY'), '2 行を 2 つのカーソルへ')
    .toEqual([edit(REASON.paste, 2)]);

  await ed.prepare('int foo;\nbar', [1, 5, 1, 8]);
  expect.soft(await ed.press(`${CLIPBOARD_MOD}+X`, 'int ;\nbar'), '選択の切り取り').toEqual([edit(REASON.cut)]);
  await ed.prepare('int foo;\nbar', [1, 1]);
  expect.soft(await ed.press(`${CLIPBOARD_MOD}+X`, 'bar'), '選択なしは行の切り取り').toEqual([edit(REASON.cut)]);

  const drag = async (copy: boolean) => {
    const from = await ed.pointAt(1, 2);
    const to = await ed.pointAt(1, 12);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 8, from.y, { steps: 3 });
    if (copy) await page.keyboard.down(MOD);
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    if (copy) await page.keyboard.up(MOD);
  };
  await ed.prepare('foo bar baz;', [1, 1, 1, 4]);
  expect
    .soft(await ed.observe(() => drag(false), ' bar bazfoo;'), 'ドラッグでの移動')
    .toEqual([edit(REASON.dragAndDrop, 2)]);
  await ed.prepare('foo bar baz;', [1, 1, 1, 4]);
  expect
    .soft(await ed.observe(() => drag(true), 'foo bar bazfoo;'), 'ドラッグでの複製')
    .toEqual([edit(REASON.dragAndDrop)]);

  await ed.prepare('abc', [1, 1]);
  const at = await ed.pointAt(1, 2);
  const cdp = await page.context().newCDPSession(page);
  const dropText = async () => {
    const data = { items: [{ mimeType: 'text/plain', data: 'DROPPED' }], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await cdp.send('Input.dispatchDragEvent', { type, ...at, data });
    }
  };
  // Monaco の標準のドロップではなく、editor が自分の名前を付けて入れる (app-ui の externalTextDrop.ts。#1167)
  expect.soft(await ed.observe(dropText, 'aDROPPEDbc'), '外からのドロップ').toEqual([edit(REASON.externalDrop)]);
});

test('置換は replace、すべて置換は正規表現の有無によらず replaceAll の 1 件で、変更の数は一致の数と限らない', async ({
  page,
}) => {
  const ed = await EditObserver.open(page);
  const replaceAll = (expected: string) => ed.observe(() => ed.clickReplaceAll(), expected);

  await ed.prepare('foo = foo + foo;', [1, 1]);
  await ed.openReplace('foo', 'bar');
  expect.soft(await replaceAll('bar = bar + bar;'), 'すべて置換 (3 か所)').toEqual([edit(REASON.replaceAll, 3)]);
  await ed.prepare('foo = foo + foo;', [1, 7, 1, 10]);
  expect
    .soft(await ed.observe(() => ed.clickReplace(), 'foo = bar + foo;'), '選ばれている一致の置換')
    .toEqual([edit(REASON.replace)]);

  await ed.openReplace('([a-z])(\\d)', '$2$1', { regex: true });
  await ed.prepare('a1 b2 c3', [1, 1]);
  expect.soft(await replaceAll('1a 2b 3c'), '正規表現 (グループの参照あり)').toEqual([edit(REASON.replaceAll, 3)]);
  await ed.openReplace('[0-9]', 'N', { regex: true });
  await ed.prepare('a1 b2 c3', [1, 1]);
  expect.soft(await replaceAll('aN bN cN'), '正規表現 (参照なし)').toEqual([edit(REASON.replaceAll, 3)]);

  await ed.openReplace('a', 'x');
  await ed.prepare('aaaa b a', [1, 1]);
  expect
    .soft(await replaceAll('xxxx b x'), '5 か所のうち、隣り合う 4 つは 1 つになる')
    .toEqual([edit(REASON.replaceAll, 2)]);
  await ed.prepare('a;'.repeat(999), [1, 1]);
  expect.soft(await replaceAll('x;'.repeat(999)), '999 か所').toEqual([edit(REASON.replaceAll, 999)]);
  await ed.prepare('a;'.repeat(1000), [1, 1]);
  expect.soft(await replaceAll('x;'.repeat(1000)), '1,000 か所は 1 つになる').toEqual([edit(REASON.replaceAll, 1)]);
});

test('複数カーソルの 1 打鍵は 1 件で、undo / redo は isUndoing / isRedoing でだけ分かる', async ({ page }) => {
  const ed = await EditObserver.open(page);

  await ed.prepare('foo foo foo', [1, 1, 1, 4]);
  const typeOverOccurrences = async () => {
    await page.keyboard.press(`${MOD}+D`);
    await page.keyboard.press(`${MOD}+D`);
    await page.keyboard.type('x');
  };
  expect.soft(await ed.observe(typeOverOccurrences, 'x x x'), '3 つの選択へ 1 打鍵').toEqual([edit(REASON.type, 3)]);
  expect.soft(await ed.type('y', 'xy xy xy'), '3 つのカーソルへ 1 打鍵').toEqual([edit(REASON.type, 3)]);
  expect.soft(await ed.press('Backspace', 'x x x'), '3 つのカーソルで Backspace').toEqual([edit(REASON.deleteLeft, 3)]);

  await ed.prepare('', [1, 1]);
  await ed.type('int a', 'int a');
  expect.soft(await ed.press(`${MOD}+Z`, 'int'), '打鍵 2 回分の undo は 1 件').toEqual([undo()]);
  expect.soft(await ed.press(`${MOD}+Shift+Z`, 'int a'), 'redo').toEqual([redo()]);
  await ed.openReplace('foo', 'bar');
  await ed.prepare('foo foo', [1, 1]);
  await ed.observe(() => ed.clickReplaceAll(), 'bar bar');
  await ed.editor.evaluate((e) => e.focus());
  expect.soft(await ed.press(`${MOD}+Z`, 'foo foo'), 'すべて置換の undo').toEqual([undo(2)]);
});

test('編集のコマンドは、executeCommands と名前の付いた unknown の 2 通りに分かれる', async ({ page }) => {
  const ed = await EditObserver.open(page);
  const fromPalette = (command: string, label: string) => async () => {
    await page.keyboard.press('F1');
    await page.locator('.quick-input-widget input').fill(`>${command}`);
    await expect(page.locator('.quick-input-widget .monaco-list-row.focused')).toContainText(label);
    await page.keyboard.press('Enter');
  };

  await ed.prepare('b;\na;', [1, 1]);
  expect.soft(await ed.press('Alt+ArrowDown', 'a;\nb;'), '行の移動').toEqual([edit(REASON.moveLinesDown, 2)]);
  expect.soft(await ed.press('Shift+Alt+ArrowDown', 'a;\nb;\nb;'), '行の複製').toEqual([edit(REASON.copyLinesDown)]);
  expect.soft(await ed.press(`${MOD}+/`, 'a;\nb;\n// b;'), 'コメントの切り替え').toEqual([edit(REASON.commentLine)]);
  // Ctrl+Enter はコードの実行に使い、Monaco の割り当てを外してある (#1309。run-shortcut.spec.ts)
  const insertLine = fromPalette('editor.action.insertLineAfter', 'Insert Line Below');
  expect
    .soft(await ed.observe(insertLine, 'a;\nb;\n// b;\n'), 'コマンドパレットから下に行を足す')
    .toEqual([edit(REASON.insertLineAfter)]);

  await ed.prepare('b;\na;', [1, 1]);
  expect.soft(await ed.press(`${MOD}+Shift+K`, 'a;'), '行の削除').toEqual([edit(REASON.deleteLines)]);
  await ed.prepare('abc def', [1, 1, 1, 4]);
  const upperCase = fromPalette('editor.action.transformToUppercase', 'Uppercase');
  expect
    .soft(await ed.observe(upperCase, 'ABC def'), 'コマンドパレットから大文字に変換')
    .toEqual([edit(REASON.upperCase)]);
});

test('TypeScript のクイックフィックス・名前の変更・整形は、どれも unknown で、codeAction や rename にならない', async ({
  page,
}) => {
  const ed = await EditObserver.open(page);
  await ed.app.setLanguage('typescript');

  await ed.prepare('const apple = 1;\nconsole.log(aple);', [2, 14]);
  await expect(page.locator('.monaco-editor .squiggly-error').first()).toBeVisible({ timeout: 60_000 });
  const quickFix = async () => {
    await page.keyboard.press(`${MOD}+.`);
    await expect(page.locator('.action-widget .monaco-list-row.focused')).toContainText('apple');
    await page.keyboard.press('Enter');
  };
  expect
    .soft(await ed.observe(quickFix, 'const apple = 1;\nconsole.log(apple);'), 'クイックフィックス')
    .toEqual([edit(REASON.pushEditOperation)]);

  await ed.prepare('const apple = 1;\nconsole.log(apple);', [1, 8]);
  const rename = async () => {
    await page.keyboard.press('F2');
    const name = page.locator('.rename-box input');
    await expect(name).toBeFocused();
    await name.fill('pear');
    await name.press('Enter');
  };
  expect
    .soft(await ed.observe(rename, 'const pear = 1;\nconsole.log(pear);'), '名前の変更 (2 か所)')
    .toEqual([edit(REASON.pushEditOperation, 2)]);

  await ed.prepare('f( 1 );', [1, 1]);
  expect.soft(await ed.press('Shift+Alt+F', 'f(1);'), '文書の整形').toEqual([edit(REASON.format, 2)]);
});

test('プログラムからの編集は setValue / applyEdits / 呼び出し側の名前になり、1 件のイベントの原因は常に 1 つ', async ({
  page,
}) => {
  const ed = await EditObserver.open(page);
  const start: RangeLike = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 };
  const insert = (text: string): TextEdit[] => [{ range: start, text }];

  expect
    .soft(await ed.observe(() => ed.editor.evaluate((e) => e.setValue('c')), 'c'), 'setValue')
    .toEqual([edit(REASON.setValue)]);
  expect
    .soft(
      await ed.observe(() => ed.editor.evaluate((e, t) => e.getModel().applyEdits(t), insert('b')), 'bc'),
      'applyEdits'
    )
    .toEqual([edit(REASON.applyEdits)]);
  expect
    .soft(await ed.observe(() => ed.app.injectCodeBlock('a'), /a/), 'executeEdits は呼び出し側の名前')
    .toEqual([edit(REASON.bulkInsert)]);

  // 1 回の undo が内容と改行コードの両方を戻すと、モデルのイベントでは 2 つの原因が 1 件にまとまる。editor が購読する
  // エディタのイベントは 2 件に分かれ、原因が 2 つになることは無い。画面から改行コードを変える操作は無い
  await ed.prepare('a\r\nb', [1, 1]);
  const editAndEol = (edits: TextEdit[]) =>
    ed.editor.evaluate((e, t) => {
      e.getModel().pushEditOperations([], t, () => null);
      e.getModel().pushEOL(0);
    }, edits);
  expect
    .soft(await ed.observe(() => editAndEol(insert('p')), 'pa\nb'), '編集と改行コードの変更')
    .toEqual([edit(REASON.pushEditOperation), edit(REASON.eolChange)]);
  expect
    .soft(await ed.observe(() => ed.editor.evaluate((e) => e.getModel().undo()), 'a\nb'), 'その undo')
    .toEqual([undo(), edit(REASON.eolChange)]);
});

test('言語の変更・タブの追加と切り替え・テンプレートの取り込みは、変更イベントを起こさない', async ({ page }) => {
  const ed = await EditObserver.open(page);
  await ed.prepare('ab', [1, 3]);

  expect.soft(await ed.observe(() => ed.app.setLanguage('python'), 'ab'), '言語の変更').toEqual([]);
  const first = (await ed.app.snapshot()).activeTabId!;
  expect.soft(await ed.observe(() => ed.app.addTab(), ''), 'タブの追加').toEqual([]);
  expect.soft(await ed.observe(() => ed.app.switchToTab(first), 'ab'), 'タブの切り替え').toEqual([]);
  const content = 'int main(void) {\n  return 0;\n}\n';
  expect
    .soft(
      await ed.observe(() => importTemplate(ed, [{ filename: 'main.c', language: 'c', content }]), content),
      'テンプレートの取り込み'
    )
    .toEqual([]);

  // 取り込んだ後も同じエディタのイベントを見ていること (0 件が、見ていないからではないこと)
  await ed.app.focusEditor();
  expect.soft(await ed.observe(() => page.keyboard.type('x'), /x/), '取り込んだ後の打鍵').toEqual([edit(REASON.type)]);
});

test('すべて置換と補完の確定は、原因では区別でき、今の inputType ではほかの操作と同じになる', async ({ page }) => {
  const ed = await EditObserver.open(page);
  const rows: { operation: string; reason: unknown; from: number; changes: number }[] = [];
  const record = async (operation: string, run: () => Promise<unknown>, expected: string) => {
    const from = (await ed.all()).reduce((sum, e) => sum + e.changes, 0);
    const edits = await ed.observe(run, expected);
    expect(edits, operation).toHaveLength(1);
    rows.push({ operation, reason: edits[0]!.reasons, from, changes: edits[0]!.changes });
  };
  const key = (name: string) => () => page.keyboard.press(name);

  await ed.prepare('foo + foo', [1, 1]);
  await ed.openReplace('foo', 'bar');
  await record('すべて置換', () => ed.clickReplaceAll(), 'bar + bar');
  await ed.prepare('foo', [1, 1, 1, 4]);
  await record('1 件の置換', () => ed.clickReplace(), 'bar');
  await page.keyboard.press('Escape');
  await ed.prepare('foo', [1, 1, 1, 4]);
  await record('選択の上書き', key('x'), 'x');
  await ed.prepare('', [1, 1]);
  await record('括弧の自動閉じ', key('('), '()');
  await record('閉じ括弧の上書き', key(')'), '()');
  await ed.prepare('alphabet\n', [2, 1]);
  await ed.openSuggestions('alphabet');
  await record('補完 (入力の途中でない)', key('Enter'), 'alphabet\nalphabet');
  await ed.prepare('alphabet\nal', [2, 3]);
  await ed.openSuggestions('alphabet');
  await record('補完 (al まで打った後)', key('Enter'), 'alphabet\nalphabet');
  await ed.prepare('', [1, 1]);
  await record('Tab', key('Tab'), '    ');
  await ed.prepare('', [1, 1]);
  await ed.setClipboard('hello');
  await record('貼り付け', key(`${CLIPBOARD_MOD}+V`), 'hello');

  await ed.app.waitForSynced();
  const zipPath = await ed.app.exportAllTabs();
  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  const inputTypes = (await readProofEvents(zipPath)).filter((e) => e.type === 'contentChange').map((e) => e.inputType);
  // 変更 1 つが contentChange 1 件になるので、順番で対応付けられる
  expect(inputTypes).toHaveLength((await ed.all()).reduce((sum, e) => sum + e.changes, 0));

  expect(
    rows.map(({ operation, reason, from, changes }) => ({
      operation,
      reason,
      inputTypes: inputTypes.slice(from, from + changes),
    }))
  ).toEqual([
    // replaceContent: すべて置換・1 件の置換・選択の上書き・閉じ括弧の上書き・途中まで打った補完が同じ
    { operation: 'すべて置換', reason: [REASON.replaceAll.metadata], inputTypes: ['replaceContent', 'replaceContent'] },
    { operation: '1 件の置換', reason: [REASON.replace.metadata], inputTypes: ['replaceContent'] },
    { operation: '選択の上書き', reason: [REASON.type.metadata], inputTypes: ['replaceContent'] },
    { operation: '括弧の自動閉じ', reason: [REASON.type.metadata], inputTypes: ['insertReplacementText'] },
    { operation: '閉じ括弧の上書き', reason: [REASON.type.metadata], inputTypes: ['replaceContent'] },
    // insertReplacementText: 補完・括弧の自動閉じ・Tab・貼り付けの内容変更が同じ
    { operation: '補完 (入力の途中でない)', reason: [REASON.suggest.metadata], inputTypes: ['insertReplacementText'] },
    { operation: '補完 (al まで打った後)', reason: [REASON.suggest.metadata], inputTypes: ['replaceContent'] },
    { operation: 'Tab', reason: [REASON.tab.metadata], inputTypes: ['insertReplacementText'] },
    { operation: '貼り付け', reason: [REASON.paste.metadata], inputTypes: ['insertReplacementText'] },
  ]);
});

/** メニューからテンプレートを取り込む (既存のタブは閉じ、最初のファイルのタブが開く) */
async function importTemplate(ed: EditObserver, files: Parameters<typeof templateFile>[1]): Promise<void> {
  const chooser = ed.page.waitForEvent('filechooser');
  await clickExplorerAction(ed.page, 'import-template-btn');
  await (await chooser).setFiles(templateFile('monaco-edit-reasons', files));
  await waitDialogOpen(ed.app, 'template-import');
  await ed.page.locator('#template-confirm-btn').click();
  await waitDialogClosed(ed.app, 'template-import');
  await waitDialogClosed(ed.app, 'template-progress');
  await ed.app.waitReady();
}
