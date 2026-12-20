// @vitest-environment happy-dom
/**
 * FindReplaceTracker (#1143、ADR-0069 決定 3) のテスト: 検索と置換をいつ・何を記録するか。
 *
 * Monaco の窓は偽物 (`fixtures/fakeFindController.ts`)、欄への入力は DOM の `input` / `paste` / `drop` で起こす。
 * 実物の Monaco での流れは `packages/e2e/tests/find-replace-recording.spec.ts` が見る。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordEventInput, typingProofV2 } from '@typedcode/shared';
import type { TabProofSpec } from '../../config/proofSpec.js';
import { SessionContentRegistry } from '../../core/SessionContentRegistry.js';
import { MATCH_COUNT_LIMIT } from '../findController.js';
import { FindReplaceTracker } from '../FindReplaceTracker.js';
import { FakeFindController } from './fixtures/fakeFindController.js';

type FieldName = 'searchString' | 'replaceString';

const CODE = 'let counter = 1; counter += 1;';

let controller: FakeFindController;
let registry: SessionContentRegistry;
let tracker: FindReplaceTracker;
let recorded: RecordEventInput[];
/** 表示中のタブの証明。タブごとに別の object にする */
let activeProof: { spec: TabProofSpec } | null;
let selection: { text: string; word: string | null };
let fields: Record<FieldName, HTMLTextAreaElement>;

function setUp(contribution: unknown = controller): void {
  document.body.innerHTML = `<div id="editor"><div class="find-widget">
    <div class="find-part"><textarea></textarea></div>
    <div class="replace-part"><textarea></textarea></div>
  </div></div>`;
  fields = {
    searchString: document.querySelector('.find-part textarea')!,
    replaceString: document.querySelector('.replace-part textarea')!,
  };
  const editor = {
    getContribution: () => contribution,
    getContainerDomNode: () => document.getElementById('editor')!,
    getPosition: () => ({ lineNumber: 3, column: 5 }),
    getSelection: () => ({
      isEmpty: () => selection.text === '',
      getStartPosition: () => ({ lineNumber: 1, column: 1 }),
    }),
    getModel: () => ({
      getValueInRange: () => selection.text,
      getWordAtPosition: () => (selection.word === null ? null : { word: selection.word }),
    }),
  };
  registry = new SessionContentRegistry();
  registry.setGetAllContentsCallback(() => [CODE]);
  recorded = [];
  tracker = new FindReplaceTracker({
    isInternalContent: (text) => registry.isInternalContent(text),
    getActiveProof: () => activeProof,
    record: (event) => recorded.push(event),
  });
  tracker.attach(editor as never);
}

/** 利用者が欄を書き換えた: 欄の値が変わり、`input` が届き、Monaco が窓の状態を変える */
function userInput(field: FieldName, value: string, inputType: string, data: string | null = null): void {
  fields[field].value = value;
  fields[field].dispatchEvent(new InputEvent('input', { bubbles: true, inputType, data }));
  controller.state.change({ [field]: value });
}
function typeInto(field: FieldName, text: string): void {
  for (const char of text) userInput(field, fields[field].value + char, 'insertText', char);
}
/** 貼り付け・ドロップのイベントだけを起こす (欄に入ったことを知らせる `input` は、この後に届く) */
function announceTransfer(field: FieldName, text: string, via: 'paste' | 'drop'): void {
  const event = new Event(via, { bubbles: true });
  const key = via === 'paste' ? 'clipboardData' : 'dataTransfer';
  Object.defineProperty(event, key, { value: { getData: () => text } });
  fields[field].dispatchEvent(event);
}
function transferInto(field: FieldName, text: string, via: 'paste' | 'drop' = 'paste'): void {
  announceTransfer(field, text, via);
  userInput(field, fields[field].value + text, via === 'paste' ? 'insertFromPaste' : 'insertFromDrop');
}
/** 検索欄の文字列を全部、置換欄へ引いた。ブラウザは、元の欄から消した `input` を、落とした欄の `input` より先に出す */
function dragSearchTextToReplacement(): void {
  const text = fields.searchString.value;
  announceTransfer('replaceString', text, 'drop');
  userInput('searchString', '', 'deleteByDrag');
  userInput('replaceString', text, 'insertFromDrop');
}
/** Monaco が欄を書き換えた (履歴・選択からの自動入力)。`input` は届かない */
function programInput(field: FieldName, value: string): void {
  fields[field].value = value;
  controller.state.change({ [field]: value });
}

