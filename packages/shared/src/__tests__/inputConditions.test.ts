/**
 * 試験の入力条件と記録の照合 `summarizeInputConditions` と、受理要件 `applyInputConditionsPolicy` のテスト (#1324)。
 *
 * コードは ADR-1017 の決定 5 の 3 つの表。検証した proof から照合する順 (アプリと同じ) で見る。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  INPUT_CONDITIONS_VIOLATION_MESSAGES,
  applyInputConditionsPolicy,
  normalizeAcceptancePolicy,
  projectSpecResult,
  summarizeInputConditions,
  verifyProofBySpec,
  type AcceptancePolicyResult,
  type ExamPackageFileV2,
  type InputConditionsEvidence,
  type InputConditionsViolationCode,
  type StoredEvent,
  type TypingAssistSetting,
} from '../index.js';
import type { ExamPackageInputV2 } from '../specs/typingProofV2/examPackage.js';
import type { EditV2 } from '../specs/typingProofV2/index.js';
import type { ExamProofBlockV2, InputType } from '../types.js';
import { createTestKeys, testContext, type TestKeys } from './fixtures/recordedProofFixtures.js';
import { V2Recorder, examFixtureV2 } from './fixtures/typingProofV2Fixtures.js';

// happy-dom の URL は file: を扱えないので、パスは node:path で組み立てる
const FROZEN = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'frozen-proofs');
const frozen = (name: string): unknown => JSON.parse(readFileSync(join(FROZEN, name), 'utf-8'));

let keys: TestKeys;
beforeAll(async () => {
  keys = await createTestKeys();
});

const DENY: ExamPackageInputV2 = { externalText: 'deny', assist: null };
const NO_COMPLETION: ExamPackageInputV2 = {
  externalText: null,
  assist: { completion: false, brackets: true, indent: true },
};

/** 実行環境の確認の記録。`editorAssist` は補助の宣言 */
const probe = (recorder: V2Recorder, editorAssist: unknown): number =>
  recorder.record({
    type: 'environmentProbe',
    data: { trigger: 'resume', status: 'ok', webdriver: false, automationGlobals: [], editorAssist } as never,
  });
const COMPLETION_DECLARED_OFF = {
  schema: 'editor-assist/2',
  quickSuggestions: false,
  suggestOnTriggerCharacters: false,
  wordBasedSuggestions: 'off',
  snippetSuggestions: 'none',
  inlineSuggest: false,
  parameterHints: false,
  suggestOnInvoke: false,
};
const COMPLETION_DECLARED_ON = { ...COMPLETION_DECLARED_OFF, quickSuggestions: true };

/** editor が残す順の、貼り付けとドロップの記録 (先に「貼ったこと」、後に本文の編集) */
class Session {
  constructor(readonly recorder: V2Recorder) {}

  external(text: string, inputType: 'insertFromPaste' | 'insertFromDrop' = 'insertFromPaste'): number {
    return this.recorder.record({ type: 'externalInput', inputType, data: text as never, rangeLength: text.length });
  }

  internal(text: string): number {
    return this.recorder.record({
      type: 'contentChange',
      inputType: 'insertFromInternalPaste',
      data: text as never,
      rangeLength: text.length,
      edit: { kind: 'unknown', group: this.recorder.group(), replacementSource: null },
    });
  }

  copy(text: string): number {
    return this.recorder.record({ type: 'copyOperation', data: text as never });
  }

  /** 本文の末尾へ入れる編集 1 回 (`texts` が複数なら、複数カーソルの 1 回の操作) */
  insert(kind: EditV2['kind'], ...texts: string[]): number {
    const edit: EditV2 = { kind, group: this.recorder.group(), replacementSource: null };
    const inputType: InputType = 'insertText';
    return texts.map((text) => this.recorder.change(this.recorder.content.length, 0, text, inputType, edit))[0]!;
  }
}

async function compare(
  input: ExamPackageInputV2 | null,
  record: (session: Session) => unknown = () => undefined
): Promise<InputConditionsEvidence | null> {
  const { file, exam } = await examFixtureV2(keys, { input });
  return summarize(proofOf(exam, record), file);
}

