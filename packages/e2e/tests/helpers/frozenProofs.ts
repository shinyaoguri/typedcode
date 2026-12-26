import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * shared の凍結 proof (`typing-proof-1/`。新仕様 `typing-proof@1`。#934) を、検証 Web と verify-cli に渡すファイルとして書き出す。
 *
 * fixture は作り直さない (その README.md)。読むだけで、改ざんは書き出すコピーに対してだけ行う。凍結 proof の署名 cp と
 * token の鍵は registry に無いので、検証 Web の dev サーバは `vite.verify.config.mjs` の差し替え、verify-cli は
 * `runVerifyCli*` の `frozenCheckpointKey: true` で、この鍵だけを信頼する (`checkpoint-keys/`。本番ビルドは信頼しない)。
 *
 * 試験の `exam` と exam-package@1・legacy の試験 proof も書き出す (#941)。
 */

const HERE = fileURLToPath(new URL('.', import.meta.url));
const FROZEN_DIR = resolve(HERE, '../../../shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1');
const FROZEN_V2_DIR = resolve(FROZEN_DIR, '../typing-proof-2');

/**
 * 凍結 proof のうち、署名 cp と token を持つもの (session)・持たないもの (casual)・試験 (exam)。
 * exam は `writeFrozenExamPackage` の問題パッケージ (exam-package@1) に束縛される (#941)。
 */
export type FrozenProofName = 'casual' | 'session' | 'exam';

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
  return writeProofCopy(join(FROZEN_DIR, `${name}.proof.json`), outDir, outName, mutate);
}

/**
 * typing-proof@2 の凍結 proof (casual。検索・置換・すべて置換・取り消しを持つ) を書き出す (#1145)。署名 cp も token も無いので、
 * 検証に鍵の差し替えは要らない。
 */
export function writeFrozenProofV2(outDir: string, outName: string, mutate?: (proof: FrozenProofJson) => void): string {
  return writeProofCopy(join(FROZEN_V2_DIR, 'casual.proof.json'), outDir, outName, mutate);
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
  return writeProofCopy(resolve(FROZEN_DIR, '../casual-anchored.proof.json'), outDir, outName, mutate);
}

function writeProofCopy(
  source: string,
  outDir: string,
  outName: string,
  mutate?: (proof: FrozenProofJson) => void
): string {
  const proof = JSON.parse(readFileSync(source, 'utf-8')) as FrozenProofJson;
  mutate?.(proof);
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, outName);
  writeFileSync(path, JSON.stringify(proof, null, 2));
  return path;
}

/** exam-package@1 のファイルの JSON (緩い型。改ざんする側が必要な形に読む) */
export type FrozenExamPackageJson = Record<string, unknown> & { deadline: string };

/**
 * 凍結 proof の試験 (`exam`) が束縛される `exam-package@1` のファイル (`exam.package.json`) を `<outDir>/<outName>` に書き出す
 * (#941)。`mutate` があれば書く前に書き換える (別の package。署名の対象を変えるので束縛は失敗する)。
 * 出題者鍵は registry に無いので、検証 Web の dev サーバと verify-cli は `exam-keys/` の差し替えでこの鍵だけを信頼する
 * (`examAuthorityKeys: true`。本番ビルドは信頼しない)。
 */
export function writeFrozenExamPackage(
  outDir: string,
  outName: string,
  mutate?: (pkg: FrozenExamPackageJson) => void
): string {
  const pkg = JSON.parse(readFileSync(join(FROZEN_DIR, 'exam.package.json'), 'utf-8')) as FrozenExamPackageJson;
  mutate?.(pkg);
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, outName);
  writeFileSync(path, JSON.stringify(pkg, null, 2));
  return path;
}

/**
 * legacy 1.2.0 の凍結 proof の試験 (親ディレクトリの `exam-v1.proof.json`) を、proof の名前 (`*_proof.json`) で `<outDir>/<outName>`
 * に書き出し、それに束縛される従来の `.tcexam` (`exam-v1.tcexam.json`) のパスと合わせて返す。どちらも読むだけで書き換えない。
 */
export function writeFrozenLegacyExam(outDir: string, outName: string): { proof: string; tcexam: string } {
  const dir = resolve(FROZEN_DIR, '..');
  mkdirSync(outDir, { recursive: true });
  const proof = join(outDir, outName);
  copyFileSync(join(dir, 'exam-v1.proof.json'), proof);
  return { proof, tcexam: join(dir, 'exam-v1.tcexam.json') };
}