/** その仕様の、別のタブを表示する */
function showTab(spec: TabProofSpec): { spec: TabProofSpec } {
  activeProof = { spec };
  return activeProof;
}
/** 置換の編集を記録する直前の呼び出しと、その編集の記録 (`EditorController` がする) */
function replaceAll(group = 0): void {
  const replacementSource = tracker.beforeReplaceEdit('replaceAll', group);
  recorded.push({ type: 'contentChange', edit: { kind: 'replaceAll', group, replacementSource } });
}

const searches = () => recorded.filter((e) => e.type === 'searchPerformed').map((e) => e.data);
const replaces = () =>
  recorded.filter((e) => e.type === 'replacePerformed').map((e) => e.data as typingProofV2.ReplacePerformedDataV2);

beforeEach(() => {
  controller = new FakeFindController();
  showTab('typing-proof@2');
  selection = { text: '', word: null };
  setUp();
  controller.state.change({ isRevealed: true });
});

describe('searchPerformed', () => {
  it('is not recorded while the search text is being typed', () => {
    typeInto('searchString', 'abc');
    expect(recorded).toEqual([]);
  });

  it('records the search text, its source, and the options when the user moves to a match', () => {
    typeInto('searchString', 'abc');
    controller.state.change({ isRegex: true, matchCase: true, wholeWord: true });
    controller.moveToNextMatch();
    expect(recorded).toEqual([
      {
        type: 'searchPerformed',
        data: {
          query: { text: 'abc', length: 3 },
          querySource: 'typed',
          regex: true,
          matchCase: true,
          wholeWord: true,
        },
      },
    ]);
  });

  it('is recorded when the search field loses the focus', () => {
    typeInto('searchString', 'abc');
    fields.searchString.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(searches()).toHaveLength(1);
  });

  it('is recorded when the widget is closed', () => {
    typeInto('searchString', 'abc');
    controller.state.change({ isRevealed: false });
    expect(searches()).toHaveLength(1);
  });

  it('is not repeated while the condition stays the same', () => {
    typeInto('searchString', 'abc');
    controller.moveToNextMatch();
    controller.moveToPrevMatch();
    controller.state.change({ isRevealed: false });
    expect(searches()).toHaveLength(1);
  });

  it('is recorded again when an option changes', () => {
    typeInto('searchString', 'abc');
    controller.moveToNextMatch();
    controller.state.change({ matchCase: true });
    controller.moveToNextMatch();
    expect(searches()).toHaveLength(2);
  });

  it('is recorded again for the same condition in another tab', () => {
    typeInto('searchString', 'abc');
    controller.moveToNextMatch();
    showTab('typing-proof@2');
    controller.moveToNextMatch();
    expect(searches()).toHaveLength(2);
  });

  it('is not recorded for an empty search text', () => {
    controller.moveToNextMatch();
    controller.state.change({ isRevealed: false });
    expect(recorded).toEqual([]);
  });

  it.each([
    ['of typing-proof@1', { spec: 'typing-proof@1' }],
    ['of legacy', { spec: 'legacy' }],
    ['that does not exist', null],
  ] as const)('is not recorded for a tab %s', (_label, proof) => {
    activeProof = proof;
    typeInto('searchString', 'abc');
    controller.moveToNextMatch();
    expect(recorded).toEqual([]);
  });

  it('keeps the first 1,000 characters and the original length of a long search text', () => {
    transferInto('searchString', 'q'.repeat(1500));
    controller.moveToNextMatch();
    expect(searches()).toMatchObject([{ query: { text: 'q'.repeat(1000), length: 1500 } }]);
  });

  it('is recorded again when two long search texts differ only after the kept part', () => {
    for (const lastChar of ['1', '2']) {
      userInput('searchString', '', 'deleteContentBackward');
      transferInto('searchString', `${'q'.repeat(1499)}${lastChar}`);
      controller.moveToNextMatch();
    }
    expect(searches()).toHaveLength(2);
  });
});