function proofOf(exam: ExamProofBlockV2 | undefined, record: (session: Session) => unknown = () => undefined) {
  const recorder = new V2Recorder(exam ? { exam } : {});
  recorder.language('c');
  recorder.type('int a;\n');
  record(new Session(recorder));
  recorder.type('b');
  return recorder.exportProof();
}

async function summarize(proof: unknown, examPackage: ExamPackageFileV2 | undefined) {
  const verification = await verifyProofBySpec(proof, testContext(keys, { mode: 'fast', examPackage }));
  const events = (proof as { proof: { events: StoredEvent[] } }).proof.events;
  const { integrityValid } = projectSpecResult({ proof, events, spec: verification }).result;
  return summarizeInputConditions({
    verification,
    integrityValid,
    examPackageProvided: examPackage !== undefined,
    events,
  });
}

/** 禁止の試験での外部入力の照合 */
async function denied(record: (session: Session) => unknown) {
  const evidence = await compare(DENY, record);
  if (evidence?.status !== 'evaluated') throw new Error(`not evaluated: ${JSON.stringify(evidence)}`);
  return evidence.externalInput;
}

describe('pasting and dropping from outside (ADR-1017, decision 5)', () => {
  it.each<[string, ExamPackageInputV2 | null, string]>([
    ['not specified, as there are no conditions', null, 'external-input-not-specified'],
    ['not specified, as only the typing aids are', NO_COMPLETION, 'external-input-not-specified'],
    ['allowed', { externalText: 'allow', assist: null }, 'external-input-allowed'],
  ])('does not report what was pasted when it is %s', async (_label, input, code) => {
    const evidence = await compare(input, (s) => {
      s.external('x = 1;');
      s.insert('paste', 'x = 1;');
    });
    expect(evidence).toMatchObject({
      status: 'evaluated',
      externalInput: { code, eventIndexes: [], unconfirmedInternalPastes: [] },
    });
  });

  it('says there is no record when nothing came from outside', async () => {
    expect(await denied((s) => s.insert('suggest', 'printf'))).toEqual({
      code: 'external-input-none',
      eventIndexes: [],
      unconfirmedInternalPastes: [],
    });
  });

  it('counts a paste that is recorded twice, as externalInput and as an edit, once', async () => {
    let at = -1;
    const check = await denied((s) => {
      at = s.external('x = 1;');
      s.insert('paste', 'x = 1;');
    });
    expect(check).toEqual({ code: 'external-input-recorded', eventIndexes: [at], unconfirmedInternalPastes: [] });
  });

  it('counts every paste and drop, and one operation of several cursors once', async () => {
    const at: number[] = [];
    const check = await denied((s) => {
      at.push(s.external('x'));
      s.insert('paste', 'x', 'x', 'x');
      at.push(s.external('y', 'insertFromDrop'));
      s.insert('drop', 'y');
      at.push(s.external('x'));
      s.insert('paste', 'x');
    });
    expect(check.eventIndexes).toEqual(at);
  });

  it.each(['paste', 'drop'] as const)('counts a %s edit whose own record is missing', async (kind) => {
    let at = -1;
    const check = await denied((s) => {
      at = s.insert(kind, 'x = 1;');
    });
    expect(check.eventIndexes).toEqual([at]);
  });

  it('counts two pastes in a row as two, also when the answer ends with them', async () => {
    const { file, exam } = await examFixtureV2(keys, { input: DENY });
    const recorder = new V2Recorder({ exam });
    recorder.language('c');
    const session = new Session(recorder);
    const at = [session.insert('paste', 'x'), session.insert('paste', 'y')];
    expect(await summarize(recorder.exportProof(), file)).toMatchObject({ externalInput: { eventIndexes: at } });
  });

  it('counts a paste once when text was deleted between its record and its edit', async () => {
    let at = -1;
    const check = await denied((s) => {
      at = s.external('x');
      const edit: EditV2 = { kind: 'delete', group: s.recorder.group(), replacementSource: null };
      s.recorder.change(0, 1, '', 'deleteContentBackward', edit);
      s.insert('paste', 'x');
    });
    expect(check.eventIndexes).toEqual([at]);
  });

  it('does not let one record cover a later paste, or a drop', async () => {
    const at: number[] = [];
    const check = await denied((s) => {
      at.push(s.external('x'));
      s.insert('type', 'z');
      at.push(s.insert('paste', 'x'));
      at.push(s.external('y'));
      at.push(s.insert('drop', 'y'));
    });
    expect(check.eventIndexes).toEqual(at);
  });

  it.each([
    ['pasted', 1],
    ['mixed', 1],
    ['typed', 0],
    ['internal', 0],
    ['unknown', 0],
  ] as const)('counts "replace all" with %s text %i time(s)', async (source, count) => {
    const check = await denied((s) => {
      s.insert('type', 'q');
      s.insert('type', 'q');
      s.recorder.replaceAll('q', 'pasted text', { source });
    });
    expect(check.eventIndexes).toHaveLength(count);
  });

  it('counts a replacement with text pasted in another tab once, although externalInput comes first (#1195)', async () => {
    let at = -1;
    const check = await denied((s) => {
      s.insert('type', 'q');
      at = s.external('pasted text');
      s.recorder.replaceAll('q', 'pasted text', { source: 'pasted' });
    });
    expect(check.eventIndexes).toEqual([at]);
  });

  it.each([
    'type',
    'composition',
    'suggest',
    'snippet',
    'inlineCompletion',
    'command',
    'drag',
    'undo',
    'redo',
    'unknown',
  ] as const)('does not count text that a %s edit put in', async (kind) => {
    expect((await denied((s) => s.insert(kind, 'x = 1;\ny = 2;'))).code).toBe('external-input-none');
  });

  it('does not count insertReplacementText, which dictation and word prediction leave (#1324)', async () => {
    const check = await denied((s) => {
      const edit: EditV2 = { kind: 'unknown', group: s.recorder.group(), replacementSource: null };
      const long = 'a long sentence that was put in with dictation, '.repeat(4);
      s.recorder.change(s.recorder.content.length, 0, long, 'insertReplacementText', edit);
    });
    expect(check.code).toBe('external-input-none');
  });
});

