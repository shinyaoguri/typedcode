/**
 * 試験の入力条件と記録の照合 (#1324 / ADR-1017 決定 5) が、検証 Web と verify-cli で同じ結果になることと、verify-cli の
 * `--require-input-conditions` の合流の規則。
 *
 * verify-cli の戻り値もここで見る: 記録は shared のテスト用の記録器 (`typingProofV2Fixtures.ts`) で作り、それは verify-cli の
 * `rootDir` の外で import できない (`cliSebRequirement.test.ts` と同じ事情)。照合の規則は shared の `inputConditions.test.ts`、
 * 実プロセスの終了コードと出力は verify-cli の `cliInputConditions.test.ts` が見る。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { InputConditionsEvidence } from '@typedcode/shared';
import { createTestKeys } from '../../../../shared/src/__tests__/fixtures/recordedProofFixtures.js';
import { V2Recorder, examFixtureV2 } from '../../../../shared/src/__tests__/fixtures/typingProofV2Fixtures.js';
import { verifyProof, type VerifyProofOptions } from '../../../../verify-cli/src/verify.js';
import type { ProofFile } from '../../types.js';
import { isOverallValid, runProofVerification } from '../proofVerification.js';

type Input = NonNullable<Parameters<typeof examFixtureV2>[1]>['input'];

const HERE = dirname(fileURLToPath(import.meta.url));
const LEGACY = JSON.parse(
  readFileSync(join(HERE, '../../../../verify-cli/src/__tests__/fixtures/proofs/valid.json'), 'utf-8')
) as ProofFile;

const DENY: Input = { externalText: 'deny', assist: null };
const ALLOW: Input = { externalText: 'allow', assist: { completion: true, brackets: true, indent: true } };
const NO_INDENT: Input = { externalText: null, assist: { completion: true, brackets: true, indent: false } };

type Record = 'paste' | 'otherTab' | 'dictation' | 'indentOff' | 'indentOn';

let keys: Awaited<ReturnType<typeof createTestKeys>>;
beforeAll(async () => {
  keys = await createTestKeys();
});

function record(recorder: V2Recorder, what: Record): void {
  const edit = (kind: 'paste' | 'unknown') => ({ kind, group: recorder.group(), replacementSource: null });
  const insert = (text: string, kind: 'paste' | 'unknown') =>
    recorder.change(recorder.content.length, 0, text, 'insertReplacementText', edit(kind));
  switch (what) {
    case 'paste':
      recorder.record({ type: 'externalInput', inputType: 'insertFromPaste', data: 'pasted' as never });
      insert('pasted', 'paste');
      break;
    case 'otherTab':
      recorder.record({
        type: 'contentChange',
        inputType: 'insertFromInternalPaste',
        data: 'from another tab' as never,
        edit: edit('unknown'),
      });
      insert('from another tab', 'paste');
      break;
    case 'dictation':
      insert('a sentence put in with dictation', 'unknown');
      break;
    default:
      recorder.record({
        type: 'environmentProbe',
        data: {
          trigger: 'resume',
          status: 'ok',
          webdriver: false,
          automationGlobals: [],
          editorAssist: { schema: 'editor-assist/2', autoIndent: what === 'indentOff' ? 'none' : 'full' },
        } as never,
      });
  }
}

/** 条件 `input` の試験を受けた答案と、その問題パッケージ */
async function submission(input: Input, ...records: Record[]) {
  const { file, exam } = await examFixtureV2(keys, { input });
  const recorder = new V2Recorder({ exam });
  recorder.language('c');
  for (const what of records) record(recorder, what);
  return { proof: recorder.type('int x;\n').exportProof() as unknown as ProofFile, file: file as unknown };
}

const verifyWithCli = (proof: ProofFile, examPackage: unknown, options: VerifyProofOptions = {}) =>
  verifyProof(proof, {
    mode: 'fast',
    signedCheckpointKeyRegistry: [keys.checkpointEntry],
    examAuthorityKeyRegistry: [keys.examAuthorityEntry],
    examPackage,
    ...options,
  });

const verifyWithWeb = (proof: ProofFile, examPackage: unknown) =>
  runProofVerification(proof, {
    mode: 'fast',
    signedCheckpointKeyRegistry: [keys.checkpointEntry],
    examAuthorityRegistry: [keys.examAuthorityEntry],
    sealedExamPackage: examPackage,
  });

/** 決定 5 の表の行。`[貼り付けの code, 補助の code]` か、照合できない理由 */
const codesOf = (evidence: InputConditionsEvidence | undefined) =>
  evidence?.status === 'evaluated' ? [evidence.externalInput.code, evidence.assist.code] : evidence?.code;