describe('where the text of the fields came from', () => {
  const sourceOfSearch = () => {
    controller.moveToNextMatch();
    return (searches().at(-1) as typingProofV2.SearchPerformedDataV2).querySource;
  };

  it.each(['paste', 'drop'] as const)('is pasted for external text brought by %s', (via) => {
    transferInto('searchString', 'external()', via);
    expect(sourceOfSearch()).toBe('pasted');
  });

  it.each(['paste', 'drop'] as const)('is internal for text of the session brought by %s', (via) => {
    transferInto('searchString', 'counter', via);
    expect(sourceOfSearch()).toBe('internal');
  });

  it('is internal for text of the session dragged from the search field to the replacement field', () => {
    typeInto('searchString', 'counter');
    dragSearchTextToReplacement();
    expect(tracker.beforeReplaceEdit('replace', 0)).toBe('internal');
  });

  it('is pasted when a paste arrives without readable text', () => {
    userInput('searchString', 'xy', 'insertFromPaste');
    expect(sourceOfSearch()).toBe('pasted');
  });

  it('is internal when Monaco seeds the field from the selected code', () => {
    selection = { text: 'counter', word: null };
    programInput('searchString', 'counter');
    expect(sourceOfSearch()).toBe('internal');
  });

  it('is internal when Monaco seeds the field from the word under the cursor', () => {
    selection = { text: '', word: 'counter' };
    programInput('searchString', 'counter');
    expect(sourceOfSearch()).toBe('internal');
  });

  it('is internal when Monaco escapes the selected code for a regex search', () => {
    selection = { text: 'f(x)', word: null };
    programInput('searchString', 'f\\(x\\)');
    expect(sourceOfSearch()).toBe('internal');
  });

  it('is unknown when the field changed without a tracked input', () => {
    programInput('searchString', 'elsewhere');
    expect(sourceOfSearch()).toBe('unknown');
  });

  it('is unknown when the widget holds a value that was never announced', () => {
    typeInto('searchString', 'abc');
    controller.state.searchString = 'abd';
    expect(sourceOfSearch()).toBe('unknown');
  });

  it('stays pasted when undo brings external text back', () => {
    transferInto('searchString', 'external()');
    typeInto('searchString', '1');
    userInput('searchString', 'external()', 'historyUndo');
    expect(sourceOfSearch()).toBe('pasted');
  });

  it('follows a tab that does not record, so that switching tabs does not hide the source', () => {
    showTab('typing-proof@1');
    transferInto('searchString', 'external()');
    showTab('typing-proof@2');
    expect(sourceOfSearch()).toBe('pasted');
  });

  it('never makes text in the fields count as written in the session', () => {
    transferInto('searchString', 'external()');
    transferInto('replaceString', 'alsoExternal()');
    controller.moveToNextMatch();
    expect(registry.isInternalContent('external()')).toBe(false);
    expect(registry.isInternalContent('alsoExternal()')).toBe(false);
  });
});

