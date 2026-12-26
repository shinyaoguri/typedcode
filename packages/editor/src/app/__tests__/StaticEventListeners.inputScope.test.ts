// @vitest-environment happy-dom
/**
 * 外部入力 (paste / drop) とコピー (copy / cut) の検出範囲のテスト (#697 / #1210)。
 *
 * コードの外部入力判定に渡すのは、コード編集領域 (Monaco に渡したコンテナ) が target のイベントだけ。
 * ターミナル (xterm の textarea) やエディタ外のフォームへの貼り付けから externalInput / contentChange を
 * 作ると、stdin を貼っただけでソースへの外部ペーストとして proof に載り、isPureTyping が false になる。
 * 実物の setupStaticEventListeners に Monaco の stub と記録の spy を渡して確かめる。
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordEventInput } from '@typedcode/shared';
import type { InputConditions } from '../../core/inputConditions.js';

vi.mock('../../i18n/index.js', () => ({ t: (key: string) => key }));
const showMergedNotification = vi.fn();
vi.mock('../AppHelpers.js', () => ({
  showNotification: () => {},
  showMergedNotification: (...args: unknown[]) => showMergedNotification(...args),
}));
vi.mock('../../services/TurnstileService.js', () => ({ isTurnstileConfigured: () => false }));
vi.mock('../beforeUnloadGuard.js', () => ({ handleBeforeUnload: () => {} }));
vi.mock('../resetDialog.js', () => ({
  confirmReset: () => {},
  prepareResetDialog: () => {},
  setupResetDialog: () => {},
}));
const handleTemplateDrop = vi.fn();
vi.mock('../TemplateHandler.js', () => ({
  handleTemplateDrop: (...args: unknown[]) => handleTemplateDrop(...args),
  isTemplateFile: (file: File) => file.name.endsWith('.yaml'),
}));
vi.mock('../TerminalHandler.js', () => ({ showLanguageDescriptionInTerminal: () => {} }));

const { setupStaticEventListeners } = await import('../StaticEventListeners.js');
const { SessionContentRegistry } = await import('../../core/SessionContentRegistry.js');

const record = vi.fn<(event: RecordEventInput) => void>();
const nextEditGroup = vi.fn<() => number>();
/** 記録先のタブの仕様と、検索の窓を読めているか (置換の出どころを編集に残せるかが決まる) */
let proofSpec: string;
let findWidgetReadable: boolean;
let contentRegistry: InstanceType<typeof SessionContentRegistry>;
/** 記録先のタブの本文の改行 */
let eol: string;
/** 開いている試験の入力条件 (#1322) */
let inputConditions: InputConditions;
/** 試験中の「相談」へ知らせたこと (#1326)。拒んだら null、入った外からの文字列はそのまま */
const consulted: (string | null)[] = [];
/** Monaco が貼り付けの後に呼ぶもの。範囲は `pastedText` を指す */
let afterPaste: (event: { range: object; clipboardEvent?: ClipboardEvent }) => void;
let pastedText: string;
/** EditorController が、編集を記録する直前に呼ぶもの */
let recordPendingCut: () => void;

