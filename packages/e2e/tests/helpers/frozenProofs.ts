import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * shared の凍結 proof (`typing-proof@2` と、legacy 1.2.0・読むのをやめた `typing-proof@1`) を、検証 Web と verify-cli に渡す
 * ファイルとして書き出す (#934)。
 *
 * fixture は作り直さない (その README.md)。読むだけで、改ざんは書き出すコピーに対してだけ行う。試験の凍結 proof の署名 cp と
 * token の鍵は registry に無いので、検証 Web の dev サーバは `vite.verify.config.mjs` の差し替え、verify-cli は
 * `runVerifyCli*` の `frozenCheckpointKey: true` で、この鍵だけを信頼する (`checkpoint-keys/`。本番ビルドは信頼しない)。
 */

const HERE = fileURLToPath(new URL('.', import.meta.url));
const FROZEN_DIR = resolve(HERE, '../../../shared/src/__tests__/fixtures/frozen-proofs');

/**
 * `typing-proof@2` の凍結 proof。
 *
 * - `casual`: 検索・置換・すべて置換・取り消しを持つ。署名 cp も token も無いので、検証に鍵の差し替えは要らない (#1145)
 * - `exam`: 試験の答案。署名 cp と token を持ち、`writeFrozenExamPackage` の問題パッケージ (exam-package@2) に束縛される (#1402)
 */
export type FrozenProofName = 'casual' | 'exam';

const FROZEN_PROOFS: Readonly<Record<FrozenProofName, string>> = {
  casual: 'typing-proof-2/casual.proof.json',
  exam: 'exam-package-2/exam.proof.json',
};

/** `proof` は凍結 proof の JSON そのもの (緩い型。改ざんする側が必要な形に読む) */
export type FrozenProofJson = Record<string, unknown> & {
  language: string;
  content: string;
  proof: { events: Array<Record<string, unknown> & { posw?: { iterations: number } }> };
};

/**
 * 凍結 proof を `<outDir>/<outName>` に書き出して、そのパスを返す。`mutate` があれば書く前に proof を書き換える (改ざん)。
 * ファイル名は検証 Web の `data-filename` になる (`*_proof.json` は proof の名前)。
 */
export function writeFrozenProof(
  name: FrozenProofName,
  outDir: string,
  outName: string,
  mutate?: (proof: FrozenProofJson) => void
): string {
  return writeProofCopy(FROZEN_PROOFS[name], outDir, outName, mutate);
}

/**
 * 読むのをやめた `typing-proof@1` の凍結 proof (`casual`) を書き出す (#1403)。検証 Web も verify-cli も「対応していない版」とする。
 */
export function writeRetiredProof(outDir: string, outName: string): string {
  return writeProofCopy('typing-proof-1/casual.proof.json', outDir, outName);
}

/** 改ざん: 2 件目の編集の位置を文書の外へ動かす。再生は、その編集を適用できない (#812) */
export function moveSecondEditOutOfBounds(proof: FrozenProofJson): void {
  const edits = proof.proof.events.filter((event) => event.type === 'contentChange' && event.rangeOffset !== undefined);
  edits[1]!.rangeOffset = 1_000_000;
}

/**
 * legacy 1.2.0 の凍結 proof (`casual-anchored`。署名 cp を 3 個持つ) を書き出す (#1301)。署名の鍵は検証 Web の dev サーバも
 * 知らないので、時刻アンカーは「登録の無い鍵」で失敗する。
 */
export function writeFrozenLegacyCasual(
  outDir: string,
  outName: string,
  mutate?: (proof: FrozenProofJson) => void
): string {
  return writeProofCopy('casual-anchored.proof.json', outDir, outName, mutate);
}

function writeProofCopy(
  source: string,
  outDir: string,
  outName: string,
  mutate?: (proof: FrozenProofJson) => void
): string {
  const proof = JSON.parse(readFileSync(join(FROZEN_DIR, source), 'utf-8')) as FrozenProofJson;
  mutate?.(proof);
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, outName);
  writeFileSync(path, JSON.stringify(proof, null, 2));
  return path;
}

/** exam-package@2 のファイルの JSON (緩い型。改ざんする側が必要な形に読む) */
export type FrozenExamPackageJson = Record<string, unknown> & { deadline: string };

/**
 * 凍結 proof の試験 (`exam`) が束縛される `exam-package@2` のファイル (`exam.package.json`) を `<outDir>/<outName>` に書き出す
 * (#1402)。`mutate` があれば書く前に書き換える (別の package。署名の対象を変えるので束縛は失敗する)。
 * 出題者鍵は registry に無いので、検証 Web の dev サーバと verify-cli は `exam-keys/` の差し替えでこの鍵だけを信頼する
 * (`examAuthorityKeys: true`。本番ビルドは信頼しない)。
 */
export function writeFrozenExamPackage(
  outDir: string,
  outName: string,
  mutate?: (pkg: FrozenExamPackageJson) => void
): string {
  const pkg = JSON.parse(
    readFileSync(join(FROZEN_DIR, 'exam-package-2/exam.package.json'), 'utf-8')
  ) as FrozenExamPackageJson;
  mutate?.(pkg);
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, outName);
  writeFileSync(path, JSON.stringify(pkg, null, 2));
  return path;
}

/** 読むのをやめた `exam-package@1` の凍結した問題パッケージのパス (#1403)。読むだけで書き換えない */
export const RETIRED_EXAM_PACKAGE_PATH = join(FROZEN_DIR, 'typing-proof-1/exam.package.json');

/**
 * legacy 1.2.0 の凍結 proof の試験 (`exam-v1.proof.json`。未署名の最終 cp だけ) を `<outDir>/<outName>` に書き出し、それに束縛される
 * 従来の `.tcexam` (`exam-v1.tcexam.json`) のパスと合わせて返す。`mutate` があれば書く前に proof を書き換える。
 */
export function writeFrozenLegacyExam(
  outDir: string,
  outName: string,
  mutate?: (proof: FrozenProofJson) => void
): { proof: string; tcexam: string } {
  return {
    proof: writeProofCopy('exam-v1.proof.json', outDir, outName, mutate),
    tcexam: join(FROZEN_DIR, 'exam-v1.tcexam.json'),
  };
}