describe('replacePerformed', () => {
  it('is recorded after the search and before the edit, with the group of the edit', () => {
    typeInto('searchString', 'a');
    transferInto('replaceString', 'xy');
    controller.state.change({ preserveCase: true, matchesCount: 2 });
    controller.onReplace = (kind) => {
      const replacementSource = tracker.beforeReplaceEdit(kind, 7);
      recorded.push({ type: 'contentChange', edit: { kind, group: 7, replacementSource } });
    };
    controller.replaceAll();
    expect(recorded).toEqual([
      { type: 'searchPerformed', data: expect.objectContaining({ query: { text: 'a', length: 1 } }) },
      {
        type: 'replacePerformed',
        data: {
          query: { text: 'a', length: 1 },
          querySource: 'typed',
          regex: false,
          matchCase: false,
          wholeWord: false,
          replacement: { text: 'xy', length: 2 },
          replacementSource: 'pasted',
          preserveCase: true,
          group: 7,
          matchCount: 2,
        },
      },
      { type: 'contentChange', edit: { kind: 'replaceAll', group: 7, replacementSource: 'pasted' } },
    ]);
  });

  it('leaves only the search when the replacement changed nothing', () => {
    typeInto('searchString', 'a');
    typeInto('replaceString', 'b');
    controller.replaceAll();
    expect(recorded.map((e) => e.type)).toEqual(['searchPerformed']);
  });

  it('counts one match for a single replacement', () => {
    typeInto('searchString', 'a');
    controller.state.change({ matchesCount: 5 });
    tracker.beforeReplaceEdit('replace', 0);
    expect(replaces()).toMatchObject([{ matchCount: 1 }]);
  });

  it.each([
    [MATCH_COUNT_LIMIT - 1, MATCH_COUNT_LIMIT - 1],
    [MATCH_COUNT_LIMIT, null],
    [0, null],
  ])('records %s counted matches as %s', (matchesCount, matchCount) => {
    typeInto('searchString', 'a');
    controller.state.change({ matchesCount });
    tracker.beforeReplaceEdit('replaceAll', 0);
    expect(replaces()).toMatchObject([{ matchCount }]);
  });

  it.each([
    ['of typing-proof@1', { spec: 'typing-proof@1' }],
    ['of legacy', { spec: 'legacy' }],
    ['that does not exist', null],
  ] as const)('is not recorded for a tab %s', (_label, proof) => {
    typeInto('searchString', 'a');
    activeProof = proof;
    tracker.beforeReplaceEdit('replace', 0);
    expect(recorded).toEqual([]);
  });
});