describe('pasting inside the answer', () => {
  it.each<[string, (s: Session) => void]>([
    ['is still in the answer', (s) => s.internal('int a;')],
    [
      'was cut',
      (s) => {
        s.copy('int a;');
        s.recorder.change(0, 6, '', 'deleteByCut', { kind: 'cut', group: s.recorder.group(), replacementSource: null });
        s.internal('int a;');
      },
    ],
  ])('is not counted when the text %s', async (_label, record) => {
    const check = await denied((s) => {
      record(s);
      s.insert('paste', 'int a;');
    });
    expect(check).toEqual({ code: 'external-input-none', eventIndexes: [], unconfirmedInternalPastes: [] });
  });

  it('shows a paste whose copy is not in the proof separately, not as a violation', async () => {
    let at = -1;
    const check = await denied((s) => {
      at = s.internal('int other_tab;');
      s.insert('paste', 'int other_tab;');
    });
    expect(check).toEqual({ code: 'external-input-none', eventIndexes: [], unconfirmedInternalPastes: [at] });
  });

  it('confirms the copy whatever line ends the clipboard and the answer use', async () => {
    const check = await denied((s) => {
      s.insert('type', 'one\r\ntwo');
      s.internal('one\ntwo');
      s.insert('paste', 'one\r\ntwo');
      s.insert('type', 'three\nfour');
      s.internal('three\r\nfour');
      s.insert('paste', 'three\nfour');
    });
    expect(check).toEqual({ code: 'external-input-none', eventIndexes: [], unconfirmedInternalPastes: [] });
  });

  it('counts a paste that put other text as well at one of the cursors', async () => {
    let at = -1;
    const check = await denied((s) => {
      s.copy('int');
      s.internal('int');
      at = s.insert('paste', 'int', 'other');
    });
    expect(check.eventIndexes).toEqual([at]);
  });

  it('accepts lines that were spread over as many cursors, in any order', async () => {
    const check = await denied((s) => {
      s.insert('type', 'two\none');
      s.internal('two\none');
      s.insert('paste', 'two', 'one');
    });
    expect(check.code).toBe('external-input-none');
  });

  it('counts a paste of other text than the internal record names', async () => {
    let at = -1;
    const check = await denied((s) => {
      s.internal('int a;');
      at = s.insert('paste', 'system("x");');
    });
    expect(check.eventIndexes).toEqual([at]);
  });

  it('does not let an internal record cover a drop, or a paste after other typing', async () => {
    const at: number[] = [];
    const check = await denied((s) => {
      s.internal('int a;');
      at.push(s.insert('drop', 'int a;'));
      s.internal('int a;');
      s.insert('type', 'z');
      at.push(s.insert('paste', 'int a;'));
    });
    expect(check.eventIndexes).toEqual(at);
  });
});

