import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isFixtureComplete } from '../../scripts/setup-exam-fixture.mjs';

/**
 * exam round-trip 用の fixture (#229)。`npm run setup -w @typedcode/e2e` が
 * `scripts/setup-exam-fixture.mjs` で packages/e2e/fixtures/exam/ に生成する (gitignore 済み)。
 */
export interface ExamFixture {
  /** 監督コード (正準形)。 */
  code: string;
  /**
   * 署名・封印した問題パッケージ (バンドル 1 問、examId=e2e-exam)。作問画面の既定の出力と同じ `exam-package@2` (#1402)。
   */
  packagePath: string;
  /** examId だけが違う別の exam-package@2。packagePath の提出に束縛されない。 */
  otherPackagePath: string;
  /** packagePath と同じ examId で packageHash が違う exam-package@2 (同じ試験を封印し直した版。#889)。 */
  revisedPackagePath: string;
  /** 同じバンドル・同じ鍵の `exam-package@1`。editor は開いて typing-proof@1 で記録する */
  packageV1Path: string;
  /** examId だけが違う別の exam-package@1。packageV1Path の提出に束縛されない。 */
  otherPackageV1Path: string;
  /**
   * 同じバンドル・同じ鍵の legacy の `.tcexam` (formatVersion 1、v2 バンドル)。既定の editor は開かない
   * (#937 / #916 の決定 3)。dev で legacy に上書きした editor の e2e と、拒否の e2e・束縛しない組み合わせの負の対照に使う。
   */
  legacyPackagePath: string;
  /** examId だけが違う別の legacy の `.tcexam`。legacyPackagePath の提出に束縛されない。 */
  legacyOtherPackagePath: string;
  /** 署名に使った出題者鍵の keyId (公開鍵は fixtures/exam/authority-keys.mjs)。 */
  keyId: string;
  /** 封印した問題 p1 の starter の内容 (#718。正規 editor が #2 templateInjection に記録する)。 */
  starter: string;
}

/**
 * 採点の受理ポリシー 4 条件 (ADR-0043) を立てた verify-cli の引数 (#718)。exam-roundtrip の正の対照と
 * exam-forged-starter の負の対照が同じ条件で走ることを揃える。PoSW は再計算しない (fast。AGENTS.md 不変条件 4)。
 */
export const EXAM_STRICT_FLAGS = [
  '--mode',
  'fast',
  '--require-root-anchor',
  '--require-anchor-density',
  '--require-signed-checkpoints',
  '--require-final-anchor',
] as const;

const HERE = fileURLToPath(new URL('.', import.meta.url));
const FIXTURE_DIR = resolve(HERE, '../../fixtures/exam');

/**
 * fixture を読む。生成されていない、または setup が作り直す古い形なら null (呼び出し側が skip / fail を決める)。
 * 揃い具合は setup と同じ判定で見る (#1126)。`playwright test --list` は setup を通らずに spec を読み込むので、
 * 手元に残った古い fixture をここで見分けないと、spec の読み込みが原因の分からない TypeError で落ちる。
 */
export function loadExamFixture(dir: string = FIXTURE_DIR): ExamFixture | null {
  if (!isFixtureComplete(dir)) return null;
  const m = JSON.parse(readFileSync(join(dir, 'fixture.json'), 'utf8')) as {
    code: string;
    package: string;
    otherPackage: string;
    packageV2: string;
    otherPackageV2: string;
    revisedPackageV2: string;
    packageV1: string;
    otherPackageV1: string;
    keyId: string;
    starter?: string;
  };
  return {
    code: m.code,
    packagePath: join(dir, m.packageV2),
    otherPackagePath: join(dir, m.otherPackageV2),
    revisedPackagePath: join(dir, m.revisedPackageV2),
    packageV1Path: join(dir, m.packageV1),
    otherPackageV1Path: join(dir, m.otherPackageV1),
    legacyPackagePath: join(dir, m.package),
    legacyOtherPackagePath: join(dir, m.otherPackage),
    keyId: m.keyId,
    starter: m.starter ?? '',
  };
}