beforeAll(() => {
  // index.html と同じ包含関係: エディタ領域 (.workbench) の中に Monaco のコンテナ (#editor。中に入力要素の
  // EditContext の div / textarea と、検索・置換ウィジェットとコマンドパレット) とターミナルがある。フォームはエディタ領域の外。
  // 検索・置換ウィジェットの形は monaco-editor 0.57 の findWidget.js (.find-part / .replace-part の中に textarea.input)
  document.body.innerHTML = `
    <main class="workbench">
      <div class="editor-container">
        <div id="editor"><div class="monaco-editor"><div class="overflow-guard">
          <div class="native-edit-context" tabindex="0"></div><div class="view-lines"></div>
          <div class="overlayWidgets">
            <div class="editor-widget find-widget visible">
              <div class="find-part"><div class="monaco-findInput"><textarea class="input" aria-label="Find"></textarea></div></div>
              <div class="replace-part"><div class="monaco-findInput"><textarea class="input" aria-label="Replace"></textarea></div></div>
            </div>
            <div class="quick-input-widget"><input class="input" type="text"></div>
          </div></div>
          <div class="overflowingContentWidgets"><div class="rename-box"><input class="rename-input" type="text"></div></div>
        </div></div>
      </div>
      <div id="terminal-panel">
        <div id="xterm-container"><div class="xterm"><div class="xterm-rows"></div><textarea class="xterm-helper-textarea"></textarea></div></div>
      </div>
    </main>
    <form id="self-review"><input id="self-review-note" type="text"></form>`;
  contentRegistry = new SessionContentRegistry();
  const editorContainer = document.getElementById('editor')!;
  const ctx = {
    editor: {
      getPosition: () => ({ lineNumber: 1, column: 1 }),
      getContainerDomNode: () => editorContainer,
      getModel: () => ({ getEOL: () => eol, getValueInRange: () => pastedText }),
      onDidPaste: (listener: typeof afterPaste) => {
        afterPaste = listener;
      },
      // ドロップをコードに入れる側 (app-ui の externalTextDrop.ts) の分。ここでは記録だけを見るので、何も入れない
      createDecorationsCollection: () => ({ set: () => {}, clear: () => {} }),
      getRawOptions: () => ({}),
      getTargetAtClientPoint: () => null,
    },
    contentRegistry,
    eventRecorder: { record },
    editorController: {
      setRecordPendingCutCallback: (callback: () => void) => {
        recordPendingCut = callback;
      },
    },
    tabManager: { getActiveProof: () => ({ nextEditGroup, spec: proofSpec }) },
    trackers: {
      findReplace: {
        get isTracking() {
          return findWidgetReadable;
        },
      },
    },
    capabilities: {},
    examConsultation: {
      externalTextRefused: () => consulted.push(null),
      externalTextInserted: (text: string) => consulted.push(text),
    },
    get inputConditions() {
      return inputConditions;
    },
  };
  // 実物の配線を通す (ctx は使う部分だけの stub)
  setupStaticEventListeners(ctx as unknown as Parameters<typeof setupStaticEventListeners>[0]);
});

beforeEach(() => {
  record.mockClear();
  handleTemplateDrop.mockClear();
  proofSpec = 'typing-proof@2';
  findWidgetReadable = true;
  eol = '\n';
  inputConditions = null;
  showMergedNotification.mockClear();
  consulted.length = 0;
});

function el(selector: string): HTMLElement {
  return document.querySelector<HTMLElement>(selector)!;
}

function dataTransferWith(text: string): DataTransfer {
  const dt = new DataTransfer();
  // InputDetector は getData('text') で読む (ブラウザは text/plain に寄せるが happy-dom は寄せない)
  dt.setData('text', text);
  return dt;
}

function pasteInto(target: HTMLElement, text: string): void {
  target.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData: dataTransferWith(text), bubbles: true, cancelable: true })
  );
}

/** text (と任意のファイル) を持つ drop を発火する */
function dropInto(target: HTMLElement, text: string, file?: File): void {
  // happy-dom の DragEvent は素の Event で dataTransfer を持たないので、ブラウザと同じ形に足す
  const event = new DragEvent('drop', { bubbles: true, cancelable: true });
  const dataTransfer = {
    getData: (format: string) => (format === 'text' ? text : ''),
    files: file ? [file] : [],
    types: file ? ['Files'] : ['text/plain'],
  };
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  target.dispatchEvent(event);
}

/**
 * target が `text` をクリップボードへ書く copy / cut を発火する。ブラウザの既定のコピー (検索欄・ターミナルの外など) では
 * イベントの中のデータは空だが、書いてあっても範囲の外なら拾わないことを見る
 */
function copyFrom(target: HTMLElement, text: string, type: 'copy' | 'cut' = 'copy'): void {
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', text);
  target.dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
}