describe('the typing aids (ADR-1017, decision 5)', () => {
  const assist = async (setting: TypingAssistSetting | null, ...declarations: unknown[]) => {
    const evidence = await compare(setting ? { externalText: null, assist: setting } : null, (s) => {
      for (const declaration of declarations) probe(s.recorder, declaration);
    });
    return evidence?.status === 'evaluated' ? evidence.assist.code : evidence;
  };
  const OFF: TypingAssistSetting = { completion: false, brackets: true, indent: true };

  it.each<[string, TypingAssistSetting | null, unknown[]]>([
    ['assist-as-specified', OFF, [COMPLETION_DECLARED_OFF, COMPLETION_DECLARED_OFF]],
    ['assist-differs', OFF, [COMPLETION_DECLARED_OFF, COMPLETION_DECLARED_ON]],
    // 使えた記録と読めない記録の両方があれば、使えた記録を先に言う
    ['assist-differs', OFF, [null, COMPLETION_DECLARED_ON]],
    ['assist-declaration-missing', OFF, []],
    ['assist-declaration-missing', OFF, [COMPLETION_DECLARED_OFF, null]],
    ['assist-allowed', { completion: true, brackets: true, indent: true }, [COMPLETION_DECLARED_ON]],
    ['assist-not-specified', null, [COMPLETION_DECLARED_ON]],
  ])('returns %s', async (code, setting, declarations) => {
    expect(await assist(setting, ...declarations)).toBe(code);
  });
});

describe('proofs with nothing to compare', () => {
  it('says that the spec does not record the conditions for a legacy proof, with or without an exam package', async () => {
    const { file } = await examFixtureV2(keys, { input: DENY });
    const expected = { status: 'not-applicable', code: 'input-unsupported-spec' };
    const proof = frozen('exam-v1.proof.json');
    expect([await summarize(proof, file), await summarize(proof, undefined)]).toEqual([expected, expected]);
  });

  it('says that no exam package was given', async () => {
    const { exam } = await examFixtureV2(keys, { input: DENY });
    expect(await summarize(proofOf(exam), undefined)).toEqual({
      status: 'not-applicable',
      code: 'input-package-not-provided',
    });
  });

  it('does not use the conditions of a package that was changed after it was signed', async () => {
    const { file, exam } = await examFixtureV2(keys, { input: DENY });
    expect(await summarize(proofOf(exam), { ...file, input: null })).toEqual({
      status: 'not-applicable',
      code: 'input-binding-not-verified',
    });
  });

  it('says that the binding is not verified when the proof has no exam block', async () => {
    const { file } = await examFixtureV2(keys, { input: DENY });
    expect(await summarize(proofOf(undefined), file)).toEqual({
      status: 'not-applicable',
      code: 'input-binding-not-verified',
    });
  });

  it('says nothing when the integrity check failed', async () => {
    const { file, exam } = await examFixtureV2(keys, { input: DENY });
    const proof = proofOf(exam);
    proof.content += 'x';
    expect(await summarize(proof, file)).toBeNull();
  });

  it('says nothing when the version is not supported', async () => {
    const { file, exam } = await examFixtureV2(keys, { input: DENY });
    expect(await summarize({ ...proofOf(exam), specVersion: 99 }, file)).toBeNull();
  });
});