// #1195: 窓は全タブで共有なので、貼ったタブと置換したタブが違うことがある。編集に出どころを残せない仕様のタブでは、
// 外部の文字列での置換の編集より前に externalInput を残す
describe('the external input of a replacement in a tab that cannot keep the source in the edit', () => {
  const externalInputs = () => recorded.filter((e) => e.type === 'externalInput').map((e) => e.data);

  it.each(['typing-proof@1', 'legacy'] as const)(
    'is recorded as an external paste before the edit when the text was pasted in another tab (%s)',
    (spec) => {
      transferInto('replaceString', 'xy');
      showTab(spec);
      replaceAll();
      expect(recorded).toEqual([
        {
          type: 'externalInput',
          inputType: 'insertFromPaste',
          data: 'xy',
          rangeLength: 2,
          range: { startLineNumber: 3, startColumn: 5, endLineNumber: 3, endColumn: 5 },
          description: expect.any(String),
        },
        expect.objectContaining({ type: 'contentChange' }),
      ]);
    }
  );

  it('is recorded for a tab of the same spec as the one the text was pasted in', () => {
    showTab('typing-proof@1');
    transferInto('replaceString', 'xy');
    showTab('typing-proof@1');
    replaceAll();
    expect(externalInputs()).toEqual(['xy']);
  });

  it.each(['paste', 'drop'] as const)('is not repeated in the tab that already recorded the %s itself', (via) => {
    showTab('typing-proof@1');
    transferInto('replaceString', 'xy', via);
    replaceAll();
    expect(externalInputs()).toEqual([]);
  });

  it('is not repeated in the tab that already recorded the drop of text dragged from the search field', () => {
    showTab('typing-proof@1');
    typeInto('searchString', 'xy');
    dragSearchTextToReplacement();
    replaceAll();
    expect(externalInputs()).toEqual([]);
  });

  it('is recorded once however often the text is used for replacements, in each tab', () => {
    transferInto('replaceString', 'xy');
    const first = showTab('typing-proof@1');
    replaceAll();
    replaceAll();
    showTab('legacy');
    replaceAll();
    activeProof = first;
    replaceAll();
    expect(externalInputs()).toEqual(['xy', 'xy']);
  });

  it('is recorded again when other external text has been pasted since', () => {
    const pasteIn = { spec: 'typing-proof@2' } as const;
    const replaceIn = { spec: 'typing-proof@1' } as const;
    for (const text of ['xy', 'zw']) {
      activeProof = pasteIn;
      userInput('replaceString', '', 'deleteContentBackward');
      transferInto('replaceString', text);
      activeProof = replaceIn;
      replaceAll();
    }
    expect(externalInputs()).toEqual(['xy', 'zw']);
  });

  it('carries the whole replacement text when typed characters were added to the pasted text', () => {
    transferInto('replaceString', 'xy');
    typeInto('replaceString', '1');
    showTab('typing-proof@1');
    replaceAll();
    expect(externalInputs()).toEqual(['xy1']);
  });

  it('is recorded when only a part of the external text was pasted in this tab', () => {
    transferInto('replaceString', 'xy');
    showTab('typing-proof@1');
    transferInto('replaceString', 'zw');
    replaceAll();
    expect(externalInputs()).toEqual(['xyzw']);
  });

  it('is recorded when a paste arrived without the event that records it', () => {
    showTab('typing-proof@1');
    userInput('replaceString', 'xy', 'insertFromPaste');
    replaceAll();
    expect(externalInputs()).toEqual(['xy']);
  });

  it('is recorded when text pasted in another tab comes back from the history of the field', () => {
    transferInto('replaceString', 'xy');
    userInput('replaceString', '', 'deleteContentBackward');
    showTab('typing-proof@1');
    transferInto('replaceString', 'zw');
    userInput('replaceString', 'xy', 'historyUndo');
    replaceAll();
    expect(externalInputs()).toEqual(['xy']);
  });

  it.each<[string, () => void]>([
    ['typed', () => typeInto('replaceString', 'xy')],
    ['copied from the code', () => transferInto('replaceString', 'counter')],
    ['of an unknown source', () => programInput('replaceString', 'xy')],
    [
      'not the one that the field was seen to hold',
      () => {
        transferInto('replaceString', 'xy');
        controller.state.replaceString = 'zw';
      },
    ],
    [
      'empty after a paste',
      () => {
        transferInto('replaceString', 'xy');
        userInput('replaceString', '', 'deleteByCut');
      },
    ],
  ])('is not recorded when the replacement text is %s', (_label, fill) => {
    fill();
    showTab('typing-proof@1');
    replaceAll();
    expect(externalInputs()).toEqual([]);
  });

  it('is not recorded in a typing-proof@2 tab, whose edit carries the source', () => {
    transferInto('replaceString', 'xy');
    replaceAll();
    expect(recorded.map((e) => e.type)).toEqual(['replacePerformed', 'contentChange']);
    expect(recorded.at(-1)!.edit).toMatchObject({ replacementSource: 'pasted' });
  });
});

describe('when the find widget is not readable', () => {
  it('reports the replacement source as unknown and records nothing', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setUp(null);
    transferInto('replaceString', 'xy');
    expect(tracker.beforeReplaceEdit('replace', 0)).toBe('unknown');
    expect(recorded).toEqual([]);
  });

  it('says that it is not tracking the fields, and says so only then', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(tracker.isTracking).toBe(true);
    setUp(null);
    expect(tracker.isTracking).toBe(false);
  });
});

describe('dispose', () => {
  it('stops recording', () => {
    typeInto('searchString', 'abc');
    tracker.dispose();
    controller.moveToNextMatch();
    fields.searchString.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(recorded).toEqual([]);
  });
});