describe('the comparison with the input conditions of the exam package (#1324)', () => {
  it.each<[Input, Record[], string[]]>([
    [DENY, [], ['external-input-none', 'assist-not-specified']],
    [DENY, ['dictation'], ['external-input-none', 'assist-not-specified']],
    [DENY, ['otherTab'], ['external-input-none', 'assist-not-specified']],
    [DENY, ['paste'], ['external-input-recorded', 'assist-not-specified']],
    [ALLOW, ['paste', 'indentOn'], ['external-input-allowed', 'assist-allowed']],
    [null, ['paste', 'indentOn'], ['external-input-not-specified', 'assist-not-specified']],
    [NO_INDENT, ['indentOff'], ['external-input-not-specified', 'assist-as-specified']],
    [NO_INDENT, ['indentOff', 'indentOn'], ['external-input-not-specified', 'assist-differs']],
    [NO_INDENT, [], ['external-input-not-specified', 'assist-declaration-missing']],
  ])('is the same in verify (web) and verify-cli for %j with %j', async (input, records, codes) => {
    const { proof, file } = await submission(input, ...records);
    const [web, cli] = [await verifyWithWeb(proof, file), await verifyWithCli(proof, file)];

    expect(codesOf(web.inputConditions)).toEqual(codes);
    expect(web.inputConditions).toEqual(cli.inputConditions);
    // 要件を立てなければ、どの結果でも結論を変えない
    expect([isOverallValid(web), cli.valid, cli.policy.violations]).toEqual([true, true, []]);
    expect(cli.policy).not.toHaveProperty('inputConditionsApplied');
  });

  it.each<[string, () => Promise<{ proof: ProofFile; file: unknown }>]>([
    ['input-package-not-provided', async () => ({ ...(await submission(DENY)), file: undefined })],
    ['input-binding-not-verified', async () => ({ ...(await submission(DENY)), file: (await submission(ALLOW)).file })],
    ['input-unsupported-spec', async () => ({ proof: LEGACY, file: undefined })],
  ])('gives %s as the reason in both when nothing can be compared', async (code, given) => {
    const { proof, file } = await given();
    const web = await verifyWithWeb(proof, file);

    expect(codesOf(web.inputConditions)).toBe(code);
    expect((await verifyWithCli(proof, file, { requireInputConditions: true })).inputConditions).toEqual(
      web.inputConditions
    );
    // CLI は、要件を立てなければ、照合できない理由を足さない
    expect(await verifyWithCli(proof, file)).not.toHaveProperty('inputConditions');
  });

  it('is withheld by both for a proof whose content was replaced', async () => {
    const { proof, file } = await submission(DENY, 'paste');
    proof.content += 'tampered';
    const [web, cli] = [
      await verifyWithWeb(proof, file),
      await verifyWithCli(proof, file, { requireInputConditions: true }),
    ];

    expect([web.inputConditions, cli.inputConditions]).toEqual([undefined, undefined]);
    expect([cli.valid, cli.policy.evaluated, cli.policy.violations]).toEqual([false, false, []]);
  });
});

describe('verify-cli with --require-input-conditions', () => {
  const required = async (input: Input, ...records: Record[]) => {
    const { proof, file } = await submission(input, ...records);
    return verifyWithCli(proof, file, { requireInputConditions: true });
  };

  it.each<[Input, Record[]]>([
    [DENY, ['dictation', 'otherTab']],
    [ALLOW, ['paste', 'indentOn']],
    [null, ['paste']],
    [NO_INDENT, ['paste', 'indentOff']],
  ])('accepts %j with %j', async (input, records) => {
    const result = await required(input, ...records);
    expect([result.valid, result.policy.violations]).toEqual([true, []]);
  });

  it.each<[Input, Record[], string]>([
    [DENY, ['paste'], 'external-input-recorded'],
    [NO_INDENT, ['indentOn'], 'assist-differs'],
    [NO_INDENT, [], 'assist-declaration-missing'],
  ])('fails %j with %j as the policy violation %s, keeping the integrity', async (input, records, code) => {
    const result = await required(input, ...records);
    expect([result.valid, result.integrityValid]).toEqual([false, true]);
    expect(result.assurance.integrity).not.toBe('failed');
    expect(result.policy.violations.map((v) => v.code)).toEqual([code]);
    expect(result.errorMessage).toBe(result.policy.violations[0]!.message);
  });

  it('fails when no exam package was given, and keeps the reason when the binding failed', async () => {
    const { proof, file } = await submission(DENY);
    const without = await verifyWithCli(proof, undefined, { requireInputConditions: true });
    expect(without.policy.violations.map((v) => v.code)).toEqual(['input-package-not-provided']);

    const other = await verifyWithCli(proof, (await submission(ALLOW)).file, { requireInputConditions: true });
    expect([other.valid, other.policy.evaluated, other.policy.violations]).toEqual([false, false, []]);
    expect(codesOf(other.inputConditions)).toBe('input-binding-not-verified');
    expect(file).toBeDefined();
  });

  it('adds its violation after the ones of the other requirements', async () => {
    const { proof, file } = await submission(DENY, 'paste');
    const result = await verifyWithCli(proof, file, { requireInputConditions: true, requireSeb: true });
    expect(result.policy.violations.map((v) => v.code)).toEqual(['seb-not-specified', 'external-input-recorded']);
  });
});