describe('the input conditions requirement', () => {
  const REQUIRED = { requireInputConditions: true };
  const policy = (overrides: Partial<AcceptancePolicyResult> = {}): AcceptancePolicyResult => ({
    applied: normalizeAcceptancePolicy({}),
    evaluated: true,
    violations: [],
    ...overrides,
  });
  type Codes = Extract<InputConditionsEvidence, { status: 'evaluated' }>;
  const evaluated = (
    externalInput: Codes['externalInput']['code'],
    assist: Codes['assist']['code']
  ): InputConditionsEvidence => ({
    status: 'evaluated',
    externalInput: { code: externalInput, eventIndexes: [], unconfirmedInternalPastes: [] },
    assist: { code: assist, turnedOff: [], differences: [] },
  });
  const VIOLATIONS: Record<InputConditionsViolationCode, InputConditionsEvidence> = {
    'external-input-recorded': evaluated('external-input-recorded', 'assist-as-specified'),
    'assist-differs': evaluated('external-input-none', 'assist-differs'),
    'assist-declaration-missing': evaluated('external-input-none', 'assist-declaration-missing'),
    'input-unsupported-spec': { status: 'not-applicable', code: 'input-unsupported-spec' },
    'input-package-not-provided': { status: 'not-applicable', code: 'input-package-not-provided' },
    'input-binding-not-verified': { status: 'not-applicable', code: 'input-binding-not-verified' },
  };

  it('returns the same policy result when the conditions are not required, whatever the evidence says', () => {
    const before = policy();
    for (const evidence of Object.values(VIOLATIONS)) {
      expect(applyInputConditionsPolicy(before, evidence, { requireInputConditions: false })).toBe(before);
    }
  });

  it.each([
    ['external-input-none', 'assist-as-specified'],
    ['external-input-allowed', 'assist-allowed'],
    ['external-input-not-specified', 'assist-not-specified'],
  ] as const)('accepts %s with %s', (externalInput, assist) => {
    expect(applyInputConditionsPolicy(policy(), evaluated(externalInput, assist), REQUIRED)).toEqual({
      ...policy(),
      inputConditionsApplied: REQUIRED,
    });
  });

  it.each(Object.keys(VIOLATIONS) as InputConditionsViolationCode[])(
    'rejects %s with its own code and message',
    (code) => {
      const result = applyInputConditionsPolicy(policy(), VIOLATIONS[code], REQUIRED);
      expect(result.violations).toEqual([{ code, message: INPUT_CONDITIONS_VIOLATION_MESSAGES[code] }]);
    }
  );

  it('reports the paste and the typing aids together, after the violations of the other requirements', () => {
    const before = policy({ violations: [{ code: 'signed-checkpoints-missing', message: 'm' }] });
    const result = applyInputConditionsPolicy(before, evaluated('external-input-recorded', 'assist-differs'), REQUIRED);
    expect(result.violations.map((v) => v.code)).toEqual([
      'signed-checkpoints-missing',
      'external-input-recorded',
      'assist-differs',
    ]);
  });

  it('gives every code a readable message of its own, without calling it misconduct', () => {
    const messages = Object.values(INPUT_CONDITIONS_VIOLATION_MESSAGES);
    expect(new Set(messages).size).toBe(Object.keys(VIOLATIONS).length);
    for (const message of messages) {
      expect(message).toMatch(/^Input conditions are required but \S/);
      expect(message).not.toMatch(/cheat|misconduct|fraud|dishonest/i);
    }
  });

  it('adds no violation when the policy was not evaluated', () => {
    const result = applyInputConditionsPolicy(policy({ evaluated: false }), null, REQUIRED);
    expect([result.evaluated, result.violations, result.inputConditionsApplied]).toEqual([false, [], REQUIRED]);
  });

  it('throws instead of accepting when an evaluated policy comes without evidence', () => {
    expect(() => applyInputConditionsPolicy(policy(), null, REQUIRED)).toThrow('Input conditions evidence is required');
  });
});
