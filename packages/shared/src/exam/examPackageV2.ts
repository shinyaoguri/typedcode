/**
 * `exam-package@2` のファイル (#1172、ADR-0069 決定 7、system-spec §4.12)。
 *
 * ファイル = `{ ...ExamPackageCoreV2, signature }`。`@1` との違いは core (SEB の指定 `seb`・入力条件 `input`・`specVersion`) だけなので、
 * 封印・読み取り・鍵の判定・復号は `examPackageV1.ts` の版によらない手順を使う。core の形・packageHash・署名の式は
 * `specs/typingProofV2/examPackage.ts` が正本。
 *
 * 使うのは、検証器の問題束縛と公式の Web・CLI の読み込み (#1141) と、/author の書き出し・editor の取込 (#1144)。
 * **形はまだ凍結していない** (#1138) ので、書き出しと取込は dev の上書きのときだけ
 * 通し、配布するファイルを作らないこと。
 */

import { EXAM_AUTHORITY_KEYS, type ExamAuthorityKey } from '../examAuthorityKeys/index.js';
import { EXAM_PACKAGE_KIND } from '../specs/typingProofV1/constants.js';
import { EXAM_PACKAGE_SPEC_V2, SPEC_VERSION_V2 } from '../specs/typingProofV2/constants.js';
import {
  signExamPackageCoreV2,
  validateExamPackageCoreV2,
  verifyExamPackageCoreSignatureV2,
  type ExamPackageCoreV2,
  type ExamPackageInputV2,
  type ExamPackageSebV2,
} from '../specs/typingProofV2/examPackage.js';
import type { ExamBundle } from '../types/exam.js';
import type { ExamPackageSignatureResult } from './examPackage.js';
import {
  openExamPackageBundle,
  parseExamPackageFile,
  sealExamPackageFields,
  verifyExamPackageFileWithRegistry,
  type ExamPackageBuildInputV1,
  type ExamPackageDecryptResultV1,
  type ExamPackageParseFailure,
  type ExamPackageSignerV1,
} from './examPackageV1.js';

/** exam-package@2 のファイル (署名 core + ECDSA-P256 の署名の hex) */
export type ExamPackageFileV2 = ExamPackageCoreV2 & { signature: string };

/** `buildExamPackageV2` の入力 (`@1` の入力 + SEB の指定と入力条件。どちらも、指定しないなら null と書く) */
export interface ExamPackageBuildInputV2 extends ExamPackageBuildInputV1 {
  seb: ExamPackageSebV2 | null;
  input: ExamPackageInputV2 | null;
}

export type ExamPackageParseResultV2 = { ok: true; file: ExamPackageFileV2 } | ExamPackageParseFailure;

/** ファイルから署名 core を取り出す (`signature` を除く) */
export function examPackageCoreOfV2(file: ExamPackageFileV2): ExamPackageCoreV2 {
  const { signature: _signature, ...core } = file;
  return core;
}

/**
 * N 問バンドルを封印して署名済みの exam-package@2 のファイルを作る。**startToken は正準形を渡すこと**。
 * バンドルが `tcexam-exam/1` として読めない (問題が空など) か、core が仕様に合わない (Config Key の形など) なら throw する。
 */
export async function buildExamPackageV2(
  input: ExamPackageBuildInputV2,
  bundle: ExamBundle,
  startToken: string,
  signer: ExamPackageSignerV1
): Promise<ExamPackageFileV2> {
  const core: ExamPackageCoreV2 = {
    kind: EXAM_PACKAGE_KIND,
    specVersion: SPEC_VERSION_V2,
    ...(await sealExamPackageFields(EXAM_PACKAGE_SPEC_V2, input, bundle, startToken, signer.keyId)),
    seb: input.seb === null ? null : { configKeys: [...input.seb.configKeys] },
    input: input.input === null ? null : structuredClone(input.input),
  };
  const signature = await signExamPackageCoreV2(core, signer.privateKey);
  return { ...core, signature };
}

/**
 * untrusted な JSON を exam-package@2 のファイルとして読む。core は `validateExamPackageCoreV2`、`signature` は 64 byte の
 * 小文字 hex。監督コードは要らず、`file.seb` と `file.input` もここで読める。署名の検証はしないので、どちらも使う前に
 * `verifyExamPackageFileV2WithRegistry` を通すこと。
 */
export function parseExamPackageV2(input: unknown): ExamPackageParseResultV2 {
  return parseExamPackageFile(input, validateExamPackageCoreV2);
}

/** ファイルの署名を公開鍵で検証する (`UTF-8(C(core))` に対する ECDSA-P256) */
export function verifyExamPackageFileSignatureV2(file: ExamPackageFileV2, publicKey: CryptoKey): Promise<boolean> {
  return verifyExamPackageCoreSignatureV2(examPackageCoreOfV2(file), file.signature, publicKey);
}

/** 出題者鍵 registry でファイルの署名を検証する (判定は `verifyExamPackageFileV1WithRegistry` と同じ) */
export function verifyExamPackageFileV2WithRegistry(
  file: ExamPackageFileV2,
  registry: readonly ExamAuthorityKey[] = EXAM_AUTHORITY_KEYS
): Promise<ExamPackageSignatureResult> {
  return verifyExamPackageFileWithRegistry(file, verifyExamPackageFileSignatureV2, registry);
}

/**
 * 監督コードでファイルを復号し、`tcexam-exam/1` のバンドルを返す (結果は `decryptExamPackageV1` と同じ)。
 * **startToken は正準形を渡すこと**。core が仕様に合わなければ `SpecV1Error` を throw する。
 */
export async function decryptExamPackageV2(
  file: ExamPackageFileV2,
  startToken: string
): Promise<ExamPackageDecryptResultV1> {
  return openExamPackageBundle(validateExamPackageCoreV2(examPackageCoreOfV2(file)), startToken);
}