describe('setupStaticEventListeners: external input scope (#697)', () => {
  it.each([
    ['the terminal textarea', '.xterm-helper-textarea'],
    ['a form input outside the editor', '#self-review-note'],
  ])('records no code event when text is pasted into %s', (_label, selector) => {
    pasteInto(el(selector), '1 2\n');

    expect(record).not.toHaveBeenCalled();
  });

  it('records an external paste into the Monaco container as externalInput / insertFromPaste', () => {
    pasteInto(el('.native-edit-context'), 'PASTED_EXTERNAL_CODE');

    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toMatchObject({
      type: 'externalInput',
      inputType: 'insertFromPaste',
      data: 'PASTED_EXTERNAL_CODE',
    });
  });

  it('records a paste of content copied in the editor as contentChange / insertFromInternalPaste', () => {
    contentRegistry.registerCopiedContent('int internal = 1;');

    pasteInto(el('.native-edit-context'), 'int internal = 1;');

    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toMatchObject({
      type: 'contentChange',
      inputType: 'insertFromInternalPaste',
      data: 'int internal = 1;',
    });
  });

  // typing-proof@2 の contentChange は edit が必須 (#1175)。この記録は Monaco の変更イベントを通らない
  it('stamps an internal paste with an edit numbered by the active proof', () => {
    nextEditGroup.mockReturnValueOnce(7);
    contentRegistry.registerCopiedContent('int numbered = 1;');

    pasteInto(el('.native-edit-context'), 'int numbered = 1;');

    expect(record.mock.calls[0]![0].edit).toEqual({ kind: 'unknown', group: 7, replacementSource: null });
  });

  // #732: 検索欄への貼り付けはコードを変えないので記録しない。置換欄は「すべて置換」で外部の文字列を
  // コードへ入れられる (置換の編集は replaceContent で、貼り付けとしては残らない) ので今までどおり記録する
  it('records no code event when external text is pasted into the find input of the find widget', () => {
    pasteInto(el('.find-part textarea'), 'EXTERNAL_SEARCH_TERM');

    expect(record).not.toHaveBeenCalled();
  });

  it('records no code event when content copied in the editor is pasted into the find input', () => {
    contentRegistry.registerCopiedContent('internal_term');

    pasteInto(el('.find-part textarea'), 'internal_term');

    expect(record).not.toHaveBeenCalled();
  });

  it('records a paste into the replace input of the find widget in a legacy tab as externalInput / insertFromPaste', () => {
    proofSpec = 'legacy';
    pasteInto(el('.replace-part textarea'), 'EXTERNAL_REPLACEMENT_VALUE');

    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toMatchObject({
      type: 'externalInput',
      inputType: 'insertFromPaste',
      data: 'EXTERNAL_REPLACEMENT_VALUE',
    });
  });

  // #1244: コマンドパレットの入力欄に入れた文字列は、コードに入らない
  it.each(['typing-proof@2'])(
    'records no code event when external text is pasted into the command palette input of a %s tab',
    (spec) => {
      proofSpec = spec;

      pasteInto(el('.quick-input-widget input'), 'EXTERNAL_COMMAND');

      expect(record).not.toHaveBeenCalled();
    }
  );

  // 名前の変更は、決定すると欄の文字列がコードに入る
  it('records a paste into the input that renames a symbol as externalInput / insertFromPaste', () => {
    pasteInto(el('.rename-input'), 'EXTERNAL_NAME');

    expect(record.mock.calls.map(([event]) => event)).toEqual([
      expect.objectContaining({ type: 'externalInput', inputType: 'insertFromPaste', data: 'EXTERNAL_NAME' }),
    ]);
  });

  // #1143: typing-proof@2 のタブでは、実行した置換が出どころを持つので、貼っただけの文字列は外部入力にしない
  it('records no code event when external text is pasted into the replace input of a typing-proof@2 tab', () => {
    proofSpec = 'typing-proof@2';

    pasteInto(el('.replace-part textarea'), 'EXTERNAL_REPLACEMENT_VALUE');

    expect(record).not.toHaveBeenCalled();
  });

  it('still records a paste into the replace input of a typing-proof@2 tab when the find widget cannot be read', () => {
    proofSpec = 'typing-proof@2';
    findWidgetReadable = false;

    pasteInto(el('.replace-part textarea'), 'EXTERNAL_REPLACEMENT_VALUE');

    expect(record.mock.calls[0]![0]).toMatchObject({ type: 'externalInput', inputType: 'insertFromPaste' });
  });

  it('records an external paste into the code of a typing-proof@2 tab', () => {
    proofSpec = 'typing-proof@2';

    pasteInto(el('.native-edit-context'), 'PASTED_EXTERNAL_CODE');

    expect(record.mock.calls[0]![0]).toMatchObject({ type: 'externalInput', inputType: 'insertFromPaste' });
  });

  // #732 の洗浄の経路: 検索欄への貼り付けは記録しないので、検索欄で copy した文字列を内部のコピーとして
  // 登録すると、外部の文字列をコードへの内部ペーストにすり替えられる。ウィジェットの入力欄からの copy は
  // 登録も記録もしない (コードをコピーしたのではない)
  it.each([
    ['find', '.find-part textarea'],
    ['replace', '.replace-part textarea'],
    ['command palette', '.quick-input-widget input'],
  ])('does not launder external text copied or cut from the %s input into an internal paste', (_label, selector) => {
    pasteInto(el(selector), 'LAUNDERED_VIA_WIDGET');
    record.mockClear();
    copyFrom(el(selector), 'LAUNDERED_VIA_WIDGET');
    copyFrom(el(selector), 'LAUNDERED_VIA_WIDGET', 'cut');
    expect(record).not.toHaveBeenCalled();

    pasteInto(el('.native-edit-context'), 'LAUNDERED_VIA_WIDGET');

    expect(contentRegistry.isInternalContent('LAUNDERED_VIA_WIDGET')).toBe(false);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toMatchObject({ type: 'externalInput', inputType: 'insertFromPaste' });
  });

  it('records a drop on the editor area outside Monaco once as externalInput / insertFromDrop', () => {
    dropInto(el('.workbench'), 'DROPPED_ON_WORKBENCH');

    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toMatchObject({
      type: 'externalInput',
      inputType: 'insertFromDrop',
      data: 'DROPPED_ON_WORKBENCH',
    });
  });

  it('records a drop inside the Monaco container exactly once', () => {
    dropInto(el('.native-edit-context'), 'DROPPED_IN_MONACO');

    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toMatchObject({ type: 'externalInput', inputType: 'insertFromDrop' });
  });

  // #1217: 検索・置換の窓の欄に落とした文字列はコードではなく欄に入るので、欄への貼り付けと同じ規則で記録する
  it.each(['typing-proof@2'])('records no code event when text is dropped on the find input of a %s tab', (spec) => {
    proofSpec = spec;

    dropInto(el('.find-part textarea'), 'DROPPED_SEARCH_TERM');

    expect(record).not.toHaveBeenCalled();
  });

  it.each(['legacy'])(
    'records a drop on the replace input of a %s tab once as externalInput / insertFromDrop',
    (spec) => {
      proofSpec = spec;

      dropInto(el('.replace-part textarea'), 'DROPPED_REPLACEMENT');

      expect(record.mock.calls.map(([event]) => event)).toEqual([
        expect.objectContaining({ type: 'externalInput', inputType: 'insertFromDrop', data: 'DROPPED_REPLACEMENT' }),
      ]);
    }
  );

  it('records no code event when text is dropped on the replace input of a typing-proof@2 tab', () => {
    proofSpec = 'typing-proof@2';

    dropInto(el('.replace-part textarea'), 'DROPPED_REPLACEMENT');

    expect(record).not.toHaveBeenCalled();
  });

  it('still records a drop on the replace input of a typing-proof@2 tab when the find widget cannot be read', () => {
    proofSpec = 'typing-proof@2';
    findWidgetReadable = false;

    dropInto(el('.replace-part textarea'), 'DROPPED_REPLACEMENT');

    expect(record.mock.calls[0]![0]).toMatchObject({ type: 'externalInput', inputType: 'insertFromDrop' });
  });

  // #1244: コマンドパレットの入力欄に落とした文字列は、コードではなく欄に入る
  it.each(['typing-proof@2'])(
    'records no code event when text is dropped on the command palette input of a %s tab',
    (spec) => {
      proofSpec = spec;

      dropInto(el('.quick-input-widget input'), 'DROPPED_COMMAND');

      expect(record).not.toHaveBeenCalled();
    }
  );

  it('records a template file drop on the command palette like one on the code', () => {
    const file = new File(['name: t'], 'template.yaml', { type: 'application/x-yaml' });

    dropInto(el('.quick-input-widget input'), '', file);

    expect(handleTemplateDrop).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('records no code event for a drop outside the editor area', () => {
    dropInto(el('#self-review-note'), 'DROPPED_ON_FORM');

    expect(record).not.toHaveBeenCalled();
  });

  it('records a template file drop on the editor area once and hands the file to the template import', () => {
    const file = new File(['name: t'], 'template.yaml', { type: 'application/x-yaml' });

    dropInto(el('.workbench'), '', file);

    expect(handleTemplateDrop).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('does not treat text copied outside the editor as internal content for a later paste into the editor', () => {
    copyFrom(el('.xterm-helper-textarea'), 'TERMINAL_OUTPUT');
    expect(record).not.toHaveBeenCalled();

    pasteInto(el('.native-edit-context'), 'TERMINAL_OUTPUT');
    expect(record.mock.calls[0]![0]).toMatchObject({ type: 'externalInput', inputType: 'insertFromPaste' });
  });

  it.each(['copy', 'cut'] as const)('records a %s in the code as a copyOperation whose text is internal', (type) => {
    copyFrom(el('.native-edit-context'), `INSIDE_${type}`, type);

    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toMatchObject({ type: 'copyOperation', data: `INSIDE_${type}` });
    expect(contentRegistry.isInternalContent(`INSIDE_${type}`)).toBe(true);
  });

  it('records a cut when the edit that removes it is about to be recorded inside the cut event', () => {
    let recordedBeforeEdit = 0;
    const input = el('.native-edit-context');
    const removeText = () => {
      recordPendingCut();
      recordedBeforeEdit = record.mock.calls.length;
    };
    input.addEventListener('cut', removeText, { once: true });

    copyFrom(input, 'CUT_IN_EDITOR', 'cut');

    expect(recordedBeforeEdit).toBe(1);
    expect(record).toHaveBeenCalledTimes(1);
  });

  // Monaco は本文が LF でも、Windows ではクリップボードへ CRLF で書く。検証側は本文の部分文字列かを見る (#1210)
  it.each([
    ['\n', 'int a;\nint b;\n'],
    ['\r\n', 'int a;\r\nint b;\r\n'],
  ])('records a copy with the line breaks of the code (%j), not of the clipboard', (modelEol, data) => {
    eol = modelEol;

    copyFrom(el('.native-edit-context'), 'int a;\r\nint b;\r\n');

    expect(record.mock.calls[0]![0]).toMatchObject({ type: 'copyOperation', data, rangeLength: data.length });
  });
});

/** 外からの貼り付けとドロップを禁止した試験 (#1322 / ADR-1017 の決定 2) */
describe('setupStaticEventListeners: an exam that turns off pasting from outside (#1322)', () => {
  const yaml = () => new File(['name: OUTSIDE'], 'template.yaml', { type: 'application/x-yaml' });

  beforeEach(() => {
    inputConditions = { externalText: 'deny', assist: null };
    proofSpec = 'typing-proof@2';
  });

  /** `operate` の間に target まで届いたイベントと、既定の動作を止めたか */
  function observed(type: 'paste' | 'drop', target: HTMLElement, operate: () => void) {
    let reached = false;
    let prevented = false;
    const onTarget = () => {
      reached = true;
    };
    const onWindow = (event: Event) =>
      queueMicrotask(() => {
        prevented = event.defaultPrevented;
      });
    target.addEventListener(type, onTarget);
    window.addEventListener(type, onWindow, true);
    operate();
    target.removeEventListener(type, onTarget);
    window.removeEventListener(type, onWindow, true);
    return Promise.resolve().then(() => ({ reached, prevented }));
  }

  it.each([
    ['the code', '.native-edit-context'],
    ['the replace input', '.replace-part textarea'],
    ['the input that renames a symbol', '.rename-input'],
  ])('refuses text pasted from outside into %s before anything reads it', async (_label, selector) => {
    const log = vi.spyOn(console, 'log');
    const seen = await observed('paste', el(selector), () => pasteInto(el(selector), 'OUTSIDE'));

    expect(seen).toEqual({ reached: false, prevented: true });
    expect(record).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([]);
    expect(showMergedNotification.mock.calls.map(([, notice]) => notice)).toEqual(['external-text-refused']);
    log.mockRestore();
  });

  it.each([
    ['the code', '.native-edit-context'],
    ['the replace input', '.replace-part textarea'],
    ['the editor area outside Monaco', '.workbench'],
  ])('refuses text dropped on %s, even when the same text is in the answer', async (_label, selector) => {
    contentRegistry.registerCopiedContent('ALSO_INSIDE');
    const seen = await observed('drop', el(selector), () => dropInto(el(selector), 'ALSO_INSIDE'));

    expect(seen.prevented).toBe(true);
    expect(record).not.toHaveBeenCalled();
    expect(showMergedNotification).toHaveBeenCalledTimes(1);
  });

  it('refuses a dropped template file without handing it to the template import', () => {
    dropInto(el('.workbench'), '', yaml());
    dropInto(el('.quick-input-widget input'), '', yaml());

    expect(handleTemplateDrop).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(showMergedNotification).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['the code', '.native-edit-context'],
    ['the replace input', '.replace-part textarea'],
  ])('lets text copied in the answer into %s', async (_label, selector) => {
    contentRegistry.registerCopiedContent('int mine;');
    const seen = await observed('paste', el(selector), () => pasteInto(el(selector), 'int mine;'));

    expect(seen).toEqual({ reached: true, prevented: false });
    expect(showMergedNotification).not.toHaveBeenCalled();
  });

  it.each([
    ['the find input', '.find-part textarea'],
    ['the command palette', '.quick-input-widget input'],
    ['the terminal', '.xterm-helper-textarea'],
    ['a form outside the editor', '#self-review-note'],
  ])('leaves a paste into %s alone, since it does not enter the code', async (_label, selector) => {
    const seen = await observed('paste', el(selector), () => pasteInto(el(selector), 'OUTSIDE'));

    expect(seen).toEqual({ reached: true, prevented: false });
    expect(showMergedNotification).not.toHaveBeenCalled();
  });

  it.each([
    ['the find input', '.find-part textarea'],
    ['the command palette', '.quick-input-widget input'],
  ])('leaves text dropped on %s alone', async (_label, selector) => {
    const seen = await observed('drop', el(selector), () => dropInto(el(selector), 'OUTSIDE'));

    expect(seen.reached).toBe(true);
    expect(showMergedNotification).not.toHaveBeenCalled();
  });

  it('tells the consultation about every refusal, and about text that got in without a paste event (#1326)', () => {
    pasteInto(el('.native-edit-context'), 'OUTSIDE');
    dropInto(el('.native-edit-context'), 'OUTSIDE');
    expect(consulted).toEqual([null, null]);

    pastedText = 'OUTSIDE';
    afterPaste({ range: {} });
    expect(consulted).toEqual([null, null, 'OUTSIDE']);
  });

  it('does not take text copied in the answer, or a paste it already let through, for text from outside (#1326)', () => {
    contentRegistry.registerCopiedContent('int mine;\n');
    pastedText = 'int mine;\r\n';
    afterPaste({ range: {} });
    pastedText = 'part of the answer';
    afterPaste({ range: {}, clipboardEvent: new ClipboardEvent('paste') });
    expect(consulted).toEqual([]);
  });

  it('does not consult when pasting from outside is not turned off (#1326)', () => {
    inputConditions = null;
    pasteInto(el('.native-edit-context'), 'OUTSIDE');
    dropInto(el('.native-edit-context'), 'OUTSIDE');
    pastedText = 'OUTSIDE';
    afterPaste({ range: {} });
    expect(consulted).toEqual([]);
  });

  it.each([
    ['nothing is specified', null],
    ['pasting is allowed', { externalText: 'allow', assist: null }],
    [
      'only typing aids are specified',
      { externalText: null, assist: { completion: false, brackets: true, indent: true } },
    ],
    ['the conditions cannot be checked', 'unknown'],
  ] as [string, InputConditions][])('accepts and records a paste as before when %s', (_label, conditions) => {
    inputConditions = conditions;

    pasteInto(el('.native-edit-context'), 'OUTSIDE');

    expect(record.mock.calls[0]![0]).toMatchObject({ type: 'externalInput', data: 'OUTSIDE' });
    expect(showMergedNotification).not.toHaveBeenCalled();
  });
});
