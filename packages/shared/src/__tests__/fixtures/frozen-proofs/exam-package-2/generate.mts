/**
 * exam-package@2 で受けた試験の、凍結 proof と問題パッケージを**一度だけ**生成したスクリプト (#1402)。
 *
 * **作り直さないこと** (README.md)。書き込みは `flag: 'wx'` で、既存のファイルがあれば失敗する。
 *
 *   npx tsx packages/shared/src/__tests__/fixtures/frozen-proofs/exam-package-2/generate.mts [出力先]
 *   npx biome format --write packages/shared/src/__tests__/fixtures/frozen-proofs/exam-package-2/
 *
 * - 1 問目に答えた試験: variant・入力条件 (貼り付けの禁止と、補完・自動インデントを切る指定) つき、starter あり
 * - イベントは、`../typing-proof-2/` と同じ記録器 (`../../typingProofV2Fixtures.ts`) でつなぐ。時計は仮想
 * - テスト鍵は実行のたびに新しく作り、公開鍵の registry エントリだけを書き出す。秘密鍵は捨てる
 * - `expected.json` は検証器の出力から作らず、ここで手で書く
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildExamPackageV2,
  computeBundleProblemHash,
  computeHash,
  EXAM_BUNDLE_SCHEMA,
  examPackageCoreOfV2,
  type EditorAssistDeclaration,
  type ExamBundle,
  type HumanAttestationEventData,
} from '../../../../index.js';
import { computeExamPackageHashV2 } from '../../../../specs/typingProofV2/index.js';
import { V2Recorder } from '../../typingProofV2Fixtures.js';

const OUT_DIR = process.argv[2] ?? fileURLToPath(new URL('./', import.meta.url));

const CHECKPOINT_KEY_ID = 'frozen-exam-package-2-checkpoint-0001';
const EXAM_AUTHORITY_KEY_ID = 'frozen-exam-package-2-0001';
const KEY_VALID_FROM = '2026-01-01T00:00:00.000Z';
const RELEASE_TIME = '2026-12-01T00:00:00.000Z';
const STARTED_AT = '2026-12-26T00:00:00.000Z';
/** README と `specFrozenExamPackageV2.test.ts` が使う監督コード */
const START_TOKEN = 'H4D8W2NP';
const STARTER = '/* TODO */\n';

