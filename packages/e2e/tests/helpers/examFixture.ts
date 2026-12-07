import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * exam round-trip 用の fixture (#229)。`npm run setup -w @typedcode/e2e` が
 * `scripts/setup-exam-fixture.mjs` で packages/e2e/fixtures/exam/ に生成する (gitignore 済み)。
 */
export interface ExamFixture {
  /** 監督コード (正準形)。 */
  code: string;
  /** 署名・封印した問題パッケージ (v2 バンドル 1 問、examId=e2e-exam)。 */
  packagePath: string;
  /** examId だけが違う別の問題パッケージ。packagePath の提出に束縛されない。 */
  otherPackagePath: string;
  /** 同じバンドル・同じ鍵の exam-package@1 (#936。examId=e2e-exam)。 */
  packageV1Path: string;
  /** examId だけが違う別の exam-package@1。packageV1Path の提出に束縛されない。 */
  otherPackageV1Path: string;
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

/** fixture を読む。生成されていなければ null (呼び出し側が skip / fail を決める)。 */
export function loadExamFixture(): ExamFixture | null {
  const manifestPath = join(FIXTURE_DIR, 'fixture.json');
  if (!existsSync(manifestPath)) return null;
  const m = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    code: string;
    package: string;
    otherPackage: string;
    packageV1: string;
    otherPackageV1: string;
    keyId: string;
    starter?: string;
  };
  return {
    code: m.code,
    packagePath: join(FIXTURE_DIR, m.package),
    otherPackagePath: join(FIXTURE_DIR, m.otherPackage),
    packageV1Path: join(FIXTURE_DIR, m.packageV1),
    otherPackageV1Path: join(FIXTURE_DIR, m.otherPackageV1),
    keyId: m.keyId,
    starter: m.starter ?? '',
  };
}