function writeJson(name: string, value: unknown): void {
  writeFileSync(join(OUT_DIR, name), `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  console.log(`wrote ${name}`);
}

const randomHex = (bytes: number): string => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('hex');

async function newKey(keyId: string, description: string) {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const { kty, crv, x, y } = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  const entry = {
    keyId,
    algorithm: 'ECDSA-P256',
    publicKeyJwk: { kty, crv, x, y },
    status: 'active',
    validFrom: KEY_VALID_FROM,
    description: `${description} (#1402). Private key discarded; never add to the production registry.`,
  };
  return { signer: { keyId, privateKey: pair.privateKey }, entry };
}

function attestation(action: string): HumanAttestationEventData {
  return {
    verified: false,
    score: 0,
    action,
    timestamp: STARTED_AT,
    hostname: 'typedcode.dev',
    signature: 'unsigned',
    success: false,
  };
}

const checkpointKey = await newKey(CHECKPOINT_KEY_ID, 'Test checkpoint key for the frozen exam-package@2 proof');
const authorityKey = await newKey(EXAM_AUTHORITY_KEY_ID, 'Test exam authority key for the frozen exam-package@2');

const bundle: ExamBundle = {
  schema: EXAM_BUNDLE_SCHEMA,
  problems: [
    {
      problemId: 'p1',
      statement: '# Problem 1\n\nStore the sum of 1 and 2 in s.\n',
      starter: { filename: 'p1.c', language: 'c', content: STARTER },
    },
    { problemId: 'p2', statement: '# Problem 2\n\nPrint the product of 6 and 7.\n' },
  ],
};
const file = await buildExamPackageV2(
  {
    examId: 'frozen-exam-package-2',
    problemId: 'bundle',
    variant: 'A',
    // 解錠を試すテストを速くするための軽い値 (値は core に載って署名される)
    kdf: { salt: randomHex(16), params: { memKiB: 256, iterations: 1, parallelism: 1 } },
    releaseTime: RELEASE_TIME,
    deadline: '2999-12-31T23:59:59.999Z',
    allowed: { languages: ['c'] },
    seb: null,
    input: { externalText: 'deny', assist: { completion: false, brackets: true, indent: false } },
  },
  bundle,
  START_TOKEN,
  authorityKey.signer
);
const packageHash = computeExamPackageHashV2(examPackageCoreOfV2(file));
const problem = bundle.problems[0]!;
const problemContentHash = await computeBundleProblemHash(problem);

const r = new V2Recorder({
  exam: {
    packageSpec: 'exam-package@2',
    examId: file.examId,
    problemId: problem.problemId,
    variant: file.variant,
    packageHash,
    problemContentHash,
    startToken: START_TOKEN,
  },
  sessionId: 'frozen-exam-package-2-session',
  rootNonce: randomHex(32),
  startedAt: STARTED_AT,
});
/** 指定のとおりに切った状態の宣言 (編集した editor が起動のときに残すもの) */
const editorAssist: EditorAssistDeclaration = {
  schema: 'editor-assist/2',
  quickSuggestions: false,
  suggestOnTriggerCharacters: false,
  wordBasedSuggestions: 'off',
  snippetSuggestions: 'none',
  inlineSuggest: false,
  tabCompletion: 'off',
  acceptSuggestionOnEnter: 'on',
  parameterHints: false,
  autoClosingBrackets: 'languageDefined',
  autoClosingQuotes: 'languageDefined',
  autoSurround: 'languageDefined',
  formatOnType: false,
  formatOnPaste: false,
  suggestOnInvoke: false,
  autoClosingComments: 'languageDefined',
  autoIndent: 'none',
};
r.record({ type: 'humanAttestation', data: attestation('exam_start') });
r.record({
  type: 'examOpened',
  data: {
    examId: file.examId,
    problemId: problem.problemId,
    variant: file.variant,
    packageHash,
    problemContentHash,
    openedAt: STARTED_AT,
  },
});
r.language('c');
r.record({
  type: 'templateInjection',
  data: {
    templateName: `${file.examId}/${problem.problemId}`,
    templateHash: problemContentHash,
    filename: 'p1.c',
    content: STARTER,
    contentHash: await computeHash(STARTER),
    contentLength: STARTER.length,
    totalFilesInTemplate: 1,
    injectionSource: 'file_import',
  },
});
r.content = STARTER;
r.record({
  type: 'environmentProbe',
  data: { webdriver: false, automationGlobals: [], editorAssist, trigger: 'start', status: 'ok' },
});
r.type('int s = 1 + 2;\n').advance(12_000);
await r.signAndReceive(checkpointKey.signer);
r.type('s = s;\n').advance(3000);
r.record({ type: 'preExportAttestation', data: attestation('export_proof') });
const last = await r.sign(checkpointKey.signer);

writeJson('checkpoint-key.json', { ...checkpointKey.entry, environment: 'production' });
writeJson('exam-authority-key.json', authorityKey.entry);
writeJson('exam.package.json', file);
writeJson('exam.proof.json', { ...r.exportProof(), filename: 'p1.c' });
writeJson('expected.json', {
  evaluationTime: '2026-12-31T00:00:00.000Z',
  packageHash,
  support: { status: 'supported', spec: 'typing-proof@2', declared: { kind: 'typing-proof', specVersion: 2 } },
  integrity: 'proven',
  notApplicable: ['posw', 'sessionAnchor'],
  limitations: ['exam-key-anchor-self-declared'],
  keys: [
    { role: 'checkpoint', keyId: CHECKPOINT_KEY_ID, status: 'trusted', anchor: last.payload.serverTimestamp },
    { role: 'exam-authority', keyId: EXAM_AUTHORITY_KEY_ID, status: 'trusted', anchor: RELEASE_TIME },
  ],
  verifiedIds: { examId: file.examId, problemId: problem.problemId, variant: 'A' },
  bundle,
});
